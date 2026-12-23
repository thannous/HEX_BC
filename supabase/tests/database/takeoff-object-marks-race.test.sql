-- « Compter les objets » (20261223064000_takeoff_object_marks.sql) across sessions: two servers, two tabs, a person who
-- decides, changes the book or deletes the affaire while the finds are published. The second always waits for the first,
-- then sees what it did: a find is proposed once, on the poste of the book, and never over a decision it did not see.
-- Isolation justified: these interleavings exist only across sessions. The first call is held in its transaction until
-- the second waits for it; the waits are bounded conditions. All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('0b7ecb00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create temp table race_connection as select format('host=%s port=%s dbname=%s user=postgres password=postgres',
  trim(split_part(current_setting('unix_socket_directories'), ',', 1)), current_setting('port'), current_database()) as connection;
-- race_setup writes the fixtures as the owner; race_a and race_b are two calls.
select is(extensions.dblink_connect(name, (select connection from race_connection)), 'OK', name || ' connected')
from unnest(array['race_setup', 'race_a', 'race_b']) as name;

-- An affaire of two counted postes, 301 and 302, and a reading of each of the pages 1 and 2 of its plan, ended.
select is(extensions.dblink_exec('race_setup', $setup$
begin;
create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('0b7ecb00-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at) values (pg_temp.fx(1), 'objets-reperes-race@example.test', '{}', now());
update public.tenant_memberships set is_default = false where user_id = pg_temp.fx(1);
insert into public.tenants (id, name, slug) values (pg_temp.fx(10), 'Repères à deux (fictif)', 'test-objets-reperes-race');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default) values (pg_temp.fx(10), pg_temp.fx(1), 'admin', true);
insert into public.feature_flags (tenant_id, flag_key, enabled) values (pg_temp.fx(10), 'TAKEOFF_MODULE_ENABLED', true)
on conflict (tenant_id, flag_key) do update set enabled = true;
insert into private.takeoff_object_reading_activation (tenant_id) values (pg_temp.fx(10));
insert into public.estimate_projects (id, tenant_id, user_id, name) values (pg_temp.fx(20), pg_temp.fx(10), pg_temp.fx(1), 'Fictive');
insert into public.plan_sets (id, tenant_id, project_id, name) values (pg_temp.fx(40), pg_temp.fx(10), pg_temp.fx(20), 'Plans');
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
values (pg_temp.fx(100), pg_temp.fx(10), pg_temp.fx(40), 'plan.pdf', concat_ws('/', pg_temp.fx(10), pg_temp.fx(40), pg_temp.fx(100), 'plan.pdf'), 'application/pdf', 8, 9);
set local session_replication_role = replica;
insert into public.takeoff_list_items (id, tenant_id, project_id, origin_kind, created_in_revision, created_by)
select pg_temp.fx(n), pg_temp.fx(10), pg_temp.fx(20), 'manual', 1, pg_temp.fx(1) from generate_series(301, 302) as n;
insert into public.takeoff_list_revisions (id, tenant_id, project_id, revision, cause, sources, item_count, content_sha256, gesture_sha256, intent_key, created_by)
values (pg_temp.fx(420), pg_temp.fx(10), pg_temp.fx(20), 1, 'item_added', '{}', 2, repeat('1', 64), repeat('a', 64), pg_temp.fx(1), pg_temp.fx(1));
insert into public.takeoff_list_revision_entries (revision_id, tenant_id, project_id, item_id, position, source_key, label, expected_unit, origin_kind, origin)
select pg_temp.fx(420), pg_temp.fx(10), pg_temp.fx(20), pg_temp.fx(n), n, 'manual:' || n, 'Poste ' || n, 'u', 'manual', '{"kind":"manual"}' from generate_series(301, 302) as n;
insert into public.takeoff_jobs (id, tenant_id, project_id, plan_set_id, level, status, created_by)
values (pg_temp.fx(500), pg_temp.fx(10), pg_temp.fx(20), pg_temp.fx(40), 'C', 'completed', pg_temp.fx(1));
-- What the deletion of an affaire takes the answers with.
insert into public.takeoff_item_answer_publications (job_id, tenant_id, project_id, launch_request_id, launch_unit_key, list_revision_id, result_id,
  exchange_version, prompt_version, pages, answer_count, unlisted_findings, content_sha256, attempt_sha256)
values (pg_temp.fx(500), pg_temp.fx(10), pg_temp.fx(20), pg_temp.fx(800), 'plan', pg_temp.fx(420), pg_temp.fx(801), 'v2', 'fictif', '{1,2}', 2, '[]', repeat('c', 64), repeat('d', 64));
insert into public.takeoff_item_answers (id, tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id, plan_logical_id, plan_generation,
  plan_content_sha256, outcome, searched_pages, unreadable_pages, reasons, reason_code, observation_count, contribution_count, reading_revision, content_sha256)
select pg_temp.fx(n + 1000), pg_temp.fx(10), pg_temp.fx(20), pg_temp.fx(500), pg_temp.fx(420), pg_temp.fx(n), pg_temp.fx(100), pg_temp.fx(100), '1', repeat('a', 64),
  'not_found', '{1,2}', '{}', '[{"code":"NOT_FOUND","by":"model","text":"Fictif","chunk_id":null}]', 'NOT_FOUND', 0, 0, 1, repeat('c', 64) from generate_series(301, 302) as n;
insert into public.takeoff_object_books (project_id, tenant_id, revision, kinds, masks, updated_by)
values (pg_temp.fx(20), pg_temp.fx(10), 1, format('[{"key":"vanne","label":"Vanne","itemId":"%s","enabled":true}]', pg_temp.fx(301))::jsonb, '[]', pg_temp.fx(1));
insert into public.takeoff_object_readings (id, tenant_id, project_id, plan_file_id, plan_logical_id, plan_content_sha256, page, page_width, page_height, book, book_revision,
  reader, mandate_id, launch_ceiling_nano_usd, ceiling_nano_usd, estimate_nano_usd, scope_stamp, state, intent_key, created_by, finished_at)
select pg_temp.fx(600 + page), pg_temp.fx(10), pg_temp.fx(20), pg_temp.fx(100), pg_temp.fx(100), repeat('a', 64), page, 1000, 500,
  '{"kinds":[{"key":"vanne","enabled":true}],"masks":[]}', 1, '{}', pg_temp.fx(700), 1, 1, 1, 'fictif', 'done', pg_temp.fx(600 + page), pg_temp.fx(1), now()
from generate_series(1, 2) as page;
commit;
$setup$), 'COMMIT', 'an affaire, its book and two sheets read');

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


-- The server's publication of one find, and the member's own session for their gestures.
create function pg_temp.publish_sql(p_answer integer, p_revision integer, p_rank integer, p_page integer default 1, p_elsewhere text default null) returns text language sql as $$
  select format('select public.publish_takeoff_object_marks(%L, %L, %L, %L)::text', pg_temp.fx(600 + p_page), pg_temp.fx(1),
    jsonb_build_array(jsonb_build_object('answer_id', pg_temp.fx(p_answer), 'revision', p_revision, 'elsewhere', p_elsewhere, 'marks', jsonb_build_array(jsonb_build_object(
      'kind', 'vanne', 'tile', 0, 'rank', p_rank, 'x', p_rank / 10.0, 'y', 0.5, 'question', false, 'confidence', 0.9)))),
    '{"version":1,"view_box":[0,0,1000,500],"rotation":0,"user_unit":1,"width":1000,"height":500}')
$$;
create function pg_temp.edit_sql(p_answer integer, p_revision integer, p_gestures jsonb) returns text language sql as $$
  select format('select ''edited'' from (select public.edit_takeoff_count_marks(%L, %L, gen_random_uuid(), %L, %L)) x', pg_temp.fx(10), pg_temp.fx(20),
    jsonb_build_object(pg_temp.fx(p_answer), p_revision), p_gestures)
$$;
create function pg_temp.save_sql(p_revision integer, p_item integer) returns text language sql as $$
  select format('select public.save_takeoff_object_book(%L, %L, %L, %s, %L, ''[]'')::text', pg_temp.fx(10), pg_temp.fx(20), pg_temp.fx(1), p_revision,
    jsonb_build_array(jsonb_build_object('key', 'vanne', 'label', 'Vanne', 'itemId', pg_temp.fx(p_item), 'enabled', true)))
$$;
create function pg_temp.as_role(p_name text, p_role text) returns void language plpgsql as $$
begin
  perform extensions.dblink_exec(p_name, 'set role ' || p_role);
  perform from extensions.dblink(p_name, format('select set_config(''request.jwt.claims'', %L, false)',
    jsonb_build_object('role', p_role, 'sub', pg_temp.fx(1)))) as x(answer text);
end $$;
select pg_temp.as_role(name, 'service_role') from unnest(array['race_a', 'race_b']) as name;
create function pg_temp.marks(p_answer integer) returns text language sql as $$
  select coalesce(string_agg(state, ' ' order by state), '') from public.takeoff_count_mark_attributions where answer_id = pg_temp.fx(p_answer)
$$;

select is(pg_temp.race(pg_temp.publish_sql(1301, 0, 1), pg_temp.publish_sql(1301, 0, 1)), array['', 'TAKEOFF_OBJECTS_MARKS_CHANGED'], 'two servers, two tabs, a double click');
select is(pg_temp.marks(1301), 'proposed', 'the find is proposed once');
select is(pg_temp.race(pg_temp.publish_sql(1301, 1, 2), pg_temp.publish_sql(1301, 1, 1, 2)), array['', 'TAKEOFF_OBJECTS_MARKS_CHANGED'], 'two sheets of one poste at once: the second is compared anew');
select is(pg_temp.marks(1301), 'proposed proposed', 'and wrote nothing');

-- The person changes the poste of the kind.
select is(pg_temp.race(pg_temp.save_sql(1, 302), pg_temp.publish_sql(1301, 2, 3)), array['2', 'TAKEOFF_OBJECTS_BOOK_CHANGED'], 'the book first: nothing goes to the poste left');
select is(pg_temp.race(pg_temp.publish_sql(1302, 0, 3,
  p_elsewhere => (select p.elsewhere_seal from public.read_takeoff_object_postes(pg_temp.fx(601)) p where p.item_id = pg_temp.fx(302))), pg_temp.save_sql(2, 301)), array['', '3'], 'the publication first: the book waits, then is saved');
select is(array[pg_temp.marks(1301), pg_temp.marks(1302)], array['removed removed', 'proposed'], 'one poste at a time');

-- The person decides.
select pg_temp.as_role('race_a', 'authenticated');
select is(pg_temp.race(pg_temp.edit_sql(1301, 3, jsonb_build_array(jsonb_build_object('op', 'verify', 'answer_id', pg_temp.fx(1301), 'pages', '[1]'::jsonb))), pg_temp.publish_sql(1301, 3, 4)),
  array['edited', 'TAKEOFF_OBJECTS_MARKS_CHANGED'], 'a page verified meanwhile is left alone');
select is(pg_temp.marks(1301), 'removed removed', 'as the person verified it');
select pg_temp.as_role('race_a', 'service_role'), pg_temp.as_role('race_b', 'authenticated');
select is(pg_temp.race(pg_temp.publish_sql(1301, 4, 5, 2), pg_temp.edit_sql(1301, 4, jsonb_build_array(jsonb_build_object('op', 'verify', 'answer_id', pg_temp.fx(1301), 'pages', '[2]'::jsonb)))),
  array['', 'TAKEOFF_MARKS_REVISION_CONFLICT'], 'a proposal that arrives first is seen before the page is verified');

-- The affaire deleted meanwhile, in both orders.
select pg_temp.as_role('race_a', 'postgres'), pg_temp.as_role('race_b', 'service_role');
select is((pg_temp.race(format('select ''held'' from public.estimate_projects where id = %L for update', pg_temp.fx(20)), pg_temp.publish_sql(1301, 5, 6, 2)))[2], '',
  'a publication takes the affaire first, as a deletion does');
select pg_temp.as_role('race_a', 'service_role'), pg_temp.as_role('race_b', 'postgres');
select is(pg_temp.race(pg_temp.publish_sql(1301, 6, 7, 2), format('delete from public.estimate_projects where id = %L returning ''deleted''', pg_temp.fx(20))), array['', 'deleted'], 'deleted after it');
select is((select count(*) from public.takeoff_count_marks where project_id = pg_temp.fx(20)), 0::bigint, 'its marks are gone too');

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
