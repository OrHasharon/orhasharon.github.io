-- Entry to the community site by Google account (e-mail) instead of a phone number: whoever asks is approved by an admin.
-- Run after site_admins.sql, duty_editors.sql, editor_roles.sql, site_views.sql and WorshipAndSound/audit_log.sql (run that one again too: 2026-12-26 it names the roles).
-- Safe to re-run. Only adds: nothing existing is changed or deleted (the old phone entry is closed by site_phone_entry_off.sql).
-- * site_members: everyone who asked to enter (pending / approved / declined). Admins only; a visitor only learns their own state.
-- * whoever is already known by e-mail (allowed_users, duty_editors) is put in as approved, so nobody known has to ask.
-- * site_phones stays: the duty reminders and swaps take their phones from it. An approved person's phone is added to it.
create table if not exists or_hasharon_worship.site_members (
  email      text primary key check (email = lower(email) and email like '%_@_%'),
  name       text not null default '',
  phone      text,
  status     text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  asked_at   timestamptz not null default now(),
  decided_at timestamptz,
  decided_by text,
  devices_ok text[] not null default '{}'
);
alter table or_hasharon_worship.site_members enable row level security;
drop policy if exists "admins manage site members" on or_hasharon_worship.site_members;
create policy "admins manage site members" on or_hasharon_worship.site_members for all to authenticated
  using (or_hasharon_worship.is_admin()) with check (or_hasharon_worship.is_admin());
-- everyone reads their own row (the name shown next to what they upload)
drop policy if exists "read own site member row" on or_hasharon_worship.site_members;
create policy "read own site member row" on or_hasharon_worship.site_members for select to authenticated
  using (lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')));
revoke all on or_hasharon_worship.site_members from anon, authenticated;
grant select, insert, update, delete on or_hasharon_worship.site_members to authenticated;

alter table or_hasharon_worship.site_logins add column if not exists email text;
alter table or_hasharon_worship.site_views  add column if not exists email text;

insert into or_hasharon_worship.site_members (email, name, phone, status, decided_at, decided_by)
select distinct on (lower(x.email)) lower(x.email), coalesce(x.name, ''), nullif(or_hasharon_worship.site_norm_phone(x.phone), ''), 'approved', now(), 'קיים'
from (select u.email, coalesce(nullif(trim(u.display_name), ''), m.name) as name, u.phone, 1 as o
        from or_hasharon_worship.allowed_users u left join or_hasharon_worship.members m on m.id = u.member_id
      union all select d.email, d.display_name, d.phone, 2 from or_hasharon_worship.duty_editors d) x
where x.email like '%_@_%'
order by lower(x.email), x.o
on conflict (email) do nothing;

-- the signed-in person, by the e-mail Google confirmed: state, name, phone (internal)
create or replace function or_hasharon_worship.site_person(out mail text, out name text, out phone text, out status text, out admin boolean, out manage boolean)
language plpgsql stable security definer set search_path = '' as $$
declare u or_hasharon_worship.allowed_users; d or_hasharon_worship.duty_editors; s or_hasharon_worship.site_members;
begin
  mail := lower(coalesce(auth.jwt() ->> 'email', ''));
  admin := false; manage := false; status := 'none';
  if mail = '' then status := 'anon'; return; end if;
  select * into u from or_hasharon_worship.allowed_users x where lower(x.email) = mail limit 1;
  select * into d from or_hasharon_worship.duty_editors x where lower(x.email) = mail limit 1;
  select * into s from or_hasharon_worship.site_members x where x.email = mail;
  admin := coalesce(u.is_admin, false);
  manage := u.email is not null or d.email is not null;
  status := case when manage then 'approved' else coalesce(s.status, 'none') end;
  name := coalesce(nullif(trim(s.name), ''), nullif(trim(u.display_name), ''), nullif(trim(d.display_name), ''),
                   (select m.name from or_hasharon_worship.members m where m.id = u.member_id));
  phone := nullif(or_hasharon_worship.site_norm_phone(coalesce(nullif(s.phone, ''), nullif(u.phone, ''), d.phone)), '');
end $$;
revoke all on function or_hasharon_worship.site_person() from public, anon, authenticated;

-- may I enter? Called on every visit; an approved entry is written to the log (admins aren't logged)
create or replace function or_hasharon_worship.site_me(p_device text default null, p_kind text default 'visit') returns json
language plpgsql security definer set search_path = '' as $$
declare
  me record;
  hdr json := coalesce(nullif(current_setting('request.headers', true), ''), '{}')::json;
  v_ip text := coalesce(nullif(trim(split_part(hdr ->> 'x-forwarded-for', ',', 1)), ''), hdr ->> 'cf-connecting-ip', hdr ->> 'x-real-ip');
  v_dev text := left(coalesce(p_device, ''), 200);
  v_last bigint;
begin
  select * into me from or_hasharon_worship.site_person();
  if me.status = 'approved' and not me.admin then
    select l.id into v_last from or_hasharon_worship.site_logins l
     where l.email = me.mail and l.ok and l.device is not distinct from v_dev and l.ip is not distinct from v_ip
       and l.at > now() - interval '30 minutes' order by l.at desc limit 1;
    if v_last is not null then
      update or_hasharon_worship.site_logins set at = now(), hits = hits + 1, name = me.name where id = v_last;
    else
      insert into or_hasharon_worship.site_logins (email, phone, ok, name, kind, device, ip)
      values (me.mail, coalesce(me.phone, ''), true, me.name, case when p_kind = 'login' then 'login' else 'visit' end, v_dev, v_ip);
    end if;
  end if;
  return json_build_object('status', me.status, 'name', me.name, 'phone', me.phone, 'admin', me.admin, 'manage', me.manage,
    'pending', case when me.admin then (select count(*) from or_hasharon_worship.site_members where status = 'pending') end);
end $$;
revoke all on function or_hasharon_worship.site_me(text, text) from public, anon;
grant execute on function or_hasharon_worship.site_me(text, text) to authenticated;

-- ask to enter: one request per Google account. Asking again while waiting corrects the name / phone.
create or replace function or_hasharon_worship.site_request(p_name text, p_phone text) returns json
language plpgsql security definer set search_path = '' as $$
declare
  me record;
  v_name text := left(trim(regexp_replace(coalesce(p_name, ''), '\s+', ' ', 'g')), 80);
  v_ph text := or_hasharon_worship.site_norm_phone(p_phone);
begin
  select * into me from or_hasharon_worship.site_person();
  if me.status in ('anon', 'approved', 'declined') then return json_build_object('status', me.status); end if;
  if length(v_name) < 2 then return json_build_object('error', 'name'); end if;
  if length(v_ph) < 9 or length(v_ph) > 12 then return json_build_object('error', 'phone'); end if;
  insert into or_hasharon_worship.site_members as s (email, name, phone) values (me.mail, v_name, v_ph)
  on conflict (email) do update set name = excluded.name, phone = excluded.phone where s.status = 'pending';
  return json_build_object('status', 'pending');
end $$;
revoke all on function or_hasharon_worship.site_request(text, text) from public, anon;
grant execute on function or_hasharon_worship.site_request(text, text) to authenticated;

-- an admin answers a request. Approved: the phone joins the contact list the duty reminders use (an existing row stays as it is)
create or replace function or_hasharon_worship.site_decide(p_email text, p_yes boolean) returns boolean
language plpgsql security definer set search_path = '' as $$
declare s or_hasharon_worship.site_members;
begin
  if not or_hasharon_worship.is_admin() then raise exception 'admins only' using errcode = '42501'; end if;
  update or_hasharon_worship.site_members set status = case when p_yes then 'approved' else 'declined' end,
    decided_at = now(), decided_by = lower(auth.jwt() ->> 'email') where email = lower(p_email) returning * into s;
  if s.email is null then return false; end if;
  if p_yes and coalesce(s.phone, '') <> '' then
    insert into or_hasharon_worship.site_phones (phone, name, added_by) values (s.phone, s.name, s.decided_by) on conflict (phone) do nothing;
  end if;
  return true;
end $$;
revoke all on function or_hasharon_worship.site_decide(text, boolean) from public, anon;
grant execute on function or_hasharon_worship.site_decide(text, boolean) to authenticated;

-- who opened which video: as site_view(), by the signed-in person
create or replace function or_hasharon_worship.site_view_me(p_video text, p_title text default null, p_date text default null,
                                                            p_type text default null, p_device text default null) returns void
language plpgsql security definer set search_path = '' as $$
declare me record; v_last bigint;
begin
  if p_video !~ '^[A-Za-z0-9_-]{11}$' then return; end if;
  select * into me from or_hasharon_worship.site_person();
  if me.status <> 'approved' or me.admin then return; end if;
  select v.id into v_last from or_hasharon_worship.site_views v
   where v.email = me.mail and v.video_id = p_video and v.at > now() - interval '30 minutes' order by v.at desc limit 1;
  if v_last is not null then update or_hasharon_worship.site_views set at = now(), hits = hits + 1 where id = v_last;
  else insert into or_hasharon_worship.site_views (email, phone, name, video_id, title, vdate, vtype, device)
    values (me.mail, coalesce(me.phone, ''), me.name, p_video, left(p_title, 200),
            case when p_date ~ '^\d{4}-\d{2}-\d{2}$' then p_date::date end,
            case when p_type in ('sermon', 'hallel') then p_type end, left(p_device, 200));
  end if;
end $$;
revoke all on function or_hasharon_worship.site_view_me(text, text, text, text, text) from public, anon;
grant execute on function or_hasharon_worship.site_view_me(text, text, text, text, text) to authenticated;

-- a duty swap: as duty_swap_request(), with the signed-in person's own phone (it can't be someone else's any more)
create or replace function or_hasharon_worship.duty_swap_ask(p_from date, p_from_duty text, p_to_team text, p_to date, p_to_duty text) returns json
language plpgsql security definer set search_path = '' as $$
declare me record;
begin
  select * into me from or_hasharon_worship.site_person();
  if me.status <> 'approved' or me.phone is null then return json_build_object('error', 'not_member'); end if;
  return or_hasharon_worship.duty_swap_request(me.phone, p_from, p_from_duty, p_to_team, p_to, p_to_duty);
end $$;
revoke all on function or_hasharon_worship.duty_swap_ask(date, text, text, date, text) from public, anon;
grant execute on function or_hasharon_worship.duty_swap_ask(date, text, text, date, text) to authenticated;

-- the change log: requests, answers, and changes of whoever only enters the community site (the others' are logged from
-- allowed_users / duty_editors, so a rename isn't written twice). Never the phone number itself.
create or replace function or_hasharon_worship.log_site_member() returns trigger
language plpgsql security definer set search_path = '' as $$
declare nm text; only_here boolean;
begin
  nm := coalesce(nullif(case when tg_op = 'DELETE' then old.name else new.name end, ''), case when tg_op = 'DELETE' then old.email else new.email end);
  if tg_op = 'INSERT' then
    perform or_hasharon_worship.log_add(case when new.status = 'pending' then nm end, 'users', 'add', null, nm || case when new.status = 'pending' then ': בקשת כניסה לאתר הקהילה' else ': כניסה לאתר הקהילה' end);
    return null;
  elsif tg_op = 'DELETE' then
    perform or_hasharon_worship.log_add(null, 'users', 'remove', null, nm || ': כניסה לאתר הקהילה'); return null;
  end if;
  if old.status is distinct from new.status then
    perform or_hasharon_worship.log_add(null, 'users', case when new.status = 'approved' then 'confirm' else 'decline' end, null, nm || ': כניסה לאתר הקהילה');
  end if;
  if old.email <> new.email then perform or_hasharon_worship.log_add(null, 'users', 'change', null, nm || ': כתובת המייל', old.email || ' ← ' || new.email); end if;
  if old.devices_ok is distinct from new.devices_ok then perform or_hasharon_worship.log_add(null, 'users', 'confirm', null, nm || ': המכשירים'); end if;
  only_here := not exists (select 1 from or_hasharon_worship.allowed_users u where lower(u.email) = new.email)
           and not exists (select 1 from or_hasharon_worship.duty_editors d where lower(d.email) = new.email);
  if only_here and old.name is distinct from new.name then perform or_hasharon_worship.log_add(null, 'users', 'change', null, 'שם: ' || old.name || ' ← ' || new.name); end if;
  if only_here and old.phone is distinct from new.phone then perform or_hasharon_worship.log_add(null, 'users', 'change', null, nm || ': מספר הטלפון'); end if;
  return null;
exception when others then raise warning 'audit_log: %', sqlerrm; return null;
end $$;
revoke all on function or_hasharon_worship.log_site_member() from public, anon, authenticated;
drop trigger if exists audit on or_hasharon_worship.site_members;
create trigger audit after insert or update or delete on or_hasharon_worship.site_members for each row execute function or_hasharon_worship.log_site_member();

-- the change log: roles ("תורניות" / "אסיפות שבת"), meetings, the duty roster, its teams, phones and swaps
create or replace function or_hasharon_worship.log_duty() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  o jsonb := case when tg_op = 'INSERT' then '{}'::jsonb else to_jsonb(old) end;
  n jsonb := case when tg_op = 'DELETE' then '{}'::jsonb else to_jsonb(new) end;
  r jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  who text; nm text; d date; plus text; minus text; txt text;
begin
  if tg_table_name = 'duty_editors' then
    nm := coalesce(nullif(trim(r ->> 'display_name'), ''), r ->> 'email');
    select string_agg(case x when 'next' then 'גישה לניהול' when 'duty' then 'תורניות (עריכה)' when 'duty_view' then 'תורניות (צפיה)' when 'meetings' then 'אסיפות שבת (עריכה)' when 'meetings_view' then 'אסיפות שבת (צפיה)' when 'sermons_edit' then 'דרשות (עריכה)' when 'sermons' then 'דרשות (צפיה)' when 'logs' then 'לוגים' else x end, ', ') into plus from
      (select jsonb_array_elements_text(coalesce(n -> 'roles', '[]')) x except select jsonb_array_elements_text(coalesce(o -> 'roles', '[]'))) q;
    select string_agg(case x when 'next' then 'גישה לניהול' when 'duty' then 'תורניות (עריכה)' when 'duty_view' then 'תורניות (צפיה)' when 'meetings' then 'אסיפות שבת (עריכה)' when 'meetings_view' then 'אסיפות שבת (צפיה)' when 'sermons_edit' then 'דרשות (עריכה)' when 'sermons' then 'דרשות (צפיה)' when 'logs' then 'לוגים' else x end, ', ') into minus from
      (select jsonb_array_elements_text(coalesce(o -> 'roles', '[]')) x except select jsonb_array_elements_text(coalesce(n -> 'roles', '[]'))) q;
    if plus is not null then perform or_hasharon_worship.log_add(null, 'users', 'add', null, nm || ': ' || plus); end if;
    if minus is not null then perform or_hasharon_worship.log_add(null, 'users', 'remove', null, nm || ': ' || minus); end if;
    if tg_op = 'UPDATE' and o ->> 'phone' is distinct from n ->> 'phone' then perform or_hasharon_worship.log_add(null, 'users', 'change', null, nm || ': מספר הטלפון'); end if;
    if tg_op = 'UPDATE' and o ->> 'display_name' is distinct from n ->> 'display_name' then perform or_hasharon_worship.log_add(null, 'users', 'change', null, 'שם: ' || coalesce(o ->> 'display_name', '') || ' ← ' || nm); end if;

  elsif tg_table_name = 'site_phones' then
    nm := coalesce(nullif(r ->> 'name', ''), 'בלי שם');
    -- (a number that joins the list together with its person is already told by the person's own line)
    if tg_op = 'INSERT' and not exists (select 1 from or_hasharon_worship.site_members m where m.phone = n ->> 'phone') then
      perform or_hasharon_worship.log_add(null, 'users', 'add', null, nm || ': מספר לתורניות');
    elsif tg_op = 'DELETE' then perform or_hasharon_worship.log_add(null, 'users', 'remove', null, nm || ': מספר לתורניות');
    elsif tg_op = 'UPDATE' and o ->> 'name' is distinct from n ->> 'name' then perform or_hasharon_worship.log_add(null, 'users', 'change', null, 'שם: ' || (o ->> 'name') || ' ← ' || nm); end if;

  elsif tg_table_name = 'duty_teams' then
    nm := r ->> 'name';
    if tg_op = 'INSERT' then perform or_hasharon_worship.log_add(null, 'duty', 'add', null, 'צוות: ' || nm); end if;
    if tg_op = 'DELETE' then perform or_hasharon_worship.log_add(null, 'duty', 'remove', null, 'צוות: ' || nm); return null; end if;
    select string_agg(coalesce((select nullif(p.name, '') from or_hasharon_worship.site_phones p where p.phone = x), 'מספר בלי שם'), ', ') into plus from
      (select jsonb_array_elements_text(coalesce(n -> 'phones', '[]')) x except select jsonb_array_elements_text(coalesce(o -> 'phones', '[]'))) q;
    select string_agg(coalesce((select nullif(p.name, '') from or_hasharon_worship.site_phones p where p.phone = x), 'מספר בלי שם'), ', ') into minus from
      (select jsonb_array_elements_text(coalesce(o -> 'phones', '[]')) x except select jsonb_array_elements_text(coalesce(n -> 'phones', '[]'))) q;
    if plus is not null then perform or_hasharon_worship.log_add(null, 'duty', 'add', null, 'צוות ' || nm || ': הטלפון של ' || plus); end if;
    if minus is not null then perform or_hasharon_worship.log_add(null, 'duty', 'remove', null, 'צוות ' || nm || ': הטלפון של ' || minus); end if;

  elsif tg_table_name = 'duty_swaps' then
    d := (r ->> 'from_date')::date;
    txt := 'החלפה: ' || (r ->> 'from_team') || ' (' || to_char(d, 'DD/MM') || ') ⇄ ' || (r ->> 'to_team') || ' (' || to_char((r ->> 'to_date')::date, 'DD/MM') || ')';
    if tg_op = 'INSERT' then perform or_hasharon_worship.log_add(n ->> 'req_name', 'duty', 'add', d, 'בקשת ' || txt);
    elsif tg_op = 'UPDATE' and o ->> 'status' is distinct from n ->> 'status' then
      perform or_hasharon_worship.log_add(case when n ->> 'status' in ('approved', 'declined') then n ->> 'to_team' end, 'duty',
        case n ->> 'status' when 'approved' then 'confirm' when 'declined' then 'decline' else 'remove' end, d, txt);
    end if;

  elsif tg_table_name = 'duty_roster' then
    -- 'sheet' = the site first writes down what the Google sheet says for that date, so that the change after it can be told exactly
    if tg_op = 'INSERT' and n ->> 'updated_by' = 'sheet' then return null; end if;
    d := (r ->> 'meeting_date')::date;
    who := case when tg_op <> 'DELETE' and n ->> 'updated_by' = 'duty-send' then 'דף התורניות (מיכל)' end;
    nm := coalesce(nullif(r ->> 'kind', ''), case when r ->> 'day' = 'שישי' then 'קבלת שבת' else 'אסיפה' end);
    txt := concat_ws(' · ', nm, nullif(r ->> 'place', ''));
    if tg_op = 'DELETE' then perform or_hasharon_worship.log_add(who, 'meetings', 'remove', d, txt); return null; end if;
    if tg_op = 'INSERT' then
      if (n ->> 'deleted')::boolean then perform or_hasharon_worship.log_add(who, 'meetings', 'remove', d, txt); return null; end if;
      if who is not null then -- Michal's page saves the whole line at once, new or not
        perform or_hasharon_worship.log_add(who, 'duty', 'change', d, 'תורנות: ' || coalesce(nullif(n ->> 'duty', ''), 'ריק'), txt); return null;
      end if;
      perform or_hasharon_worship.log_add(who, 'meetings', 'add', d, txt);
    elsif (o ->> 'deleted') <> (n ->> 'deleted') then
      perform or_hasharon_worship.log_add(who, 'meetings', case when (n ->> 'deleted')::boolean then 'remove' else 'add' end, d, txt);
      if (n ->> 'deleted')::boolean then return null; end if;
    else
      if coalesce(o ->> 'place', '') <> coalesce(n ->> 'place', '') then
        perform or_hasharon_worship.log_add(who, 'meetings', 'change', d, 'מיקום: ' || coalesce(nullif(o ->> 'place', ''), 'ריק') || ' ← ' || coalesce(nullif(n ->> 'place', ''), 'ריק')); end if;
      if coalesce(o ->> 'kind', '') <> coalesce(n ->> 'kind', '') then perform or_hasharon_worship.log_add(who, 'meetings', 'change', d, 'סוג המפגש: ' || nm); end if;
    end if;
    select string_agg(x, ', ') into plus from (select unnest(or_hasharon_worship.duty_parts(n ->> 'duty')) x except select unnest(or_hasharon_worship.duty_parts(o ->> 'duty'))) q;
    select string_agg(x, ', ') into minus from (select unnest(or_hasharon_worship.duty_parts(o ->> 'duty')) x except select unnest(or_hasharon_worship.duty_parts(n ->> 'duty'))) q;
    if plus is not null then perform or_hasharon_worship.log_add(who, 'duty', 'add', d, 'תורנות: ' || plus); end if;
    if minus is not null then perform or_hasharon_worship.log_add(who, 'duty', 'remove', d, 'תורנות: ' || minus); end if;
  end if;
  return null;
exception when others then raise warning 'audit_log: %', sqlerrm; return null;
end $$;
revoke all on function or_hasharon_worship.log_duty() from public, anon, authenticated;
do $$ declare t text; begin
  foreach t in array array['duty_editors','site_phones','duty_teams','duty_swaps','duty_roster'] loop
    execute format('drop trigger if exists audit on or_hasharon_worship.%I', t);
    execute format('create trigger audit after insert or update or delete on or_hasharon_worship.%I for each row execute function or_hasharon_worship.log_duty()', t);
  end loop;
end $$;

-- "דרשות (עריכה)" = sermons_edit, "דרשות (צפיה)" = sermons, view only (duty_editors.roles; Uriya, 2026-12-27). sermons_edit: the speaker's link, uploading and taking off a sermon. The team keeps what it had.
create or replace function or_hasharon_worship.is_sermon_editor() returns boolean
language sql stable security definer set search_path = '' as $$
  select or_hasharon_worship.is_allowed() or exists (select 1 from or_hasharon_worship.duty_editors
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')) and 'sermons_edit' = any(roles));
$$;
revoke all on function or_hasharon_worship.is_sermon_editor() from public, anon;
grant execute on function or_hasharon_worship.is_sermon_editor() to authenticated;
drop policy if exists sermon_links_read on or_hasharon_worship.sermon_links;
create policy sermon_links_read on or_hasharon_worship.sermon_links for select to authenticated using (or_hasharon_worship.is_sermon_editor());
create or replace function or_hasharon_worship.sermon_link(d date)
returns uuid language plpgsql security definer set search_path = '' as $$
declare t uuid;
begin
  if not (or_hasharon_worship.is_sermon_editor() or or_hasharon_worship.has_role('next')) then raise exception 'not allowed' using errcode = '42501'; end if;
  insert into or_hasharon_worship.sermon_links (meeting_date) values (d) on conflict (meeting_date) do nothing;
  select token into t from or_hasharon_worship.sermon_links where meeting_date = d;
  return t;
end $$;
create or replace function or_hasharon_worship.sermon_clear(d date)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if not or_hasharon_worship.is_sermon_editor() then raise exception 'not allowed' using errcode = '42501'; end if;
  update or_hasharon_worship.sermon_links set file_path = null, file_name = null, uploaded_at = null where meeting_date = d;
end $$;

-- ---------- every tab of the management site has its permission (2026-12-26) ----------
-- allowed_users = "צוות הלל וסאונד" (שיבוץ, הצוות, שירים); duty_editors.roles = next ("גישה לניהול") / duty, duty_view / meetings, meetings_view / sermons_edit, sermons (= view) / logs (a view role writes nothing in its tab); an admin has everything.
-- "האסיפה הקרובה" and "ארכיון מצגות" are open to whoever has any of them, so those people read (never write) what the two tabs show.
create or replace function or_hasharon_worship.has_role(r text) returns boolean
language sql stable security definer set search_path = '' as $$
  select or_hasharon_worship.is_admin() or exists (select 1 from or_hasharon_worship.duty_editors
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')) and (r = any(roles) or (r = 'next' and cardinality(roles) > 0))); -- any role includes "גישה לניהול"
$$;
create or replace function or_hasharon_worship.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select or_hasharon_worship.is_allowed() or exists (select 1 from or_hasharon_worship.duty_editors
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')) and cardinality(roles) > 0);
$$;
revoke all on function or_hasharon_worship.has_role(text) from public, anon;
revoke all on function or_hasharon_worship.is_staff() from public, anon;
grant execute on function or_hasharon_worship.has_role(text) to authenticated;
grant execute on function or_hasharon_worship.is_staff() to authenticated;
do $do$ declare t text; begin
  foreach t in array array['members','signups','setlist_items','songs','prayer_requests','sermon_links'] loop
    execute format('drop policy if exists "staff read" on or_hasharon_worship.%I', t);
    execute format('create policy "staff read" on or_hasharon_worship.%I for select to authenticated using (or_hasharon_worship.is_staff())', t);
  end loop;
end $do$;
drop policy if exists "allowed read log" on or_hasharon_worship.audit_log;
drop policy if exists "log readers" on or_hasharon_worship.audit_log;
create policy "log readers" on or_hasharon_worship.audit_log for select to authenticated using (or_hasharon_worship.has_role('logs'));

-- who preaches at each meeting and in which series: set in the "דרשות" tab, shown in "האסיפה הקרובה". Management site only: the
-- community site never shows the speaker, and neither a visitor nor a community member without a role can read this table.
create table if not exists or_hasharon_worship.meeting_sermons (
  meeting_date date primary key,
  speaker text check (length(speaker) between 1 and 120),
  series text check (length(series) between 1 and 160),
  topic text check (length(topic) between 1 and 200),  -- free text: the passage, or the subject of the sermon
  status text check (status in ('pending', 'confirmed')),  -- the speaker's answer, as in signups
  invite_token uuid unique,
  invited_by text,
  updated_at timestamptz not null default now()
);
alter table or_hasharon_worship.meeting_sermons add column if not exists topic text check (length(topic) between 1 and 200);
alter table or_hasharon_worship.meeting_sermons enable row level security;
revoke all on or_hasharon_worship.meeting_sermons from anon, authenticated;
grant select, insert, update on or_hasharon_worship.meeting_sermons to authenticated;
drop policy if exists "staff read" on or_hasharon_worship.meeting_sermons;
create policy "staff read" on or_hasharon_worship.meeting_sermons for select to authenticated using (or_hasharon_worship.is_staff());
drop policy if exists "sermons role adds" on or_hasharon_worship.meeting_sermons;
create policy "sermons role adds" on or_hasharon_worship.meeting_sermons for insert to authenticated with check (or_hasharon_worship.has_role('sermons_edit'));
drop policy if exists "sermons role edits" on or_hasharon_worship.meeting_sermons;
create policy "sermons role edits" on or_hasharon_worship.meeting_sermons for update to authenticated
  using (or_hasharon_worship.has_role('sermons_edit')) with check (or_hasharon_worship.has_role('sermons_edit'));
create or replace function or_hasharon_worship.log_sermon_plan() returns trigger
language plpgsql security definer set search_path = '' as $$
declare o jsonb := case when tg_op = 'INSERT' then '{}'::jsonb else to_jsonb(old) end; n jsonb := to_jsonb(new); k text; lbl text;
begin
  if current_setting('ohs.sermon_answer', true) = '1' then return null; end if; -- the speaker's own answer is written by sermon_respond
  if n ->> 'speaker' is not null and o ->> 'speaker' = n ->> 'speaker' and o ->> 'status' = 'pending' and n ->> 'status' = 'confirmed' then
    perform or_hasharon_worship.log_add(null, 'sermon', 'confirm', new.meeting_date, 'דובר/ת: ' || (n ->> 'speaker'), 'סומן כמאושר בלי לחכות לתשובה');
  end if;
  for k, lbl in select * from (values ('speaker', 'דובר/ת'), ('series', 'סדרה'), ('topic', 'קטע / נושא')) v(a, b) loop
    if o ->> k is distinct from n ->> k then
      if n ->> k is null then perform or_hasharon_worship.log_add(null, 'sermon', 'clear', new.meeting_date, lbl || ': ' || (o ->> k));
      else perform or_hasharon_worship.log_add(null, 'sermon', 'plan', new.meeting_date, lbl || ': ' || coalesce((o ->> k) || ' ← ', '') || (n ->> k)); end if;
    end if;
  end loop;
  return null;
exception when others then raise warning 'audit_log: %', sqlerrm; return null;
end $$;
revoke all on function or_hasharon_worship.log_sermon_plan() from public, anon, authenticated;
drop trigger if exists audit on or_hasharon_worship.meeting_sermons;
create trigger audit after insert or update on or_hasharon_worship.meeting_sermons for each row execute function or_hasharon_worship.log_sermon_plan();

-- the series to choose from: only the open ones are offered. A series that ended is closed in the "דרשות" tab; adding it again opens it.
create table if not exists or_hasharon_worship.sermon_series (
  name text primary key check (length(name) between 1 and 160),
  open boolean not null default true,
  added_at timestamptz not null default now()
);
insert into or_hasharon_worship.sermon_series (name, open) values ('אגרת אל הקולוסים', true), ('ארבע אימהות', true), ('אחרית הימים', false), ('בשורת לוקס', false),
  ('איוב', false), ('אגרת אל העברים', false), ('אגרת הראשונה אל הקורינתים', false), ('זכריה', false) on conflict (name) do nothing;
alter table or_hasharon_worship.sermon_series enable row level security;
revoke all on or_hasharon_worship.sermon_series from anon, authenticated;
grant select, insert, update on or_hasharon_worship.sermon_series to authenticated;
drop policy if exists "staff read" on or_hasharon_worship.sermon_series;
create policy "staff read" on or_hasharon_worship.sermon_series for select to authenticated using (or_hasharon_worship.is_staff());
drop policy if exists "sermons role adds" on or_hasharon_worship.sermon_series;
create policy "sermons role adds" on or_hasharon_worship.sermon_series for insert to authenticated with check (or_hasharon_worship.has_role('sermons_edit'));
drop policy if exists "sermons role edits" on or_hasharon_worship.sermon_series;
create policy "sermons role edits" on or_hasharon_worship.sermon_series for update to authenticated
  using (or_hasharon_worship.has_role('sermons_edit')) with check (or_hasharon_worship.has_role('sermons_edit'));
create or replace function or_hasharon_worship.log_series() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then perform or_hasharon_worship.log_add(null, 'sermon', 'add', null, 'סדרה חדשה: ' || new.name);
  elsif new.open is distinct from old.open then perform or_hasharon_worship.log_add(null, 'sermon', 'change', null, 'סדרה: ' || new.name || case when new.open then ' (נפתחה שוב)' else ' (הסתיימה)' end); end if;
  return null;
exception when others then raise warning 'audit_log: %', sqlerrm; return null;
end $$;
revoke all on function or_hasharon_worship.log_series() from public, anon, authenticated;
drop trigger if exists audit on or_hasharon_worship.sermon_series;
create trigger audit after insert or update on or_hasharon_worship.sermon_series for each row execute function or_hasharon_worship.log_series();

-- choosing a speaker: only whoever has one of the two "דרשות" roles, not the whole community (Uriya, 26.12); a guest's name is typed in.
-- And one person's phone / e-mail for the WhatsApp message
create or replace function or_hasharon_worship.sermon_people() returns text[]
language sql stable security definer set search_path = '' as $$
  select case when or_hasharon_worship.has_role('sermons_edit') then coalesce((select array_agg(distinct n) from (
    select trim(coalesce(m.name, s.name, u.display_name, d.display_name)) n
    from (select lower(email) mail from or_hasharon_worship.duty_editors where roles && array['sermons', 'sermons_edit']) r
    left join or_hasharon_worship.allowed_users u on lower(u.email) = r.mail
    left join or_hasharon_worship.members m on m.id = u.member_id
    left join or_hasharon_worship.site_members s on lower(s.email) = r.mail
    left join or_hasharon_worship.duty_editors d on lower(d.email) = r.mail) x where n <> ''), '{}') end;
$$;
create or replace function or_hasharon_worship.sermon_contact(p_name text) returns json
language sql stable security definer set search_path = '' as $$
  select json_build_object('phone', c.phone, 'email', c.email) from (
    select u.phone, u.email, 1 o from or_hasharon_worship.allowed_users u join or_hasharon_worship.members m on m.id = u.member_id where trim(m.name) = trim(p_name)
    union all select phone, email, 2 from or_hasharon_worship.site_members where trim(name) = trim(p_name) and status = 'approved'
    union all select phone, null, 3 from or_hasharon_worship.site_phones where trim(name) = trim(p_name)) c
  where or_hasharon_worship.has_role('sermons_edit') order by (coalesce(c.phone, '') = ''), c.o limit 1;
$$;
revoke all on function or_hasharon_worship.sermon_people() from public, anon;
revoke all on function or_hasharon_worship.sermon_contact(text) from public, anon;
grant execute on function or_hasharon_worship.sermon_people() to authenticated;
grant execute on function or_hasharon_worship.sermon_contact(text) to authenticated;

-- the speaker's answer, from the link in the message (respond.html?k=sermon): works like invite_details / respond_invite of the worship team
create table if not exists or_hasharon_worship.sermon_answers (
  token uuid primary key, speaker text, series text, meeting_date date, invited_by text, response text, reason text, answered_at timestamptz not null default now()
);
alter table or_hasharon_worship.sermon_answers enable row level security;
revoke all on or_hasharon_worship.sermon_answers from anon, authenticated; -- only through the two functions below
create or replace function or_hasharon_worship.sermon_invite(t uuid)
returns table (member_name text, role text, instrument text, meeting_date date, inviter_name text, inviter_phone text, response text)
language sql stable security definer set search_path = '' as $$
  with inv as (
    select a.speaker, a.series, a.meeting_date, a.invited_by, a.response from or_hasharon_worship.sermon_answers a where a.token = t
    union all
    select p.speaker, p.series, p.meeting_date, p.invited_by, null from or_hasharon_worship.meeting_sermons p
     where p.invite_token = t and p.speaker is not null and not exists (select 1 from or_hasharon_worship.sermon_answers a where a.token = t))
  select inv.speaker, 'sermon', inv.series, inv.meeting_date, or_hasharon_worship.log_name(inv.invited_by),
    coalesce((select u.phone from or_hasharon_worship.allowed_users u where lower(u.email) = lower(inv.invited_by)),
             (select m.phone from or_hasharon_worship.site_members m where m.email = lower(inv.invited_by))), inv.response from inv;
$$;
create or replace function or_hasharon_worship.sermon_respond(t uuid, accept boolean, why text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare p or_hasharon_worship.meeting_sermons; prev text; res text := case when accept then 'accepted' else 'declined' end;
begin
  select response into prev from or_hasharon_worship.sermon_answers where token = t;
  if prev = 'declined' or (prev = 'accepted' and accept) then return 'answered'; end if;
  select * into p from or_hasharon_worship.meeting_sermons where invite_token = t and speaker is not null for update;
  if not found then return 'not_found'; end if;
  insert into or_hasharon_worship.sermon_answers (token, speaker, series, meeting_date, invited_by, response, reason)
    values (t, p.speaker, p.series, p.meeting_date, p.invited_by, res, left(why, 500))
    on conflict (token) do update set response = excluded.response, reason = excluded.reason, answered_at = now();
  perform set_config('ohs.sermon_answer', '1', true);
  if accept then update or_hasharon_worship.meeting_sermons set status = 'confirmed', updated_at = now() where meeting_date = p.meeting_date;
  else update or_hasharon_worship.meeting_sermons set speaker = null, status = null, invite_token = null, invited_by = null, updated_at = now() where meeting_date = p.meeting_date; end if;
  perform set_config('ohs.sermon_answer', '', true);
  perform or_hasharon_worship.log_add(p.speaker, 'sermon', case when accept then 'confirm' else 'decline' end, p.meeting_date, 'דובר/ת: ' || p.speaker,
    case when coalesce(why, '') <> '' then 'סיבה: ' || left(why, 500) end);
  return res;
end $$;
revoke all on function or_hasharon_worship.sermon_invite(uuid) from public;
revoke all on function or_hasharon_worship.sermon_respond(uuid, boolean, text) from public;
grant execute on function or_hasharon_worship.sermon_invite(uuid) to anon, authenticated;
grant execute on function or_hasharon_worship.sermon_respond(uuid, boolean, text) to anon, authenticated;

-- ---------- the check box "גישה לניהול" ("next", 2026-12-26): writes the parasha, the Lord's Supper and the prayer requests ----------
-- The worship team keeps writing them too (its own policies stay as they are). No other table opens for writing.
do $do$ declare t text; begin
  foreach t in array array['meeting_texts','prayer_requests'] loop
    execute format('drop policy if exists "next role adds" on or_hasharon_worship.%I', t);
    execute format('create policy "next role adds" on or_hasharon_worship.%I for insert to authenticated with check (or_hasharon_worship.has_role(''next''))', t);
    execute format('drop policy if exists "next role edits" on or_hasharon_worship.%I', t);
    execute format('create policy "next role edits" on or_hasharon_worship.%I for update to authenticated using (or_hasharon_worship.has_role(''next'')) with check (or_hasharon_worship.has_role(''next''))', t);
  end loop;
end $do$;


notify pgrst, 'reload schema';
select status, count(*) from or_hasharon_worship.site_members group by 1;
