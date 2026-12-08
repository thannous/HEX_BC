-- Hand measures on a plan, storage (20261207230518_takeoff_plan_traces.sql): the tracés across sessions.
-- 1. The same intention key on two pages at once (a key reused for another content): the second command waits at the
--    key for the first, then is refused (TAKEOFF_TRACES_INTENT_CONFLICT); nothing of it is written.
-- 2. Two adds of one identity on two pages at once: the second waits at the tracé's key, then is refused
--    (TAKEOFF_TRACES_TRACE_CONFLICT), never a raw unique violation; nothing of it is written.
-- 3. A send holds the affaire when a command arrives: the command waits, then reads the poste's plan sent and is refused
--    (TAKEOFF_TRACES_PLAN_SENT); nothing of it is written.
-- 4. Access removed while a command waits for another on the same page: the right is checked again after the wait, and
--    the command is refused (TAKEOFF_TRACES_FORBIDDEN); nothing of it is written.
-- Isolation justified: these interleavings exist only across sessions, which no journey drives deterministically. Each
-- held transaction is stopped at a named point; the waits are bounded conditions. Seeds the command only reads (the
-- postes, a reading's answers, its takeoff, a send's part) are written in replica mode. All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('d6b00000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create temp table race_connection as select format('host=%s port=%s dbname=%s user=postgres password=postgres',
  trim(split_part(current_setting('unix_socket_directories'), ',', 1)), current_setting('port'), current_database()) as connection;
-- race_setup writes and commits the fixtures; race_a and race_b are two members' servers, or a member's and a send.
select is(extensions.dblink_connect(session.name, (select connection from race_connection)), 'OK', format('%s connected', session.name))
from (values ('race_setup'), ('race_a'), ('race_b')) as session(name);

-- Affaire 20 of the engineer who owns it (1), with the tenant's admin (2); its plan 100 of 9 pages, read on page 2 for its
-- postes 300 and 301 by takeoff 1000.
select is(extensions.dblink_exec('race_setup', $setup$
begin;
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
  created_at, updated_at, confirmation_token, email_change, email_change_token_new, recovery_token)
select '00000000-0000-0000-0000-000000000000', ('d6b00000-0000-4000-8000-00000000000' || n)::uuid, 'authenticated', 'authenticated',
  'plan-traces-race-' || n || '@example.test', '', now(), '{}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', ''
from generate_series(1, 2) as n;
update public.tenant_memberships set role = 'engineer' where user_id = 'd6b00000-0000-4000-8000-000000000001';
update public.tenant_memberships set is_default = false where user_id = 'd6b00000-0000-4000-8000-000000000002';
insert into public.tenant_memberships (tenant_id, user_id, role, is_default)
select m.tenant_id, 'd6b00000-0000-4000-8000-000000000002', 'admin', true from public.tenant_memberships m
where m.user_id = 'd6b00000-0000-4000-8000-000000000001' and m.is_default;
insert into public.estimate_projects (id, tenant_id, user_id, name, is_archived)
select 'd6b00000-0000-4000-8000-000000000020', m.tenant_id, m.user_id, 'Affaire de tracés en concurrence (fictive)', false
from public.tenant_memberships m where m.user_id = 'd6b00000-0000-4000-8000-000000000001' and m.is_default;
insert into public.plan_sets (id, tenant_id, project_id, name)
select 'd6b00000-0000-4000-8000-000000000040', p.tenant_id, p.id, 'Plans du dossier'
from public.estimate_projects p where p.id = 'd6b00000-0000-4000-8000-000000000020';
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
select 'd6b00000-0000-4000-8000-000000000100', s.tenant_id, s.id, 'plan-1.pdf',
  concat_ws('/', s.tenant_id, s.id, 'd6b00000-0000-4000-8000-000000000100', 'plan-1.pdf'), 'application/pdf', 8, 9
from public.plan_sets s where s.id = 'd6b00000-0000-4000-8000-000000000040';
set local session_replication_role = replica;
insert into public.takeoff_list_items (id, tenant_id, project_id, origin_kind, created_in_revision, created_by)
select ('d6b00000-0000-4000-8000-000000000' || i)::uuid, p.tenant_id, p.id, 'manual', 1, p.user_id
from unnest(array[300, 301]) i join public.estimate_projects p on p.id = 'd6b00000-0000-4000-8000-000000000020';
insert into public.takeoff_jobs (id, tenant_id, project_id, plan_set_id, level, status, source_file_name, created_by)
select 'd6b00000-0000-4000-8000-000000001000', p.tenant_id, p.id, 'd6b00000-0000-4000-8000-000000000040', 'C', 'completed',
  'plan-1.pdf', p.user_id
from public.estimate_projects p where p.id = 'd6b00000-0000-4000-8000-000000000020';
insert into public.takeoff_item_answers (id, tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id,
  plan_logical_id, plan_generation, plan_content_sha256, outcome, searched_pages, unreadable_pages, reasons, reason_code,
  observation_count, contribution_count, reading_revision, content_sha256)
select ('d6b00000-0000-4000-8000-000000002' || i)::uuid, p.tenant_id, p.id, 'd6b00000-0000-4000-8000-000000001000',
  'd6b00000-0000-4000-8000-000000003000', ('d6b00000-0000-4000-8000-000000000' || i)::uuid,
  'd6b00000-0000-4000-8000-000000000100', 'd6b00000-0000-4000-8000-000000000100', null, repeat('b', 64), 'not_found', '{2}', '{}',
  '[{"code": "NOT_FOUND", "by": "model", "text": "Aucun tracé lu (fictif).", "chunk_id": null}]'::jsonb, 'NOT_FOUND', 0, 0, 1,
  repeat('c', 64)
from unnest(array[300, 301]) i join public.estimate_projects p on p.id = 'd6b00000-0000-4000-8000-000000000020';
commit;
$setup$), 'COMMIT', 'an affaire, a plan read for two postes, two operators');

create function pg_temp.tenant() returns uuid language sql stable as $$
  select tenant_id from public.estimate_projects where id = pg_temp.f(20)
$$;
create function pg_temp.sign_in_sql(n integer) returns text language sql immutable as $$
  select format($sign$set local request.jwt.claims = %L; set local request.jwt.claim.sub = %L$sign$,
    jsonb_build_object('role', 'authenticated', 'sub', pg_temp.f(n))::text, pg_temp.f(n)::text)
$$;
create function pg_temp.begin_as(session text, n integer) returns boolean language sql as $$
  select extensions.dblink_exec(session, 'begin') = 'BEGIN'
    and extensions.dblink_exec(session, pg_temp.sign_in_sql(n)) = 'SET'
    and extensions.dblink_exec(session, 'set local role authenticated') = 'SET'
$$;
create function pg_temp.edit_sql(intent integer, seen integer, page integer, gestures jsonb) returns text language sql immutable as $$
  select format($edit$select public.edit_takeoff_plan_traces(%L, %L::jsonb)::text$edit$, pg_temp.f(20),
    jsonb_build_object('command_version', 1, 'intent_key', pg_temp.f(intent), 'seen_revision', seen, 'gestures', gestures,
      'page', jsonb_build_object('plan_logical_id', pg_temp.f(100), 'plan_file_id', pg_temp.f(100), 'plan_generation', null,
        'plan_content_sha256', repeat('b', 64), 'page', page, 'geometry', jsonb_build_object('version', 1,
          'view_box', jsonb_build_array(0, 0, 1190.55, 841.89), 'rotation', 0, 'user_unit', 1, 'width', 1190.55, 'height', 841.89))))
$$;
create function pg_temp.add(id integer, item integer) returns jsonb language sql immutable as $$
  select jsonb_build_array(jsonb_build_object('type', 'add', 'id', pg_temp.f(id), 'item_id', pg_temp.f(item), 'kind', 'length',
    'origin', 'hand', 'points', '[{"x": 0.1, "y": 0.2}, {"x": 0.6, "y": 0.2}]'::jsonb))
$$;
create function pg_temp.set_role_sql(n integer, role text) returns text language sql stable as $$
  select format($role$update public.tenant_memberships set role = %L where user_id = %L and tenant_id = %L$role$, role,
    pg_temp.f(n), pg_temp.tenant())
$$;
create function pg_temp.revision(p_page integer) returns integer language sql stable as $$
  select coalesce((select s.revision from public.takeoff_plan_trace_page_states s join public.takeoff_count_pages g on g.id = s.page_id
    where g.project_id = pg_temp.f(20) and g.page = p_page), 0)
$$;
create function pg_temp.traced(p_id integer) returns boolean language sql stable as $$
  select exists (select 1 from public.takeoff_plan_traces t where t.id = pg_temp.f(p_id))
$$;
create temp table race_pids(label text primary key, pid integer);
insert into race_pids
select session.name, (select backend.pid from extensions.dblink(session.name, 'select pg_backend_pid()') as backend(pid integer))
from (values ('race_a'), ('race_b')) as session(name);
create function pg_temp.waits_for(p_waiting text, p_holding text) returns boolean language plpgsql as $$
declare
  waiting integer := (select pid from race_pids where label = p_waiting);
  holding integer := (select pid from race_pids where label = p_holding);
begin
  for attempt in 1..400 loop
    if holding = any(pg_catalog.pg_blocking_pids(waiting)) then return true; end if;
    perform pg_catalog.pg_sleep(0.025);
  end loop;
  return false;
end;
$$;
create function pg_temp.answered(p_session text) returns boolean language plpgsql as $$
begin
  for attempt in 1..400 loop
    if extensions.dblink_is_busy(p_session) = 0 then return true; end if;
    perform pg_catalog.pg_sleep(0.025);
  end loop;
  return false;
end;
$$;

-- 1. The same intention key on two pages at once.
select ok(pg_temp.begin_as('race_a', 1), 'the owner lays a tracé on page 2');
select is((select x.answer::jsonb from extensions.dblink('race_a', pg_temp.edit_sql(900, 0, 2, pg_temp.add(6001, 300))) as x(answer text)),
  '{"outcome": "applied", "revision": 1}'::jsonb, 'applied, not yet committed');
select ok(pg_temp.begin_as('race_b', 2), 'the admin sends another command under the same key, on page 3');
select is(extensions.dblink_send_query('race_b', pg_temp.edit_sql(900, 0, 3, pg_temp.add(6002, 301))), 1, 'sent');
select ok(pg_temp.waits_for('race_b', 'race_a'), 'it waits at the intention''s key for the first command');
select is(extensions.dblink_exec('race_a', 'commit'), 'COMMIT', 'the first commits');
select ok(pg_temp.answered('race_b'), 'the second answers');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(answer text)), 0, 'with no result');
select ok(extensions.dblink_error_message('race_b') like '%TAKEOFF_TRACES_INTENT_CONFLICT%', 'refused: the key holds another command');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(answer text)), 0, 'and is done');
select is(extensions.dblink_exec('race_b', 'rollback'), 'ROLLBACK', 'its transaction ends');
select results_eq($$select pg_temp.revision(2), pg_temp.revision(3), pg_temp.traced(6001), pg_temp.traced(6002)$$,
  $$values (1, 0, true, false)$$, 'the first command stands; nothing of the second, not even its page');

-- 2. Two adds of one identity on two pages at once.
select ok(pg_temp.begin_as('race_a', 1), 'the owner lays tracé 6003 on page 2');
select is((select x.answer::jsonb from extensions.dblink('race_a', pg_temp.edit_sql(901, 1, 2, pg_temp.add(6003, 300))) as x(answer text)),
  '{"outcome": "applied", "revision": 2}'::jsonb, 'applied, not yet committed');
select ok(pg_temp.begin_as('race_b', 2), 'the admin lays the same identity on page 4');
select is(extensions.dblink_send_query('race_b', pg_temp.edit_sql(902, 0, 4, pg_temp.add(6003, 301))), 1, 'sent');
select ok(pg_temp.waits_for('race_b', 'race_a'), 'it waits at the tracé''s key for the first command');
select is(extensions.dblink_exec('race_a', 'commit'), 'COMMIT', 'the first commits');
select ok(pg_temp.answered('race_b'), 'the second answers');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(answer text)), 0, 'with no result');
select ok(extensions.dblink_error_message('race_b') like '%TAKEOFF_TRACES_TRACE_CONFLICT%',
  'refused as a tracé laid elsewhere, not a raw unique violation');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(answer text)), 0, 'and is done');
select is(extensions.dblink_exec('race_b', 'rollback'), 'ROLLBACK', 'its transaction ends');
select results_eq($$select pg_temp.revision(4), (select item_id from public.takeoff_plan_traces where id = pg_temp.f(6003))$$,
  $$values (0, pg_temp.f(300))$$, 'the tracé is the first one''s; nothing of the second');

-- 3. A send holds the affaire when a command arrives.
select is(extensions.dblink_exec('race_b', 'begin'), 'BEGIN', 'poste 301 is sent by item');
select is((select x.held from extensions.dblink('race_b', format($send$select count(*)::integer from (select 1 from public.estimate_projects
  where id = %L for no key update) s$send$, pg_temp.f(20))) as x(held integer)), 1, 'the send holds the affaire, as a send does');
select is(extensions.dblink_exec('race_b', 'set local session_replication_role = replica'), 'SET', 'as the send writes its parts');
select is(extensions.dblink_exec('race_b', format($part$insert into public.takeoff_item_send_parts (tenant_id, project_id, version_id,
  target_id, receipt_id, job_id, item_id, plan_logical_id, kind, answer_id, answer_revision, entry_id, entry_revision, observation_ids,
  takeoff_item_ids, quantity, unit, unit_code, pages) values (%L, %L, %L, %L, %L, %L, %L, %L, 'entered', %L, %L, %L, 1, '{}', '{}', 12,
  'ml', 'ml', '{2}')$part$, pg_temp.tenant(), pg_temp.f(20), pg_temp.f(4000), pg_temp.f(4001), pg_temp.f(4002), pg_temp.f(1000),
  pg_temp.f(301), pg_temp.f(100), pg_temp.f(2301), repeat('1', 64), pg_temp.f(4003))), 'INSERT 0 1', 'its part, not yet committed');
select ok(pg_temp.begin_as('race_a', 1), 'the owner measures poste 301 meanwhile');
select is(extensions.dblink_send_query('race_a', pg_temp.edit_sql(903, 2, 2, pg_temp.add(6004, 301))), 1, 'sent');
select ok(pg_temp.waits_for('race_a', 'race_b'), 'the command waits for the send');
select is(extensions.dblink_exec('race_b', 'commit'), 'COMMIT', 'the send commits');
select ok(pg_temp.answered('race_a'), 'the command answers');
select is((select count(*)::integer from extensions.dblink_get_result('race_a', false) as x(answer text)), 0, 'with no result');
select ok(extensions.dblink_error_message('race_a') like '%TAKEOFF_TRACES_PLAN_SENT%', 'refused: the poste''s plan is sent');
select is((select count(*)::integer from extensions.dblink_get_result('race_a', false) as x(answer text)), 0, 'and is done');
select is(extensions.dblink_exec('race_a', 'rollback'), 'ROLLBACK', 'its transaction ends');
select results_eq($$select pg_temp.revision(2), pg_temp.traced(6004)$$, $$values (2, false)$$, 'nothing of it was written');

-- 4. Access removed while a command waits for another on the same page.
select ok(pg_temp.begin_as('race_a', 2), 'the admin lays a tracé on page 2');
select is((select x.answer::jsonb from extensions.dblink('race_a', pg_temp.edit_sql(904, 2, 2, pg_temp.add(6005, 300))) as x(answer text)),
  '{"outcome": "applied", "revision": 3}'::jsonb, 'applied, not yet committed');
select ok(pg_temp.begin_as('race_b', 1), 'the owner lays another on the same page');
select is(extensions.dblink_send_query('race_b', pg_temp.edit_sql(905, 3, 2, pg_temp.add(6006, 300))), 1, 'sent');
select ok(pg_temp.waits_for('race_b', 'race_a'), 'it waits for the page');
select is(extensions.dblink_exec('race_setup', pg_temp.set_role_sql(1, 'director')), 'UPDATE 1', 'the owner becomes a director meanwhile');
select is(extensions.dblink_exec('race_a', 'commit'), 'COMMIT', 'the admin''s command commits');
select ok(pg_temp.answered('race_b'), 'the owner''s command answers');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(answer text)), 0, 'with no result');
select ok(extensions.dblink_error_message('race_b') like '%TAKEOFF_TRACES_FORBIDDEN%', 'refused: the right is checked after the wait');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(answer text)), 0, 'and is done');
select is(extensions.dblink_exec('race_b', 'rollback'), 'ROLLBACK', 'its transaction ends');
select is(extensions.dblink_exec('race_setup', pg_temp.set_role_sql(1, 'engineer')), 'UPDATE 1', 'the owner is an engineer again');
select results_eq($$select pg_temp.revision(2), pg_temp.traced(6005), pg_temp.traced(6006)$$, $$values (3, true, false)$$,
  'the admin''s tracé stands; nothing of the owner''s');

select is(extensions.dblink_exec('race_setup', $cleanup$
begin;
set local session_replication_role = replica;
do $clean$
declare
  target uuid;
  entry record;
begin
  for target in select distinct m.tenant_id from public.tenant_memberships m
    where m.user_id in ('d6b00000-0000-4000-8000-000000000001', 'd6b00000-0000-4000-8000-000000000002')
  loop
  for entry in
    select columns.table_schema, columns.table_name
    from information_schema.columns as columns
    join information_schema.tables as tables
      on tables.table_schema = columns.table_schema and tables.table_name = columns.table_name
    where columns.table_schema in ('public', 'private') and columns.column_name = 'tenant_id'
      and tables.table_type = 'BASE TABLE' and not (columns.table_schema = 'public' and columns.table_name = 'tenants')
      and not (columns.table_schema = 'public' and columns.table_name = 'audit_logs')
  loop
    execute format('delete from %I.%I where tenant_id = $1', entry.table_schema, entry.table_name) using target;
  end loop;
  -- Tenant data deletes can write audit entries, so clear them after the loop.
  delete from public.audit_logs where tenant_id = target;
  delete from public.tenants where id = target;
  end loop;
end
$clean$;
delete from public.profiles where id in ('d6b00000-0000-4000-8000-000000000001', 'd6b00000-0000-4000-8000-000000000002');
delete from auth.users where id in ('d6b00000-0000-4000-8000-000000000001', 'd6b00000-0000-4000-8000-000000000002');
commit;
$cleanup$), 'COMMIT', 'synthetic fixtures cleaned');
select is((select count(*)::integer from public.takeoff_plan_traces where project_id = pg_temp.f(20)), 0, 'no tracé is left');
select is((select count(*)::integer from public.takeoff_count_pages where project_id = pg_temp.f(20)), 0, 'no page is left');
select is(extensions.dblink_disconnect(session.name), 'OK', format('%s disconnected', session.name))
from (values ('race_setup'), ('race_a'), ('race_b')) as session(name);
select * from finish();
rollback;
