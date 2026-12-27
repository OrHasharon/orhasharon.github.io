-- "שקופיות" (duty_editors.roles: slides): who may turn the projected slides from a phone, 27.12.2026.
-- The private realtime channel "ws-slides-<date code>": the projecting computer listens (also without signing in),
-- only a person with the permission, or an admin, may send. Safe to run again.
begin;
drop policy if exists "or_hasharon slides listen" on realtime.messages;
create policy "or_hasharon slides listen" on realtime.messages for select to anon, authenticated
  using (extension = 'broadcast' and (select realtime.topic()) like 'ws-slides-%');
drop policy if exists "or_hasharon slides turn" on realtime.messages;
create policy "or_hasharon slides turn" on realtime.messages for insert to authenticated
  with check (extension = 'broadcast' and (select realtime.topic()) like 'ws-slides-%' and (select or_hasharon_worship.has_role('slides')));
-- the log says "שקופיות" and not "slides"
do $do$
declare d text := pg_get_functiondef('or_hasharon_worship.log_duty()'::regprocedure);
begin
  if d not like '%''slides''%' then
    execute replace(d, 'when ''logs'' then ''לוגים''', 'when ''slides'' then ''שקופיות'' when ''logs'' then ''לוגים''');
  end if;
end $do$;
commit;
