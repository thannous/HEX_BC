-- « Compter les objets » (20261223040000_takeoff_object_reading.sql): the switch, the book, and one sheet read zone by
-- zone, each paid at most twice. The server alone calls these functions, for a member it has identified. Two real
-- sessions at once: takeoff-object-reading-race.test.sql. All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('0b7ec000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

select ok(not has_function_privilege(member_role, p.oid, 'EXECUTE'), member_role || ' cannot call ' || p.proname)
from pg_proc p cross join unnest(array['anon', 'authenticated']) as member_role
where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace) and p.proname like '%takeoff_object%';
select ok(not has_table_privilege(member_role, 'private.takeoff_object_reading_activation', 'SELECT, INSERT, UPDATE, DELETE'),
  member_role || ' cannot see nor turn the switch') from unnest(array['anon', 'authenticated', 'service_role']) as member_role;

-- 1: the engineer whose affaire it is, 2: an administrator, 3: a director, 4: another engineer, 5: another company.
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select pg_temp.fx(n), 'objets-' || n || '@example.test', '{}'::jsonb, now() from generate_series(1, 5) as n;
update public.tenant_memberships set is_default = false where user_id in (select pg_temp.fx(n) from generate_series(1, 5) as n);
insert into public.tenants (id, name, slug) values (pg_temp.fx(10), 'Objets (fictif)', 'test-objets'), (pg_temp.fx(11), 'Voisine (fictive)', 'test-objets-voisine');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default)
select pg_temp.fx(tenant), pg_temp.fx(member), role::public.tenant_role, true
from (values (10, 1, 'engineer'), (10, 2, 'admin'), (10, 3, 'director'), (10, 4, 'engineer'), (11, 5, 'admin')) as m(tenant, member, role);
insert into public.feature_flags (tenant_id, flag_key, enabled)
select pg_temp.fx(n), 'TAKEOFF_MODULE_ENABLED', true from generate_series(10, 11) as n
on conflict (tenant_id, flag_key) do update set enabled = true;
insert into public.estimate_projects (id, tenant_id, user_id, name)
select pg_temp.fx(n), pg_temp.fx(10), pg_temp.fx(1), 'Fictive ' || n from generate_series(20, 21) as n;
insert into public.plan_sets (id, tenant_id, project_id, name) values (pg_temp.fx(40), pg_temp.fx(10), pg_temp.fx(20), 'Plans');
-- 100 was opened in the takeoff, 101 never was.
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
select pg_temp.fx(n), pg_temp.fx(10), pg_temp.fx(40), 'plan.pdf', concat_ws('/', pg_temp.fx(10), pg_temp.fx(40), pg_temp.fx(n), 'plan.pdf'),
  'application/pdf', 8, 20 from generate_series(100, 101) as n;
set local session_replication_role = replica;
insert into public.takeoff_item_answers (id, tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id,
  plan_logical_id, plan_generation, plan_content_sha256, outcome, searched_pages, unreadable_pages, reasons, reason_code,
  observation_count, contribution_count, reading_revision, content_sha256)
values (pg_temp.fx(1001), pg_temp.fx(10), pg_temp.fx(20), pg_temp.fx(1002), pg_temp.fx(1003), pg_temp.fx(1004), pg_temp.fx(100),
  pg_temp.fx(100), '1', repeat('a', 64), 'not_found', '{1}', '{}',
  '[{"code":"NOT_FOUND","by":"model","text":"Fictif","chunk_id":null}]', 'NOT_FOUND', 0, 0, 1, repeat('c', 64));
set local session_replication_role = origin;

-- The server's side: each run is one reading, of one page, under one mandate.
create temp table runs (n integer primary key, reading uuid, lease uuid);
create temp table sent (id bigint generated always as identity, n integer, tile integer, call uuid);
grant all on runs, sent to service_role;
create function pg_temp.mandate(n integer, ceiling bigint, payer integer default 1, model text default 'fictif', project integer default 20,
  effort text default 'medium') returns uuid language plpgsql as $$
begin
  perform public.seal_takeoff_api_mandate(pg_temp.fx(3000 + n), pg_temp.fx(10), pg_temp.fx(project), pg_temp.fx(payer), jsonb_build_object(
    'connectionId', pg_temp.fx(9), 'connectionVersion', 1, 'maxTokens', null, 'maxNanoUsd', ceiling, 'model', model,
    'reasoningEffort', effort, 'hostId', 'urn:uuid:' || pg_temp.fx(99)));
  return pg_temp.fx(3000 + n);
end $$;
create function pg_temp.start(intent integer, mandate uuid, page integer default 1, actor integer default 1, book integer default 2,
  plan integer default 100, sha text default repeat('a', 64), waiting integer default 3)
returns table (reading_id uuid, lease_token uuid, replayed boolean) language sql as $$
  select * from public.start_takeoff_object_reading(pg_temp.fx(10), pg_temp.fx(20), pg_temp.fx(actor), pg_temp.fx(intent), mandate,
    pg_temp.fx(plan), sha, page, 2384.5, 1684, book, '{"provider":"fictif","model":"fictif","effort":"medium","promptVersion":"fictif-1"}',
    (select jsonb_agg(jsonb_build_object('tile', t, 'frame', jsonb_build_array(t / 10.0, 0, (t + 1) / 10.0, 0.5), 'denominator', 50,
      'state', case when t < waiting then 'waiting' else 'blank' end)) from generate_series(0, waiting) as t),
    100, false)
$$;
-- One page per run: its number.
create function pg_temp.run(run integer, ceiling bigint, waiting integer default 3) returns void language sql as $$
  insert into runs select run, s.reading_id, s.lease_token
  from pg_temp.start(2000 + run, pg_temp.mandate(run, ceiling), run, waiting => waiting) s
$$;
create function pg_temp.reserve(run integer, zone integer, bound bigint default null) returns text language plpgsql as $$
declare answer record;
begin
  select r.* into answer from runs, public.reserve_takeoff_object_tile(reading, lease, zone, false, bound, bound) r where n = run;
  if answer.reason is null and bound is not null then insert into sent (n, tile, call) values (run, zone, answer.call_id); end if;
  return coalesce(answer.reason, 'GO') || ' ' || answer.remaining_nano_usd;
end $$;
create function pg_temp.settle(run integer, zone integer, state text, cost bigint, reason text default null) returns text language sql as $$
  select public.settle_takeoff_object_tile(reading, lease, zone, state, (select call from sent where sent.n = run and sent.tile = zone order by id desc limit 1),
    cost, cost, case when cost is not null then jsonb_build_object('text', state, 'complete', true) end, reason) from runs where n = run
$$;
create function pg_temp.zone(run integer, zone integer) returns text language sql as $$
  select concat_ws(' ', t.state, t.unread_reason, 'x' || t.attempts, t.cost_nano_usd || '+' || t.held_nano_usd, t.answer ->> 'text')
  from public.takeoff_object_reading_tiles t join runs on reading = t.reading_id where n = run and t.tile = zone
$$;
create function pg_temp.reading(run integer) returns text language sql as $$
  select concat_ws(' ', r.state, r.stop_reason, case when r.lease_token is not null then 'held' end)
  from public.takeoff_object_readings r join runs on reading = r.id where n = run
$$;
create function pg_temp.end_lease(run integer) returns void language sql security definer as $$
  update public.takeoff_object_readings set lease_expires_at = clock_timestamp() - interval '1 second' where id = (select reading from pg_temp.runs where n = run)
$$;
create function pg_temp.lease_minutes(run integer) returns numeric language sql as $$
  select round(extract(epoch from r.lease_expires_at - clock_timestamp()) / 60) from public.takeoff_object_readings r join runs on reading = r.id where n = run
$$;
create function pg_temp.ledger(run integer) returns table (calls bigint, nano_usd numeric) language sql security definer as $$
  select count(*), coalesce(sum(coalesce(c.actual_nano_usd, c.bound_nano_usd)), 0) from private.takeoff_api_calls c
  where c.scope_id = (select reading from pg_temp.runs where n = run)
$$;
create function pg_temp.book(actor integer, expected integer, kinds jsonb, tenant integer default 10) returns integer language sql as $$
  select public.save_takeoff_object_book(pg_temp.fx(tenant), pg_temp.fx(20), pg_temp.fx(actor), expected, kinds, '[]')
$$;

-- The switch is empty.
set local role service_role;
select is(public.takeoff_object_reading_is_active(pg_temp.fx(10)), false, 'nobody turned it on');
select throws_ok($$ select pg_temp.book(1, 0, '[]') $$, '55000', 'TAKEOFF_OBJECTS_DISABLED', 'off: no book');
select throws_ok($$ select pg_temp.start(2000, pg_temp.mandate(0, 1000)) $$, '55000', 'TAKEOFF_OBJECTS_DISABLED', 'off: no reading');
reset role;
insert into private.takeoff_object_reading_activation (tenant_id) values (pg_temp.fx(10));

-- The book.
set local role service_role;
select is(array[public.takeoff_object_reading_is_active(pg_temp.fx(10)), public.takeoff_object_reading_is_active(pg_temp.fx(11))],
  array[true, false], 'on for one company only');
select throws_ok(format('select pg_temp.book(%s, 0, ''[]'', %s)', actor, tenant), '42501', 'TAKEOFF_OBJECTS_FORBIDDEN', who || ' does not write the book')
from (values (3, 10, 'a director'), (4, 10, 'an engineer of another affaire'), (5, 10, 'another company'), (5, 11, 'another company, under its own name')) as t(actor, tenant, who);
select is(pg_temp.book(1, 0, '[{"key":"vanne","enabled":false}]'), 1, 'the first book');
select is(pg_temp.book(1, 0, '[{"key":"vanne","enabled":false}]'), 1, 'the same book sent again is saved once');
select throws_ok($$ select pg_temp.book(2, 0, '[]') $$, '40001', 'TAKEOFF_OBJECTS_BOOK_STALE', 'a book not seen is never replaced');
select throws_ok($$ select pg_temp.start(2000, pg_temp.mandate(0, 1000), book => 1) $$, '55000', 'TAKEOFF_OBJECTS_NO_KIND', 'a book with nothing to count');
select is(pg_temp.book(2, 1, '[{"key":"vanne","enabled":true}]'), 2, 'an administrator changes it');

-- What a start refuses, with nothing written.
select throws_ok(format('select pg_temp.start(2000, pg_temp.mandate(0, 1000), %s)', arguments), state, 'TAKEOFF_OBJECTS_' || message, why)
from (values
  ('book => 1', '40001', 'BOOK_CHANGED', 'the book changed since the preview'),
  ('plan => 101', '55000', 'PLAN_UNKNOWN', 'a plan the takeoff never opened'),
  ('sha => repeat(''b'', 64)', '55000', 'PLAN_UNKNOWN', 'other bytes than those recorded'),
  ('plan => 102', '55000', 'PLAN_REPLACED', 'a plan that is not in the affaire'),
  ('page => 21', '22023', 'INVALID', 'a page after the last one'),
  ('waiting => 0', '22023', 'INVALID', 'nothing to read'),
  ('actor => 2', '22023', 'INVALID', 'the key of another member'),
  ('actor => 3', '42501', 'FORBIDDEN', 'a director'),
  ('actor => 4', '42501', 'FORBIDDEN', 'an engineer of another affaire'),
  ('actor => 5', '42501', 'FORBIDDEN', 'another company')) as t(arguments, state, message, why);
select throws_ok(format('select pg_temp.start(2000, pg_temp.mandate(%s))', terms), '22023', 'TAKEOFF_OBJECTS_INVALID', 'a ceiling sealed for another ' || other)
from (values ('90, 1000, model => ''autre''', 'model'), ('91, 1000, project => 21', 'affaire'), ('93, 1000, effort => ''high''', 'effort')) as t(terms, other);
select is((select count(*) from public.takeoff_object_readings where tenant_id = pg_temp.fx(10)), 0::bigint, 'nothing was started');

-- 1. A sheet read to its end.
select lives_ok($$ select pg_temp.run(1, 1000) $$, 'a reading starts');
select results_eq($$ select r.reading_id, r.lease_token, r.replayed from pg_temp.start(2001, pg_temp.mandate(1, 1000)) r $$,
  $$ select reading, null::uuid, true from runs where n = 1 $$, 'the same intent gives the same reading, never a second process');
select throws_ok($$ select pg_temp.start(2001, pg_temp.mandate(1, 1000), 2) $$, '23505', 'TAKEOFF_OBJECTS_INTENT_CONFLICT', 'the same intent for another page');
select throws_ok($$ select pg_temp.start(2000, pg_temp.mandate(1, 1000)) $$, '55000', 'TAKEOFF_OBJECTS_RUNNING', 'one reading of a sheet at a time');
select is((select book -> 'kinds' -> 0 ->> 'key' from public.takeoff_object_readings r join runs on reading = r.id), 'vanne', 'the book is sealed with it');
select is(pg_temp.reserve(1, 0), 'GO 1000', 'a check before anything leaves');
select is(pg_temp.zone(1, 0), 'waiting x0 0+0', 'a check reserves nothing');
select is((select reason from runs, public.reserve_takeoff_object_tile(reading, lease_try, 0, false, 10, 10) where n = 1), 'LEASE_LOST', 'only the process that holds the lease')
from unnest(array[pg_temp.fx(9), null]) as lease_try;
select throws_ok(format('select pg_temp.reserve(1, %s, 10)', zone), '22023', 'TAKEOFF_OBJECTS_INVALID', why)
from (values (3, 'a blank zone is never sent'), (4, 'nor one that is not there')) as t(zone, why);
select is(pg_temp.reserve(1, 0, 400), 'GO 1000', 'a zone is sent');
select is(pg_temp.zone(1, 0), 'waiting x1 0+400', 'its bound is held');
select is(pg_temp.reserve(1, 0, 400), 'IN_FLIGHT 600', 'never twice at once');
select is(pg_temp.reserve(1, 1, 601), 'CAPACITY_HELD 600', 'a call that does not fit waits for the answers on their way');
select is(pg_temp.settle(1, 0, 'read', 90), 'read', 'cost and answer are recorded together');
select is(pg_temp.zone(1, 0), 'read x1 90+0 read', 'the zone is read, the rest of its bound is free');
select is(pg_temp.settle(1, 0, 'read', 90), 'read', 'recorded again after a lost response: the same');
select is(pg_temp.settle(1, 0, 'read', 91), null, 'another receipt for the same call is refused');
select results_eq($$ select * from pg_temp.ledger(1) $$, $$ values (1::bigint, 90::numeric) $$, 'one call, paid once');
select is(pg_temp.reserve(1, 0, 10), 'ALREADY_READ 910', 'a zone read is never sent again');
select throws_ok($$ select public.finish_takeoff_object_reading(reading, lease, 'done') from runs where n = 1 $$, '22023', 'TAKEOFF_OBJECTS_INVALID', 'not done while a zone waits');
-- A bad answer whose cost is known: one more attempt, on its own.
select is(array[pg_temp.reserve(1, 1, 100), pg_temp.settle(1, 1, 'unread', 50, 'code'), pg_temp.zone(1, 1)],
  array['GO 910', 'waiting', 'waiting x1 50+0 unread'], 'the first bad answer');
select is(array[pg_temp.reserve(1, 1, 100), pg_temp.settle(1, 1, 'unread', 50, 'truncated'), pg_temp.zone(1, 1)],
  array['GO 860', 'unread', 'unread truncated x2 100+0 unread'], 'the second one: the zone is not read');
select is(pg_temp.reserve(1, 1, 100), 'ATTEMPTS_SPENT 810', 'no third attempt');
-- A zone found blank once drawn, a missing image: recorded without a call.
select throws_ok(format('select public.settle_takeoff_object_tile(reading, lease, 2, %L, p_unread_reason => %L) from runs where n = 1', state, reason),
  '22023', 'TAKEOFF_OBJECTS_INVALID', 'nothing is read, nor lost, without a call') from (values ('read', null), ('unread', 'code')) as t(state, reason);
select is(public.settle_takeoff_object_tile(reading, lease, 2, 'unread', p_unread_reason => 'image_missing'), 'unread', 'not sent, not read')
from runs, generate_series(1, 2) where n = 1;
select is(pg_temp.reserve(1, 2, 100), 'UNREAD 810', 'only a person sends it again');
select lives_ok($$ select public.finish_takeoff_object_reading(reading, lease, 'done') from runs where n = 1 $$, 'the sheet is done');
select is(pg_temp.reading(1), 'done', 'its lease is given back');
select is(array[pg_temp.reserve(1, 2, 1), pg_temp.settle(1, 0, 'read', 91), pg_temp.zone(1, 0)], array['LEASE_LOST 0', null, 'read x1 90+0 read'], 'nothing more is sent nor recorded');
select is((select reason from runs, public.reserve_takeoff_object_tile(reading, null, 2, false, 1, 1) where n = 1), 'LEASE_LOST', 'no lease is not a lease');
-- « Relire ».
select throws_ok(format('select public.claim_takeoff_object_reading(reading, %L, %L) from runs where n = 1', pg_temp.fx(actor), tiles), state, 'TAKEOFF_OBJECTS_' || message, why)
from (values
  (1, '{}', '22023', 'INVALID', 'a sheet done is not resumed'),
  (1, '{0}', '22023', 'INVALID', 'a zone read is not read again'),
  (1, '{1,2}', '55000', 'ATTEMPTS_SPENT', 'a zone read twice is counted by hand'),
  (2, '{2}', '42501', 'NOT_PAYER', 'the key that pays is the one of who started it'),
  (3, '{2}', '42501', 'FORBIDDEN', 'a director'),
  (5, '{2}', '42501', 'FORBIDDEN', 'another company')) as t(actor, tiles, state, message, why);
update runs set lease = public.claim_takeoff_object_reading(reading, pg_temp.fx(1), '{2}') where n = 1;
select is(array[pg_temp.reading(1), pg_temp.reserve(1, 2, 100), pg_temp.settle(1, 2, 'read', 60)], array['reading held', 'GO 810', 'read'], 'one zone read again');
select lives_ok($$ select public.finish_takeoff_object_reading(reading, lease, 'done') from runs where n = 1 $$, 'done again');
select results_eq($$ select nano_usd from pg_temp.ledger(1) $$,
  $$ select sum(t.cost_nano_usd + t.held_nano_usd) from public.takeoff_object_reading_tiles t join runs on reading = t.reading_id where n = 1 $$,
  'the ledger and the zones say the same');

-- 2. The process dies between the sending and the answer.
select lives_ok($$ select pg_temp.run(2, 1000) $$, 'another sheet');
select is(pg_temp.reserve(2, 0, 100), 'GO 1000', 'a zone on its way');
select pg_temp.end_lease(2);
select is(array[pg_temp.settle(2, 0, 'read', 40), pg_temp.lease_minutes(2)::text], array['read', '5'], 'its answer renews the lease that lapsed and that nobody took');
select pg_temp.end_lease(2);
select is(array[pg_temp.reserve(2, 1, 300), pg_temp.lease_minutes(2)::text], array['GO 960', '5'], 'and so does the next zone: its answer, four minutes later at most, finds it held');
select throws_ok($$ select public.claim_takeoff_object_reading(reading, pg_temp.fx(1)) from runs where n = 2 $$, '55000', 'TAKEOFF_OBJECTS_RUNNING', 'a live lease is not taken');
select pg_temp.end_lease(2);
create temp table old_lease as select lease from runs where n = 2;
update runs set lease = public.claim_takeoff_object_reading(reading, pg_temp.fx(1)) where n = 2;
select is(array[pg_temp.zone(2, 0), pg_temp.zone(2, 1), pg_temp.zone(2, 2)], array['read x1 40+0 read', 'unread lost x1 0+300', 'waiting x0 0+0'],
  'taken over: what was read stays, what was sent is lost and keeps its bound');
select is(public.settle_takeoff_object_tile(reading, o.lease, 2, 'blank'), null, 'the process replaced says nothing more of a zone it did not send') from runs, old_lease o where n = 2;
select is(array[pg_temp.reserve(2, 0, 10), pg_temp.reserve(2, 1, 10), pg_temp.reserve(2, 2, 661), pg_temp.reserve(2, 2, 660)],
  array['ALREADY_READ 660', 'UNREAD 660', 'BUDGET_EXHAUSTED 660', 'GO 660'], 'the lost call still counts against the ceiling');
-- A lost answer that its own process saw, then a person's « Relire » during the same stay.
select is(array[pg_temp.settle(2, 2, 'unread', null, 'lost'), pg_temp.zone(2, 2)], array['unread', 'unread lost x1 0+660'], 'an unknown cost is never tried again on its own');
select public.finish_takeoff_object_reading(reading, lease, 'stopped', 'BUDGET_EXHAUSTED') from runs where n = 2;
select is(pg_temp.reading(2), 'stopped BUDGET_EXHAUSTED', 'stopped, with its reason');
update runs set lease = public.claim_takeoff_object_reading(reading, pg_temp.fx(1), '{1}') where n = 2;
select is(array[pg_temp.zone(2, 1), pg_temp.reserve(2, 1)], array['waiting x1 0+300', 'BUDGET_EXHAUSTED 0'], 'read again only within the same ceiling');

-- The process taken over was alive: what it paid for is recorded when its answers arrive at last.
select lives_ok($$ select pg_temp.run(10, 1000, 6) $$, 'a sheet whose process only lost its network');
select is((select array_agg(pg_temp.reserve(10, t, 100) order by t) from generate_series(0, 4) as t), array['GO 1000', 'GO 900', 'GO 800', 'GO 700', 'GO 600'], 'five zones on their way');
select pg_temp.end_lease(10);
create temp table alive as select r.lease, s.tile, s.call from runs r join sent s using (n) where n = 10;
update runs set lease = public.claim_takeoff_object_reading(reading, pg_temp.fx(1), '{2,3}', pg_temp.mandate(101, 900)) where n = 10;
select is(pg_temp.reserve(10, 2, 100), 'GO 400', 'one of them is read again meanwhile');
create function pg_temp.late(zone integer, state text, cost bigint, reason text default null) returns text language sql as $$
  select public.settle_takeoff_object_tile(reading, a.lease, zone, state, a.call, cost, cost, '{"text":"late"}', reason) from runs, alive a where n = 10 and a.tile = zone
$$;
select is(array[pg_temp.late(0, 'read', 40), pg_temp.zone(10, 0)], array['read', 'read x1 40+0 late'], 'the answer is the zone''s, and the rest of its bound is free');
select is(array[pg_temp.late(0, 'read', 40), pg_temp.late(0, 'read', 41)], array['read', null], 'recorded once');
select is(array[pg_temp.late(1, 'unread', 40, 'code'), pg_temp.zone(10, 1)], array['unread', 'unread code x1 40+0 late'], 'a bad one is not sent again behind the process that reads');
select is(array[pg_temp.late(2, 'read', 40), pg_temp.zone(10, 2)], array['waiting', 'waiting x2 40+100'], 'a zone being read again waits for its new answer: only the price is recorded');
select is(array[pg_temp.settle(10, 2, 'read', 30), pg_temp.zone(10, 2)], array['read', 'read x2 70+0 read'], 'which it receives');
select is(array[pg_temp.late(3, 'read', 40), pg_temp.reserve(10, 3)], array['waiting', 'GO 610'], 'one about to be sent again is sent');
select is(array[pg_temp.reserve(10, 5, 10), pg_temp.settle(10, 5, 'read', 10)], array['GO 610', 'read'], 'the process that reads goes on');
select public.finish_takeoff_object_reading(reading, lease, 'stopped', 'BUDGET_EXHAUSTED') from runs where n = 10;
select is(array[pg_temp.late(4, 'read', 40), pg_temp.zone(10, 4), pg_temp.reading(10)], array['read', 'read x1 40+0 late', 'stopped BUDGET_EXHAUSTED'], 'even once the reading has ended, which stays ended');
select results_eq($$ select nano_usd from pg_temp.ledger(10) $$,
  $$ select sum(t.cost_nano_usd + t.held_nano_usd) from public.takeoff_object_reading_tiles t join runs on reading = t.reading_id where n = 10 $$, 'the ledger and the zones still say the same');

-- 3. A person stops it.
select lives_ok($$ select pg_temp.run(3, 1000) $$, 'a third sheet');
select is(pg_temp.reserve(3, 0, 100), 'GO 1000', 'a zone on its way');
select throws_ok($$ select public.stop_takeoff_object_reading(reading, pg_temp.fx(3)) from runs where n = 3 $$, '42501', 'TAKEOFF_OBJECTS_FORBIDDEN', 'a director stops nothing');
select lives_ok($$ select public.stop_takeoff_object_reading(reading, pg_temp.fx(2)) from runs where n = 3 $$, 'an administrator does');
select is(array[pg_temp.reserve(3, 1), pg_temp.settle(3, 0, 'read', 70)], array['STOPPED 900', 'read'], 'nothing more leaves, the answer paid is kept');
select throws_ok($$ select public.claim_takeoff_object_reading(reading, pg_temp.fx(1)) from runs where n = 3 $$, '55000', 'TAKEOFF_OBJECTS_HELD', 'not resumed before its process has ended');
select public.finish_takeoff_object_reading(reading, lease, 'stopped', 'BUDGET_EXHAUSTED') from runs where n = 3;
select is(pg_temp.reading(3), 'stopped PERSON', 'the person''s stop stays the reason');
select is((select replayed from pg_temp.start(2003, pg_temp.mandate(3, 1000), 3)), true, 'the same intent does not start it again');
select lives_ok($$ insert into runs select 30, s.reading_id, s.lease_token from pg_temp.start(2030, pg_temp.mandate(3, 1000), 3) s $$, 'the sheet can be read anew, under the same terms');
select is(pg_temp.reserve(30, 0), 'GO 1000', 'with its own ceiling');
select throws_ok($$ select public.claim_takeoff_object_reading(reading, pg_temp.fx(1)) from runs where n = 3 $$, '55000', 'TAKEOFF_OBJECTS_RUNNING', 'the old one no longer resumes');

-- 4. What ends a reading, zone after zone.
select lives_ok($$ select pg_temp.run(4, 1000, 5) $$, 'what a call costs');
select is(array[pg_temp.reserve(4, 0, 100), pg_temp.settle(4, 0, 'unread', 0, 'invalid'), pg_temp.zone(4, 0)],
  array['GO 1000', 'waiting', 'waiting x0 0+0 unread'], 'a call that cost nothing gives its attempt back');
select is((select array_agg(pg_temp.reserve(4, t, 10) order by t) from generate_series(0, 2) as t), array['GO 1000', 'GO 990', 'GO 980'], 'it is sent again, beside others');
select throws_ok($$ select public.settle_takeoff_object_tile(reading, lease, 2, 'unread', p_unread_reason => 'refused') from runs where n = 4 $$,
  '22023', 'TAKEOFF_OBJECTS_INVALID', 'a zone on its way is not refused');
select is(array[pg_temp.settle(4, 2, 'unread', 0, 'lost'), public.settle_takeoff_object_tile(reading, lease, 2, 'unread', p_unread_reason => 'refused'), pg_temp.reserve(4, 2)],
  array['waiting', 'unread', 'UNREAD 980'], 'a zone the provider refuses is free, and not sent again by itself') from runs where n = 4;
select is(public.settle_takeoff_object_tile(reading, lease, 1, 'read', call, p_answer => '{"text":"read"}'), 'read', 'an answer whose cost is unknown is kept')
from runs join sent using (n) where n = 4 and tile = 1;
select is(pg_temp.zone(4, 1), 'read x1 0+10 read', 'and its bound stays held');
select throws_ok($$ select public.settle_takeoff_object_tile(reading, lease, 0, 'read', call, 5, 5, '{}') from runs join sent using (n) where n = 4 and tile = 2 $$,
  '22023', 'TAKEOFF_OBJECTS_INVALID', 'the call of one zone never pays for another');
select lives_ok($$ select pg_temp.run(5, 1000) $$, 'a price known wrong');
select is(public.settle_takeoff_object_tile(reading, lease, 2, 'blank'), 'blank', 'nothing drawn in it once drawn large: not sent, not paid') from runs where n = 5;
select is(array[pg_temp.reserve(5, 0, 10), pg_temp.settle(5, 0, 'read', 11), pg_temp.reserve(5, 1)], array['GO 1000', 'read', 'CALL_OVER_BOUND 989'], 'a call dearer than its bound stops the reading');
select public.finish_takeoff_object_reading(reading, lease, 'stopped', 'CALL_OVER_BOUND') from runs where n = 5;
update runs set lease = public.claim_takeoff_object_reading(reading, pg_temp.fx(1)) where n = 5;
select is(pg_temp.reserve(5, 1), 'GO 989', 'until the person who was told resumes it');
-- One closing of MergeOne in the middle of a sheet: every call on its way keeps its whole bound, more than what is left.
select lives_ok($$ select pg_temp.run(7, 100, 8) $$, 'a sheet of eight zones');
select is((select array_agg(pg_temp.reserve(7, t, 20) || ' ' || pg_temp.settle(7, t, 'read', 5) order by t) from generate_series(0, 1) as t), array['GO 100 read', 'GO 95 read'], 'two are read');
select is((select array_agg(pg_temp.reserve(7, t, 20) order by t) from generate_series(2, 5) as t), array['GO 90', 'GO 70', 'GO 50', 'GO 30'], 'four on their way');
select pg_temp.end_lease(7);
update runs set lease = public.claim_takeoff_object_reading(reading, pg_temp.fx(1), '{2,3,4,5}') where n = 7;
select is(pg_temp.reserve(7, 2, 20), 'BUDGET_EXHAUSTED 10', 'resumed under the same ceiling, nothing more fits');
select public.finish_takeoff_object_reading(reading, lease, 'stopped', 'BUDGET_EXHAUSTED') from runs where n = 7;
select throws_ok(format('select public.claim_takeoff_object_reading(reading, pg_temp.fx(1), p_mandate => %s) from runs where n = 7', mandate), '22023', 'TAKEOFF_OBJECTS_INVALID', why)
from (values ('pg_temp.mandate(91, 1000, project => 21)', 'not with the ceiling of another affaire'), ('pg_temp.mandate(90, 1000, model => ''autre'')', 'nor of another model'),
  ('pg_temp.mandate(92, 1000, payer => 2)', 'nor of another member'), ('pg_temp.fx(9)', 'nor with one never sealed')) as t(mandate, why);
update runs set lease = public.claim_takeoff_object_reading(reading, pg_temp.fx(1), p_mandate => pg_temp.mandate(71, 200)) where n = 7;
select is((select array_agg(pg_temp.reserve(7, t, 20) || ' ' || pg_temp.settle(7, t, 'read', 5) order by t) from generate_series(2, 7) as t),
  array['GO 110 read', 'GO 105 read', 'GO 100 read', 'GO 95 read', 'GO 90 read', 'GO 85 read'], 'a ceiling confirmed anew reads the rest: what was spent and what is held count against it');
select lives_ok($$ select public.finish_takeoff_object_reading(reading, lease, 'done') from runs where n = 7 $$, 'to the end of the sheet');
select results_eq($$ select l.calls, l.nano_usd, r.ceiling_nano_usd, (select sum(t.cost_nano_usd + t.held_nano_usd) from public.takeoff_object_reading_tiles t where t.reading_id = r.id)
    from pg_temp.ledger(7) l, public.takeoff_object_readings r join runs on reading = r.id where n = 7 $$,
  $$ values (12::bigint, 120::numeric, 200::bigint, 120::numeric) $$, 'eight answers and four lost ones, within the new ceiling');
select is((select replayed from pg_temp.start(2007, pg_temp.mandate(7, 100), 7)), true, 'the launch sent again is still that one');
select throws_ok($$ select pg_temp.start(2007, pg_temp.mandate(71, 200), 7) $$, '23505', 'TAKEOFF_OBJECTS_INTENT_CONFLICT', 'with another ceiling it is not');
-- Its process ends before an answer: that zone may have been paid.
select lives_ok($$ select pg_temp.run(8, 1000) $$, 'a sheet left early');
select is(pg_temp.reserve(8, 0, 100), 'GO 1000', 'a zone on its way');
select public.finish_takeoff_object_reading(reading, other, 'stopped', 'DISABLED') from runs, unnest(array[pg_temp.fx(9), null]) as other where n = 8;
select is(array[pg_temp.reading(8), pg_temp.zone(8, 0)], array['reading held', 'waiting x1 0+100'], 'a process that lost its lease ends nothing');
select public.finish_takeoff_object_reading(reading, lease, 'stopped', 'DISABLED') from runs where n = 8;
select is(array[pg_temp.reading(8), pg_temp.zone(8, 0)], array['stopped DISABLED', 'unread lost x1 0+100'], 'the one that holds it leaves no zone sent behind');
update runs set lease = public.claim_takeoff_object_reading(reading, pg_temp.fx(1)) where n = 8;
select is(pg_temp.reserve(8, 0, 100), 'UNREAD 900', 'resumed, it is not paid twice without being asked');
-- A sheet nobody reads any more is resumed, or stopped by any writer: until then it is not started again beside.
select lives_ok($$ select pg_temp.run(9, 1000) $$, 'a sheet left without a word');
select pg_temp.end_lease(9);
select throws_ok($$ select pg_temp.start(2090, pg_temp.mandate(9, 1000), 9) $$, '55000', 'TAKEOFF_OBJECTS_RUNNING', 'what it read is not paid again unseen');
select public.stop_takeoff_object_reading(reading, pg_temp.fx(2)) from runs where n = 9;
select is((select replayed from pg_temp.start(2090, pg_temp.mandate(9, 1000), 9)), false, 'stopped, the sheet can be read anew');
select lives_ok($$ select pg_temp.run(6, 1000) $$, 'the right to pay');
reset role;
select is((select array_agg(calls order by calls) from (select count(*) as calls from private.takeoff_api_calls c join runs on reading = c.scope_id where n = 7 group by c.mandate_id) as t),
  '{6,6}'::bigint[], 'each call is reserved under the payment confirmed for it');
savepoint before_changes;
update public.tenant_memberships set role = 'director' where user_id = pg_temp.fx(1) and tenant_id = pg_temp.fx(10);
select is(pg_temp.reserve(6, 0), 'PAYER_NOT_ELIGIBLE 1000', 'who pays lost the right to');
rollback to savepoint before_changes;
update public.feature_flags set enabled = false where tenant_id = pg_temp.fx(10) and flag_key = 'TAKEOFF_MODULE_ENABLED';
select is(pg_temp.reserve(6, 0, 10), 'DISABLED 1000', 'the takeoff was turned off');
select throws_ok($$ select pg_temp.start(2000, pg_temp.mandate(6, 1000), 10) $$, '55000', 'TAKEOFF_OBJECTS_DISABLED', 'nor does a sheet start');
rollback to savepoint before_changes;
delete from private.takeoff_object_reading_activation;
select is(pg_temp.reserve(6, 0, 10), 'DISABLED 1000', 'the switch was removed: nothing more leaves');
select is(pg_temp.zone(6, 0), 'waiting x0 0+0', 'and nothing is reserved');
select pg_temp.end_lease(6);
select throws_ok($$ select public.claim_takeoff_object_reading(reading, pg_temp.fx(1)) from runs where n = 6 $$, '55000', 'TAKEOFF_OBJECTS_DISABLED', 'nor resumed');
rollback to savepoint before_changes;
delete from public.plan_files where id = pg_temp.fx(100);
select is(pg_temp.reserve(6, 0), 'PLAN_REPLACED 1000', 'a plan withdrawn: none of its pictures leaves any more');
select pg_temp.end_lease(6);
select throws_ok($$ select public.claim_takeoff_object_reading(reading, pg_temp.fx(1)) from runs where n = 6 $$, '55000', 'TAKEOFF_OBJECTS_PLAN_REPLACED', 'a plan replaced since');
rollback to savepoint before_changes;

-- What a member reads.
create function pg_temp.seen(member integer) returns bigint[] language plpgsql as $$
declare counts bigint[];
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.fx(member), 'role', 'authenticated')::text, true);
  set local role authenticated;
  select array[(select count(*) from public.takeoff_object_books), (select count(*) from public.takeoff_object_readings), (select count(*) from public.takeoff_object_reading_tiles)] into counts;
  reset role;
  return counts;
end $$;
select is(pg_temp.seen(member), seen::bigint[], who) from (values (1, '{1,12,58}', 'the owner of the affaire reads it'), (3, '{1,12,58}', 'a director too'),
  (4, '{0,0,0}', 'an engineer of another affaire does not'),
  (5, '{0,0,0}', 'another company reads nothing')) as t(member, seen, who);
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.fx(1), 'role', 'authenticated')::text, true);
set local role authenticated;
select throws_ok(statement, '42501', null, 'no member writes directly: ' || statement)
from (values ('update public.takeoff_object_books set revision = 9'), ('update public.takeoff_object_readings set state = ''done'''),
  ('delete from public.takeoff_object_reading_tiles')) as t(statement);
select throws_ok(format('select %I from public.takeoff_object_readings', hidden), '42501', null, 'nor sees ' || hidden)
from unnest(array['lease_token', 'mandate_id', 'launch_ceiling_nano_usd', 'intent_key']) as hidden;
set local role service_role;
select throws_ok($$ update public.takeoff_object_reading_tiles set attempts = 0 $$, '42501', null, 'nor the server');
reset role;

-- The affaire deleted takes all of it, the paid calls included.
delete from public.estimate_projects where id = pg_temp.fx(20);
select is(array[(select count(*) from public.takeoff_object_books where tenant_id = pg_temp.fx(10)), (select count(*) from public.takeoff_object_readings r join runs on reading = r.id),
  (select count(*) from public.takeoff_object_reading_tiles t join runs on reading = t.reading_id), (select count(*) from private.takeoff_api_calls c join sent on call = c.id)],
  '{0,0,0,0}'::bigint[], 'nothing is left of a deleted affaire');
select * from finish();
rollback;
