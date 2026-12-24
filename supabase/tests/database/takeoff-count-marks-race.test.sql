-- Lot 5, A (20261122144104_takeoff_count_marks.sql): the marks of an item across sessions.
-- 1. Two operators edit the same answer from the same revision: the second waits for the answer's marks state, then is
--    refused (TAKEOFF_MARKS_REVISION_CONFLICT); nothing of it is written.
-- 2. Two operators retain one object for two competing items at once: the second waits for the mark, then is refused
--    (TAKEOFF_MARKS_ATTRIBUTION_TAKEN): one effective item per object.
-- 3. The same intention sent twice at once (a lost answer sent again): the second waits, then answers the first one's
--    command, replayed; nothing is written twice.
-- 4. A first machine generation while a member makes the first change of an answer (its revision from 0 to 1): the
--    publication waits for the answer's marks state, then leaves the member's marks as they are (the generation waits
--    unattributed); neither waits for the other in a cycle.
-- 5. Two edits create the same two new pages in opposite orders: the pages are taken in one order, the second edit waits
--    for the first and both commit, no deadlock.
-- 6. Access removed while an edit waits, on both paths: a replay that waited answers no receipt, and a fresh edit that
--    waited for another to create its page writes nothing; both are refused (TAKEOFF_MARKS_FORBIDDEN).
-- 7. The locking form of the marks revision (for the review decisions) holds the answer's state: an edit waits for it.
-- 8. Two commands under one intention on disjoint answers: the second waits at its receipt for the first; the first rolls
--    back and its author loses the right meanwhile: the second, no longer waiting, is refused all the same.
-- 9. Two adds of one new page in one edit, the first with the page's geometry, the second without: accepted.
-- Review of #485 (…_takeoff_item_acceptance_marks_revision.sql):
-- 10. An edit holds an answer's marks state when the table's acceptance of that item arrives, with the revision its
--     selection saw: the acceptance waits for the marks, then answers stale; no row is verified.
-- 11. An acceptance holds the marks state when an edit arrives: the edit waits; the acceptance is recorded on the revision
--     it saw, and the edit's revision then makes it a decision to take again.
-- 12. An edit holds its answer's job when the plan is sent: the send waits, then commits after the correction.
-- 13. A send holds the job when an edit arrives: the edit waits, then reads the plan sent and is refused
--     (TAKEOFF_MARKS_PLAN_SENT); nothing of it is written.
-- 14. An edit's answer lost, the plan sent since: the same intention sent again answers its receipt.
-- Isolation justified: these interleavings exist only across sessions, which no journey drives deterministically. Each
-- held transaction is stopped at a named point; the waits are bounded conditions. All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('d5f00000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.host() returns text language sql immutable as $$ select 'urn:uuid:d5f00000-0000-4000-8000-000000000099' $$;
create function pg_temp.selection() returns jsonb language sql immutable as $$
  select jsonb_build_object('profileId', 'profil-fictif', 'model', 'modele-fictif', 'reasoningEffort', null, 'hostId', pg_temp.host(),
    'authorizationId', 'autorisation-fictive')
$$;
create temp table race_connection as select format('host=%s port=%s dbname=%s user=postgres password=postgres',
  trim(split_part(current_setting('unix_socket_directories'), ',', 1)), current_setting('port'), current_database()) as connection;
-- race_setup writes and commits the fixtures; race_a and race_b are two members' servers, or a member's and the worker.
select is(extensions.dblink_connect(session.name, (select connection from race_connection)), 'OK', format('%s connected', session.name))
from (values ('race_setup'), ('race_a'), ('race_b')) as session(name);

-- Affaire 20, its plan 100 read on its pages 2, 5, 7 and 9, a list of five items (300 to 304) in its revision 400; its owner,
-- an engineer (1), and the tenant's admin (2).
select is(extensions.dblink_exec('race_setup', $setup$
begin;
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
  created_at, updated_at, confirmation_token, email_change, email_change_token_new, recovery_token)
select '00000000-0000-0000-0000-000000000000', ('d5f00000-0000-4000-8000-00000000000' || n)::uuid, 'authenticated', 'authenticated',
  'count-marks-race-' || n || '@example.test', '', now(), '{}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', ''
from generate_series(1, 2) as n;
update public.tenant_memberships set role = 'engineer' where user_id = 'd5f00000-0000-4000-8000-000000000001';
update public.tenant_memberships set is_default = false where user_id = 'd5f00000-0000-4000-8000-000000000002';
insert into public.tenant_memberships (tenant_id, user_id, role, is_default)
select m.tenant_id, 'd5f00000-0000-4000-8000-000000000002', 'admin', true from public.tenant_memberships m
where m.user_id = 'd5f00000-0000-4000-8000-000000000001' and m.is_default;
insert into public.estimate_projects (id, tenant_id, user_id, name, is_archived)
select 'd5f00000-0000-4000-8000-000000000020', m.tenant_id, m.user_id, 'Affaire de repères en concurrence (fictive)', false
from public.tenant_memberships m where m.user_id = 'd5f00000-0000-4000-8000-000000000001' and m.is_default;
insert into public.affaire_intake_uploads (id, project_id, created_by, status)
values ('d5f00000-0000-4000-8000-000000000030', 'd5f00000-0000-4000-8000-000000000020', 'd5f00000-0000-4000-8000-000000000001', 'ready');
insert into public.affaire_briefs (id, project_id, upload_id, status, summary, project_object, confirmed_at, confirmed_by)
values ('d5f00000-0000-4000-8000-000000000060', 'd5f00000-0000-4000-8000-000000000020', 'd5f00000-0000-4000-8000-000000000030',
  'confirme', 'Résumé fictif', 'Objet fictif', now(), 'd5f00000-0000-4000-8000-000000000001');
-- The module last: a brief confirmed while it is on reserves the affaire's automatic start, which refuses a command.
update public.feature_flags set enabled = true where flag_key = 'TAKEOFF_MODULE_ENABLED' and tenant_id = (select m.tenant_id
  from public.tenant_memberships m where m.user_id = 'd5f00000-0000-4000-8000-000000000001' and m.is_default);
insert into public.plan_sets (id, tenant_id, project_id, name)
select 'd5f00000-0000-4000-8000-000000000040', p.tenant_id, p.id, 'Plans du dossier'
from public.estimate_projects p where p.id = 'd5f00000-0000-4000-8000-000000000020';
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
select 'd5f00000-0000-4000-8000-000000000100', s.tenant_id, s.id, 'plan-1.pdf',
  concat_ws('/', s.tenant_id, s.id, 'd5f00000-0000-4000-8000-000000000100', 'plan-1.pdf'), 'application/pdf', 8, 9
from public.plan_sets s where s.id = 'd5f00000-0000-4000-8000-000000000040';
set local session_replication_role = replica;
insert into public.takeoff_list_items (id, tenant_id, project_id, origin_kind, created_in_revision, created_by)
select ('d5f00000-0000-4000-8000-000000000' || (300 + k))::uuid, p.tenant_id, p.id, 'manual', 1, p.user_id
from generate_series(0, 4) as k join public.estimate_projects p on p.id = 'd5f00000-0000-4000-8000-000000000020';
insert into public.takeoff_list_revisions (id, tenant_id, project_id, revision, cause, sources, item_count, content_sha256,
  gesture_sha256, intent_key, created_by)
select 'd5f00000-0000-4000-8000-000000000400', p.tenant_id, p.id, 1, 'item_added', '{}', 5, repeat('1', 64), repeat('a', 64),
  'd5f00000-0000-4000-8000-000000000410', p.user_id
from public.estimate_projects p where p.id = 'd5f00000-0000-4000-8000-000000000020';
insert into public.takeoff_list_revision_entries (revision_id, tenant_id, project_id, item_id, position, source_key, label,
  expected_unit, origin_kind, origin)
select 'd5f00000-0000-4000-8000-000000000400', p.tenant_id, p.id, ('d5f00000-0000-4000-8000-000000000' || (300 + k))::uuid, k,
  'manual:poste-' || k, 'Poste ' || k || ' (fictif)', 'u', 'manual', '{"kind":"manual"}'
from generate_series(0, 4) as k join public.estimate_projects p on p.id = 'd5f00000-0000-4000-8000-000000000020';
set local session_replication_role = origin;
-- A test hook, inert unless a session sets test.pause_after_page: after inserting that page of evidence, the inserting
-- session waits for an advisory key the test holds, so that another session can act between two of its inserts.
create function public.zz_test_pause_after_count_page() returns trigger language plpgsql as $hook$
begin
  if new.page::text = current_setting('test.pause_after_page', true) then
    perform pg_catalog.pg_advisory_xact_lock_shared(4710001);
  end if;
  return null;
end;
$hook$;
create trigger zz_test_pause_after_count_page after insert on public.takeoff_count_pages
  for each row execute function public.zz_test_pause_after_count_page();
commit;
$setup$), 'COMMIT', 'an affaire of one plan and a list of five items, two operators, a pause hook');

create function pg_temp.tenant() returns uuid language sql stable as $$
  select tenant_id from public.estimate_projects where id = pg_temp.f(20)
$$;
create function pg_temp.job() returns uuid language sql immutable as $$ select pg_temp.f(1020) $$;
create function pg_temp.digest(plan uuid) returns text language sql immutable as $$
  select encode(sha256(convert_to(plan::text, 'UTF8')), 'hex')
$$;
create function pg_temp.snapshot() returns jsonb language sql stable as $$
  select jsonb_build_object('schema_version', 1, 'preparation_revision', 1, 'confirmed_by', pg_temp.f(1),
    'confirmed_at', '2026-11-22T08:00:00Z', 'execution_selection', pg_temp.selection(),
    'readiness', jsonb_build_object('status', 'ready', 'can_launch', true, 'blockers', '[]'::jsonb, 'reservations', '[]'::jsonb),
    'preparation', jsonb_build_object('schema_version', 1,
      'destination', '{"kind":"analysis_only","estimate_version_id":null}'::jsonb,
      'processing', '{"level":"C","provider":"chatgpt"}'::jsonb,
      'sources', (select jsonb_agg(jsonb_build_object('document_id', f.id, 'document_name', f.file_name, 'kind', 'plan',
          'active', true, 'confirmed', true, 'plan_set_id', f.plan_set_id, 'file_path', f.file_path, 'page_count', f.page_count,
          'source_updated_at', f.updated_at, 'content_hash', pg_temp.digest(f.id), 'pages', '[2, 5, 7, 9]'::jsonb))
        from public.plan_files f where f.plan_set_id = pg_temp.f(40))))
$$;
create function pg_temp.launch_sql() returns text language sql stable as $$
  select format($launch$select outcome from public.launch_manual_takeoff_plan_request(%L, %L, %L, %L, 'initial', null, %L, %L::jsonb,
    %L::jsonb, %L::jsonb, %L::jsonb, %L, 1, %L::uuid[])$launch$,
    pg_temp.tenant(), pg_temp.f(20), pg_temp.f(1), pg_temp.f(500), pg_temp.host(), pg_temp.selection(),
    jsonb_build_object('format_version', 2, 'intent', 'initial',
      'order', (select jsonb_build_object('kind', 'item_list', 'version', 2, 'list', jsonb_build_object('revision_id', r.id,
        'revision', r.revision, 'content_sha256', r.content_sha256, 'item_count', r.item_count))
        from public.takeoff_list_revisions r where r.id = pg_temp.f(400)),
      'dispatch', jsonb_build_object('order', 'display_name', 'version', 1),
      'units', jsonb_build_array(jsonb_build_object('key', 'plan:' || pg_temp.f(100), 'ordinal', 1,
        'plans', jsonb_build_array(pg_temp.f(100)), 'pages', '[2, 5, 7, 9]'::jsonb, 'page_count', 9, 'vector_pages', 0,
        'budget', jsonb_build_object('tokens', 400000, 'cost_cents', 2500))),
      'plans', jsonb_build_array(jsonb_build_object('entry_key', pg_temp.f(100), 'plan_file_id', pg_temp.f(100), 'name', 'plan-1.pdf',
        'logical_id', pg_temp.f(100), 'generation', null, 'content_sha256', pg_temp.digest(pg_temp.f(100)), 'pages', '[2, 5, 7, 9]'::jsonb,
        'page_count', 9)),
      'coverage', jsonb_build_object('plans_retained', 1, 'plans_omitted', '[]'::jsonb), 'references', '[]'::jsonb,
      'budget', jsonb_build_object('tokens', 400000, 'cost_cents', 2500)),
    pg_temp.snapshot(),
    jsonb_build_array(jsonb_build_object('id', pg_temp.job(), 'plan_set_id', pg_temp.f(40),
      'launch_unit_key', 'plan:' || pg_temp.f(100), 'source_file_name', 'plan-1.pdf',
      'source_file_type', 'application/pdf', 'source_file_size_bytes', 8, 'prompt_version', 'fixture',
      'execution_host_id', pg_temp.host())),
    pg_temp.f(40), array[pg_temp.f(100)])
$$;
create function pg_temp.claim_sql(token integer) returns text language sql stable as $$
  select format($claim$select count(*) from public.claim_observed_local_takeoff_job(%L, %L, %L, clock_timestamp(), %L,
    clock_timestamp() + interval '30 minutes', 'modele-fictif', 'fixture', 'pending', 0)$claim$,
    pg_temp.job(), pg_temp.tenant(), pg_temp.host(), pg_temp.f(token))
$$;
-- Both items measured on page 2 (one row of the result each), as the worker publishes them.
create function pg_temp.publish_answers_sql(token integer) returns text language sql stable as $$
  select format($publish$select replayed::text from public.publish_takeoff_item_answers(%L, %L,
    '2026-11-22T09:00:00Z', 'modele-fictif', 'takeoff-c-postes-v1',
    '{"schema_version": "v2", "prompt_version": "takeoff-c-postes-v1"}'::jsonb, array[2, 5, 7, 9], %L::jsonb, '[]'::jsonb, %L::jsonb,
    %L::jsonb)$publish$,
    pg_temp.job(), pg_temp.f(token),
    (select jsonb_agg(jsonb_build_object('item_id', pg_temp.f(300 + k), 'outcome', 'measured', 'reasons', '[]'::jsonb,
        'searched_pages', '[2, 5, 7, 9]'::jsonb, 'unreadable_pages', '[]'::jsonb, 'quantity', jsonb_build_object('value', 2, 'unit', 'u'),
        'observations', jsonb_build_array(jsonb_build_object('page', 2, 'evidence', 'Symboles fictifs', 'method', 'symbol_count',
          'confidence', 0.9, 'quantity', 2, 'unit', 'u', 'role', 'contribution', 'source', 'model', 'chunk_id', 'f1-b1',
          'takeoff_item_id', pg_temp.f(800 + k)))) order by k) from generate_series(0, 4) as k),
    jsonb_build_object('extracted_json', '{}'::jsonb, 'warnings', '[]'::jsonb, 'tables', '[]'::jsonb, 'provider_meta', '{}'::jsonb,
      'token_count', 10, 'cost_cents', 0, 'duration_ms', 5),
    (select jsonb_agg(jsonb_build_object('id', pg_temp.f(800 + k), 'designation', 'Poste ' || k || ' (fictif)', 'quantity', 2,
      'unit', 'u', 'confidence', 0.9, 'evidence', 'Symboles fictifs', 'source_file_name', 'plan-1.pdf', 'source_page', 2,
      'metadata', '{}'::jsonb) order by k) from generate_series(0, 4) as k))
$$;
create function pg_temp.geometry() returns jsonb language sql immutable as $$
  select '{"version": 1, "view_box": [0, 0, 1190.55, 841.89], "rotation": 0, "user_unit": 1, "width": 1190.55, "height": 841.89}'::jsonb
$$;
create function pg_temp.proposal(item integer, source_key text) returns jsonb language sql immutable as $$
  select jsonb_build_object('item_id', pg_temp.f(item), 'state', 'proposed', 'method', 'symbol_count', 'method_version', 'banc-1',
    'source_key', source_key)
$$;
create function pg_temp.publish_marks_sql(token integer, generation integer, marks jsonb) returns text language sql stable as $$
  select format($marks$select public.publish_takeoff_count_marks(%L, %L, %s, %L::jsonb, %L::jsonb)::text$marks$,
    pg_temp.job(), pg_temp.f(token), generation, '[]'::jsonb, marks)
$$;
-- A member's server: the session of member n, then its edit.
create function pg_temp.sign_in_sql(n integer) returns text language sql immutable as $$
  select format($sign$set local request.jwt.claims = %L; set local request.jwt.claim.sub = %L$sign$,
    jsonb_build_object('role', 'authenticated', 'sub', pg_temp.f(n))::text, pg_temp.f(n)::text)
$$;
create function pg_temp.edit_sql(intent integer, revisions jsonb, gestures jsonb) returns text language sql stable as $$
  select format($edit$select public.edit_takeoff_count_marks(%L, %L, %L, %L::jsonb, %L::jsonb)::text$edit$,
    pg_temp.tenant(), pg_temp.f(20), pg_temp.f(intent), revisions, gestures)
$$;
create function pg_temp.begin_as(session text, n integer) returns boolean language sql as $$
  select extensions.dblink_exec(session, 'begin') = 'BEGIN'
    and extensions.dblink_exec(session, pg_temp.sign_in_sql(n)) = 'SET'
    and extensions.dblink_exec(session, 'set local role authenticated') = 'SET'
$$;

select is(extensions.dblink_exec('race_setup', (select format($prep$begin;
  set local session_replication_role = replica;
  insert into public.takeoff_preparations (tenant_id, project_id, revision, draft, confirmed_snapshot, confirmed_at, confirmed_by,
    updated_by) values (%L, %L, 1, %L::jsonb, %L::jsonb, now(), %L, %L);
  commit;$prep$, pg_temp.tenant(), pg_temp.f(20), pg_temp.snapshot() -> 'preparation', pg_temp.snapshot(), pg_temp.f(1),
  pg_temp.f(1)))), 'COMMIT', 'the affaire''s preparation is confirmed');
select is((select x.outcome from extensions.dblink('race_setup', pg_temp.launch_sql()) as x(outcome text)), 'admitted',
  'the affaire reads its plan against its list');
select is((select x.claimed from extensions.dblink('race_setup', pg_temp.claim_sql(901)) as x(claimed bigint)), 1::bigint,
  'the worker reads the plan');
select is((select x.replayed from extensions.dblink('race_setup', pg_temp.publish_answers_sql(901)) as x(replayed text)), 'false',
  'and publishes the five answers');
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
create function pg_temp.answer(item integer) returns uuid language sql stable as $$
  select a.id from public.takeoff_item_answers a where a.job_id = pg_temp.job() and a.item_id = pg_temp.f(item)
$$;
create function pg_temp.at(answer uuid, revision integer) returns jsonb language sql immutable as $$
  select jsonb_build_object(answer::text, revision)
$$;
create function pg_temp.add(answer uuid, key integer, page integer, x numeric, y numeric) returns jsonb language sql immutable as $$
  select jsonb_build_object('op', 'add', 'answer_id', answer, 'key', pg_temp.f(key), 'page', page, 'x', x, 'y', y,
    'geometry', pg_temp.geometry())
$$;
create function pg_temp.revision(item integer) returns integer language sql stable as $$
  select revision from public.takeoff_count_answer_states where answer_id = pg_temp.answer(item)
$$;
create function pg_temp.set_role_sql(n integer, role text) returns text language sql stable as $$
  select format($role$update public.tenant_memberships set role = %L where user_id = %L and tenant_id = %L$role$, role,
    pg_temp.f(n), pg_temp.tenant())
$$;

-- 5. Two edits create pages 2 and 7, which do not exist yet, in opposite gesture orders (items 302 and 303). The first
-- pauses (the test hook) right after inserting page 7, its last page in the one common order; it then holds both pages.
insert into race_pids values ('main', pg_backend_pid());
select pg_advisory_lock(4710001);
select ok(pg_temp.begin_as('race_a', 1), 'the owner adds marks on pages 7 then 2 for the third item');
select is(extensions.dblink_exec('race_a', 'set local test.pause_after_page = ''7'''), 'SET', 'it pauses after creating page 7');
select is(extensions.dblink_send_query('race_a', pg_temp.edit_sql(721, pg_temp.at(pg_temp.answer(302), 0),
  jsonb_build_array(pg_temp.add(pg_temp.answer(302), 731, 7, 0.4, 0.4), pg_temp.add(pg_temp.answer(302), 732, 2, 0.4, 0.4)))), 1,
  'its edit is sent');
select ok(pg_temp.waits_for('race_a', 'main'), 'it holds page 7, paused');
select ok(pg_temp.begin_as('race_b', 2), 'the admin adds marks on pages 2 then 7 for the fourth item meanwhile');
select is(extensions.dblink_send_query('race_b', pg_temp.edit_sql(722, pg_temp.at(pg_temp.answer(303), 0),
  jsonb_build_array(pg_temp.add(pg_temp.answer(303), 733, 2, 0.6, 0.6), pg_temp.add(pg_temp.answer(303), 734, 7, 0.6, 0.6)))), 1,
  'in the other order');
select ok(pg_temp.waits_for('race_b', 'race_a'), 'the second waits for a page the first one holds');
select pg_advisory_unlock(4710001);
select ok(pg_temp.answered('race_a'), 'the first goes on and answers');
select is((select x.answer::jsonb -> 'revisions' from extensions.dblink_get_result('race_a', false) as x(answer text)),
  pg_temp.at(pg_temp.answer(302), 1), 'with its edit');
select diag(concat('first edit: ', extensions.dblink_error_message('race_a')));
select is((select count(*)::integer from extensions.dblink_get_result('race_a', false) as x(answer text)), 0, 'and is done');
select is(extensions.dblink_exec('race_a', 'commit'), 'COMMIT', 'the first commits');
select ok(pg_temp.answered('race_b'), 'the second answers');
select is((select x.answer::jsonb -> 'revisions' from extensions.dblink_get_result('race_b', false) as x(answer text)),
  pg_temp.at(pg_temp.answer(303), 1), 'with its own edit, no deadlock');
select diag(concat('pages in opposite orders: ', extensions.dblink_error_message('race_b')));
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(answer text)), 0, 'and is done');
select is(extensions.dblink_exec('race_b', 'commit'), 'COMMIT', 'its transaction ends');
select is((select x.pages from extensions.dblink('race_setup', format('select count(*)::integer from public.takeoff_count_pages
  where project_id = %L', pg_temp.f(20))) as x(pages integer)), 2, 'two pages, created once');
-- The hook is dropped now, while this session has not read the pages' table (its lock would hold the drop).
select is(extensions.dblink_exec('race_setup', 'begin; drop trigger zz_test_pause_after_count_page on public.takeoff_count_pages;
  drop function public.zz_test_pause_after_count_page(); commit;'), 'COMMIT', 'the test hook is dropped');

-- On page 2, three marks of the first item, the third also proposed for the second (competing items).
select is((select (x.answer::jsonb ->> 'marks')::integer from extensions.dblink('race_setup', pg_temp.publish_marks_sql(901, 1,
  jsonb_build_array(
    jsonb_build_object('page', 2, 'x', 0.1, 'y', 0.1, 'proposals', jsonb_build_array(pg_temp.proposal(300, 'p0-1'))),
    jsonb_build_object('page', 2, 'x', 0.2, 'y', 0.1, 'proposals', jsonb_build_array(pg_temp.proposal(300, 'p0-2'))),
    jsonb_build_object('page', 2, 'x', 0.3, 'y', 0.1, 'proposals', jsonb_build_array(pg_temp.proposal(300, 'p0-3'),
      pg_temp.proposal(301, 'p1-1')))))) as x(answer text)), 3, 'and its first generation of marks');

create function pg_temp.m(source_key text) returns uuid language sql stable as $$
  select p.mark_id from public.takeoff_count_mark_proposals p where p.job_id = pg_temp.job() and p.source_key = $1
$$;

-- 1. Two operators edit the first item's marks from the same revision.
select ok(pg_temp.begin_as('race_a', 1), 'the owner opens an edit');
select is((select x.answer::jsonb -> 'revisions' from extensions.dblink('race_a', pg_temp.edit_sql(701,
  pg_temp.at(pg_temp.answer(300), 1), jsonb_build_array(jsonb_build_object('op', 'retain', 'answer_id', pg_temp.answer(300),
  'mark_id', pg_temp.m('p0-1'))))) as x(answer text)), pg_temp.at(pg_temp.answer(300), 2), 'retains a mark, not yet committed');
select ok(pg_temp.begin_as('race_b', 2), 'the admin opens another one meanwhile');
select is(extensions.dblink_send_query('race_b', pg_temp.edit_sql(702, pg_temp.at(pg_temp.answer(300), 1),
  jsonb_build_array(jsonb_build_object('op', 'remove', 'answer_id', pg_temp.answer(300), 'mark_id', pg_temp.m('p0-2'),
  'reason', 'duplicate')))), 1, 'from the same revision');
select ok(pg_temp.waits_for('race_b', 'race_a'), 'the second waits for the answer''s marks state');
select is(extensions.dblink_exec('race_a', 'commit'), 'COMMIT', 'the first commits');
select ok(pg_temp.answered('race_b'), 'the second answers');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(answer text)), 0, 'with no result');
select ok(extensions.dblink_error_message('race_b') like '%TAKEOFF_MARKS_REVISION_CONFLICT%', 'refused as a conflict');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(answer text)), 0, 'and is done');
select is(extensions.dblink_exec('race_b', 'rollback'), 'ROLLBACK', 'its transaction ends');
select results_eq($$select state from public.takeoff_count_mark_attributions where mark_id = pg_temp.m('p0-2')$$,
  $$values ('proposed'::text)$$, 'nothing of it was written');
select is(pg_temp.revision(300), 2, 'the answer is at the first edit''s revision');

-- 2. Two operators retain the competing object for two items at once.
select ok(pg_temp.begin_as('race_a', 1), 'the owner retains the third mark for the first item');
select is((select x.answer::jsonb -> 'revisions' from extensions.dblink('race_a', pg_temp.edit_sql(703,
  pg_temp.at(pg_temp.answer(300), 2), jsonb_build_array(jsonb_build_object('op', 'retain', 'answer_id', pg_temp.answer(300),
  'mark_id', pg_temp.m('p0-3'))))) as x(answer text)), pg_temp.at(pg_temp.answer(300), 3), 'not yet committed');
select ok(pg_temp.begin_as('race_b', 2), 'the admin retains it for the second item meanwhile');
select is(extensions.dblink_send_query('race_b', pg_temp.edit_sql(704, pg_temp.at(pg_temp.answer(301), 1),
  jsonb_build_array(jsonb_build_object('op', 'retain', 'answer_id', pg_temp.answer(301), 'mark_id', pg_temp.m('p0-3'))))), 1,
  'on its own answer''s revision');
select ok(pg_temp.waits_for('race_b', 'race_a'), 'the second waits for the mark');
select is(extensions.dblink_exec('race_a', 'commit'), 'COMMIT', 'the first commits');
select ok(pg_temp.answered('race_b'), 'the second answers');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(answer text)), 0, 'with no result');
select ok(extensions.dblink_error_message('race_b') like '%TAKEOFF_MARKS_ATTRIBUTION_TAKEN%',
  'refused: the object counts for the first item');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(answer text)), 0, 'and is done');
select is(extensions.dblink_exec('race_b', 'rollback'), 'ROLLBACK', 'its transaction ends');
select results_eq($$select answer_id = pg_temp.answer(300), state from public.takeoff_count_mark_attributions
  where mark_id = pg_temp.m('p0-3') order by answer_id = pg_temp.answer(300) desc$$,
  $$values (true, 'retained'::text), (false, 'proposed')$$, 'one retained attribution, the other still proposed');
select is(pg_temp.revision(301), 1, 'the second item''s answer did not change');

-- 3. The same intention sent twice at once.
select ok(pg_temp.begin_as('race_a', 1), 'the owner removes a duplicate');
create temp table first_command as select (x.answer::jsonb ->> 'command_id')::uuid as id
from extensions.dblink('race_a', pg_temp.edit_sql(705, pg_temp.at(pg_temp.answer(300), 3), jsonb_build_array(
  jsonb_build_object('op', 'remove', 'answer_id', pg_temp.answer(300), 'mark_id', pg_temp.m('p0-2'), 'reason', 'duplicate'))))
  as x(answer text);
select isnt((select id from first_command), null::uuid, 'not yet committed');
select ok(pg_temp.begin_as('race_b', 1), 'its server sends the same edit again, its answer lost');
select is(extensions.dblink_send_query('race_b', pg_temp.edit_sql(705, pg_temp.at(pg_temp.answer(300), 3), jsonb_build_array(
  jsonb_build_object('op', 'remove', 'answer_id', pg_temp.answer(300), 'mark_id', pg_temp.m('p0-2'), 'reason', 'duplicate')))), 1,
  'under the same intention');
select ok(pg_temp.waits_for('race_b', 'race_a'), 'the second waits for the answer''s marks state');
select is(extensions.dblink_exec('race_a', 'commit'), 'COMMIT', 'the first commits');
select ok(pg_temp.answered('race_b'), 'the second answers');
select results_eq($$select (x.answer::jsonb ->> 'replayed')::boolean, (x.answer::jsonb ->> 'command_id')::uuid
  from extensions.dblink_get_result('race_b', false) as x(answer text)$$,
  $$select true, id from first_command$$, 'with the first one''s command, replayed');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(answer text)), 0, 'and is done');
select is(extensions.dblink_exec('race_b', 'commit'), 'COMMIT', 'its transaction ends');
select results_eq($$select (select count(*)::integer from public.takeoff_count_mark_commands where intent_key = pg_temp.f(705)),
  pg_temp.revision(300), (select count(*)::integer from public.takeoff_count_mark_events where command_id = (select id from first_command))$$,
  $$values (1, 4, 1)$$, 'one command, one revision more, one event');

-- 6. Access removed while an edit waits. A replay waits for the first command; the owner loses the right meanwhile.
select ok(pg_temp.begin_as('race_a', 1), 'the owner removes a mark');
select is((select x.answer::jsonb -> 'revisions' from extensions.dblink('race_a', pg_temp.edit_sql(741,
  pg_temp.at(pg_temp.answer(300), 4), jsonb_build_array(jsonb_build_object('op', 'remove', 'answer_id', pg_temp.answer(300),
  'mark_id', pg_temp.m('p0-1'), 'reason', 'duplicate')))) as x(answer text)), pg_temp.at(pg_temp.answer(300), 5), 'not yet committed');
select ok(pg_temp.begin_as('race_b', 1), 'its server sends it again');
select is(extensions.dblink_send_query('race_b', pg_temp.edit_sql(741, pg_temp.at(pg_temp.answer(300), 4), jsonb_build_array(
  jsonb_build_object('op', 'remove', 'answer_id', pg_temp.answer(300), 'mark_id', pg_temp.m('p0-1'), 'reason', 'duplicate')))), 1,
  'under the same intention');
select ok(pg_temp.waits_for('race_b', 'race_a'), 'the replay waits for the first command');
select is(extensions.dblink_exec('race_setup', pg_temp.set_role_sql(1, 'director')), 'UPDATE 1', 'the owner becomes a director meanwhile');
select is(extensions.dblink_exec('race_a', 'commit'), 'COMMIT', 'the first command commits');
select ok(pg_temp.answered('race_b'), 'the replay answers');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(answer text)), 0, 'with no receipt');
select ok(extensions.dblink_error_message('race_b') like '%TAKEOFF_MARKS_FORBIDDEN%', 'refused: the right is checked after the wait');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(answer text)), 0, 'and is done');
select is(extensions.dblink_exec('race_b', 'rollback'), 'ROLLBACK', 'its transaction ends');
select is(extensions.dblink_exec('race_setup', pg_temp.set_role_sql(1, 'engineer')), 'UPDATE 1', 'the owner is an engineer again');

-- A fresh edit waits for another to create page 5; its author loses the right meanwhile.
select ok(pg_temp.begin_as('race_a', 1), 'the owner adds a mark on page 5, which does not exist yet');
select is((select x.answer::jsonb -> 'revisions' from extensions.dblink('race_a', pg_temp.edit_sql(742,
  pg_temp.at(pg_temp.answer(302), 1), jsonb_build_array(pg_temp.add(pg_temp.answer(302), 743, 5, 0.3, 0.3)))) as x(answer text)),
  pg_temp.at(pg_temp.answer(302), 2), 'not yet committed');
select ok(pg_temp.begin_as('race_b', 2), 'the admin adds one on page 5 for another item meanwhile');
select is(extensions.dblink_send_query('race_b', pg_temp.edit_sql(744, pg_temp.at(pg_temp.answer(303), 1),
  jsonb_build_array(pg_temp.add(pg_temp.answer(303), 745, 5, 0.7, 0.7)))), 1, 'its edit is sent');
select ok(pg_temp.waits_for('race_b', 'race_a'), 'it waits for the page the first one creates');
select is(extensions.dblink_exec('race_setup', pg_temp.set_role_sql(2, 'director')), 'UPDATE 1', 'the admin becomes a director meanwhile');
select is(extensions.dblink_exec('race_a', 'commit'), 'COMMIT', 'the first edit commits');
select ok(pg_temp.answered('race_b'), 'the second answers');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(answer text)), 0, 'with no result');
select ok(extensions.dblink_error_message('race_b') like '%TAKEOFF_MARKS_FORBIDDEN%', 'refused after its wait');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(answer text)), 0, 'and is done');
select is(extensions.dblink_exec('race_b', 'rollback'), 'ROLLBACK', 'its transaction ends');
select is(pg_temp.revision(303), 1, 'nothing of it was written');
select is(extensions.dblink_exec('race_setup', pg_temp.set_role_sql(2, 'admin')), 'UPDATE 1', 'the admin is an admin again');

-- 7. The locking form of the marks revision holds the answer's state until its transaction ends.
select is(extensions.dblink_exec('race_a', 'begin'), 'BEGIN', 'a review command opens');
select is((select x.revision from extensions.dblink('race_a', format('select private.lock_takeoff_count_marks_revision(%L)',
  pg_temp.answer(301))) as x(revision integer)), 1, 'it reads the second item''s marks revision under its lock');
select ok(pg_temp.begin_as('race_b', 1), 'the owner edits that answer meanwhile');
select is(extensions.dblink_send_query('race_b', pg_temp.edit_sql(751, pg_temp.at(pg_temp.answer(301), 1),
  jsonb_build_array(pg_temp.add(pg_temp.answer(301), 752, 2, 0.9, 0.9)))), 1, 'its edit is sent');
select ok(pg_temp.waits_for('race_b', 'race_a'), 'the edit waits for the review command');
select is(extensions.dblink_exec('race_a', 'commit'), 'COMMIT', 'the review command commits');
select ok(pg_temp.answered('race_b'), 'the edit answers');
select is((select x.answer::jsonb -> 'revisions' from extensions.dblink_get_result('race_b', false) as x(answer text)),
  pg_temp.at(pg_temp.answer(301), 2), 'and goes on');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(answer text)), 0, 'and is done');
select is(extensions.dblink_exec('race_b', 'commit'), 'COMMIT', 'its transaction ends');

-- 8. One intention on disjoint answers: the receipt's wait is followed by the right once more.
select ok(pg_temp.begin_as('race_a', 2), 'the admin sends an edit of the third item');
select is((select x.answer::jsonb -> 'revisions' from extensions.dblink('race_a', pg_temp.edit_sql(771,
  pg_temp.at(pg_temp.answer(302), 2), jsonb_build_array(pg_temp.add(pg_temp.answer(302), 772, 2, 0.15, 0.85)))) as x(answer text)),
  pg_temp.at(pg_temp.answer(302), 3), 'not yet committed');
select ok(pg_temp.begin_as('race_b', 2), 'and, from another tab, another edit under the same intention, of the fourth item');
select is(extensions.dblink_send_query('race_b', pg_temp.edit_sql(771, pg_temp.at(pg_temp.answer(303), 1),
  jsonb_build_array(pg_temp.add(pg_temp.answer(303), 773, 2, 0.85, 0.15)))), 1, 'its edit is sent');
select ok(pg_temp.waits_for('race_b', 'race_a'), 'the second waits at its receipt for the first');
select is(extensions.dblink_exec('race_setup', pg_temp.set_role_sql(2, 'director')), 'UPDATE 1', 'the admin becomes a director meanwhile');
select is(extensions.dblink_exec('race_a', 'rollback'), 'ROLLBACK', 'the first edit rolls back');
select ok(pg_temp.answered('race_b'), 'the second answers');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(answer text)), 0, 'with no receipt');
select ok(extensions.dblink_error_message('race_b') like '%TAKEOFF_MARKS_FORBIDDEN%', 'refused: the right is checked after that wait');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(answer text)), 0, 'and is done');
select is(extensions.dblink_exec('race_b', 'rollback'), 'ROLLBACK', 'its transaction ends');
select results_eq($$select pg_temp.revision(302), pg_temp.revision(303),
  (select count(*)::integer from public.takeoff_count_mark_commands where intent_key = pg_temp.f(771))$$, $$values (2, 1, 0)$$,
  'nothing of either was written');
select is(extensions.dblink_exec('race_setup', pg_temp.set_role_sql(2, 'admin')), 'UPDATE 1', 'the admin is an admin again');

-- 9. Page 9 is new: its first add gives its geometry, the second does not.
select ok(pg_temp.begin_as('race_a', 1), 'the owner adds two marks on page 9');
select is((select x.answer::jsonb -> 'revisions' from extensions.dblink('race_a', pg_temp.edit_sql(781,
  pg_temp.at(pg_temp.answer(300), 5), jsonb_build_array(pg_temp.add(pg_temp.answer(300), 782, 9, 0.2, 0.2),
  pg_temp.add(pg_temp.answer(300), 783, 9, 0.8, 0.8) - 'geometry'))) as x(answer text)), pg_temp.at(pg_temp.answer(300), 6),
  'accepted: the page takes the geometry the first add carries');
select is(extensions.dblink_exec('race_a', 'commit'), 'COMMIT', 'and commits');

-- 4. The first change of the fifth item (revision 0 to 1) while the worker publishes a generation that names it.
-- A review command read its marks revision first, under the locking form: its state row exists, at revision 0, so the
-- publication can only learn of the member's change by waiting for that row's lock.
select is((select x.revision from extensions.dblink('race_setup', format('select private.lock_takeoff_count_marks_revision(%L)',
  pg_temp.answer(304))) as x(revision integer)), 0, 'the fifth item''s marks state exists, at revision 0');
select ok(pg_temp.begin_as('race_a', 1), 'the owner adds its first mark');
select is((select x.answer::jsonb -> 'revisions' from extensions.dblink('race_a', pg_temp.edit_sql(761,
  pg_temp.at(pg_temp.answer(304), 0), jsonb_build_array(pg_temp.add(pg_temp.answer(304), 762, 2, 0.5, 0.5)))) as x(answer text)),
  pg_temp.at(pg_temp.answer(304), 1), 'not yet committed');
select is(extensions.dblink_exec('race_b', 'begin'), 'BEGIN', 'the worker publishes a second generation meanwhile');
select is(extensions.dblink_exec('race_b', 'set local role service_role'), 'SET', 'as the service role');
select is(extensions.dblink_send_query('race_b', pg_temp.publish_marks_sql(901, 2, jsonb_build_array(
  jsonb_build_object('page', 2, 'x', 0.8, 'y', 0.2, 'proposals', jsonb_build_array(pg_temp.proposal(304, 'g2-p4-1')))))), 1,
  'for the fifth item');
select ok(pg_temp.waits_for('race_b', 'race_a'), 'the publication waits for the fifth item''s marks state');
select is(extensions.dblink_exec('race_a', 'commit'), 'COMMIT', 'the owner''s first change commits');
select ok(pg_temp.answered('race_b'), 'the publication answers');
create temp table late_generation as select x.answer::jsonb as answer
from extensions.dblink_get_result('race_b', false) as x(answer text);
select diag(concat('late generation: ', extensions.dblink_error_message('race_b')));
select results_eq($$select (a ->> 'answer_id')::uuid, (a ->> 'effective')::boolean, (a ->> 'revision')::integer
  from late_generation, jsonb_array_elements(answer -> 'answers') a$$,
  $$values (pg_temp.answer(304), false, 1)$$,
  'it sees the revision the member left (1, not 0): the member''s mark stands, the generation waits');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(answer text)), 0, 'and is done');
select is(extensions.dblink_exec('race_b', 'commit'), 'COMMIT', 'its transaction ends');
select results_eq($$select (s ->> 'pending')::integer, (s ->> 'retained')::integer, (s ->> 'revision')::integer
  from (select private.takeoff_count_mark_summary(pg_temp.answer(304)) s) x$$, $$values (1, 1, 1)$$,
  'the fifth item keeps the member''s mark, one more pending');


-- 10–14. Review of #485. The rows' rules evaluated (none fails), the owner an engineer of the affaire again.
select is(extensions.dblink_exec('race_setup', format($rules$begin;
  update public.takeoff_items set rules_stale = false, rules_evaluated_at = now(), rule_results = '[]'::jsonb where job_id = %L;
  %s;
  commit;$rules$, pg_temp.job(), pg_temp.set_role_sql(1, 'engineer'))), 'COMMIT', 'the rows'' rules are evaluated');
-- The table's acceptance of an item, as a selection read now (its marks revision included) builds it.
create function pg_temp.accept_sql(item integer, key integer, marks_revision integer) returns text language sql stable as $$
  select format($review$select public.review_takeoff_items(%L, %L, %L::jsonb)::text$review$, pg_temp.tenant(), pg_temp.f(20),
    jsonb_build_object('command_version', 1, 'intent_key', pg_temp.f(key), 'gesture', 'accept_measured',
      'scope', '{"kind":"affaire"}'::jsonb, 'apply', jsonb_build_array(pg_temp.f(item)), 'skipped', '[]'::jsonb,
      'targets', jsonb_build_array(jsonb_build_object('item_id', pg_temp.f(item), 'entry_revision', 0,
        'answers', jsonb_build_array(jsonb_build_object('answer_id', pg_temp.answer(item), 'decision_revision', 0,
          'entry_revision', 0, 'marks_revision', marks_revision))))))
$$;
create function pg_temp.mark_of(item integer) returns jsonb language sql stable as $$
  select pg_temp.add(pg_temp.answer(item), 900 + item, 2, 0.15, 0.85)
$$;

-- 10. An edit holds the third item's marks when its acceptance arrives.
create temp table third_before as select coalesce(pg_temp.revision(302), 0) as revision;
select ok(pg_temp.begin_as('race_a', 1), 'the owner adds a mark to the third item');
select is((select x.answer::jsonb -> 'revisions' from extensions.dblink('race_a', pg_temp.edit_sql(791,
  pg_temp.at(pg_temp.answer(302), (select revision from third_before)), jsonb_build_array(pg_temp.mark_of(302))))
  as x(answer text)), pg_temp.at(pg_temp.answer(302), (select revision from third_before) + 1), 'not yet committed');
select ok(pg_temp.begin_as('race_b', 1), 'the table accepts the item meanwhile, with the marks its selection saw');
select is(extensions.dblink_send_query('race_b', pg_temp.accept_sql(302, 792, (select revision from third_before))), 1, 'sent');
select ok(pg_temp.waits_for('race_b', 'race_a'), 'the acceptance waits for the answer''s marks');
select is(extensions.dblink_exec('race_a', 'commit'), 'COMMIT', 'the edit commits');
select ok(pg_temp.answered('race_b'), 'the acceptance answers');
select is((select x.outcome::jsonb from extensions.dblink_get_result('race_b', false) as x(outcome text)),
  jsonb_build_object('outcome', 'stale', 'stale', jsonb_build_array(pg_temp.f(302))), 'stale: the marks changed under it');
select diag(concat('acceptance after an edit: ', extensions.dblink_error_message('race_b')));
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(outcome text)), 0, 'and is done');
select is(extensions.dblink_exec('race_b', 'commit'), 'COMMIT', 'its transaction ends');
select results_eq($$select is_verified, (select count(*)::integer from public.takeoff_item_answer_decisions
  where answer_id = pg_temp.answer(302)) from public.takeoff_items where id = pg_temp.f(802)$$, $$values (false, 0)$$,
  'no row verified, no decision');

-- 11. An acceptance holds the fourth item's marks when an edit arrives.
create temp table fourth_before as select coalesce(pg_temp.revision(303), 0) as revision;
select ok(pg_temp.begin_as('race_b', 1), 'the table accepts the fourth item');
select is((select x.outcome::jsonb ->> 'outcome' from extensions.dblink('race_b', pg_temp.accept_sql(303, 793,
  (select revision from fourth_before))) as x(outcome text)), 'applied', 'applied, not yet committed');
select ok(pg_temp.begin_as('race_a', 1), 'an operator corrects its marks meanwhile');
select is(extensions.dblink_send_query('race_a', pg_temp.edit_sql(794, pg_temp.at(pg_temp.answer(303),
  (select revision from fourth_before)), jsonb_build_array(pg_temp.mark_of(303)))), 1, 'from the revision both saw');
select ok(pg_temp.waits_for('race_a', 'race_b'), 'the edit waits for the acceptance');
select is(extensions.dblink_exec('race_b', 'commit'), 'COMMIT', 'the acceptance commits');
select ok(pg_temp.answered('race_a'), 'the edit answers');
select is((select x.answer::jsonb -> 'revisions' from extensions.dblink_get_result('race_a', false) as x(answer text)),
  pg_temp.at(pg_temp.answer(303), (select revision from fourth_before) + 1), 'on the next revision');
select diag(concat('edit after an acceptance: ', extensions.dblink_error_message('race_a')));
select is((select count(*)::integer from extensions.dblink_get_result('race_a', false) as x(answer text)), 0, 'and is done');
select is(extensions.dblink_exec('race_a', 'commit'), 'COMMIT', 'the edit commits');
select results_eq($$select d.kind, d.marks_revision, p.decision_effective from public.takeoff_item_answer_decisions d
  join private.takeoff_item_table_pairs(pg_temp.tenant(), pg_temp.f(20), null) p on p.answer_id = d.answer_id
  where d.answer_id = pg_temp.answer(303)$$, $$select 'accepted'::text, revision, 'none'::text from fourth_before$$,
  'the acceptance stands on the marks it saw, and is a decision to take again now that they changed');

-- 12. An edit holds the job of its answer when the plan is sent.
create temp table second_before as select coalesce(pg_temp.revision(301), 0) as revision;
select ok(pg_temp.begin_as('race_a', 1), 'the owner adds a mark to the second item');
select is((select x.answer::jsonb -> 'revisions' from extensions.dblink('race_a', pg_temp.edit_sql(795,
  pg_temp.at(pg_temp.answer(301), (select revision from second_before)), jsonb_build_array(pg_temp.mark_of(301))))
  as x(answer text)), pg_temp.at(pg_temp.answer(301), (select revision from second_before) + 1), 'not yet committed');
select is(extensions.dblink_exec('race_b', 'begin'), 'BEGIN', 'the plan is sent meanwhile');
select is(extensions.dblink_exec('race_b', 'set local session_replication_role = replica'), 'SET', 'as the send writes its job');
select is(extensions.dblink_send_query('race_b', format($send$with s as (update public.takeoff_jobs
  set status = 'applied' where id = %L returning status) select status::text from s$send$, pg_temp.job())), 1, 'its job applied');
select ok(pg_temp.waits_for('race_b', 'race_a'), 'the send waits for the edit');
select is(extensions.dblink_exec('race_a', 'commit'), 'COMMIT', 'the edit commits first');
select ok(pg_temp.answered('race_b'), 'the send goes on');
select is((select x.status from extensions.dblink_get_result('race_b', false) as x(status text)), 'applied', 'and applies the job');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(status text)), 0, 'and is done');
select is(extensions.dblink_exec('race_b', 'commit'), 'COMMIT', 'the send commits');
select is(pg_temp.revision(301), (select revision from second_before) + 1, 'the correction made before the send stands');

-- 13. A send holds the job when an edit arrives.
select is(extensions.dblink_exec('race_setup', format($back$begin; set local session_replication_role = replica;
  update public.takeoff_jobs set status = 'completed' where id = %L; commit;$back$, pg_temp.job())), 'COMMIT',
  'the job completed again, for the next case');
select is(extensions.dblink_exec('race_b', 'begin'), 'BEGIN', 'the plan is sent');
select is(extensions.dblink_exec('race_b', 'set local session_replication_role = replica'), 'SET', 'as the send writes its job');
select is((select x.status from extensions.dblink('race_b', format($send$with s as (update public.takeoff_jobs
  set status = 'applied' where id = %L returning status) select status::text from s$send$, pg_temp.job())) as x(status text)), 'applied',
  'its job applied, not yet committed');
select ok(pg_temp.begin_as('race_a', 1), 'the owner corrects the second item meanwhile');
select is(extensions.dblink_send_query('race_a', pg_temp.edit_sql(796, pg_temp.at(pg_temp.answer(301),
  (select revision from second_before) + 1), jsonb_build_array(pg_temp.add(pg_temp.answer(301), 797, 2, 0.35, 0.85)))), 1, 'sent');
select ok(pg_temp.waits_for('race_a', 'race_b'), 'the edit waits for the send');
select is(extensions.dblink_exec('race_b', 'commit'), 'COMMIT', 'the send commits');
select ok(pg_temp.answered('race_a'), 'the edit answers');
select is((select count(*)::integer from extensions.dblink_get_result('race_a', false) as x(answer text)), 0, 'with no result');
select ok(extensions.dblink_error_message('race_a') like '%TAKEOFF_MARKS_PLAN_SENT%', 'refused: the plan is sent');
select is((select count(*)::integer from extensions.dblink_get_result('race_a', false) as x(answer text)), 0, 'and is done');
select is(extensions.dblink_exec('race_a', 'rollback'), 'ROLLBACK', 'its transaction ends');
select is(pg_temp.revision(301), (select revision from second_before) + 1, 'nothing of it was written');

-- 14. An edit's answer lost, the plan sent since: the same intention again answers its receipt.
select is(extensions.dblink_exec('race_setup', format($back$begin; set local session_replication_role = replica;
  update public.takeoff_jobs set status = 'completed' where id = %L; commit;$back$, pg_temp.job())), 'COMMIT', 'completed again');
create temp table fifth_before as select coalesce(pg_temp.revision(304), 0) as revision;
create temp table lost_edit as select pg_temp.edit_sql(798, pg_temp.at(pg_temp.answer(304), (select revision from fifth_before)),
  jsonb_build_array(pg_temp.mark_of(304))) as statement;
select ok(pg_temp.begin_as('race_a', 1), 'the owner corrects the fifth item');
create temp table lost_receipt as select (x.answer::jsonb ->> 'command_id')::uuid as id
from extensions.dblink('race_a', (select statement from lost_edit)) as x(answer text);
select is(extensions.dblink_exec('race_a', 'commit'), 'COMMIT', 'it commits; its answer is lost on the way');
select is(extensions.dblink_exec('race_setup', format($send$begin; set local session_replication_role = replica;
  update public.takeoff_jobs set status = 'applied' where id = %L; commit;$send$, pg_temp.job())), 'COMMIT', 'the plan is sent');
select ok(pg_temp.begin_as('race_b', 1), 'the server sends the same edit again');
select results_eq($$select (x.answer::jsonb ->> 'replayed')::boolean, (x.answer::jsonb ->> 'command_id')::uuid
  from extensions.dblink('race_b', (select statement from lost_edit)) as x(answer text)$$,
  $$select true, id from lost_receipt$$, 'its receipt, replayed, not a refusal');
select is(extensions.dblink_exec('race_b', 'commit'), 'COMMIT', 'its transaction ends');
select is(pg_temp.revision(304), (select revision from fifth_before) + 1, 'nothing written twice');

select is(extensions.dblink_exec('race_setup', $cleanup$
begin;
set local session_replication_role = replica;
do $clean$
declare
  target uuid;
  entry record;
begin
  for target in select distinct m.tenant_id from public.tenant_memberships m
    where m.user_id in ('d5f00000-0000-4000-8000-000000000001', 'd5f00000-0000-4000-8000-000000000002')
  loop
  delete from private.takeoff_launch_usage u using public.takeoff_launch_requests r where r.id = u.request_id and r.tenant_id = target;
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
delete from private.takeoff_host_slots where host_id = 'urn:uuid:d5f00000-0000-4000-8000-000000000099';
delete from private.takeoff_local_job_work where host_id = 'urn:uuid:d5f00000-0000-4000-8000-000000000099';
delete from public.profiles where id in ('d5f00000-0000-4000-8000-000000000001', 'd5f00000-0000-4000-8000-000000000002');
delete from auth.users where id in ('d5f00000-0000-4000-8000-000000000001', 'd5f00000-0000-4000-8000-000000000002');
commit;
$cleanup$), 'COMMIT', 'synthetic fixtures and the Mac''s slot cleaned');
select is((select count(*)::integer from public.takeoff_count_marks where project_id = pg_temp.f(20)), 0, 'no mark is left');
select is(extensions.dblink_disconnect(session.name), 'OK', format('%s disconnected', session.name))
from (values ('race_setup'), ('race_a'), ('race_b')) as session(name);
select * from finish();
rollback;
