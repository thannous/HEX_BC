-- The looks of Claude at a whole sheet (20261224155000_takeoff_sheet_looks.sql): the switch, then one request, sent once
-- under the ceiling its payer confirmed, and recorded whatever happens. The server alone calls these functions, for a
-- member it has identified. Two real sessions at once: takeoff-sheet-looks-race.test.sql. All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('0b5eca00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

select ok(not has_function_privilege(member_role, p.oid, 'EXECUTE'), member_role || ' cannot call ' || p.proname)
from pg_proc p cross join unnest(array['anon', 'authenticated']) as member_role
where p.pronamespace in ('public'::regnamespace, 'private'::regnamespace) and p.proname like '%takeoff_sheet_look%';
select ok(not has_table_privilege(member_role, 'private.takeoff_sheet_look_activation', 'SELECT, INSERT, UPDATE, DELETE'),
  member_role || ' cannot see nor turn the switch') from unnest(array['anon', 'authenticated', 'service_role']) as member_role;

-- 1: the engineer whose affaire it is, 2: an administrator, 3: a director, 4: another engineer, 5: another company, 6: a viewer.
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select pg_temp.fx(n), 'regards-' || n || '@example.test', '{}'::jsonb, now() from generate_series(1, 6) as n;
update public.tenant_memberships set is_default = false where user_id in (select pg_temp.fx(n) from generate_series(1, 6) as n);
insert into public.tenants (id, name, slug) values (pg_temp.fx(10), 'Regards (fictif)', 'test-regards'), (pg_temp.fx(11), 'Voisine (fictive)', 'test-regards-voisine');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default)
select pg_temp.fx(tenant), pg_temp.fx(member), role::public.tenant_role, true
from (values (10, 1, 'engineer'), (10, 2, 'admin'), (10, 3, 'director'), (10, 4, 'engineer'), (11, 5, 'admin'), (10, 6, 'viewer')) as m(tenant, member, role);
insert into public.feature_flags (tenant_id, flag_key, enabled)
select pg_temp.fx(n), 'TAKEOFF_MODULE_ENABLED', true from generate_series(10, 11) as n
on conflict (tenant_id, flag_key) do update set enabled = true;
insert into public.estimate_projects (id, tenant_id, user_id, name)
select pg_temp.fx(n), pg_temp.fx(10), pg_temp.fx(1), 'Fictive ' || n from generate_series(20, 21) as n;
insert into public.plan_sets (id, tenant_id, project_id, name)
select pg_temp.fx(n + 20), pg_temp.fx(10), pg_temp.fx(n), 'Plans' from generate_series(20, 21) as n;
-- No analysis has recorded any of them. 102 is in the other affaire.
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
select pg_temp.fx(n), pg_temp.fx(10), pg_temp.fx(plan_set), 'plan.pdf', concat_ws('/', pg_temp.fx(10), pg_temp.fx(plan_set), pg_temp.fx(n), 'plan.pdf'),
  'application/pdf', 8, 20 from (values (100, 40), (101, 40), (102, 41)) as f(n, plan_set);

-- The server's side: each run is one look, and the process that holds its token.
create temp table runs (n integer primary key, look uuid, token uuid);
grant all on runs to service_role;
create function pg_temp.start(intent integer, page integer default 1, actor integer default 1, kind text default 'card', plan integer default 100,
  sha text default repeat('a', 64), effort text default 'medium', ceiling bigint default 1000, tenant integer default 10, token uuid default gen_random_uuid())
returns table (look_id uuid, replayed boolean) language sql as $$
  select * from public.start_takeoff_sheet_look(pg_temp.fx(tenant), pg_temp.fx(20), pg_temp.fx(actor), pg_temp.fx(intent), token, kind, pg_temp.fx(plan), sha, page,
    jsonb_build_object('provider', 'fictif', 'model', 'fictif', 'effort', effort, 'promptVersion', 'fictif-1'), ceiling, false)
$$;
-- One page per run: its number.
create function pg_temp.run(run integer) returns void language sql as $$
  insert into runs select run, s.look_id, pg_temp.fx(3000 + run) from pg_temp.start(2000 + run, run, token => pg_temp.fx(3000 + run)) s
$$;
create function pg_temp.send(run integer, bound bigint default 400) returns text language sql as $$
  select public.send_takeoff_sheet_look(r.look, r.token, bound, false) from runs r where n = run
$$;
create function pg_temp.finish(run integer, failure text, cost bigint, named integer default null) returns boolean language sql as $$
  select public.finish_takeoff_sheet_look(r.look, r.token, failure, cost, cost, case when cost > 0 then '{"text":"as received"}'::jsonb end,
    case when named is not null then jsonb_build_object('named', named) end) from runs r where n = run
$$;
create function pg_temp.look(run integer) returns text language sql as $$
  select concat_ws(' ', l.state, l.failure, 'bound ' || coalesce(l.bound_nano_usd::text, '-'), 'cost ' || coalesce(l.cost_nano_usd::text, '-'), l.result ->> 'named')
  from public.takeoff_sheet_looks l join runs on runs.look = l.id where n = run
$$;
create function pg_temp.lapse(run integer) returns void language sql security definer as $$
  update public.takeoff_sheet_looks set expires_at = clock_timestamp() - interval '1 second' where id = (select look from pg_temp.runs where n = run)
$$;
create function pg_temp.near(run integer) returns void language sql security definer as $$
  update public.takeoff_sheet_looks set expires_at = clock_timestamp() + interval '1 minute' where id = (select look from pg_temp.runs where n = run)
$$;
create function pg_temp.minutes(run integer) returns numeric language sql as $$
  select round(extract(epoch from l.expires_at - clock_timestamp()) / 60) from public.takeoff_sheet_looks l join runs on runs.look = l.id where n = run
$$;

-- The switch: empty, then a date to come, then the card alone.
create function pg_temp.active() returns boolean[] language sql as $$
  select array_agg(public.takeoff_sheet_look_is_active(pg_temp.fx(tenant), kind) order by n)
  from (values (1, 10, 'card'), (2, 10, 'check'), (3, 11, 'card'), (4, 10, 'other'), (5, 10, null)) as t(n, tenant, kind)
$$;
set local role service_role;
select is(pg_temp.active(), '{f,f,f,f,f}', 'nobody turned it on');
select throws_ok($$ select pg_temp.start(2000) $$, '55000', 'TAKEOFF_LOOKS_DISABLED', 'off: no look');
reset role;
insert into private.takeoff_sheet_look_activation (tenant_id, card_from) values (pg_temp.fx(10), now() + interval '1 day');
set local role service_role;
select is(pg_temp.active(), '{f,f,f,f,f}', 'not before its date');
select throws_ok($$ select pg_temp.start(2000) $$, '55000', 'TAKEOFF_LOOKS_DISABLED', 'nor does a look start');
reset role;
update private.takeoff_sheet_look_activation set card_from = now();
set local role service_role;
select is(pg_temp.active(), '{t,f,f,f,f}', 'the card, for one company');
select throws_ok($$ select pg_temp.start(2000, kind => 'check') $$, '55000', 'TAKEOFF_LOOKS_DISABLED', 'the check stays off');

-- What a start refuses, with nothing written.
select throws_ok(format('select pg_temp.start(2000, %s)', arguments), state, 'TAKEOFF_LOOKS_' || message, why)
from (values
  ('actor => 3', '42501', 'FORBIDDEN', 'a director'),
  ('actor => 6', '42501', 'FORBIDDEN', 'a viewer'),
  ('actor => 4', '42501', 'FORBIDDEN', 'an engineer of another affaire'),
  ('actor => 5', '42501', 'FORBIDDEN', 'another company'),
  ('actor => 5, tenant => 11', '42501', 'FORBIDDEN', 'another company, under its own name'),
  ('plan => 102', '55000', 'PLAN_REPLACED', 'the plan of another affaire'),
  ('plan => 103', '55000', 'PLAN_REPLACED', 'a plan that is not there')) as t(arguments, state, message, why);
select throws_ok(format('select pg_temp.start(2000, %s)', arguments), '23514', null, why)
from (values ('page => 0', 'no such page'), ('ceiling => 0', 'nothing to pay'), ('sha => ''a''', 'not a plan')) as t(arguments, why);
select is((select count(*) from public.takeoff_sheet_looks where tenant_id = pg_temp.fx(10)), 0::bigint, 'nothing was started');

-- 1. A look to its end.
select lives_ok($$ select pg_temp.run(1) $$, 'a plan never analysed can be looked at');
select results_eq($$ select * from pg_temp.start(2001) $$, $$ select look, true from runs where n = 1 $$, 'the same intent gives the same look, never a second process');
select results_eq($$ select * from pg_temp.start(2001, token => pg_temp.fx(3001)) $$, $$ select look, false from runs where n = 1 $$,
  'the process that started it still has it, after a lost response');
select throws_ok(format('select pg_temp.start(2001, %s)', arguments), '23505', 'TAKEOFF_LOOKS_INTENT_CONFLICT', 'the same intent for another ' || other)
from (values ('page => 2', 'page'), ('plan => 101', 'plan'), ('sha => repeat(''b'', 64)', 'version of the plan'), ('actor => 2', 'payer'), ('effort => ''high''', 'effort'),
  ('ceiling => 999', 'ceiling')) as t(arguments, other);
select throws_ok(format('select pg_temp.start(2000, actor => %s)', actor), '55000', 'TAKEOFF_LOOKS_RUNNING', 'one card of a sheet at a time') from unnest(array[1, 2]) as actor;
select is((select replayed from pg_temp.start(2012, sha => repeat('b', 64))), false, 'another version of the plan is another sheet');
select is(array[pg_temp.look(1), pg_temp.minutes(1)::text], array['preparing bound - cost -', '20'], 'being drawn: nothing has left');
select throws_ok($$ select pg_temp.finish(1, null, 90, 3) $$, '22023', 'TAKEOFF_LOOKS_INVALID', 'no result without a request');
select is(pg_temp.send(1, 1000), 'send', 'the request may cost the whole ceiling');
select is(pg_temp.look(1), 'sent bound 1000 cost -', 'its bound is recorded before it leaves');
select pg_temp.near(1);
select is(array[pg_temp.send(1, 1000), pg_temp.minutes(1)::text], array['send', '20'], 'asked again after a lost response: the same answer, with the whole time of a call');
select throws_ok(format('select pg_temp.finish(1, %s)', arguments), '22023', 'TAKEOFF_LOOKS_INVALID', why)
from (values ('null, 90', 'neither a result nor a reason'), ('''CUT'', 90, 3', 'both')) as t(arguments, why);
select is(array[pg_temp.finish(1, null, 1001, 3)::text, pg_temp.look(1)], array['true', 'done bound 1000 cost 1001 3'], 'what it cost is recorded, even above the bound');
select is(array[pg_temp.finish(1, null, 90, 4)::text, pg_temp.finish(1, 'LOST', null)::text, pg_temp.look(1)], array['true', 'true', 'done bound 1000 cost 1001 3'], 'once');
select is(pg_temp.send(1, 1000), 'LAPSED', 'a look done is never sent again');
select is((select answer from public.takeoff_sheet_looks l join runs on runs.look = l.id where n = 1), '{"text":"as received"}', 'the server keeps the answer');
select is((select replayed from pg_temp.start(2010)), false, 'the sheet can be asked again');

-- 2. The process alone holds its look.
select lives_ok($$ select pg_temp.run(2) $$, 'another sheet');
select is((select public.send_takeoff_sheet_look(look, other, 400, false) from runs where n = 2), 'LAPSED', 'another token sends nothing') from unnest(array[pg_temp.fx(9), null]) as other;
select is((select public.finish_takeoff_sheet_look(look, other, 'KEY', 0) from runs where n = 2), false, 'nor ends anything') from unnest(array[pg_temp.fx(9), null]) as other;
select is(pg_temp.look(2), 'preparing bound - cost -', 'nothing changed');
select is(array[pg_temp.finish(2, 'NOT_DRAWN', 0)::text, pg_temp.look(2), pg_temp.send(2)], array['true', 'failed NOT_DRAWN bound - cost 0', 'NOT_DRAWN'], 'given up before it left: nothing leaves any more');

-- 3. Over the ceiling, by one nano-dollar, or without a price.
select lives_ok($$ select pg_temp.run(3) $$, 'another sheet');
select is(array[pg_temp.send(3, 1001), pg_temp.look(3), pg_temp.send(3, 1000)], array['OVER_CEILING', 'failed OVER_CEILING bound - cost -', 'OVER_CEILING'], 'refused, and closed');
select lives_ok(format('select pg_temp.run(%s)', run), 'another sheet') from generate_series(31, 32) as run;
select is(pg_temp.send(run, bound), 'OVER_CEILING', 'no price, no request') from (values (31, null), (32, 0)) as t(run, bound);

-- 4. A process that ends without a word: the next look of the affaire closes what it left.
select lives_ok(format('select pg_temp.run(%s)', run), 'another sheet') from generate_series(4, 6) as run;
select pg_temp.near(5);
select is(array[pg_temp.send(5), pg_temp.send(6), pg_temp.minutes(5)::text], array['send', 'send', '20'], 'two are sent, with the whole time of a call from then on');
select pg_temp.lapse(run) from generate_series(4, 5) as run;
select is((select replayed from pg_temp.start(2040, 4)), false, 'the sheet left can be asked again');
select is(array[pg_temp.look(4), pg_temp.look(5), pg_temp.look(6)],
  array['failed LAPSED bound - cost -', 'failed LOST bound 400 cost -', 'sent bound 400 cost -'], 'never sent, perhaps billed, and still waiting for its answer');
select is(array[pg_temp.send(4), pg_temp.finish(4, 'KEY', 0)::text, pg_temp.look(4)], array['LAPSED', 'true', 'failed LAPSED bound - cost -'], 'back too late, it sends nothing');
select is(array[pg_temp.finish(5, null, 90, 2)::text, pg_temp.look(5)], array['true', 'done bound 400 cost 90 2'], 'an answer that comes after all was paid: it is recorded');
select is(array[pg_temp.finish(6, 'LOST', null)::text, pg_temp.look(6)], array['true', 'failed LOST bound 400 cost -'], 'an unknown cost keeps the bound');
select is(array[pg_temp.finish(6, 'BUSY', 0)::text, pg_temp.finish(6, 'LOST', null)::text, pg_temp.look(6)], array['true', 'true', 'failed BUSY bound 400 cost 0'],
  'until it is known, once');
-- Nobody closed it: it closes itself.
select lives_ok(format('select pg_temp.run(%s)', run), 'another sheet') from generate_series(41, 43) as run;
select is(array[pg_temp.send(42), pg_temp.send(43)], array['send', 'send'], 'two are sent');
select pg_temp.lapse(run) from generate_series(41, 42) as run;
select is(array[pg_temp.send(41), pg_temp.look(41)], array['LAPSED', 'failed LAPSED bound - cost -'], 'a sheet too long to draw is not sent');
select is(array[pg_temp.send(42), pg_temp.look(42)], array['LOST', 'failed LOST bound 400 cost -'], 'asked again too late, it is not sent: it may have been');
select is(array[pg_temp.send(43, 401), pg_temp.look(43)], array['LOST', 'failed LOST bound 400 cost -'], 'nor for another request than the one recorded');

-- 5. What changes while the sheet is drawn (7), or before the same question is asked again after a lost response (70).
select lives_ok(format('select pg_temp.run(%s)', run), 'another sheet') from unnest(array[7, 70, 71]) as run;
select is(pg_temp.send(70), 'send', 'one is sent, and its process has not heard it');
create function pg_temp.sends() returns text[] language sql as $$ select array[pg_temp.send(7), pg_temp.send(70)] $$;
reset role;
savepoint before_changes;
update public.tenant_memberships set role = 'director' where user_id = pg_temp.fx(1) and tenant_id = pg_temp.fx(10);
select is(pg_temp.sends(), array['PAYER_NOT_ELIGIBLE', 'LOST'], 'who pays lost the right to: neither leaves');
select is(array[pg_temp.look(7), pg_temp.look(70)], array['failed PAYER_NOT_ELIGIBLE bound - cost -', 'failed LOST bound 400 cost -'], 'both are closed');
select is(array[pg_temp.finish(70, null, 90, 2)::text, pg_temp.look(70)], array['true', 'done bound 400 cost 90 2'], 'had it left after all, its answer is recorded');
rollback to savepoint before_changes;
update public.feature_flags set enabled = false where tenant_id = pg_temp.fx(10) and flag_key = 'TAKEOFF_MODULE_ENABLED';
select is(pg_temp.sends(), array['DISABLED', 'LOST'], 'the takeoff was turned off');
select throws_ok($$ select pg_temp.start(2000, 8) $$, '55000', 'TAKEOFF_LOOKS_DISABLED', 'nor does a look start');
rollback to savepoint before_changes;
update private.takeoff_sheet_look_activation set card_from = null, check_from = now();
select is(pg_temp.sends(), array['DISABLED', 'LOST'], 'the card was turned off');
select pg_temp.lapse(71);
select is((select replayed from pg_temp.start(2000, 7, kind => 'check')), false, 'the check has its own date, and does not wait for a card');
select is(pg_temp.look(71), 'failed LAPSED bound - cost -', 'it closes a card left behind too');
rollback to savepoint before_changes;
delete from public.plan_files where id = pg_temp.fx(100);
select is(pg_temp.sends(), array['PLAN_REPLACED', 'LOST'], 'a plan withdrawn: none of its pictures leaves');
select throws_ok($$ select pg_temp.start(2000, 8) $$, '55000', 'TAKEOFF_LOOKS_PLAN_REPLACED', 'nor does a look start');
rollback to savepoint before_changes;
insert into public.takeoff_object_books (project_id, tenant_id, revision, kinds, masks, updated_by)
values (pg_temp.fx(21), pg_temp.fx(10), 1, '[]', '[{"page":1}]', pg_temp.fx(1)), (pg_temp.fx(20), pg_temp.fx(10), 1, '[]', '[]', pg_temp.fx(1));
select is((select replayed from pg_temp.start(2011, 8)), false, 'a book that hides nothing, or that of another affaire, stops nothing');
update public.takeoff_object_books set masks = '[{"page":9}]' where project_id = pg_temp.fx(20);
select is(pg_temp.sends(), array['MASKED', 'LOST'], 'something was hidden in the affaire, on any plan');
select throws_ok($$ select pg_temp.start(2000, 9) $$, '55000', 'TAKEOFF_LOOKS_MASKED', 'nor does a look start');
rollback to savepoint before_changes;
select is(pg_temp.sends(), array['send', 'send'], 'nothing changed: they leave');
delete from private.takeoff_sheet_look_activation;
select is(array[pg_temp.finish(7, null, 90, 1)::text, pg_temp.look(7)], array['true', 'done bound 400 cost 90 1'], 'turned off meanwhile, its answer is still recorded');

-- What a member reads.
create function pg_temp.seen(member integer) returns bigint language plpgsql as $$
declare seen bigint;
begin
  perform set_config('request.jwt.claims', json_build_object('sub', pg_temp.fx(member), 'role', 'authenticated')::text, true);
  set local role authenticated;
  select count(l.result) into seen from public.takeoff_sheet_looks l;
  reset role;
  return seen;
end $$;
select is(pg_temp.seen(member), seen, who) from (values (1, 3::bigint, 'the owner of the affaire reads its results'), (3, 3, 'a director too, who starts none'),
  (4, 0, 'an engineer of another affaire does not'), (6, 0, 'nor a viewer'), (5, 0, 'another company reads nothing')) as t(member, seen, who);
select set_config('request.jwt.claims', json_build_object('sub', pg_temp.fx(1), 'role', 'authenticated')::text, true);
set local role authenticated;
select throws_ok(format('select %I from public.takeoff_sheet_looks', hidden), '42501', null, 'no member sees ' || hidden) from unnest(array['run_token', 'intent_key', 'answer']) as hidden;
select throws_ok(statement, '42501', null, 'nor writes directly: ' || statement)
from (values ('update public.takeoff_sheet_looks set state = ''done'''), ('delete from public.takeoff_sheet_looks'),
  ('insert into public.takeoff_sheet_looks (kind) values (''card'')')) as t(statement);
set local role service_role;
select throws_ok($$ update public.takeoff_sheet_looks set cost_nano_usd = 0 $$, '42501', null, 'nor the server');
reset role;

-- The affaire deleted takes its looks.
delete from public.estimate_projects where id = pg_temp.fx(20);
select is((select count(*) from public.takeoff_sheet_looks where tenant_id = pg_temp.fx(10)), 0::bigint, 'nothing is left of a deleted affaire');
select * from finish();
rollback;
