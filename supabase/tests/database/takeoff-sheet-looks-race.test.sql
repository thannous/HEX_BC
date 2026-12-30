-- The looks of Claude at a whole sheet (20261224155000_takeoff_sheet_looks.sql) across sessions: two calls that arrive at
-- once. The second always waits for the first, then sees what it did: one look for a double click, one for two windows, an
-- answer never lost to the start that closes its look. An affaire deleted meanwhile neither deadlocks nor leaves a look.
-- Isolation justified: these interleavings exist only across sessions. The first call is held in its transaction until
-- the second waits for it; the waits are bounded conditions. All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('0b5ecace-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create temp table race_connection as select format('host=%s port=%s dbname=%s user=postgres password=postgres',
  trim(split_part(current_setting('unix_socket_directories'), ',', 1)), current_setting('port'), current_database()) as connection;
-- race_setup writes the fixtures as the owner; race_a and race_b are two calls of the server.
select is(extensions.dblink_connect(name, (select connection from race_connection)), 'OK', name || ' connected')
from unnest(array['race_setup', 'race_a', 'race_b']) as name;

-- One member, five affaires, a plan in each.
select is(extensions.dblink_exec('race_setup', $setup$
begin;
create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('0b5ecace-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at) values (pg_temp.fx(1), 'regards-race@example.test', '{}', now());
update public.tenant_memberships set is_default = false where user_id = pg_temp.fx(1);
insert into public.tenants (id, name, slug) values (pg_temp.fx(10), 'Regards à deux (fictif)', 'test-regards-race');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default) values (pg_temp.fx(10), pg_temp.fx(1), 'admin', true);
insert into private.takeoff_sheet_look_activation (tenant_id, card_from) values (pg_temp.fx(10), now());
insert into public.estimate_projects (id, tenant_id, user_id, name) select pg_temp.fx(n), pg_temp.fx(10), pg_temp.fx(1), 'Fictive ' || n from generate_series(20, 24) as n;
insert into public.plan_sets (id, tenant_id, project_id, name) select pg_temp.fx(n + 20), pg_temp.fx(10), pg_temp.fx(n), 'Plans' from generate_series(20, 24) as n;
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
select pg_temp.fx(n + 80), pg_temp.fx(10), pg_temp.fx(n + 20), 'plan.pdf', concat_ws('/', pg_temp.fx(10), pg_temp.fx(n + 20), pg_temp.fx(n + 80), 'plan.pdf'),
  'application/pdf', 8, 9 from generate_series(20, 24) as n;
commit;
$setup$), 'COMMIT', 'five affaires with a plan');
select is(extensions.dblink_exec(name, 'set role service_role'), 'SET', name || ' runs as the server') from unnest(array['race_a', 'race_b']) as name;

create temp table race_pids (label text primary key, pid integer);
insert into race_pids select name, (select b.pid from extensions.dblink(name, 'select pg_backend_pid()') as b(pid integer))
from unnest(array['race_a', 'race_b']) as name;
create function pg_temp.waits_for(p_waiting text, p_holding text) returns boolean language plpgsql as $$
declare
  waiting integer := (select pid from race_pids where label = p_waiting);
  holding integer := (select pid from race_pids where label = p_holding);
begin
  for attempt in 1..400 loop
    if holding = any (pg_catalog.pg_blocking_pids(waiting)) then return true; end if;
    perform pg_catalog.pg_sleep(0.025);
  end loop;
  return false;
end;
$$;
-- The first call done but not committed, the second sent, the first committed once the second waits for it, after a last
-- statement if it has one: what each answered, or its refusal.
create function pg_temp.race(p_first text, p_second text, p_then text default null) returns text[] language plpgsql as $$
declare
  first text;
  second text;
begin
  perform extensions.dblink_exec('race_a', 'begin');
  select answer into first from extensions.dblink('race_a', p_first) as x(answer text);
  perform extensions.dblink_send_query('race_b', p_second);
  if not pg_temp.waits_for('race_b', 'race_a') then raise exception 'the second call did not wait for the first'; end if;
  if p_then is not null then select answer into first from extensions.dblink('race_a', p_then) as x(answer text); end if;
  perform extensions.dblink_exec('race_a', 'commit');
  for attempt in 1..400 loop
    exit when extensions.dblink_is_busy('race_b') = 0;
    perform pg_catalog.pg_sleep(0.025);
  end loop;
  select answer into second from extensions.dblink_get_result('race_b', false) as x(answer text);
  second := coalesce(second, substring(extensions.dblink_error_message('race_b') from 'ERROR: +([^\n]*)'));
  perform from extensions.dblink_get_result('race_b', false) as x(answer text);
  return array[first, second];
end;
$$;

create function pg_temp.start_sql(p_project integer, p_intent integer, p_page integer) returns text language sql as $$
  select format($start$select look_id || case when replayed then ' again' else '' end from public.start_takeoff_sheet_look(
    %L, %L, %L, %L, gen_random_uuid(), 'card', %L, repeat('a', 64), %s, '{"provider":"fictif","model":"fictif","effort":"medium"}', 1000, true)$start$,
    pg_temp.fx(10), pg_temp.fx(p_project), pg_temp.fx(1), pg_temp.fx(p_intent), pg_temp.fx(p_project + 80), p_page)
$$;
create function pg_temp.look(p_intent integer) returns public.takeoff_sheet_looks language sql as $$
  select * from public.takeoff_sheet_looks where intent_key = pg_temp.fx(p_intent)
$$;
create function pg_temp.send_sql(p_intent integer, p_bound integer default 400) returns text language sql as $$
  select format('select public.send_takeoff_sheet_look(%L, %L, %s, true)', l.id, l.run_token, p_bound) from pg_temp.look(p_intent) l
$$;
create function pg_temp.finish_sql(p_intent integer, p_cost integer default 90) returns text language sql as $$
  select format('select public.finish_takeoff_sheet_look(%L, %L, null, %s, 90, ''{}'', ''{}'')::text', l.id, l.run_token, p_cost) from pg_temp.look(p_intent) l
$$;
create function pg_temp.call(p_sql text) returns text language sql as $$ select answer from extensions.dblink('race_a', p_sql) as x(answer text) $$;
create function pg_temp.lapse(p_intent integer) returns text language sql as $$
  select extensions.dblink_exec('race_setup', format('update public.takeoff_sheet_looks set expires_at = now() where intent_key = %L', pg_temp.fx(p_intent)))
$$;

create temp table started as select pg_temp.race(pg_temp.start_sql(20, 501, 1), pg_temp.start_sql(20, 501, 1)) as answers;
select is((select answers[2] from started), (select answers[1] || ' again' from started), 'a double click starts one look');
select is((pg_temp.race(pg_temp.start_sql(20, 502, 2), pg_temp.start_sql(20, 503, 2)))[2], 'TAKEOFF_LOOKS_RUNNING', 'two windows: the sheet is asked once');

-- A look whose process went silent, closed by the start that follows it, in both orders.
select is(array[pg_temp.lapse(501), (pg_temp.race(pg_temp.start_sql(20, 504, 1), pg_temp.send_sql(501)))[2]], array['UPDATE 1', 'LAPSED'], 'closed before it was sent: it is not sent');
select is(array[pg_temp.call(pg_temp.send_sql(504)), pg_temp.lapse(504), (pg_temp.race(pg_temp.start_sql(20, 505, 1), pg_temp.finish_sql(504)))[2], (pg_temp.look(504)).state],
  array['send', 'UPDATE 1', 'true', 'done'], 'closed as lost, its answer is recorded all the same');
select is(array[pg_temp.call(pg_temp.send_sql(505)), pg_temp.lapse(505), (pg_temp.race(pg_temp.finish_sql(505), pg_temp.start_sql(20, 506, 1)))[1], (pg_temp.look(505)).state],
  array['send', 'UPDATE 1', 'true', 'done'], 'an answer recorded first is not called lost');
select is((pg_temp.look(506)).state, 'preparing', 'and the sheet is asked again');
select is(array[pg_temp.call(pg_temp.send_sql(506)), (pg_temp.race(pg_temp.finish_sql(506, 90), pg_temp.finish_sql(506, 91)))[2], (pg_temp.look(506)).cost_nano_usd::text],
  array['send', 'true', '90'], 'recorded twice at once, the first stays');
select is(pg_temp.race(pg_temp.send_sql(502), pg_temp.send_sql(502, 401)), array['send', 'LOST'], 'two requests at once: the first alone leaves');

-- An affaire deleted during a look, in both orders.
create function pg_temp.delete_sql(p_project integer) returns text language sql as $$
  select format('delete from public.estimate_projects where id = %L returning ''deleted''', pg_temp.fx(p_project))
$$;
select isnt(pg_temp.call(pg_temp.start_sql(p, i, 1)), null, 'a look in each affaire') from (values (20, 508), (21, 507)) as t(p, i);
select is(pg_temp.race(pg_temp.send_sql(508), pg_temp.delete_sql(20)), array['send', 'deleted'], 'deleted after the sending');
select is(pg_temp.race(pg_temp.delete_sql(21), pg_temp.send_sql(507)), array['deleted', 'LAPSED'], 'a sending after the deletion does not leave');
-- The deletion holds the affaire, the call arrives, then the deletion takes the looks: a call that held its look first would deadlock.
create function pg_temp.deleted_under(p_project integer, p_call text) returns text[] language sql as $$
  select pg_temp.race(format('select ''held'' from public.estimate_projects where id = %L for update', pg_temp.fx(p_project)), p_call, pg_temp.delete_sql(p_project))
$$;
select isnt(pg_temp.call(pg_temp.start_sql(p, i, 1)), null, 'a look in each affaire') from (values (22, 509), (23, 510), (24, 511)) as t(p, i);
select is(array[pg_temp.call(pg_temp.send_sql(510)), pg_temp.lapse(511)], array['send', 'UPDATE 1'], 'one sent, one to close');
select is(pg_temp.deleted_under(22, pg_temp.send_sql(509)), array['deleted', 'LAPSED'], 'deleted under a sending');
select is(pg_temp.deleted_under(23, pg_temp.finish_sql(510)), array['deleted', 'false'], 'under an end');
select is(pg_temp.deleted_under(24, pg_temp.start_sql(24, 512, 2)), array['deleted', 'TAKEOFF_LOOKS_FORBIDDEN'], 'under a start');
select is((select count(*) from public.takeoff_sheet_looks where tenant_id = pg_temp.fx(10)), 0::bigint, 'no look is left');

-- Clean the committed synthetic fixtures.
select is(extensions.dblink_exec('race_setup', $cleanup$
begin;
set local session_replication_role = replica;
do $clean$
declare
  fixture_tenants uuid[] := array(select tenant_id from public.tenant_memberships where user_id = pg_temp.fx(1));
  entry record;
begin
  for entry in select c.table_schema, c.table_name from information_schema.columns c join information_schema.tables t using (table_schema, table_name)
    where c.table_schema in ('public', 'private') and c.column_name = 'tenant_id' and t.table_type = 'BASE TABLE' and c.table_name <> 'audit_logs'
  loop
    execute format('delete from %I.%I where tenant_id = any ($1)', entry.table_schema, entry.table_name) using fixture_tenants;
  end loop;
  -- Those deletions write audit entries.
  delete from public.audit_logs where tenant_id = any (fixture_tenants);
  delete from public.tenants where id = any (fixture_tenants);
end
$clean$;
delete from public.profiles where id = pg_temp.fx(1);
delete from auth.users where id = pg_temp.fx(1);
commit;
$cleanup$), 'COMMIT', 'the fixtures are removed');
select is(extensions.dblink_disconnect(name), 'OK', name || ' disconnected') from unnest(array['race_setup', 'race_a', 'race_b']) as name;
select * from finish();
rollback;
