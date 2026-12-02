begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('deb00000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

insert into auth.users (id, email, raw_user_meta_data)
select pg_temp.fx(n), 'decisions-budget-' || n || '@example.test', '{}'
from generate_series(1, 2) as n;
insert into public.tenants (id, name, slug)
values (pg_temp.fx(101), 'Entreprise fictive A', 'decisions-budget-test-a'),
       (pg_temp.fx(102), 'Entreprise fictive B', 'decisions-budget-test-b');
update public.tenant_memberships set is_default = false where user_id in (pg_temp.fx(1), pg_temp.fx(2));
insert into public.tenant_memberships (tenant_id, user_id, role, is_default)
values (pg_temp.fx(101), pg_temp.fx(1), 'engineer', true),
       (pg_temp.fx(101), pg_temp.fx(2), 'engineer', true),
       (pg_temp.fx(102), pg_temp.fx(1), 'engineer', false);

create function pg_temp.reserve(
  p_scope integer, p_tokens integer, p_user integer default 1,
  p_company integer default 101, p_usage text default 'assistant_cctp'
) returns jsonb language sql volatile as $$
  select public.reserve_decisions_budget(
    pg_temp.fx(p_company), pg_temp.fx(p_user), p_usage, pg_temp.fx(p_scope), p_tokens, 100, 150
  )
$$;

set local role service_role;
select throws_ok($$ select pg_temp.reserve(201, 1, 1, 102) $$, '42501', 'DECISIONS_BUDGET_TENANT_DENIED',
  'a service call is refused for a member’s inactive company context');
select set_config('test.decisions_first', (pg_temp.reserve(201, 100)->>'reservation_id'), true);
select ok(nullif(current_setting('test.decisions_first', true), '')::uuid is not null, 'the first request receives a reservation at the review ceiling');
select is(pg_temp.reserve(201, 1)->>'status', 'scope_limit',
  'an unsettled request still takes all of its review reserve');
select set_config('test.decisions_pending', (pg_temp.reserve(202, 50)->>'reservation_id'), true);
select ok(nullif(current_setting('test.decisions_pending', true), '')::uuid is not null,
  'a review refusal leaves the full remaining member balance for a second review');
select is(pg_temp.reserve(203, 1)->>'status', 'member_limit',
  'the member ceiling counts reservations across reviews');
reset role;

select is((select count(*) from private.decisions_budget_reservations
  where tenant_id = pg_temp.fx(101) and user_id = pg_temp.fx(1) and usage_key = 'assistant_cctp'),
  2::bigint, 'neither refusal wrote a reservation');

set local role service_role;
select ok(public.settle_decisions_budget(current_setting('test.decisions_first')::uuid, 30),
  'the successful first request settles');
select is(public.settle_decisions_budget(current_setting('test.decisions_first')::uuid, 0), false,
  'the same reservation cannot be settled a second time');
select set_config('test.decisions_failed', (pg_temp.reserve(203, 70)->>'reservation_id'), true);
select ok(nullif(current_setting('test.decisions_failed', true), '')::uuid is not null,
  'the previously refused review can reserve exactly the recovered balance');
select is(pg_temp.reserve(204, 1)->>'status', 'member_limit', 'the real 30 tokens remain charged after the repeat settlement');
select ok(public.settle_decisions_budget(current_setting('test.decisions_failed')::uuid),
  'a failed request closes without provider usage');
select is(pg_temp.reserve(203, 31)->>'status', 'scope_limit', 'the closed failure still counts its entire reserve');
select is(pg_temp.reserve(204, 1)->>'status', 'member_limit', 'the closed failure still counts for the member');
select is(pg_temp.reserve(201, 100, 2)->>'status', 'reserved', 'a second member of the same company has their own balance');
select is(pg_temp.reserve(201, 100, 1, 101, 'another_decisions_use')->>'status', 'reserved',
  'a different Decisions use has its own balance');
select set_config('test.decisions_zero', (pg_temp.reserve(201, 100, 1, 101, 'zero_usage')->>'reservation_id'), true);
select ok(public.settle_decisions_budget(current_setting('test.decisions_zero')::uuid, 0),
  'the server may settle a successful zero-token response');
select is(pg_temp.reserve(201, 100, 1, 101, 'zero_usage')->>'status', 'reserved',
  'a confirmed zero-token call restores the full review balance');
select ok(public.settle_decisions_budget(current_setting('test.decisions_pending')::uuid, 101),
  'settlement records provider usage above the estimate');
select is(pg_temp.reserve(202, 1)->>'status', 'scope_limit', 'a review over its estimate stays over budget');
reset role;

select is((select consumed_tokens from private.decisions_budget_reservations
  where id = current_setting('test.decisions_pending')::uuid), 101, 'the stored usage is the entire provider count');

-- The same member switches their active company, retaining a separate balance in each.
update public.tenant_memberships set is_default = false where user_id = pg_temp.fx(1) and tenant_id = pg_temp.fx(101);
update public.tenant_memberships set is_default = true where user_id = pg_temp.fx(1) and tenant_id = pg_temp.fx(102);

set local role service_role;
select is(pg_temp.reserve(201, 100, 1, 102)->>'status', 'reserved', 'the same member has a separate balance in their second company');
reset role;

update public.tenant_memberships set is_default = false where user_id = pg_temp.fx(1) and tenant_id = pg_temp.fx(102);
update public.tenant_memberships set is_default = true where user_id = pg_temp.fx(1) and tenant_id = pg_temp.fx(101);
set local role service_role;
select is(pg_temp.reserve(201, 71)->>'status', 'scope_limit',
  'switching back to the original company preserves its 30-token debit');
reset role;

-- The authenticated JWT and SQL role are those that PostgREST gives the member.
set local role service_role;
select set_config('test.decisions_acl', (pg_temp.reserve(201, 80, 1, 101, 'acl_fixture')->>'reservation_id'), true);
reset role;
select set_config('request.jwt.claim.sub', pg_temp.fx(1)::text, true);
select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.fx(1), 'role', 'authenticated')::text, true);
set local role authenticated;
select throws_ok($$ select public.settle_decisions_budget(current_setting('test.decisions_acl')::uuid, 0) $$,
  '42501', 'permission denied for function settle_decisions_budget', 'a member cannot report a zero-token settlement for their own reservation');
select throws_ok($$ select public.reserve_decisions_budget(
  'deb00000-0000-4000-8000-000000000101', 'deb00000-0000-4000-8000-000000000002',
  'assistant_cctp', 'deb00000-0000-4000-8000-000000000201', 1, 100, 150) $$,
  '42501', 'permission denied for function reserve_decisions_budget',
  'a member cannot reserve for a fellow member even with their correct company');
select throws_ok($$ select public.reserve_decisions_budget(
  'deb00000-0000-4000-8000-000000000102', 'deb00000-0000-4000-8000-000000000001',
  'assistant_cctp', 'deb00000-0000-4000-8000-000000000201', 1, 100, 150) $$,
  '42501', 'permission denied for function reserve_decisions_budget',
  'a member cannot reserve directly under another company');
select throws_ok($$ select public.reserve_decisions_budget(
  'deb00000-0000-4000-8000-000000000101', 'deb00000-0000-4000-8000-000000000001',
  'assistant_cctp', 'deb00000-0000-4000-8000-000000000201', 1, 100, 150) $$,
  '42501', 'permission denied for function reserve_decisions_budget',
  'a member cannot reserve directly with their own active identity either');
select throws_ok($$ update private.decisions_budget_reservations set reserved_tokens = 1
  where id = current_setting('test.decisions_acl')::uuid $$, '42501', null,
  'a member cannot reduce their own reservation directly');
select throws_ok($$ delete from private.decisions_budget_reservations
  where id = current_setting('test.decisions_acl')::uuid $$, '42501', null,
  'a member cannot delete their own reservation directly');
select throws_ok($$ select reserved_tokens from private.decisions_budget_reservations
  where tenant_id = 'deb00000-0000-4000-8000-000000000101'
    and user_id = 'deb00000-0000-4000-8000-000000000002' $$, '42501', null,
  'a member cannot read another member’s balance in the same company');
select throws_ok($$ select reserved_tokens from private.decisions_budget_reservations
  where tenant_id = 'deb00000-0000-4000-8000-000000000102'
    and user_id = 'deb00000-0000-4000-8000-000000000001' $$, '42501', null,
  'a member cannot read even their own balance in a different company');
reset role;
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '', true);

set local role anon;
select throws_ok($$ select public.reserve_decisions_budget(
  'deb00000-0000-4000-8000-000000000101', 'deb00000-0000-4000-8000-000000000001',
  'assistant_cctp', 'deb00000-0000-4000-8000-000000000201', 1, 100, 150) $$,
  '42501', 'permission denied for function reserve_decisions_budget', 'anon cannot reserve');
select throws_ok($$ select public.settle_decisions_budget(current_setting('test.decisions_acl')::uuid, 0) $$,
  '42501', 'permission denied for function settle_decisions_budget', 'anon cannot settle');
reset role;

set local role service_role;
select throws_ok($$ select reserved_tokens from private.decisions_budget_reservations $$,
  '42501', null, 'the backend key can only access the budget through the RPCs');
reset role;

-- Time advances for each reservation separately. Age fixtures instead of waiting.
insert into private.decisions_budget_reservations
  (id, tenant_id, user_id, usage_key, scope_id, reserved_tokens, reserved_at)
values (pg_temp.fx(301), pg_temp.fx(101), pg_temp.fx(1), 'window_fixture', pg_temp.fx(201), 95,
        clock_timestamp() - interval '121 minutes'),
       (pg_temp.fx(302), pg_temp.fx(101), pg_temp.fx(1), 'window_fixture', pg_temp.fx(201), 60,
        clock_timestamp() - interval '119 minutes');

set local role service_role;
select is(public.settle_decisions_budget(pg_temp.fx(301), 20), false, 'a late settlement cannot move an expired debit');
select is(pg_temp.reserve(201, 41, 1, 101, 'window_fixture')->>'status', 'scope_limit',
  'an abandoned reservation still charges its full reserve after 119 minutes');
select is(pg_temp.reserve(201, 40, 1, 101, 'window_fixture')->>'status', 'reserved',
  'the expired row leaves the window while the newer row still permits exactly 40 tokens');
select is(pg_temp.reserve(201, 1, 1, 101, 'window_fixture')->>'status', 'scope_limit',
  'expiry of the earliest entry did not reset the rest of the window');
reset role;

insert into private.decisions_budget_reservations (tenant_id, user_id, usage_key, scope_id, reserved_tokens, reserved_at)
select pg_temp.fx(101), pg_temp.fx(1), 'purge_fixture', pg_temp.fx(201), 10, clock_timestamp() - interval '1 day'
from generate_series(1, 257);
set local role service_role;
select pg_temp.reserve(201, 1);
reset role;
select is((select count(*) from private.decisions_budget_reservations where usage_key = 'purge_fixture'),
  1::bigint, 'one purge removes at most 256 of the oldest expired rows');
set local role service_role;
select pg_temp.reserve(201, 1);
reset role;
select is((select count(*) from private.decisions_budget_reservations where usage_key = 'purge_fixture'),
  0::bigint, 'the next purge removes the remaining expired row');

-- Separate server connections, with committed fixtures visible to both.
create temp table race_connection as select format('host=%s port=%s dbname=%s user=postgres password=postgres',
  trim(split_part(current_setting('unix_socket_directories'), ',', 1)), current_setting('port'), current_database()) as connection;
select extensions.dblink_connect(session.name, (select connection from race_connection))
from (values ('decisions_a'), ('decisions_b')) as session(name);
select extensions.dblink_exec('decisions_a', format($setup$
  insert into auth.users (id, email, raw_user_meta_data) values (%L, 'decisions-race@example.test', '{}')
$setup$, pg_temp.fx(3)));
create temp table race_backends as
select session.name, backend.pid
from (values ('decisions_a'), ('decisions_b')) as session(name)
cross join lateral extensions.dblink(session.name, 'select pg_backend_pid()') as backend(pid integer);

create function pg_temp.race_call(p_scope integer) returns text language sql stable as $$
  select format($call$select public.reserve_decisions_budget(
    (select tenant_id from public.tenant_memberships where user_id = %L and is_default),
    %L, 'race_fixture', %L, 100, 100, 150)->>'status'$call$, pg_temp.fx(3), pg_temp.fx(3), pg_temp.fx(p_scope))
$$;
select extensions.dblink_exec('decisions_a', 'begin');
select extensions.dblink_exec('decisions_a', 'set local role service_role');
select is((select status from extensions.dblink('decisions_a', pg_temp.race_call(201)) as result(status text)),
  'reserved', 'the first server reserves 100 and keeps its transaction open');
select extensions.dblink_exec('decisions_b', 'begin');
select extensions.dblink_exec('decisions_b', 'set local role service_role');
select extensions.dblink_send_query('decisions_b', pg_temp.race_call(202));

create function pg_temp.wait_for_reservation_lock() returns boolean language plpgsql as $$
declare
  first_pid integer := (select pid from race_backends where name = 'decisions_a');
  second_pid integer := (select pid from race_backends where name = 'decisions_b');
  deadline timestamptz := clock_timestamp() + interval '5 seconds';
begin
  while clock_timestamp() < deadline loop
    if first_pid = any(pg_blocking_pids(second_pid)) then
      return true;
    end if;
    if extensions.dblink_is_busy('decisions_b') = 0 then return false; end if;
    perform pg_sleep(0.025);
  end loop;
  return false;
end
$$;
select ok(pg_temp.wait_for_reservation_lock(), 'the second server waits on the first admission');
select extensions.dblink_exec('decisions_a', 'commit');
select is((select status from extensions.dblink_get_result('decisions_b') as result(status text)), 'member_limit',
  'the second server gets a fresh balance and refuses rather than exceeding 150');
select * from extensions.dblink_get_result('decisions_b') as drained(status text);
select extensions.dblink_exec('decisions_b', 'commit');
select is((select sum(reserved_tokens) from private.decisions_budget_reservations where user_id = pg_temp.fx(3)),
  100::bigint, 'only 100 tokens are reserved across the two reviews');

select extensions.dblink_exec('decisions_b', 'begin isolation level repeatable read');
select throws_ok(format('select * from extensions.dblink(%L, %L) as result(status text)',
  'decisions_b', pg_temp.race_call(202)), '0A000', 'DECISIONS_BUDGET_REQUIRES_READ_COMMITTED',
  'a repeatable snapshot is rejected to avoid a stale balance after waiting');
select extensions.dblink_exec('decisions_b', 'rollback');
select extensions.dblink_exec('decisions_a', format($cleanup$
  do $fixture$
  declare
    member_id uuid := %L;
    company_id uuid := (select id from public.tenants where slug = 'signup-' || member_id::text);
  begin
    delete from private.decisions_budget_reservations where user_id = member_id;
    delete from auth.users where id = member_id;
    delete from public.feature_flags where tenant_id = company_id;
    delete from public.estimate_rules where tenant_id = company_id;
    delete from public.audit_logs where tenant_id = company_id;
    delete from public.tenants where id = company_id;
  end
  $fixture$
$cleanup$, pg_temp.fx(3)));
select extensions.dblink_disconnect(session.name)
from (values ('decisions_a'), ('decisions_b')) as session(name);

-- A deletion removes the associated reservations immediately, even if traffic stops.
delete from public.tenant_memberships where tenant_id=pg_temp.fx(101) and user_id=pg_temp.fx(1);
select results_eq(
  $$select distinct tenant_id, user_id from private.decisions_budget_reservations
    where tenant_id in (pg_temp.fx(101), pg_temp.fx(102)) order by tenant_id, user_id$$,
  $$values (pg_temp.fx(101), pg_temp.fx(2)), (pg_temp.fx(102), pg_temp.fx(1))$$,
  'removing one membership erases its rows and preserves the other member and company');

insert into public.tenant_memberships (tenant_id, user_id, role, is_default)
values (pg_temp.fx(101), pg_temp.fx(1), 'engineer', true);
set local role service_role;
select is(pg_temp.reserve(201, 100)->>'status', 'reserved',
  'an admin reinvitation in the same window starts with a fresh balance');
reset role;

delete from auth.users where id=pg_temp.fx(1);
select results_eq(
  $$select distinct tenant_id, user_id from private.decisions_budget_reservations
    where tenant_id in (pg_temp.fx(101), pg_temp.fx(102)) order by tenant_id, user_id$$,
  $$values (pg_temp.fx(101), pg_temp.fx(2))$$,
  'deleting the account erases all its company balances and preserves the other member');

update public.tenant_memberships set is_default=false
where tenant_id=pg_temp.fx(101) and user_id=pg_temp.fx(2);
insert into public.tenant_memberships (tenant_id, user_id, role, is_default)
values (pg_temp.fx(102), pg_temp.fx(2), 'engineer', true);
set local role service_role;
select pg_temp.reserve(201, 100, 2, 102);
reset role;

delete from public.feature_flags where tenant_id=pg_temp.fx(101);
delete from public.estimate_rules where tenant_id=pg_temp.fx(101);
delete from public.audit_logs where tenant_id=pg_temp.fx(101);
delete from public.tenants where id=pg_temp.fx(101);
select results_eq(
  $$select tenant_id, user_id, reserved_tokens from private.decisions_budget_reservations
    where tenant_id in (pg_temp.fx(101), pg_temp.fx(102)) order by tenant_id, user_id$$,
  $$values (pg_temp.fx(102), pg_temp.fx(2), 100)$$,
  'deleting the company erases its balance and preserves the other company');

select * from finish();
rollback;
