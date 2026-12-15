-- Roles for non-admin editors (admin.html → "מנהלים"), more than one per person:
--   'duty'     = "תורניות"     → the "תורניות" + "שיבוצים" tabs (teams, phones, swaps, the duty roster)
--   'meetings' = "אסיפות שבת"  → the "אסיפות שבת" tab (meeting dates and places, in duty_roster)
-- Admins have everything. Safe to re-run; deletes nothing. Run after duty.sql and duty_editors.sql.
-- Everyone already in duty_editors keeps what they had ('duty').

alter table or_hasharon_worship.duty_editors add column if not exists roles text[] not null default '{duty}';

-- the signed-in user's editor roles ({admin} for an admin, {} for nobody)
create or replace function or_hasharon_worship.my_editor_roles() returns text[]
language sql stable security definer set search_path = '' as $$
  select case when or_hasharon_worship.is_admin() then array['admin']
    else coalesce((select roles from or_hasharon_worship.duty_editors
      where lower(email) = lower(coalesce(auth.jwt() ->> 'email', ''))), '{}') end;
$$;
revoke all on function or_hasharon_worship.my_editor_roles() from public;
grant execute on function or_hasharon_worship.my_editor_roles() to authenticated;

-- "תורניות": an admin, or an editor with the duty role
create or replace function or_hasharon_worship.is_duty_editor() returns boolean
language sql stable security definer set search_path = '' as $$
  select or_hasharon_worship.is_admin() or exists (select 1 from or_hasharon_worship.duty_editors
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')) and 'duty' = any(roles));
$$;

-- "אסיפות שבת": an admin, or an editor with the meetings role
create or replace function or_hasharon_worship.is_meetings_editor() returns boolean
language sql stable security definer set search_path = '' as $$
  select or_hasharon_worship.is_admin() or exists (select 1 from or_hasharon_worship.duty_editors
    where lower(email) = lower(coalesce(auth.jwt() ->> 'email', '')) and 'meetings' = any(roles));
$$;
revoke all on function or_hasharon_worship.is_meetings_editor() from public;
grant execute on function or_hasharon_worship.is_meetings_editor() to authenticated;

-- the roster table holds both the duty teams and the meeting dates/places: either role may write it
drop policy if exists "admins roster" on or_hasharon_worship.duty_roster;
create policy "admins roster" on or_hasharon_worship.duty_roster for all to authenticated
  using (or_hasharon_worship.is_duty_editor() or or_hasharon_worship.is_meetings_editor())
  with check (or_hasharon_worship.is_duty_editor() or or_hasharon_worship.is_meetings_editor());

-- check: every editor and their roles
select email, display_name, roles from or_hasharon_worship.duty_editors order by email;
