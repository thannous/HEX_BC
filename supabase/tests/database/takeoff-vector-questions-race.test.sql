-- One answer over several sheets (20261224041620_takeoff_vector_questions.sql) across sessions: two members, two tabs, a
-- colour said on one of the sheets meanwhile. The second always waits for the first, then sees what it did: never two words
-- on a pen, never half of an answer, and never a deadlock whatever the order the sheets are named in.
-- Isolation justified: these interleavings exist only across sessions. The first call is held in its transaction until the
-- second waits for it; the waits are bounded conditions. All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('7e7a0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create temp table race_connection as select format('host=%s port=%s dbname=%s user=postgres password=postgres',
  trim(split_part(current_setting('unix_socket_directories'), ',', 1)), current_setting('port'), current_database()) as connection;
select is(extensions.dblink_connect(name, (select connection from race_connection)), 'OK', name || ' connected')
from unnest(array['race_setup', 'race_a', 'race_b']) as name;

-- Two members of one affaire and three sheets of one reading.
select is(extensions.dblink_exec('race_setup', $setup$
begin;
create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('7e7a0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
insert into auth.users (id, email, raw_user_meta_data) select pg_temp.fx(n), 'questions-race-' || n || '@example.test', '{}' from generate_series(1, 2) n;
update public.tenant_memberships set is_default = false where user_id in (pg_temp.fx(1), pg_temp.fx(2));
insert into public.tenants (id, name, slug) values (pg_temp.fx(10), 'Questions à deux (fictif)', 'test-questions-race');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default) select pg_temp.fx(10), pg_temp.fx(n), 'admin', true from generate_series(1, 2) n;
insert into public.estimate_projects (id, tenant_id, user_id, name) values (pg_temp.fx(20), pg_temp.fx(10), pg_temp.fx(1), 'Fictive');
insert into public.plan_sets (id, tenant_id, project_id, name) values (pg_temp.fx(40), pg_temp.fx(10), pg_temp.fx(20), 'Plans');
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
values (pg_temp.fx(100), pg_temp.fx(10), pg_temp.fx(40), 'plan.pdf', concat_ws('/', pg_temp.fx(10), pg_temp.fx(40), pg_temp.fx(100), 'plan.pdf'), 'application/pdf', 8, 3);
set local session_replication_role = replica;
insert into public.takeoff_jobs (id, tenant_id, project_id, plan_set_id, level, status, created_by, source_file_path)
values (pg_temp.fx(500), pg_temp.fx(10), pg_temp.fx(20), pg_temp.fx(40), 'C', 'completed', pg_temp.fx(1), 'fictif.pdf');
set local session_replication_role = origin;
insert into public.takeoff_results (id, tenant_id, job_id) values (pg_temp.fx(501), pg_temp.fx(10), pg_temp.fx(500));
insert into public.takeoff_vector_pages (id, tenant_id, job_id, result_id, plan_file_id, source_page, reading, schema_version)
select pg_temp.fx(600 + n), pg_temp.fx(10), pg_temp.fx(500), pg_temp.fx(501), pg_temp.fx(100), n, '{"scale":{"status":"verified"}}', 1 from generate_series(1, 3) n;
commit;
$setup$), 'COMMIT', 'two members and three sheets');

create temp table race_pids (label text primary key, pid integer);
insert into race_pids select name, (select b.pid from extensions.dblink(name, 'select pg_backend_pid()') as b(pid integer)) from unnest(array['race_a', 'race_b']) as name;
create function pg_temp.waits() returns boolean language plpgsql as $$
begin
  for attempt in 1..400 loop
    if (select pid from race_pids where label = 'race_a') = any (pg_catalog.pg_blocking_pids((select pid from race_pids where label = 'race_b'))) then return true; end if;
    perform pg_catalog.pg_sleep(0.025);
  end loop;
  return false;
end;
$$;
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
  if not pg_temp.waits() then raise exception 'the second call did not wait for the first'; end if;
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
create function pg_temp.answer_sql(actor integer, answer text, seen text, variadic pages integer[]) returns text language sql as $$
  select format('select public.answer_takeoff_vector_question(%L, %L, %L, %L, %L, %L) ->> ''changed''', pg_temp.fx(10), pg_temp.fx(500), pg_temp.fx(actor), answer, seen,
    (select jsonb_agg(jsonb_build_object('page', pg_temp.fx(600 + page), 'groups', jsonb_build_array('c:#c000c0|w:0.5|d:')) order by rank) from unnest(pages) with ordinality as named(page, rank)))
$$;
create function pg_temp.said() returns text language sql as $$
  select string_agg(source_page || ' ' || network, ', ' order by source_page) from takeoff_internal.vector_correspondences where plan_file_id = pg_temp.fx(100) and removed_at is null
$$;
select is(extensions.dblink_exec(name, 'set role service_role'), 'SET', name || ' is the server') from unnest(array['race_a', 'race_b']) as name;

select is(pg_temp.race(pg_temp.answer_sql(1, 'EF', null, 1, 2, 3), pg_temp.answer_sql(1, 'EF', null, 3, 2, 1)), array['3', '0'], 'a double click, the sheets in the other order');
select is(pg_temp.said(), '1 EF, 2 EF, 3 EF', 'one word a sheet');
select is(pg_temp.race(pg_temp.answer_sql(1, 'autre', 'EF', 2), pg_temp.answer_sql(2, 'EU', 'EF', 1, 2, 3)), array['1', 'TAKEOFF_VECTOR_QUESTION_CHANGED'], 'two members at once: the second is asked to look again');
select is(pg_temp.said(), '1 EF, 2 autre, 3 EF', 'and wrote on no sheet');
select is(pg_temp.race(format('select public.save_takeoff_vector_correspondence(%L, %L, %L, %L, %L, %L, %L) ->> ''network''', pg_temp.fx(10), pg_temp.fx(500), pg_temp.fx(602), pg_temp.fx(1),
  'c:#c000c0|w:0.5|d:', 'ECS', array(select id from takeoff_internal.vector_correspondences where plan_file_id = pg_temp.fx(100) and source_page = 2 and removed_at is null)), pg_temp.answer_sql(2, null, 'autre', 2)), array['ECS', 'TAKEOFF_VECTOR_QUESTION_CHANGED'], 'a colour said meanwhile is not withdrawn unseen');
select is(pg_temp.race(pg_temp.answer_sql(1, 'EP', 'EF', 3, 1), format('delete from public.takeoff_vector_pages where id = %L returning ''cleared''', pg_temp.fx(601))), array['2', 'cleared'],
  'a reading cleared meanwhile waits for the answer');
select is(pg_temp.said(), '1 EP, 2 ECS, 3 EP', 'which stays with the plan');
select is((select count(*) from takeoff_internal.vector_correspondences where plan_file_id = pg_temp.fx(100) and removed_at is null and network = 'EP' and vector_page_id is null), 1::bigint,
  'though its reading is gone');

-- Clean the committed synthetic fixtures.
select is(extensions.dblink_exec('race_setup', $cleanup$
begin;
set local session_replication_role = replica;
do $clean$
declare
  fixture_tenants uuid[] := array(select tenant_id from public.tenant_memberships where user_id in (pg_temp.fx(1), pg_temp.fx(2)));
  entry record;
begin
  for entry in select c.table_schema, c.table_name from information_schema.columns c join information_schema.tables t using (table_schema, table_name)
    where c.table_schema in ('public', 'private', 'takeoff_internal') and c.column_name = 'tenant_id' and t.table_type = 'BASE TABLE' and c.table_name <> 'audit_logs'
  loop
    execute format('delete from %I.%I where tenant_id = any ($1)', entry.table_schema, entry.table_name) using fixture_tenants;
  end loop;
  -- Those deletions write audit entries.
  if to_regclass('public.audit_logs') is not null then delete from public.audit_logs where tenant_id = any (fixture_tenants); end if;
  delete from public.tenants where id = any (fixture_tenants);
end
$clean$;
delete from public.profiles where id in (pg_temp.fx(1), pg_temp.fx(2));
delete from auth.users where id in (pg_temp.fx(1), pg_temp.fx(2));
commit;
$cleanup$), 'COMMIT', 'the fixtures are removed');
select is(extensions.dblink_disconnect(name), 'OK', name || ' disconnected') from unnest(array['race_setup', 'race_a', 'race_b']) as name;
select * from finish();
rollback;
