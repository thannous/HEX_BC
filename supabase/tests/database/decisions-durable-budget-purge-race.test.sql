-- A pauses inside its purge after sampling the purge clock. B then expires
-- A's oldest admission before A reads its balance.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create temp table purge_sessions as
select name, format('host=%s port=%s dbname=%s user=postgres password=postgres',
  trim(split_part(current_setting('unix_socket_directories'), ',', 1)), current_setting('port'), current_database()) as connection
from (values ('purge_a'), ('purge_b')) as s(name);
select dblink_connect(name, connection) from purge_sessions;

select dblink_exec('purge_b', $setup$
  set statement_timeout = '20s';

  insert into auth.users (id, email, raw_user_meta_data)
  values ('deb10000-0000-4000-8000-000000000001', 'decisions-purge-a@example.test', '{}'),
         ('deb10000-0000-4000-8000-000000000002', 'decisions-purge-b@example.test', '{}');

  create function private.test_pause_decisions_purge() returns trigger
  language plpgsql set search_path = '' as $body$
  begin
    perform pg_catalog.pg_advisory_xact_lock(74519, 2);
    return old;
  end;
  $body$;

  create trigger test_pause_decisions_purge before delete on private.decisions_budget_reservations
  for each row when (old.usage_key = 'purge_gate' and current_setting('application_name') = 'decisions-purge-a')
  execute function private.test_pause_decisions_purge();

  insert into private.decisions_budget_reservations
    (tenant_id, user_id, usage_key, scope_id, reserved_tokens, reserved_at)
  select tenant_id, user_id, 'purge_gate', 'deb10000-0000-4000-8000-000000000201', 1,
    clock_timestamp() - interval '3 hours'
  from public.tenant_memberships where user_id='deb10000-0000-4000-8000-000000000001' and is_default;
$setup$);
select dblink_exec('purge_a', $settings$
  set application_name = 'decisions-purge-a';
  set statement_timeout = '20s';
  set role service_role;
$settings$);

create function pg_temp.reserve_purge_race(actor uuid) returns text language sql immutable as $$
  select format($call$select public.reserve_decisions_budget(
    (select tenant_id from public.tenant_memberships where user_id = %L and is_default),
    %L, 'purge_race', 'deb10000-0000-4000-8000-000000000201', 100, 100, 100)$call$, actor, actor)
$$;

create function pg_temp.await_purge_gate() returns boolean language plpgsql as $$
declare
  deadline timestamptz := clock_timestamp() + interval '4 seconds';
begin
  while clock_timestamp() < deadline loop
    if exists (
      select 1 from pg_locks
      where locktype = 'advisory' and classid = 74519 and objid = 2 and objsubid = 2
        and not granted and pg_backend_pid() = any(pg_blocking_pids(pid))
    ) then return true; end if;
    if dblink_is_busy('purge_a') = 0 then return false; end if;
    perform pg_sleep(0.02);
  end loop;
  return false;
end
$$;

select pg_advisory_lock(74519, 2);
create temp table purge_race_admissions as
select id, reserved_at, reserved_tokens from dblink('purge_b', $seed$
  insert into private.decisions_budget_reservations
    (tenant_id, user_id, usage_key, scope_id, reserved_tokens, reserved_at)
  select tenant_id, user_id, 'purge_race', 'deb10000-0000-4000-8000-000000000201', 100,
    clock_timestamp() - interval '2 hours' + interval '5 seconds'
  from public.tenant_memberships where user_id='deb10000-0000-4000-8000-000000000001' and is_default
  returning id, reserved_at, reserved_tokens
$seed$) as debit(id uuid, reserved_at timestamptz, reserved_tokens integer);
select dblink_send_query('purge_a', pg_temp.reserve_purge_race('deb10000-0000-4000-8000-000000000001'));
select ok(pg_temp.await_purge_gate() and clock_timestamp() < (select reserved_at + interval '2 hours' from purge_race_admissions),
  'A reaches the purge gate before its earlier admission expires');

-- Advance only to the fixture's expiry boundary while A is held at the gate.
do $$
declare
  expiry timestamptz := (select reserved_at + interval '2 hours' from purge_race_admissions);
begin
  while clock_timestamp() < expiry loop
    perform pg_sleep(least(0.02, greatest(0, extract(epoch from expiry - clock_timestamp()))));
  end loop;
end
$$;
select dblink_exec('purge_b', 'set role service_role');
select is((select result->>'status' from dblink('purge_b', pg_temp.reserve_purge_race(
  'deb10000-0000-4000-8000-000000000002')) as reply(result jsonb)),
  'reserved', 'B admits a different member while A is paused');
select dblink_exec('purge_b', 'reset role');
-- Read through B so the TAP transaction does not hold a table lock when B drops the trigger.
select is((select remaining from dblink('purge_b', format(
  'select count(*) from private.decisions_budget_reservations where id=%L', (select id from purge_race_admissions)
)) as result(remaining bigint)), 0::bigint, 'B commits the purge of A’s previous admission');
select pg_advisory_unlock(74519, 2);

create temp table purge_race_reply as
select result from dblink_get_result('purge_a') as reply(result jsonb);
select * from dblink_get_result('purge_a') as drained(result jsonb);
select is((select result->>'status' from purge_race_reply), 'reserved', 'A admits after B has committed');
insert into purge_race_admissions
select id, reserved_at, reserved_tokens from dblink('purge_b', format(
  'select id, reserved_at, reserved_tokens from private.decisions_budget_reservations where id=%L',
  (select result->>'reservation_id' from purge_race_reply)
)) as debit(id uuid, reserved_at timestamptz, reserved_tokens integer);
select ok((select max(reserved_at) - min(reserved_at) >= interval '2 hours' from purge_race_admissions),
  'A stores a timestamp outside the previous admission’s two-hour window');
select is((select max(used) from (
  select (select sum(r.reserved_tokens) from purge_race_admissions r
          where r.reserved_at > ending.reserved_at - interval '2 hours'
            and r.reserved_at <= ending.reserved_at) as used
  from purge_race_admissions ending
) as windows), 100::bigint, 'no rolling two-hour window admits more than the 100-token ceiling');

select dblink_exec('purge_b', $cleanup$
  drop trigger test_pause_decisions_purge on private.decisions_budget_reservations;
  drop function private.test_pause_decisions_purge();
  do $fixture$
  declare
    actors uuid[] := array[
      'deb10000-0000-4000-8000-000000000001', 'deb10000-0000-4000-8000-000000000002'
    ]::uuid[];
    companies uuid[] := (select array_agg(tenant_id) from public.tenant_memberships
      where user_id = any(actors) and is_default);
  begin
    delete from private.decisions_budget_reservations where user_id = any(actors);
    delete from auth.users where id = any(actors);
    delete from public.feature_flags where tenant_id = any(companies);
    delete from public.estimate_rules where tenant_id = any(companies);
    delete from public.audit_logs where tenant_id = any(companies);
    delete from public.tenants where id = any(companies);
  end
  $fixture$;
$cleanup$);
select dblink_disconnect(name) from purge_sessions;
select * from finish();
rollback;
