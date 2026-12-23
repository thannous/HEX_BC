-- « Compter les objets » (20261223040000_takeoff_object_reading.sql) across sessions: two calls that arrive at once. The
-- second always waits for the first, then sees what it did: one reading for a double click, one process at a time, and
-- two zones reserved together never pass the ceiling. An affaire deleted meanwhile neither deadlocks nor leaves a call.
-- Isolation justified: these interleavings exist only across sessions. The first call is held in its transaction until
-- the second waits for it; the waits are bounded conditions. All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('0b7ece00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create temp table race_connection as select format('host=%s port=%s dbname=%s user=postgres password=postgres',
  trim(split_part(current_setting('unix_socket_directories'), ',', 1)), current_setting('port'), current_database()) as connection;
-- race_setup writes the fixtures as the owner; race_a and race_b are two calls of the server.
select is(extensions.dblink_connect(name, (select connection from race_connection)), 'OK', name || ' connected')
from unnest(array['race_setup', 'race_a', 'race_b']) as name;

-- One member, two affaires, the same plan opened in each.
select is(extensions.dblink_exec('race_setup', $setup$
begin;
create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('0b7ece00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at) values (pg_temp.fx(1), 'objets-race@example.test', '{}', now());
update public.tenant_memberships set is_default = false where user_id = pg_temp.fx(1);
insert into public.tenants (id, name, slug) values (pg_temp.fx(10), 'Objets à deux (fictif)', 'test-objets-race');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default) values (pg_temp.fx(10), pg_temp.fx(1), 'admin', true);
insert into private.takeoff_object_reading_activation (tenant_id) values (pg_temp.fx(10));
insert into public.estimate_projects (id, tenant_id, user_id, name) select pg_temp.fx(n), pg_temp.fx(10), pg_temp.fx(1), 'Fictive ' || n from generate_series(20, 21) as n;
insert into public.plan_sets (id, tenant_id, project_id, name) select pg_temp.fx(n + 20), pg_temp.fx(10), pg_temp.fx(n), 'Plans' from generate_series(20, 21) as n;
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
select pg_temp.fx(n + 80), pg_temp.fx(10), pg_temp.fx(n + 20), 'plan.pdf', concat_ws('/', pg_temp.fx(10), pg_temp.fx(n + 20), pg_temp.fx(n + 80), 'plan.pdf'),
  'application/pdf', 8, 9 from generate_series(20, 21) as n;
insert into public.takeoff_object_books (project_id, tenant_id, revision, kinds, masks, updated_by)
select pg_temp.fx(n), pg_temp.fx(10), 1, '[{"key":"vanne","enabled":true}]', '[]', pg_temp.fx(1) from generate_series(20, 21) as n;
set local session_replication_role = replica;
insert into public.takeoff_item_answers (id, tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id,
  plan_logical_id, plan_generation, plan_content_sha256, outcome, searched_pages, unreadable_pages, reasons, reason_code,
  observation_count, contribution_count, reading_revision, content_sha256)
select pg_temp.fx(n + 1000), pg_temp.fx(10), pg_temp.fx(n), pg_temp.fx(n + 1100), pg_temp.fx(1200), pg_temp.fx(1300), pg_temp.fx(n + 80),
  pg_temp.fx(n + 80), '1', repeat('a', 64), 'not_found', '{1}', '{}',
  '[{"code":"NOT_FOUND","by":"model","text":"Fictif","chunk_id":null}]', 'NOT_FOUND', 0, 0, 1, repeat('c', 64) from generate_series(20, 21) as n;
commit;
$setup$), 'COMMIT', 'two affaires with a plan opened and a book');
select is(extensions.dblink_exec(name, 'set role service_role'), 'SET', name || ' runs as the server') from unnest(array['race_a', 'race_b']) as name;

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
create temp table race_pids (label text primary key, pid integer);
insert into race_pids select name, (select b.pid from extensions.dblink(name, 'select pg_backend_pid()') as b(pid integer))
from unnest(array['race_a', 'race_b']) as name;
-- The first call done but not committed, the second sent, the first committed once the second waits for it: what each
-- answered, or its refusal.
create function pg_temp.race(p_first text, p_second text) returns text[] language plpgsql as $$
declare
  first text;
  second text;
begin
  perform extensions.dblink_exec('race_a', 'begin');
  select answer into first from extensions.dblink('race_a', p_first) as x(answer text);
  perform extensions.dblink_send_query('race_b', p_second);
  if not pg_temp.waits_for('race_b', 'race_a') then raise exception 'the second call did not wait for the first'; end if;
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

select is((select count(*) from extensions.dblink('race_a', format($$select public.seal_takeoff_api_mandate(%L, %L, %L, %L,
  jsonb_build_object('connectionId', %L, 'connectionVersion', 1, 'maxTokens', null, 'maxNanoUsd', 1000, 'model', 'fictif',
    'reasoningEffort', 'medium', 'hostId', 'urn:uuid:' || %L))::text$$, pg_temp.fx(project + 3000), pg_temp.fx(10), pg_temp.fx(project), pg_temp.fx(1), pg_temp.fx(9), pg_temp.fx(99)))
  as x(answer text)), 1::bigint, 'a ceiling sealed') from generate_series(20, 21) as project;
create function pg_temp.start_sql(p_project integer, p_intent integer, p_page integer) returns text language sql as $$
  select format($start$select reading_id || case when replayed then ' again' else '' end from public.start_takeoff_object_reading(
    %L, %L, %L, %L, %L, %L, repeat('a', 64), %s, 2384.5, 1684, 1, '{"provider":"fictif","model":"fictif","effort":"medium"}',
    '[{"tile":0,"frame":[0,0,0.5,1],"denominator":50,"state":"waiting"},{"tile":1,"frame":[0.5,0,1,1],"denominator":50,"state":"waiting"}]',
    100, true)$start$, pg_temp.fx(10), pg_temp.fx(p_project), pg_temp.fx(1), pg_temp.fx(p_intent), pg_temp.fx(p_project + 3000), pg_temp.fx(p_project + 80), p_page)
$$;
create function pg_temp.reading(p_intent integer) returns public.takeoff_object_readings language sql as $$
  select * from public.takeoff_object_readings where intent_key = pg_temp.fx(p_intent)
$$;
create function pg_temp.reserve_sql(p_intent integer, p_tile integer, p_bound integer) returns text language sql as $$
  select format('select coalesce(reason, ''GO'') from public.reserve_takeoff_object_tile(%L, %L, %s, true, %s, 10)', r.id, r.lease_token, p_tile, p_bound)
  from pg_temp.reading(p_intent) r
$$;
create function pg_temp.reserved(p_reading uuid) returns bigint[] language sql as $$
  select array[count(*), coalesce(sum(bound_nano_usd), 0)::bigint] from private.takeoff_api_calls where scope_id = p_reading
$$;

create temp table started as select answers from pg_temp.race(pg_temp.start_sql(20, 501, 1), pg_temp.start_sql(20, 501, 1)) as answers;
select is((select answers[2] from started), (select answers[1] || ' again' from started), 'a double click starts one reading');
select is((pg_temp.race(pg_temp.start_sql(20, 502, 2), pg_temp.start_sql(20, 503, 2)))[2], 'TAKEOFF_OBJECTS_RUNNING', 'two windows: the sheet is read once');

select is(pg_temp.race(pg_temp.reserve_sql(501, 0, 600), pg_temp.reserve_sql(501, 1, 600)), array['GO', 'CAPACITY_HELD'], 'two zones at once do not pass the ceiling');
select is(pg_temp.reserved((pg_temp.reading(501)).id), '{1,600}', 'one call is reserved');
select is(pg_temp.race(pg_temp.reserve_sql(502, 0, 300), pg_temp.reserve_sql(502, 0, 300)), array['GO', 'IN_FLIGHT'], 'one zone at once is sent once');
select is(pg_temp.reserved((pg_temp.reading(502)).id), '{1,300}', 'and reserved once');

select is(pg_temp.race(format('select public.stop_takeoff_object_reading(%L, %L)::text', (pg_temp.reading(502)).id, pg_temp.fx(1)), pg_temp.reserve_sql(502, 1, 300)),
  array['', 'STOPPED'], 'a stop holds the zone that was about to leave');
select is(extensions.dblink_exec('race_setup', format('update public.takeoff_object_readings set lease_expires_at = now() where tenant_id = %L', pg_temp.fx(10))),
  'UPDATE 2', 'the process that read both sheets has ended');
create function pg_temp.claim_sql(p_intent integer) returns text language sql as $$
  select format('select public.claim_takeoff_object_reading(%L, %L)::text', (pg_temp.reading(p_intent)).id, pg_temp.fx(1))
$$;
create temp table old_lease as select (pg_temp.reading(501)).lease_token as token;
create temp table claimed as select pg_temp.race(pg_temp.claim_sql(501), pg_temp.claim_sql(501)) as answers;
select is((select answers[2] from claimed), 'TAKEOFF_OBJECTS_RUNNING', 'a dead lease is taken once');
select is((pg_temp.reading(501)).lease_token::text, (select answers[1] from claimed), 'by the first');
select isnt((pg_temp.reading(501)).lease_token, (select token from old_lease), 'under a new lease');
select is((pg_temp.race(pg_temp.start_sql(20, 505, 2), pg_temp.claim_sql(502)))[2], 'TAKEOFF_OBJECTS_RUNNING', 'a sheet read anew is not resumed beside it');

select is(pg_temp.race(format('select public.save_takeoff_object_book(%L, %L, %L, 1, ''[]'', ''[]'')::text', pg_temp.fx(10), pg_temp.fx(20), pg_temp.fx(1)),
    format('select public.save_takeoff_object_book(%L, %L, %L, 1, ''[{"key":"wc"}]'', ''[]'')::text', pg_temp.fx(10), pg_temp.fx(20), pg_temp.fx(1))),
  array['2', 'TAKEOFF_OBJECTS_BOOK_STALE'], 'two books saved at once: the second is told');

-- An affaire deleted during a reading, in both orders.
create temp table deleted_readings as select r.id from public.takeoff_object_readings r where r.tenant_id = pg_temp.fx(10);
create function pg_temp.delete_sql(p_project integer) returns text language sql as $$
  select format('delete from public.estimate_projects where id = %L returning ''deleted''', pg_temp.fx(p_project))
$$;
select is((pg_temp.race(format('select ''held'' from public.estimate_projects where id = %L for update', pg_temp.fx(20)), pg_temp.reserve_sql(505, 0, 100)))[2], 'GO',
  'a call takes the affaire before its reading, as a deletion does: neither can hold what the other waits for');
select is(pg_temp.race(pg_temp.reserve_sql(501, 1, 100), pg_temp.delete_sql(20)), array['GO', 'deleted'], 'deleted after the reservation');
select is((select sum((pg_temp.reserved(id))[1]) from deleted_readings), 0::numeric, 'its calls are gone too');
select is((select count(*) from extensions.dblink('race_a', pg_temp.start_sql(21, 504, 1)) as x(answer text)), 1::bigint, 'the other affaire is being read');
select is(pg_temp.race(pg_temp.delete_sql(21), pg_temp.reserve_sql(504, 0, 100)), array['deleted', 'TAKEOFF_OBJECTS_NOT_FOUND'], 'a reservation after the deletion finds nothing');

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
