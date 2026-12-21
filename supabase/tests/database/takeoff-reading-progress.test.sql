begin;
select plan(6);

-- Exercise the guard on a disposable row. No analysis, admission, payment or plan data is needed.
create temporary table progress_attempt (
  status text, processing_lease_token uuid, processing_lease_expires_at timestamptz, reading_progress jsonb
);
create trigger progress_guard before insert or update on progress_attempt
for each row execute function private.guard_takeoff_reading_progress();
grant select, update on progress_attempt to service_role;
insert into progress_attempt values ('processing', gen_random_uuid(), now() + interval '1 minute', '{"stage":"checking"}');
select is((select reading_progress from progress_attempt), null::jsonb, 'No inherited signal');
select throws_ok($$update progress_attempt set reading_progress = '{"stage":"checking"}'$$,
  '42501', 'Live takeoff lease required', 'Only a worker can publish');
set local role service_role;
select lives_ok($$update progress_attempt set reading_progress = '{"stage":"measuring","part":1,"total":2}'$$,
  'The worker can report the current PDF part');
select throws_ok($$update progress_attempt set reading_progress = '{"stage":"checking","raw":"text"}'$$,
  '23514', 'Invalid takeoff progress', 'No raw text may be attached');
update progress_attempt set processing_lease_token = gen_random_uuid();
select is((select reading_progress from progress_attempt), null::jsonb, 'Replacement worker starts with a clean slate');
update progress_attempt set processing_lease_expires_at = now() - interval '1 minute';
select throws_ok($$update progress_attempt set reading_progress = '{"stage":"checking"}'$$,
  '42501', 'Live takeoff lease required', 'An expired lease cannot publish');
reset role;
select * from finish();
rollback;
