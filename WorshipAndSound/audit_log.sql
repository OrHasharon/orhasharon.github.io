-- The management tab's log: every change in the site is written down by the database itself (triggers), so nothing is
-- missed: also a confirmation from the WhatsApp link and a sermon uploaded without signing in.
-- Changes no existing data. Safe to re-run (the history from before is filled in once). A failure here never blocks a save.
create table if not exists or_hasharon_worship.audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  actor text,                -- the name at the time; null = unknown
  cat text not null,         -- signup | setlist | songs | team | users | sermon | parasha | supper | prayers
  action text not null,      -- add | remove | change | confirm | decline | order | upload
  meeting_date date,
  body text not null,
  detail text
);
create index if not exists audit_log_at on or_hasharon_worship.audit_log (at desc, id desc);
create index if not exists audit_log_cat on or_hasharon_worship.audit_log (cat, at desc, id desc);
alter table or_hasharon_worship.audit_log enable row level security;
drop policy if exists "allowed read log" on or_hasharon_worship.audit_log;
-- (who may read it: admins and the "לוגים" role, site_members.sql)
revoke all on or_hasharon_worship.audit_log from anon, authenticated;
grant select on or_hasharon_worship.audit_log to authenticated; -- read only: nobody can edit or erase the log from the site

create or replace function or_hasharon_worship.log_name(mail text) returns text
language sql stable security definer set search_path = '' as $$
  select case when coalesce(mail, '') = '' then null else coalesce(
    (select coalesce(nullif(trim(m.name), ''), nullif(trim(u.display_name), ''))
       from or_hasharon_worship.allowed_users u left join or_hasharon_worship.members m on m.id = u.member_id
      where lower(u.email) = lower(mail) limit 1),
    (select nullif(trim(d.display_name), '') from or_hasharon_worship.duty_editors d where lower(d.email) = lower(mail) limit 1), mail) end;
$$;
create or replace function or_hasharon_worship.log_role(r text, inst text) returns text
language sql immutable set search_path = '' as $$
  select case r when 'leader' then 'הובלת הלל' when 'musician' then 'הלל' when 'sound' then 'סאונד' when 'setup' then 'הקמת סאונד' else r end
         || case when coalesce(inst, '') <> '' then ' (' || inst || ')' else '' end;
$$;
create or replace function or_hasharon_worship.log_add(who text, c text, a text, d date, b text, det text default null) returns void
language sql security definer set search_path = '' as $$
  insert into or_hasharon_worship.audit_log (actor, cat, action, meeting_date, body, detail)
  values (coalesce(nullif(who, ''), or_hasharon_worship.log_name(auth.jwt() ->> 'email')), c, a, d, b, left(nullif(det, ''), 2000));
$$;
revoke all on function or_hasharon_worship.log_name(text) from public, anon, authenticated;
revoke all on function or_hasharon_worship.log_add(text, text, text, date, text, text) from public, anon, authenticated;

create or replace function or_hasharon_worship.log_row() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  o jsonb := case when tg_op = 'INSERT' then '{}'::jsonb else to_jsonb(old) end;
  n jsonb := case when tg_op = 'DELETE' then '{}'::jsonb else to_jsonb(new) end;
  r jsonb := case when tg_op = 'DELETE' then to_jsonb(old) else to_jsonb(new) end;
  d date; nm text; what text; ctx text; k text; lbl text; plus text; minus text;
begin
  if tg_table_name in ('signups', 'setlist_items', 'invite_log', 'sermon_links', 'meeting_texts', 'prayer_requests') then d := (r ->> 'meeting_date')::date; end if;

  if tg_table_name = 'signups' then
    get diagnostics ctx = pg_context;
    if ctx like '%respond_invite%' then return null; end if; -- the person's own answer is written from invite_log
    select name into nm from or_hasharon_worship.members where id = (r ->> 'member_id')::bigint;
    what := coalesce(nm, '?') || ': ' || or_hasharon_worship.log_role(r ->> 'role', r ->> 'instrument');
    if tg_op = 'INSERT' then perform or_hasharon_worship.log_add(null, 'signup', 'add', d, what);
    elsif tg_op = 'DELETE' then perform or_hasharon_worship.log_add(null, 'signup', 'remove', d, what);
    elsif o ->> 'status' is distinct from n ->> 'status' and n ->> 'status' = 'confirmed' then
      perform or_hasharon_worship.log_add(null, 'signup', 'confirm', d, what, 'סומן כמאושר בלי לחכות לתשובה');
    end if;

  elsif tg_table_name = 'invite_log' then
    if tg_op = 'DELETE' or (o ->> 'response' is not distinct from n ->> 'response') then return null; end if;
    perform or_hasharon_worship.log_add(n ->> 'member_name', 'signup', case when n ->> 'response' = 'accepted' then 'confirm' else 'decline' end, d,
      (n ->> 'member_name') || ': ' || or_hasharon_worship.log_role(n ->> 'role', n ->> 'instrument'),
      case when coalesce(n ->> 'reason', '') <> '' then 'סיבה: ' || (n ->> 'reason') end);

  elsif tg_table_name = 'setlist_items' then
    select title into nm from or_hasharon_worship.songs where id = (r ->> 'song_id')::bigint;
    nm := coalesce(nm, 'שיר שנמחק מהמאגר');
    if tg_op = 'INSERT' then perform or_hasharon_worship.log_add(null, 'setlist', 'add', d, nm, n ->> 'notes');
    elsif tg_op = 'DELETE' then perform or_hasharon_worship.log_add(null, 'setlist', 'remove', d, nm);
    else
      if o ->> 'notes' is distinct from n ->> 'notes' then
        perform or_hasharon_worship.log_add(null, 'setlist', 'change', d, 'הערה לשיר ' || nm, coalesce(n ->> 'notes', 'ההערה נמחקה'));
      end if;
      if o ->> 'position' is distinct from n ->> 'position' then
        -- a reorder saves every song on its own: one line for all of them
        perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtext('ws-order-' || d));
        if not exists (select 1 from or_hasharon_worship.audit_log a where a.cat = 'setlist' and a.action = 'order' and a.meeting_date = d
                         and a.at > pg_catalog.clock_timestamp() - interval '20 seconds') then
          perform or_hasharon_worship.log_add(null, 'setlist', 'order', d, 'סדר השירים');
        end if;
      end if;
    end if;

  elsif tg_table_name = 'members' then
    nm := r ->> 'name';
    if tg_op = 'INSERT' then perform or_hasharon_worship.log_add(null, 'team', 'add', null, nm, n ->> 'instruments'); return null; end if;
    if tg_op = 'DELETE' then perform or_hasharon_worship.log_add(null, 'team', 'remove', null, nm); return null; end if;
    if o ->> 'active' is distinct from n ->> 'active' then
      perform or_hasharon_worship.log_add(null, 'team', case when (n ->> 'active')::boolean then 'add' else 'remove' end, null, nm);
    end if;
    if o ->> 'name' is distinct from n ->> 'name' then perform or_hasharon_worship.log_add(null, 'team', 'change', null, 'שם: ' || (o ->> 'name') || ' ← ' || nm); end if;
    if o ->> 'instruments' is distinct from n ->> 'instruments' then
      select string_agg(x, ', ') into plus from (select trim(x) x from regexp_split_to_table(coalesce(n ->> 'instruments', ''), '[,/]') x except select trim(x) from regexp_split_to_table(coalesce(o ->> 'instruments', ''), '[,/]') x) q where x <> '';
      select string_agg(x, ', ') into minus from (select trim(x) x from regexp_split_to_table(coalesce(o ->> 'instruments', ''), '[,/]') x except select trim(x) from regexp_split_to_table(coalesce(n ->> 'instruments', ''), '[,/]') x) q where x <> '';
      if plus is not null then perform or_hasharon_worship.log_add(null, 'team', 'add', null, nm || ': כלי נגינה ' || plus); end if;
      if minus is not null then perform or_hasharon_worship.log_add(null, 'team', 'remove', null, nm || ': כלי נגינה ' || minus); end if;
    end if;
    for k, lbl in select * from (values ('can_lead', 'מוביל/ת הלל'), ('sound', 'סאונד'), ('setup', 'הקמת סאונד')) v(a, b) loop
      if coalesce(o ->> k, 'false') is distinct from coalesce(n ->> k, 'false') then
        perform or_hasharon_worship.log_add(null, 'team', case when n ->> k = 'true' then 'add' else 'remove' end, null, nm || ': ' || lbl);
      end if;
    end loop;
    for k, lbl in select * from (values ('lead_frequency', 'תדירות הובלה'), ('participation_frequency', 'תדירות השתתפות'), ('notes', 'הערה')) v(a, b) loop
      if coalesce(o ->> k, '') is distinct from coalesce(n ->> k, '') then
        perform or_hasharon_worship.log_add(null, 'team', 'change', null, nm || ': ' || lbl || ' ← ' || coalesce(nullif(n ->> k, ''), 'ריק'));
      end if;
    end loop;

  elsif tg_table_name = 'allowed_users' then
    nm := or_hasharon_worship.log_name(r ->> 'email');
    if tg_op = 'INSERT' then perform or_hasharon_worship.log_add(null, 'users', 'add', null, nm || case when (n ->> 'is_admin')::boolean then ': הרשאת ניהול' else ': צוות הלל וסאונד' end); return null; end if;
    if tg_op = 'DELETE' then
      select coalesce((select m.name from or_hasharon_worship.members m where m.id = (o ->> 'member_id')::bigint), nullif(o ->> 'display_name', ''), o ->> 'email') into nm;
      perform or_hasharon_worship.log_add(null, 'users', 'remove', null, nm || case when (o ->> 'is_admin')::boolean then ': הרשאת ניהול' else ': צוות הלל וסאונד' end); return null;
    end if;
    if o ->> 'is_admin' is distinct from n ->> 'is_admin' then
      perform or_hasharon_worship.log_add(null, 'users', case when (n ->> 'is_admin')::boolean then 'add' else 'remove' end, null, nm || ': הרשאת ניהול');
    end if;
    if o ->> 'member_id' is distinct from n ->> 'member_id' then
      perform or_hasharon_worship.log_add(null, 'users', 'change', null, (n ->> 'email') || ': שיוך לאיש צוות ← '
        || coalesce((select m.name from or_hasharon_worship.members m where m.id = (n ->> 'member_id')::bigint), 'ללא'));
    end if;
    if o ->> 'phone' is distinct from n ->> 'phone' then perform or_hasharon_worship.log_add(null, 'users', 'change', null, nm || ': מספר הטלפון'); end if; -- (never the number itself)
    if o ->> 'display_name' is distinct from n ->> 'display_name' then perform or_hasharon_worship.log_add(null, 'users', 'change', null, nm || ': שם תצוגה'); end if;

  elsif tg_table_name = 'sermon_links' then
    if tg_op = 'DELETE' or o ->> 'file_path' is not distinct from n ->> 'file_path' then return null; end if;
    if n ->> 'file_path' is null then perform or_hasharon_worship.log_add(null, 'sermon', 'remove', d, 'קובץ הדרשה', o ->> 'file_name');
    else perform or_hasharon_worship.log_add(n ->> 'uploaded_by', 'sermon', 'upload', d, coalesce(n ->> 'file_name', 'דרשה')); end if;

  elsif tg_table_name = 'meeting_texts' then
    if tg_op = 'DELETE' then return null; end if;
    if row(o ->> 'parasha', o ->> 'parasha_refs') is distinct from row(n ->> 'parasha', n ->> 'parasha_refs') and coalesce(o ->> 'parasha', '') || coalesce(o ->> 'parasha_refs', '') <> coalesce(n ->> 'parasha', '') || coalesce(n ->> 'parasha_refs', '') then
      perform or_hasharon_worship.log_add(null, 'parasha', 'change', d, 'פרשה: ' || coalesce(nullif(n ->> 'parasha', ''), 'ריק'), n ->> 'parasha_refs');
    end if;
    if coalesce(o ->> 'reading_ref', '') || coalesce(o ->> 'reading', '') <> coalesce(n ->> 'reading_ref', '') || coalesce(n ->> 'reading', '') then
      perform or_hasharon_worship.log_add(null, 'parasha', 'change', d, 'קריאה: ' || coalesce(nullif(n ->> 'reading_ref', ''), 'ללא מקור'), n ->> 'reading');
    end if;
    if o ->> 'parasha_file_path' is distinct from n ->> 'parasha_file_path' then
      if n ->> 'parasha_file_path' is null then perform or_hasharon_worship.log_add(null, 'parasha', 'remove', d, 'מצגת הפרשה', o ->> 'parasha_file_name');
      else perform or_hasharon_worship.log_add(null, 'parasha', 'upload', d, coalesce(n ->> 'parasha_file_name', 'מצגת הפרשה')); end if;
    end if;
    if coalesce(o ->> 'communion_verse', '') || coalesce(o ->> 'communion_ref', '') <> coalesce(n ->> 'communion_verse', '') || coalesce(n ->> 'communion_ref', '') then
      perform or_hasharon_worship.log_add(null, 'supper', case when coalesce(n ->> 'communion_verse', '') = '' then 'remove' else 'change' end, d,
        'פסוק: ' || coalesce(nullif(n ->> 'communion_ref', ''), 'ללא מקור'), n ->> 'communion_verse');
    end if;

  elsif tg_table_name = 'prayer_requests' then
    if tg_op <> 'DELETE' and coalesce(o ->> 'body', '') <> coalesce(n ->> 'body', '') then
      perform or_hasharon_worship.log_add(null, 'prayers', 'change', d, 'בקשות התפילה'); -- (the requests themselves stay out of the log)
    end if;
  end if;
  return null;
exception when others then
  raise warning 'audit_log: %', sqlerrm;
  return null;
end $$;
revoke all on function or_hasharon_worship.log_row() from public, anon, authenticated;

-- songs: an import saves hundreds at once, so one line per save and not per song
create or replace function or_hasharon_worship.log_songs() returns trigger
language plpgsql security definer set search_path = '' as $$
declare cnt int; names text; src text;
begin
  if tg_op = 'UPDATE' then
    select count(*), string_agg(x.title, ', ') into cnt, names from (select n.title from new_rows n join old_rows o on o.id = n.id
      where o.title is distinct from n.title or o.content is distinct from n.content or o.song_key is distinct from n.song_key order by n.title limit 1000) x;
  elsif tg_op = 'INSERT' then
    select count(*), string_agg(title, ', ' order by title), min(split_part(source, '#', 1)) into cnt, names, src from new_rows;
  else
    select count(*), string_agg(title, ', ' order by title), min(split_part(source, '#', 1)) into cnt, names, src from old_rows where coalesce(source, '') not like 'session-copy:%';
  end if;
  if coalesce(cnt, 0) = 0 then return null; end if;
  perform or_hasharon_worship.log_add(null, 'songs', case tg_op when 'INSERT' then 'add' when 'DELETE' then 'remove' else 'change' end, null,
    case when cnt = 1 then names else cnt || ' שירים' || case when coalesce(src, '') <> '' then ' · ' || src else '' end end, case when cnt > 1 then names end);
  return null;
exception when others then
  raise warning 'audit_log: %', sqlerrm;
  return null;
end $$;
revoke all on function or_hasharon_worship.log_songs() from public, anon, authenticated;

do $$ declare t text; begin
  foreach t in array array['signups','invite_log','setlist_items','members','allowed_users','sermon_links','meeting_texts','prayer_requests'] loop
    execute format('drop trigger if exists audit on or_hasharon_worship.%I', t);
    execute format('create trigger audit after insert or update or delete on or_hasharon_worship.%I for each row execute function or_hasharon_worship.log_row()', t);
  end loop;
end $$;
drop trigger if exists audit_ins on or_hasharon_worship.songs;
drop trigger if exists audit_upd on or_hasharon_worship.songs;
drop trigger if exists audit_del on or_hasharon_worship.songs;
create trigger audit_ins after insert on or_hasharon_worship.songs referencing new table as new_rows for each statement execute function or_hasharon_worship.log_songs();
create trigger audit_upd after update on or_hasharon_worship.songs referencing old table as old_rows new table as new_rows for each statement execute function or_hasharon_worship.log_songs();
create trigger audit_del after delete on or_hasharon_worship.songs referencing old table as old_rows for each statement execute function or_hasharon_worship.log_songs();

-- the history that can still be told from what is saved today (removals and overwritten changes from before are not kept anywhere)
do $$ begin
  if exists (select 1 from or_hasharon_worship.audit_log where at < now() - interval '1 hour') then return; end if;
  insert into or_hasharon_worship.audit_log (at, actor, cat, action, meeting_date, body, detail)
  select * from (
    select s.created_at, or_hasharon_worship.log_name(coalesce(s.added_by, s.invited_by)), 'signup', 'add', s.meeting_date, coalesce(m.name, '?') || ': ' || or_hasharon_worship.log_role(s.role, s.instrument), null::text
      from or_hasharon_worship.signups s left join or_hasharon_worship.members m on m.id = s.member_id
    union all select l.answered_at, l.member_name, 'signup', case when l.response = 'accepted' then 'confirm' else 'decline' end, l.meeting_date,
      l.member_name || ': ' || or_hasharon_worship.log_role(l.role, l.instrument), case when coalesce(l.reason, '') <> '' then 'סיבה: ' || l.reason end from or_hasharon_worship.invite_log l
    union all select i.created_at, or_hasharon_worship.log_name(i.added_by), 'setlist', 'add', i.meeting_date, coalesce(s.title, '?'), i.notes
      from or_hasharon_worship.setlist_items i left join or_hasharon_worship.songs s on s.id = i.song_id
    union all select min(created_at), or_hasharon_worship.log_name(added_by), 'songs', 'add', null,
      case when count(*) = 1 then min(title) else count(*) || ' שירים' || coalesce(' · ' || min(split_part(source, '#', 1)), '') end,
      case when count(*) > 1 then left(string_agg(title, ', ' order by title), 2000) end
      from or_hasharon_worship.songs where coalesce(source, '') not like 'session-copy:%' group by added_by, split_part(coalesce(source, ''), '#', 1), date_trunc('minute', created_at)
    union all select added_at, or_hasharon_worship.log_name(added_by), 'users', 'add', null, or_hasharon_worship.log_name(email), case when is_admin then 'מנהל/ת' end from or_hasharon_worship.allowed_users
    union all select uploaded_at, uploaded_by, 'sermon', 'upload', meeting_date, coalesce(file_name, 'דרשה'), null from or_hasharon_worship.sermon_links where file_path is not null
    union all select updated_at, or_hasharon_worship.log_name(updated_by), 'parasha', 'change', meeting_date, 'פרשה: ' || parasha, parasha_refs from or_hasharon_worship.meeting_texts where coalesce(parasha, '') <> ''
    union all select parasha_file_at, or_hasharon_worship.log_name(coalesce(parasha_file_by, updated_by)), 'parasha', 'upload', meeting_date, coalesce(parasha_file_name, 'מצגת הפרשה'), null from or_hasharon_worship.meeting_texts where parasha_file_path is not null
    union all select coalesce(communion_at, updated_at), or_hasharon_worship.log_name(coalesce(communion_by, updated_by)), 'supper', 'change', meeting_date, 'פסוק: ' || coalesce(nullif(communion_ref, ''), 'ללא מקור'), communion_verse from or_hasharon_worship.meeting_texts where coalesce(communion_verse, '') <> ''
    union all select updated_at, or_hasharon_worship.log_name(updated_by), 'prayers', 'change', meeting_date, 'בקשות התפילה', null from or_hasharon_worship.prayer_requests where coalesce(body, '') <> ''
  ) h(at, actor, cat, action, meeting_date, body, detail) where h.at is not null order by h.at;
end $$;
notify pgrst, 'reload schema';
