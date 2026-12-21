begin;
select plan(6);
select ok(not has_table_privilege('authenticated', 'private.takeoff_reading_checkpoints', 'SELECT'), 'No browser access to saved observations');
select ok(not has_table_privilege('service_role', 'private.takeoff_reading_checkpoints', 'UPDATE'), 'Worker cannot bypass the lease guard');
select ok(not has_function_privilege('authenticated',
  'public.takeoff_reading_checkpoint(uuid,uuid,uuid,int,int,text,jsonb)', 'execute'), 'No direct browser replay');
select ok(not has_function_privilege('anon',
  'public.takeoff_reading_recovery(uuid,uuid,uuid[])', 'execute'), 'History is server-only');
select throws_ok($$ select public.takeoff_reading_checkpoint(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),
  0,2,repeat('a',64),'{}'::jsonb) $$, 'P0001','TAKEOFF_READING_LEASE_REQUIRED','A made-up lease cannot save an answer');
select is_empty($$select * from public.takeoff_reading_recovery(gen_random_uuid(),gen_random_uuid(),'{}'::uuid[])$$,
  'Empty job scope discloses nothing');
select * from finish();
rollback;
