-- Entry with a personal code, for whoever has no e-mail (Uriya, 2027-01-02). Run after site_members.sql. Safe to re-run. Only adds.
-- * an admin makes a code for a person (name + phone) in the "משתמשים" tab; the person types it once on the entry screen.
-- * site_code_me(): the only thing a visitor may call. Wrong codes are limited: 10 an hour from one address, 200 an hour in all.
-- * removing a code closes the site for that person on their next visit.
create table if not exists or_hasharon_worship.site_codes (
  code       text primary key check (code ~ '^\d{8}$'),
  name       text not null check (length(trim(name)) >= 2),
  phone      text not null,
  created_at timestamptz not null default now(),
  created_by text,
  last_at    timestamptz
);
alter table or_hasharon_worship.site_codes enable row level security;
drop policy if exists "admins read codes" on or_hasharon_worship.site_codes;
drop policy if exists "admins remove codes" on or_hasharon_worship.site_codes;
create policy "admins read codes" on or_hasharon_worship.site_codes for select to authenticated using (or_hasharon_worship.is_admin());
create policy "admins remove codes" on or_hasharon_worship.site_codes for delete to authenticated using (or_hasharon_worship.is_admin());
revoke all on or_hasharon_worship.site_codes from anon, authenticated;
grant select, delete on or_hasharon_worship.site_codes to authenticated;

-- wrong codes, for the limit only (no code is kept); rows older than a day are removed
create table if not exists or_hasharon_worship.site_code_misses (at timestamptz not null default now(), ip text);
create index if not exists site_code_misses_at on or_hasharon_worship.site_code_misses (at);
alter table or_hasharon_worship.site_code_misses enable row level security;
revoke all on or_hasharon_worship.site_code_misses from anon, authenticated;

create or replace function or_hasharon_worship.site_code_new(p_name text, p_phone text) returns json
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := left(trim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), 80);
  v_ph text := or_hasharon_worship.site_norm_phone(p_phone);
  v_by text := lower(auth.jwt() ->> 'email');
  v_code text;
begin
  if or_hasharon_worship.is_admin() is distinct from true then raise exception 'admins only' using errcode = '42501'; end if;
  if length(v_name) < 2 then return json_build_object('error', 'name'); end if;
  if v_ph is null or length(v_ph) < 9 or length(v_ph) > 12 then return json_build_object('error', 'phone'); end if;
  loop
    v_code := lpad(((('x' || substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))::bit(32)::bigint) % 100000000)::text, 8, '0');
    begin
      insert into or_hasharon_worship.site_codes (code, name, phone, created_by) values (v_code, v_name, v_ph, v_by);
      exit;
    exception when unique_violation then null; -- that code exists already: another one
    end;
  end loop;
  insert into or_hasharon_worship.site_phones (phone, name, added_by) values (v_ph, v_name, v_by) on conflict (phone) do nothing;
  return json_build_object('code', v_code);
end $$;
revoke all on function or_hasharon_worship.site_code_new(text, text) from public, anon;
grant execute on function or_hasharon_worship.site_code_new(text, text) to authenticated;

create or replace function or_hasharon_worship.site_code_me(p_code text, p_kind text default 'visit') returns json
language plpgsql security definer set search_path = '' as $$
declare
  c or_hasharon_worship.site_codes;
  hdr json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  v_ip text := coalesce(hdr ->> 'cf-connecting-ip', nullif(trim(split_part(hdr ->> 'x-forwarded-for', ',', 1)), ''), hdr ->> 'x-real-ip', '');
  v_code text := regexp_replace(coalesce(p_code, ''), '\D', '', 'g');
  v_last bigint;
begin
  if v_code !~ '^\d{8}$' then return json_build_object('status', 'none'); end if; -- also how the entry screen asks whether codes are in use
  if (select count(*) from or_hasharon_worship.site_code_misses m where m.at > now() - interval '1 hour' and m.ip = v_ip) >= 10
     or (select count(*) from or_hasharon_worship.site_code_misses m where m.at > now() - interval '1 hour') >= 200 then
    return json_build_object('status', 'busy');
  end if;
  update or_hasharon_worship.site_codes set last_at = now() where code = v_code returning * into c;
  if c.code is null then
    insert into or_hasharon_worship.site_code_misses (ip) values (v_ip);
    delete from or_hasharon_worship.site_code_misses where at < now() - interval '1 day';
    return json_build_object('status', 'none');
  end if;
  select l.id into v_last from or_hasharon_worship.site_logins l
   where l.phone = c.phone and l.ok and l.at > now() - interval '30 minutes' order by l.at desc limit 1;
  if v_last is not null then update or_hasharon_worship.site_logins set at = now(), hits = hits + 1 where id = v_last;
  else insert into or_hasharon_worship.site_logins (phone, ok, name, kind, ip) values (c.phone, true, c.name, case when p_kind = 'login' then 'login' else 'visit' end, v_ip);
  end if;
  return json_build_object('status', 'approved', 'name', c.name);
end $$;
revoke all on function or_hasharon_worship.site_code_me(text, text) from public;
grant execute on function or_hasharon_worship.site_code_me(text, text) to anon, authenticated;

notify pgrst, 'reload schema';
select 'קוד כניסה פעיל' as result, count(*) as codes from or_hasharon_worship.site_codes;
