-- « Nouveau poste » from the plan and the send by item (20261208234912_takeoff_manual_poste_on_plan.sql, section 5): a
-- plan whose analysis holds a manual answer is sent with it, or with it left out; the send reads each item from the
-- revision its answer names. The fixture is takeoff-item-send.test.sql's (its sections 1 and the server's helpers).
-- Isolation justified: the writer's comparisons under its locks are the database's own guarantees. All values are
-- fictional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();


create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('d5b00000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.host() returns text language sql immutable as $$ select 'urn:uuid:d5b00000-0000-4000-8000-000000000099' $$;
create function pg_temp.selection() returns jsonb language sql immutable as $$
  select jsonb_build_object('profileId', 'profil-fictif', 'model', 'modele-fictif', 'reasoningEffort', null, 'hostId', pg_temp.host(),
    'authorizationId', 'autorisation-fictive')
$$;
create function pg_temp.sign_in(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.f(n)::text, true);
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.f(n))::text, true);
$$;
-- One tenant: the engineer who owns the affaires (1), an engineer who does not (2), a director (3), an admin (4); another
-- tenant's admin (5).
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select pg_temp.f(n), 'manual-poste-send-' || n || '@example.test', '{}'::jsonb, now() from generate_series(1, 5) as n;
update public.tenant_memberships set is_default = false where user_id::text like 'd5b00000-%';
insert into public.tenants (id, name, slug) values (pg_temp.f(10), 'Envoi par poste (fictif)', 'manual-poste-send-test'),
  (pg_temp.f(11), 'Autre entreprise (fictive)', 'manual-poste-send-other-test');
update public.feature_flags set enabled = true where tenant_id = pg_temp.f(10) and flag_key = 'TAKEOFF_MODULE_ENABLED';
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  (pg_temp.f(10), pg_temp.f(1), 'engineer', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(2), 'engineer', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(3), 'director', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(4), 'admin', true, '2020-01-01'),
  (pg_temp.f(11), pg_temp.f(5), 'admin', true, '2020-01-01');
-- Affaire 20 reads its plan against its list; 21 reads its plan freely (the first order); 22 has a list of its own.
insert into public.estimate_projects (id, tenant_id, user_id, name)
select pg_temp.f(20 + n), pg_temp.f(10), pg_temp.f(1), 'Affaire de postes ' || n || ' (fictive)' from generate_series(0, 2) as n;
insert into public.affaire_intake_uploads (id, project_id, created_by, status)
select pg_temp.f(30 + n), pg_temp.f(20 + n), pg_temp.f(1), 'ready' from generate_series(0, 2) as n;
insert into public.affaire_briefs (id, project_id, upload_id, status, summary, project_object, confirmed_at, confirmed_by)
select pg_temp.f(60 + n), pg_temp.f(20 + n), pg_temp.f(30 + n), 'confirme', 'Résumé fictif', 'Objet fictif', now(), pg_temp.f(1)
from generate_series(0, 2) as n;
insert into public.plan_sets (id, tenant_id, project_id, name)
select pg_temp.f(40 + n), pg_temp.f(10), pg_temp.f(20 + n), 'Plans du dossier' from generate_series(0, 2) as n;
-- One plan per affaire (100 + n), read on its pages 2 and 7.
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
select pg_temp.f(100 + n), pg_temp.f(10), pg_temp.f(40 + n), 'plan-1.pdf',
  concat_ws('/', pg_temp.f(10), pg_temp.f(40 + n), pg_temp.f(100 + n), 'plan-1.pdf'), 'application/pdf', 8, 9
from generate_series(0, 2) as n;

-- The lists: affaire 20 has three items (lavabo 300, vanne 301, baignoire 302) in its revision 310; affaire 22 one item
-- (320) in its revision 330. Written as the list's function stores them (its digest is fictional: the seal compares it).
set local session_replication_role = replica;
insert into public.takeoff_list_items (id, tenant_id, project_id, origin_kind, created_in_revision, created_by) values
  (pg_temp.f(300), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(301), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(302), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(320), pg_temp.f(10), pg_temp.f(22), 'manual', 1, pg_temp.f(1));
insert into public.takeoff_list_revisions (id, tenant_id, project_id, revision, cause, sources, item_count, content_sha256,
  gesture_sha256, intent_key, created_by) values
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), 1, 'item_added', '{}', 3, repeat('1', 64), repeat('a', 64), pg_temp.f(311), pg_temp.f(1)),
  (pg_temp.f(330), pg_temp.f(10), pg_temp.f(22), 1, 'item_added', '{}', 1, repeat('2', 64), repeat('b', 64), pg_temp.f(331), pg_temp.f(1));
insert into public.takeoff_list_revision_entries (revision_id, tenant_id, project_id, item_id, position, source_key, label,
  expected_unit, origin_kind, origin) values
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(300), 0, 'manual:lavabo', 'Lavabo (fictif)', 'u', 'manual', '{"kind":"manual"}'),
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(301), 1, 'manual:vanne', 'Vanne DN32 (fictive)', 'u', 'manual', '{"kind":"manual"}'),
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(302), 2, 'manual:baignoire', 'Baignoire (fictive)', 'u', 'manual', '{"kind":"manual"}'),
  (pg_temp.f(330), pg_temp.f(10), pg_temp.f(22), pg_temp.f(320), 0, 'dpgf:wc', 'WC (fictif)', 'u', 'dpgf',
    jsonb_build_object('kind', 'dpgf', 'importId', pg_temp.f(340), 'rawRowId', pg_temp.f(341)));
set local session_replication_role = origin;

-- The confirmed preparation of an affaire's plan, and the manifest of one unit the server seals for it (dispatcher test).
create function pg_temp.digest(plan uuid) returns text language sql immutable as $$
  select encode(sha256(convert_to(plan::text, 'UTF8')), 'hex')
$$;
create function pg_temp.snapshot(project integer) returns jsonb language sql as $$
  select jsonb_build_object('schema_version', 1, 'preparation_revision', 1, 'confirmed_by', pg_temp.f(1),
    'confirmed_at', '2026-11-22T08:00:00Z', 'execution_selection', pg_temp.selection(),
    'readiness', jsonb_build_object('status', 'ready', 'can_launch', true, 'blockers', '[]'::jsonb, 'reservations', '[]'::jsonb),
    'preparation', jsonb_build_object('schema_version', 1,
      'destination', '{"kind":"analysis_only","estimate_version_id":null}'::jsonb,
      'processing', '{"level":"C","provider":"chatgpt"}'::jsonb,
      'sources', (select jsonb_agg(jsonb_build_object('document_id', f.id, 'document_name', f.file_name, 'kind', 'plan',
          'active', true, 'confirmed', true, 'plan_set_id', f.plan_set_id, 'file_path', f.file_path, 'page_count', f.page_count,
          'source_updated_at', f.updated_at, 'content_hash', pg_temp.digest(f.id), 'pages', '[2, 7]'::jsonb))
        from public.plan_files f where f.plan_set_id = pg_temp.f(project + 20))))
$$;
create function pg_temp.list_order(p_revision integer) returns jsonb language sql stable as $$
  select jsonb_build_object('kind', 'item_list', 'version', 2, 'list', jsonb_build_object('revision_id', r.id, 'revision', r.revision,
    'content_sha256', r.content_sha256, 'item_count', r.item_count)) from public.takeoff_list_revisions r
  where r.id = pg_temp.f(p_revision)
$$;
create function pg_temp.manifest(project integer, order_ jsonb) returns jsonb language sql as $$
  select jsonb_build_object('format_version', 2, 'intent', 'initial', 'order', order_,
    'dispatch', jsonb_build_object('order', 'display_name', 'version', 1),
    'units', (select jsonb_agg(jsonb_build_object('key', 'plan:' || f.id, 'ordinal', 1, 'plans', jsonb_build_array(f.id),
      'pages', '[2, 7]'::jsonb, 'page_count', 9, 'vector_pages', 0, 'budget', jsonb_build_object('tokens', 400000, 'cost_cents', 2500)))
      from public.plan_files f where f.plan_set_id = pg_temp.f(project + 20)),
    'plans', (select jsonb_agg(jsonb_build_object('entry_key', f.id, 'plan_file_id', f.id, 'name', f.file_name, 'logical_id', f.id,
      'intake_document_id', null, 'generation', 'generation-fictive-1', 'content_sha256', pg_temp.digest(f.id),
      'pages', '[2, 7]'::jsonb, 'page_count', 9)) from public.plan_files f where f.plan_set_id = pg_temp.f(project + 20)),
    'coverage', jsonb_build_object('plans_retained', 1, 'plans_omitted', '[]'::jsonb), 'references', '[]'::jsonb,
    'budget', jsonb_build_object('tokens', 400000, 'cost_cents', 2500))
$$;
create function pg_temp.order_of(project integer) returns jsonb language sql stable as $$
  select case project when 20 then pg_temp.list_order(310) when 22 then pg_temp.list_order(330)
    else '{"kind":"free_extraction","version":1,"list":null}'::jsonb end
$$;
-- The job of an affaire's round: 1000 + 10 * round + n.
create function pg_temp.job(project integer, round integer) returns uuid language sql immutable as $$
  select pg_temp.f(1000 + 10 * round + project - 20)
$$;
create function pg_temp.latest_job(project integer) returns uuid language sql as $$
  select j.id from public.takeoff_jobs j where j.project_id = pg_temp.f(project) order by j.created_at desc, j.id desc limit 1
$$;
create function pg_temp.launch(project integer, round integer) returns table (outcome text, request_id uuid, job_id uuid)
language sql as $$
  select * from public.launch_manual_takeoff_plan_request(pg_temp.f(10), pg_temp.f(project), pg_temp.f(1),
    pg_temp.f(500 + 10 * round + project - 20), case when round = 1 then 'initial' else 'reread_plans' end,
    case when round = 1 then null else pg_temp.latest_job(project) end, pg_temp.host(), pg_temp.selection(),
    pg_temp.manifest(project, pg_temp.order_of(project)), pg_temp.snapshot(project),
    jsonb_build_array(jsonb_build_object('id', pg_temp.job(project, round), 'plan_set_id', pg_temp.f(project + 20),
      'launch_unit_key', 'plan:' || pg_temp.f(100 + project - 20), 'source_file_name', 'plan-1.pdf',
      'source_file_type', 'application/pdf', 'source_file_size_bytes', 8, 'prompt_version', 'fixture',
      'execution_host_id', pg_temp.host())),
    pg_temp.f(project + 20), 1, array[pg_temp.f(100 + project - 20)])
$$;
create function pg_temp.claim(job uuid, token integer) returns integer language sql as $$
  select count(*)::integer from public.claim_observed_local_takeoff_job(job, pg_temp.f(10), pg_temp.host(), clock_timestamp(),
    pg_temp.f(token), clock_timestamp() + interval '30 minutes', 'modele-fictif', 'fixture', 'pending', 0)
$$;
create function pg_temp.confirm(project integer) returns void language sql as $$
  insert into public.takeoff_preparations (tenant_id, project_id, revision, draft, confirmed_snapshot, confirmed_at, confirmed_by,
    updated_by)
  values (pg_temp.f(10), pg_temp.f(project), 1, pg_temp.snapshot(project) -> 'preparation', pg_temp.snapshot(project), now(),
    pg_temp.f(1), pg_temp.f(1))
$$;
set local session_replication_role = replica;
select pg_temp.confirm(20 + n) from generate_series(0, 2) as n;
set local session_replication_role = origin;

-- The worker's publication: its rows (each a contribution's), its answers, what it saw outside the list, its result.
create function pg_temp.row_(n integer, quantity numeric, page integer, unit text default 'u') returns jsonb language sql immutable as $$
  select jsonb_build_object('id', pg_temp.f(n), 'designation', 'Lavabo (fictif)', 'quantity', quantity, 'unit', unit,
    'confidence', 0.9, 'evidence', 'Symboles LAV fictifs', 'source_file_name', 'plan-1.pdf', 'source_page', page,
    'metadata', '{}'::jsonb)
$$;
create function pg_temp.rows_(round integer) returns jsonb language sql immutable as $$
  select jsonb_build_array(pg_temp.row_(800 + 10 * round + 1, 2, 2), pg_temp.row_(800 + 10 * round + 2, 1, 7))
$$;
create function pg_temp.observation(role text, page integer, quantity numeric, unit text, item integer default null,
  chunk text default 'f1-b1') returns jsonb language sql immutable as $$
  select jsonb_build_object('page', page, 'evidence', 'Symboles LAV fictifs', 'method', 'symbol_count', 'confidence', 0.9,
    'quantity', quantity, 'unit', unit, 'measurement_basis', null, 'role', role, 'source', 'model', 'chunk_id', chunk,
    'vector_key', null, 'takeoff_item_id', case when item is null then null else pg_temp.f(item) end)
$$;
-- The lavabo measured (2 on page 2 and 1 on page 7, each a row of the result; page 7 read again by the second fragment,
-- an alternative); the valve uncertain (its page 7 unreadable, a candidate value, a vector reading of its page 2); the
-- bathtub not found.
create function pg_temp.answers(round integer) returns jsonb language sql immutable as $$
  select jsonb_build_array(
    jsonb_build_object('item_id', pg_temp.f(300), 'outcome', 'measured', 'reasons', '[]'::jsonb,
      'searched_pages', '[2, 7]'::jsonb, 'unreadable_pages', '[]'::jsonb, 'quantity', jsonb_build_object('value', 3, 'unit', 'u'),
      'candidate', null, 'observations', jsonb_build_array(
        pg_temp.observation('contribution', 2, 2, 'u', 800 + 10 * round + 1),
        pg_temp.observation('contribution', 7, 1, 'u', 800 + 10 * round + 2),
        pg_temp.observation('alternative', 7, 1, 'u', null, 'f2-b1'))),
    jsonb_build_object('item_id', pg_temp.f(301), 'outcome', 'uncertain',
      'reasons', jsonb_build_array(
        jsonb_build_object('code', 'QUALIFIER_UNREADABLE', 'by', 'model', 'text', 'Le diamètre est illisible (fictif).',
          'chunk_id', 'f1-b1'),
        jsonb_build_object('code', 'PAGES_UNREADABLE', 'by', 'worker', 'text', null, 'chunk_id', null)),
      'searched_pages', '[2]'::jsonb, 'unreadable_pages', '[7]'::jsonb, 'quantity', null,
      'candidate', jsonb_build_object('value', 1, 'unit', 'u'), 'observations', jsonb_build_array(
        pg_temp.observation('candidate', 2, 1, 'u'),
        jsonb_build_object('page', 2, 'evidence', 'Réseau EF fictif', 'method', 'vector_reading', 'confidence', 0.7,
          'quantity', 4.5, 'unit', 'm', 'role', 'candidate', 'source', 'vector', 'vector_key', pg_temp.f(861 + 10 * round)))),
    jsonb_build_object('item_id', pg_temp.f(302), 'outcome', 'not_found',
      'reasons', jsonb_build_array(jsonb_build_object('code', 'NO_INDICATION', 'by', 'model', 'text', 'Aucun indice (fictif).',
        'chunk_id', 'f1-b1')),
      'searched_pages', '[7, 2]'::jsonb, 'unreadable_pages', '[]'::jsonb, 'observations', '[]'::jsonb))
$$;
create function pg_temp.valid(round integer default 1) returns jsonb language sql immutable as $$
  select pg_temp.answers(round)
$$;
create function pg_temp.findings() returns jsonb language sql immutable as $$
  select jsonb_build_array(jsonb_build_object('page', 2, 'designation', 'Chauffe-eau (fictif)', 'evidence', 'Symbole CE fictif',
    'chunk_id', 'f1-b1'))
$$;
-- The vector reading of page 2 as today's vector reading writes it (its page, one excluded row and its geometry, no
-- choice of source): the row the valve's vector observation names.
create function pg_temp.vector(round integer) returns jsonb language sql immutable as $$
  select jsonb_build_object('pages', jsonb_build_array(jsonb_build_object('id', pg_temp.f(860 + 10 * round),
      'plan_file_id', pg_temp.f(100), 'source_file_name', 'plan-1.pdf', 'source_page', 2, 'reading', '{}'::jsonb,
      'schema_version', 1, 'rule_anchors', null)),
    'items', jsonb_build_array(jsonb_build_object('id', pg_temp.f(861 + 10 * round), 'designation', 'Réseau EF (fictif)',
      'quantity', 4.5, 'unit', 'm', 'confidence', 0.7, 'evidence', 'Réseau EF fictif', 'source_file_name', 'plan-1.pdf',
      'source_page', 2, 'is_excluded', true, 'exclusion_reason', 'Lecture vectorielle (fictive).', 'metadata', '{}'::jsonb,
      'rules_stale', false)),
    'geometries', jsonb_build_array(jsonb_build_object('takeoff_item_id', pg_temp.f(861 + 10 * round),
      'vector_page_id', pg_temp.f(860 + 10 * round), 'geometry', '{"kind":"network"}'::jsonb, 'schema_version', 1)),
    'choices', '[]'::jsonb)
$$;
-- The result, with a POSTE_HORS_LISTE warning for each finding, as the reading writes it.
create function pg_temp.result_(findings jsonb default '[]'::jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object('extracted_json', '{}'::jsonb, 'warnings', coalesce((select jsonb_agg(jsonb_build_object(
      'code', 'POSTE_HORS_LISTE', 'severity', 'info', 'message', 'Page ' || (f ->> 'page') || ' : ' || (f ->> 'designation')))
      from jsonb_array_elements(findings) f), '[]'::jsonb), 'tables', '[]'::jsonb,
    'provider_meta', '{}'::jsonb, 'confidence', null, 'token_count', 10, 'cost_cents', 0, 'duration_ms', 5,
    'job_duration_ms', 6, 'run_metrics', '[]'::jsonb)
$$;
create function pg_temp.publish(job uuid, token integer, answers jsonb, items jsonb, vector jsonb default pg_temp.vector(1),
  pages integer[] default array[2, 7], findings jsonb default pg_temp.findings(), result jsonb default null)
returns table (result_id uuid, replayed boolean, answer_count integer) language sql as $$
  select * from public.publish_takeoff_item_answers(job, pg_temp.f(token), '2026-11-22T09:00:00Z', 'modele-fictif',
    'takeoff-c-postes-v1', '{"schema_version": "v2", "prompt_version": "takeoff-c-postes-v1"}'::jsonb, pages, answers, findings,
    coalesce(result, pg_temp.result_(findings)), items, vector)
$$;
-- The released end of a job, then the commit's check of this transaction, as a commit runs it.
create function pg_temp.finalize_and_commit_check(job uuid, token integer, items jsonb) returns uuid language plpgsql as $$
declare
  result uuid;
begin
  result := public.finalize_local_takeoff_result(job, pg_temp.f(10), pg_temp.f(token), '2026-11-22T09:00:00Z', 'modele-fictif',
    'fixture', pg_temp.result_(), items, null);
  set constraints zz_require_takeoff_item_answers immediate;
  set constraints zz_require_takeoff_item_answers deferred;
  return result;
end;
$$;
create function pg_temp.states(project integer) returns setof text language sql as $$
  select r.state from public.read_takeoff_item_readings(pg_temp.f(10), pg_temp.f(project)) r order by r.item_position
$$;

-- Every activation, the second measuring order's included.
insert into private.takeoff_launch_activation (active_from) values (now() - interval '1 minute');
insert into private.takeoff_completion_activation (active_from) values (now() - interval '1 minute');
insert into private.takeoff_plan_dispatch_activation (active_from) values (now() - interval '1 minute');
insert into private.takeoff_item_list_order_activation (active_from) values (now() - interval '1 minute')
on conflict (singleton) do update set active_from = excluded.active_from;
-- A reading against the list, published: the lavabo measured (rows 811, 812), the valve uncertain, the bathtub not found.
select results_eq($$select outcome from pg_temp.launch(20, 1)$$, $$values ('admitted'::text)$$, 'a reading against the list is admitted');
select is((select job_id from public.dispatch_next_takeoff_host_job(pg_temp.host())), pg_temp.job(20, 1), 'its plan is handed');
select is(pg_temp.claim(pg_temp.job(20, 1), 901), 1, 'and claimed');
select results_eq($$select replayed, answer_count from pg_temp.publish(pg_temp.job(20, 1), 901, pg_temp.valid(), pg_temp.rows_(1))$$,
  $$values (false, 3)$$, 'and published');
-- The server evaluated the rules of its rows (none fails), as it does after a reading.
update public.takeoff_items set rules_stale = false, rules_evaluated_at = now(), rule_results = '[]'::jsonb
where job_id = pg_temp.job(20, 1);
-- A location set by an operator on the plan: building A, level RDC.
insert into public.takeoff_plan_locations (tenant_id, project_id, source_kind, source_id, content_hash, revision,
  building_choice, building, building_set_by, building_set_at, building_set_revision, level_choice, level, level_set_by,
  level_set_at, level_set_revision, plan_file_id, document_name, created_by, updated_by)
values (pg_temp.f(10), pg_temp.f(20), 'plan_file', pg_temp.f(100), pg_temp.digest(pg_temp.f(100)), 1, 'value', 'A', pg_temp.f(1), now(),
  1, 'value', 'RDC', pg_temp.f(1), now(), 1, pg_temp.f(100), 'plan-1.pdf', pg_temp.f(1), pg_temp.f(1));

create function pg_temp.answer(item integer) returns uuid language sql stable as $$
  select a.id from public.takeoff_item_answers a where a.item_id = pg_temp.f(item) order by a.reading_revision desc limit 1
$$;
-- A command on these items as they are now (every current answer with its decision's revision, the scope's entry's
-- revision), applied to those named, with the gesture's own fields.
create function pg_temp.target(item integer) returns jsonb language sql stable as $$
  select jsonb_build_object('item_id', pg_temp.f(item),
    'entry_revision', coalesce((select e.revision from public.takeoff_item_entries e where e.item_id = pg_temp.f(item)
      and e.plan_logical_id is null), 0),
    'answers', coalesce((select jsonb_agg(jsonb_build_object('answer_id', a.id, 'decision_revision', coalesce(d.revision, 0),
        'entry_revision', coalesce(pe.revision, 0)))
      from public.takeoff_item_answers a left join public.takeoff_item_answer_decisions d on d.answer_id = a.id
      left join public.takeoff_item_entries pe on pe.item_id = a.item_id and pe.plan_logical_id = a.plan_logical_id
      where a.id = pg_temp.answer(item)), '[]'::jsonb))
$$;
create function pg_temp.cmd(gesture text, key integer, items integer[], apply integer[], extra jsonb default '{}'::jsonb)
returns jsonb language sql stable as $$
  select jsonb_build_object('command_version', 1, 'intent_key', pg_temp.f(key), 'gesture', gesture,
    'scope', '{"kind":"affaire"}'::jsonb,
    'targets', (select jsonb_agg(pg_temp.target(i) order by i) from unnest(items) i),
    'apply', coalesce((select jsonb_agg(pg_temp.f(i) order by i) from unnest(apply) i), '[]'::jsonb),
    'skipped', '[]'::jsonb) || extra
$$;
create function pg_temp.review(command jsonb) returns jsonb language sql as $$
  select public.review_takeoff_items(pg_temp.f(10), pg_temp.f(20), command)
$$;

-- Record the member's exclusion in the current reading. Later confirmations read the
-- decision revision, and only the other accepted items can produce estimate parts.
create function pg_temp.exclude_item(item integer, intent integer) returns text language sql as $$
  select pg_temp.review(pg_temp.cmd('set_aside',intent,array[item],array[item],'{"reason":"out_of_scope"}')) ->> 'outcome'
$$;

-- The write plan the server builds (src/lib/takeoff/item-send-plan.ts), read here from what is stored, as the service
-- reads it before the member confirms: built as the owner (the private readers are no member's), kept in a table the
-- member's session reads.
create temp table plans (name text primary key, body jsonb not null, payload jsonb);
grant select on plans to authenticated, service_role;
create function pg_temp.document(p_project integer default 20) returns jsonb language sql immutable as $$
  select jsonb_build_object('plan_file_id', pg_temp.f(100 + p_project - 20), 'content_hash', pg_temp.digest(pg_temp.f(100 + p_project - 20)),
    'logical_document_id', null, 'file_name', 'plan-1.pdf')
$$;
create function pg_temp.answers_of(p_job uuid, p_project integer default 20) returns jsonb language sql stable as $$
  with pairs as (select p.* from private.takeoff_item_table_pairs(pg_temp.f(10), pg_temp.f(p_project), pg_temp.f(100 + p_project - 20)) as p)
  select coalesce(jsonb_agg(jsonb_build_object('item_id', a.item_id, 'answer_id', a.id, 'revision', a.content_sha256,
      'decision_revision', case when pair.decision_effective in ('accepted', 'set_aside') then pair.decision_revision end,
      'entry_revision', e.revision) order by a.item_id), '[]'::jsonb)
  from public.takeoff_item_answers as a left join pairs as pair on pair.answer_id = a.id
  left join public.takeoff_item_entries as e on e.item_id = a.item_id and e.plan_logical_id = a.plan_logical_id
  where a.job_id = p_job
$$;
-- The parts of an item, as the planner gives them (each with its quantitative identity).
create function pg_temp.parts(p_job uuid, p_item integer, p_project integer default 20) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('answer_id', s.answer_id, 'answer_revision', s.answer_revision, 'kind', s.kind,
      'observation_ids', case when s.observation_id is null then '[]'::jsonb else jsonb_build_array(s.observation_id) end,
      'quantity', s.quantity, 'unit', s.unit, 'pages', to_jsonb(s.pages),
      'identity', jsonb_build_object('unit', (private.normalize_unit(s.unit)).unit_code, 'basis', null, 'network', null,
        'material', null, 'diameter', null)) order by s.observation_id), '[]'::jsonb)
  from private.takeoff_item_send_job_parts(pg_temp.f(10), pg_temp.f(p_project), p_job, array[2, 7]) as s where s.item_id = pg_temp.f(p_item)
$$;
create function pg_temp.new_line(p_job uuid, p_item integer, p_quantity numeric, p_section text default 'list:',
  p_section_id uuid default null, p_project integer default 20) returns jsonb language sql stable as $$
  select jsonb_build_object('key', pg_temp.f(p_item) || '|together', 'item_id', pg_temp.f(p_item), 'compartment_key', 'together',
    'line', jsonb_build_object('kind', 'new_line', 'section_key', p_section, 'section_id', p_section_id,
      'title', (select e.label from public.takeoff_list_revision_entries e where e.item_id = pg_temp.f(p_item) limit 1),
      'unit_code', 'u', 'order', 1),
    'unit_code', 'u', 'quantity_after', p_quantity, 'quantity', jsonb_build_object('kept_entry', false), 'rule', null,
    'contributions', pg_temp.parts(p_job, p_item, p_project), 'replaces', '[]'::jsonb)
$$;
create function pg_temp.earlier_line(p_job uuid, p_item integer, p_line uuid, p_quantity numeric, p_kind text default 'earlier_line',
  p_compartment text default 'together', p_kept boolean default false, p_project integer default 20)
returns jsonb language sql stable as $$
  select jsonb_build_object('key', pg_temp.f(p_item) || '|' || p_compartment, 'item_id', pg_temp.f(p_item),
    'compartment_key', p_compartment,
    'line', jsonb_build_object('kind', p_kind, 'estimate_item_id', i.id, 'expected_updated_at', i.updated_at,
      'expected_quantity', i.quantity),
    'unit_code', 'u', 'quantity_after', p_quantity, 'quantity', jsonb_build_object('kept_entry', p_kept), 'rule', null,
    'contributions', pg_temp.parts(p_job, p_item, p_project),
    'replaces', coalesce((select jsonb_agg(jsonb_build_object('job_id', p.job_id, 'answer_id', p.answer_id,
        'observation_ids', to_jsonb(p.observation_ids), 'quantity', p.quantity) order by p.id)
      from public.takeoff_item_send_parts p join public.takeoff_item_send_targets t on t.id = p.target_id
      where t.estimate_item_id = p_line and p.state = 'live' and p.plan_logical_id = pg_temp.f(100 + p_project - 20)), '[]'::jsonb))
  from public.estimate_items i where i.id = p_line
$$;
create function pg_temp.page_contributions(p_targets jsonb) returns jsonb language sql immutable as $$
  select coalesce(jsonb_agg(jsonb_build_object('page', g.page, 'item_ids', g.items, 'target_keys', g.keys,
      'observation_ids', g.observations) order by g.page), '[]'::jsonb)
  from (select (page.value #>> '{}')::integer as page, jsonb_agg(distinct t.value -> 'item_id') as items,
      jsonb_agg(distinct t.value -> 'key') as keys,
      coalesce(jsonb_agg(o.value) filter (where o.value is not null), '[]'::jsonb) as observations
    from jsonb_array_elements(p_targets) t(value)
    cross join lateral jsonb_array_elements(t.value -> 'contributions') c(value)
    cross join lateral jsonb_array_elements(c.value -> 'pages') page(value)
    left join lateral jsonb_array_elements(c.value -> 'observation_ids') o(value) on true
    group by 1) g
$$;
-- The settings a first draft would be created with, read by creating it in a block rolled back.
create function pg_temp.first_draft_settings(p_payload jsonb) returns jsonb language plpgsql as $$
declare
  settings jsonb;
begin
  begin
    perform public.persist_estimate_creation_atomic(pg_temp.f(10), pg_temp.f(1), pg_temp.f(20), null, p_payload, '[]'::jsonb, null);
    select jsonb_build_object('title', v.title, 'validite_jours', v.validite_jours, 'margin_multiplier', v.margin_multiplier,
      'margin_mode', v.margin_mode, 'currency', v.currency, 'margin_bp', v.margin_bp, 'discount_bp', v.discount_bp,
      'discount_amount_cents', v.discount_amount_cents, 'discount_mode', v.discount_mode, 'discount_steps', v.discount_steps,
      'global_coefficient', v.global_coefficient, 'tax_rate_bp', v.tax_rate_bp, 'rounding_mode', v.rounding_mode,
      'rounding_step_cents', v.rounding_step_cents, 'max_section_depth', v.max_section_depth,
      'calc_engine_version', v.calc_engine_version, 'contractor_role', v.contractor_role,
      'sale_coefficient_fo', v.sale_coefficient_fo, 'sale_coefficient_mo', v.sale_coefficient_mo)
      into settings from public.estimate_versions v where v.project_id = pg_temp.f(20);
    raise exception 'ITEM_SEND_TEST_PROBE';
  exception when others then
    if sqlerrm <> 'ITEM_SEND_TEST_PROBE' then
      raise;
    end if;
  end;
  return settings;
end;
$$;
create function pg_temp.payload(p_version integer) returns jsonb language sql immutable as $$
  select jsonb_build_object('id', pg_temp.f(p_version), 'title', null, 'date_devis', '2026-11-22', 'validite_jours', 30,
    'margin_multiplier', 1, 'margin_mode', 'fixed', 'currency', 'EUR', 'margin_bp', 0, 'discount_bp', 0,
    'discount_amount_cents', null, 'discount_mode', 'simple', 'discount_steps', '[]'::jsonb, 'global_coefficient', 1,
    'tax_rate_bp', 2000, 'rounding_mode', 'none', 'rounding_step_cents', 1, 'max_section_depth', 3,
    'contractor_role', 'principal', 'calc_engine_version', 3, 'gross_ht_cents', 0, 'discount_applied_cents', 0,
    'commercial_rounding_cents', 0, 'total_ht_cents', 0, 'total_tax_cents', 0, 'total_ttc_cents', 0)
$$;
-- The whole plan: its destination (a first draft from a payload, or an existing draft), its targets and sections, and
-- what it was computed from, read now.
create function pg_temp.plan(p_job uuid, p_version uuid, p_targets jsonb, p_sections jsonb default '[]'::jsonb,
  p_payload jsonb default null, p_project integer default 20) returns jsonb language sql as $$
  select jsonb_build_object('format', 'takeoff_item_send', 'version', 1, 'job_id', p_job, 'plan_key', pg_temp.f(100 + p_project - 20),
    'list', jsonb_build_object('revision_id', pg_temp.f(case when p_project = 22 then 330 else 310 end), 'revision', 1),
    'destination', case when p_version is null then jsonb_build_object('kind', 'first_draft')
      else jsonb_build_object('kind', 'existing_draft', 'version_id', p_version) end,
    'engine', 3, 'breakdown', 'together', 'sections', p_sections, 'targets', p_targets,
    'page_contributions', pg_temp.page_contributions(p_targets), 'page_decisions', '[]'::jsonb,
    'left_out', coalesce((select jsonb_agg(jsonb_build_object('item_id',a.item_id,'reason','set_aside') order by a.item_id)
      from public.takeoff_item_answers a join public.takeoff_item_answer_decisions d on d.answer_id = a.id
      where a.job_id = p_job and d.kind = 'set_aside'), '[]'::jsonb),
    'parts_not_sent', '[]'::jsonb,
    'dependencies', jsonb_build_object('answers', pg_temp.answers_of(p_job, p_project),
      'affaire_entries', coalesce((select jsonb_agg(jsonb_build_object('item_id', e.item_id, 'revision', e.revision))
        from public.takeoff_item_entries e where e.project_id = pg_temp.f(p_project) and e.plan_logical_id is null), '[]'::jsonb),
      'rules', '[]'::jsonb, 'location_generation', null, 'plan_pages', '[2, 7]'::jsonb,
      'earlier_targets', case when p_version is null then '[]'::jsonb
        else private.takeoff_item_send_earlier_targets(pg_temp.f(10), p_version) end,
      'lines', case when p_version is null then '[]'::jsonb else coalesce((select jsonb_agg(jsonb_build_object('estimate_item_id', i.id,
          'updated_at', i.updated_at, 'quantity', i.quantity,
          'dpgf', case when i.source_provider = 'dpgf' then jsonb_build_object('import_id', null, 'raw_row_id', null,
            'reference', private.takeoff_item_send_dpgf_reference(pg_temp.f(10), i.source_metadata)) end) order by i.id)
        from public.estimate_items i where i.version_id = p_version and i.item_type = 'line'
          and (i.id in (select (t.value #>> '{line,estimate_item_id}')::uuid from jsonb_array_elements(p_targets) t(value))
            or i.id in (select t.estimate_item_id from public.takeoff_item_send_targets t where t.version_id = p_version))),
        '[]'::jsonb) end,
      'pages_in_estimate', case when p_version is null then '[]'::jsonb else (select coalesce(jsonb_agg(jsonb_build_object(
          'page', h.value -> 'page', 'earlier_job_ids', h.value -> 'earlier_job_ids', 'estimate_item_ids', h.value -> 'estimate_item_ids')),
          '[]'::jsonb)
        from jsonb_array_elements(private.takeoff_item_send_held_pages(pg_temp.f(10), p_version, p_job, pg_temp.document(p_project),
          array[2, 7])) h(value)) end,
      'stamps', jsonb_build_object('job', public.takeoff_rule_job_stamp(pg_temp.f(10), pg_temp.f(p_project), p_job),
        'peers', case when p_version is not null then public.takeoff_send_peers_stamp(pg_temp.f(10), p_version) end,
        'context', (select jsonb_build_object('peers', s.stamps ->> 'peers', 'locations', s.stamps ->> 'locations')
          from (select private.takeoff_send_context_stamps(private.takeoff_send_context(pg_temp.f(10), pg_temp.f(p_project), p_job,
            p_version)) as stamps) s),
        'dpgf', case when p_version is null then '[]'::jsonb else (select coalesce(jsonb_agg(jsonb_build_object('import_id', i.id,
            'mapping_id', st.mapping_id, 'rows_sha256', st.rows_sha256, 'updated_at', i.updated_at, 'status', i.status,
            'row_count', i.row_count) order by i.id), '[]'::jsonb)
          from public.dpgf_imports i cross join lateral public.dpgf_import_review_state(pg_temp.f(10), i.id) st
          where i.tenant_id = pg_temp.f(10) and i.id in (select l.import_id from public.read_estimate_dpgf_raw_rows(pg_temp.f(10), p_version) l)) end,
        'first_draft_settings', case when p_version is null then pg_temp.first_draft_settings(p_payload) end,
        'destination', (select jsonb_build_object('version_id', v.id, 'status', v.status, 'updated_at', v.updated_at)
          from public.estimate_versions v where v.id = p_version),
        'mapping', public.takeoff_mapping_rules_stamp(pg_temp.f(10))),
      'resolutions', '[]'::jsonb))
$$;
-- The server's call: the service role, the member it authenticated (the signed-in test user) and its tenant, the plan
-- it rebuilt and, for a first draft, the payload « Créer un devis » prepares. A security definer stand-in for the route.
create function pg_temp.send(p_request integer, p_plan text, p_tenant uuid default null) returns jsonb
language sql security definer as $$
  select public.send_takeoff_item_plan(coalesce(p_tenant, pg_temp.f(10)),
    nullif(current_setting('request.jwt.claim.sub', true), '')::uuid, false,
    jsonb_build_object('request_id', pg_temp.f(p_request), 'plan', p.body)
      || case when p.payload is null then '{}'::jsonb else jsonb_build_object('version_payload', p.payload) end)
  from plans p where p.name = p_plan
$$;
grant execute on function pg_temp.send(integer, text, uuid) to authenticated;
-- A refusal as the member reads it: its code, its name and the reason its detail gives; « none » when nothing refused.
-- Always run in its own block, rolled back: what it wrote is undone, whether it refused or not.
create function pg_temp.refusal(p_sql text) returns text language plpgsql as $$
declare
  state text;
  message text;
  detail text;
begin
  execute p_sql;
  raise exception 'ITEM_SEND_TEST_NO_REFUSAL';
exception when others then
  get stacked diagnostics state = returned_sqlstate, message = message_text, detail = pg_exception_detail;
  if message = 'ITEM_SEND_TEST_NO_REFUSAL' then
    return 'none';
  end if;
  return state || ' ' || message || coalesce(' ' || case when detail ~ '^\{' then detail::jsonb ->> 'reason' end, '');
end;
$$;
grant execute on function pg_temp.refusal(text) to authenticated;
-- What the writer leaves: every row of migration C and every line of the affaire's drafts.
create function pg_temp.footprint() returns text language sql stable as $$
  select concat_ws('/', (select count(*) from public.takeoff_item_send_receipts), (select count(*) from public.takeoff_item_send_targets),
    (select count(*) from public.takeoff_item_send_parts), (select count(*) from public.takeoff_item_send_parts where state = 'live'),
    (select count(*) from public.takeoff_item_send_sections), (select count(*) from public.takeoff_item_send_pages),
    (select count(*) from public.estimate_items i join public.estimate_versions v on v.id = i.version_id
      where v.project_id = pg_temp.f(20)),
    (select string_agg(i.id || ':' || i.quantity, ',' order by i.id) from public.estimate_items i
      join public.estimate_versions v on v.id = i.version_id where v.project_id = pg_temp.f(20) and i.item_type = 'line'))
$$;
-- A send that succeeds, rolled back at once: « sent », else its refusal.
create function pg_temp.tried(p_sql text) returns text language sql as $$
  select case when answer = 'none' then 'sent' else answer end from (select pg_temp.refusal(p_sql) as answer) as tried
$$;
grant execute on function pg_temp.tried(text) to authenticated;

-- 2. « Nouveau poste » on plan-1's reading: « Siphon de sol » (400), counted on the plan, its verified count accepted.
--    The list's writer requires the existing items' origin keys (the fixture stores the list as the writer would).
set local session_replication_role = replica;
insert into public.takeoff_list_item_sources (tenant_id, project_id, source_key, item_id, kind, accepted_in_revision, accepted_by)
select e.tenant_id, e.project_id, e.source_key, e.item_id, 'origin', 1, pg_temp.f(1)
from public.takeoff_list_revision_entries e where e.revision_id in (pg_temp.f(310), pg_temp.f(330));
set local session_replication_role = origin;
create temp table manual as select c.* from public.create_takeoff_manual_poste(pg_temp.f(10), pg_temp.f(20), pg_temp.f(1),
  pg_temp.job(20, 1), 1, pg_temp.f(600), repeat('b', 64), pg_temp.f(400),
  (select jsonb_agg(jsonb_build_object('item_id', e.item_id, 'source_key', e.source_key, 'label', e.label,
      'expected_unit', e.expected_unit, 'measurement_basis', e.measurement_basis, 'qualifiers', e.qualifiers,
      'sections', e.sections, 'synonyms', e.synonyms, 'origin', e.origin, 'reference_quantity', e.reference_quantity)
      order by e.position) from public.takeoff_list_revision_entries e where e.revision_id = pg_temp.f(310))
  || jsonb_build_array(jsonb_build_object('item_id', pg_temp.f(400), 'source_key', 'manual:siphon', 'label', 'Siphon de sol (fictif)',
    'expected_unit', 'u', 'measurement_basis', null, 'qualifiers', '{}'::jsonb,
    'sections', '[{"id": "postes-ajoutes", "title": "Postes ajoutés", "order": 1000000}]'::jsonb, 'synonyms', '[]'::jsonb,
    'origin', jsonb_build_object('kind', 'manual', 'addedBy', pg_temp.f(1), 'addedAt', '2026-12-09T08:00:00Z', 'addedInRevision', 2),
    'reference_quantity', null))) c;
grant select on manual to authenticated, service_role;
create function pg_temp.accept_count() returns jsonb language sql as $$
  select pg_temp.review(jsonb_set(pg_temp.cmd('accept_measured', 605, array[400], array[400], jsonb_build_object(
    'scope', jsonb_build_object('kind', 'plan', 'plan_logical_id', pg_temp.f(100)),
    'quantity_choice', jsonb_build_object('source', 'verified_count', 'alternative_quantity', null, 'verified_quantity', 2))),
    '{targets,0,answers,0,marks_revision}', to_jsonb(private.takeoff_count_marks_revision((select answer_id from manual)))))
$$;
select is((select item_id from manual), pg_temp.f(400), 'the poste is added with its manual answer');

select pg_temp.sign_in(1);
set local role authenticated;
select lives_ok($$select public.edit_takeoff_count_marks(pg_temp.f(10), pg_temp.f(20), pg_temp.f(602),
  jsonb_build_object((select answer_id from manual)::text, 0), jsonb_build_array(
    jsonb_build_object('op', 'add', 'answer_id', (select answer_id from manual), 'key', pg_temp.f(603), 'page', 2, 'x', 0.2, 'y', 0.5,
      'geometry', '{"version":1,"view_box":[0,0,100,100],"rotation":0,"user_unit":1,"width":100,"height":100}'::jsonb),
    jsonb_build_object('op', 'add', 'answer_id', (select answer_id from manual), 'key', pg_temp.f(604), 'page', 2, 'x', 0.6, 'y', 0.5),
    jsonb_build_object('op', 'verify', 'answer_id', (select answer_id from manual), 'pages', '[2, 7]'::jsonb)))$$,
  'two marks of the poste on page 2, both pages verified');
-- The member's review command, named with the marks' revision the member saw (read here as the owner).
reset role;
select is(pg_temp.accept_count() ->> 'outcome', 'applied', 'its verified count of 2 is accepted in the review');
set local role authenticated;

-- The send's facts: the manual answer with its accepted count, beside the readings of the plan.
select results_eq($$select a ->> 'outcome', a ->> 'quantity_source', (a #>> '{verified_count,quantity}')::integer
  from jsonb_array_elements(public.read_takeoff_item_send_facts(pg_temp.f(10), pg_temp.f(20), pg_temp.job(20, 1)) -> 'answers') a
  where (a ->> 'item_id')::uuid = pg_temp.f(400)$$, $$values ('uncertain'::text, 'verified_count'::text, 2)$$,
  'the send reads the manual poste''s accepted count');
reset role;

-- 3. The send: the poste sent on a line of its own, in its section « Postes ajoutés ».
-- Its part, as the planner gives a verified count (the writer's resolved parts: no observation, its marks' revision).
create function pg_temp.count_part(p_item integer) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(jsonb_build_object('answer_id', r -> 'answer_id', 'answer_revision', r -> 'answer_revision',
      'kind', 'verified_count', 'observation_ids', '[]'::jsonb, 'quantity', r -> 'quantity', 'unit', r -> 'unit',
      'pages', r -> 'pages', 'marks_revision', r -> 'marks_revision',
      'identity', jsonb_build_object('unit', (private.normalize_unit(r ->> 'unit')).unit_code, 'basis', null, 'network', null,
        'material', null, 'diameter', null))), '[]'::jsonb)
  from private.takeoff_item_send_resolved_parts(pg_temp.f(10), pg_temp.f(20), pg_temp.job(20, 1), array[2, 7]) r
  where r ->> 'item_id' = pg_temp.f(p_item)::text and r ->> 'kind' = 'verified_count'
$$;
insert into plans values ('manual_sent', pg_temp.plan(pg_temp.job(20, 1), null,
  jsonb_build_array(jsonb_set(pg_temp.new_line(pg_temp.job(20, 1), 400, 2, 'list:postes-ajoutes'), '{contributions}',
    pg_temp.count_part(400))),
  '[{"key": "list:postes-ajoutes", "title": "Postes ajoutés", "parent_key": null, "parent_id": null}]'::jsonb, pg_temp.payload(700)),
  pg_temp.payload(700));
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.tried($$select pg_temp.send(710, 'manual_sent')$$), 'sent', 'a plan holding a manual poste is sent with it');
reset role;

-- A section title is the sealed list's or a manual poste's own: never another entry's of the revision that made it.
set local session_replication_role = replica;
update public.takeoff_list_revision_entries set sections = '[{"id": "retiree", "title": "Section retirée", "order": 9}]'
where item_id = pg_temp.f(301) and revision_id = (select l.id from public.takeoff_list_revisions l
  where l.project_id = pg_temp.f(20) and l.revision = 2);
set local session_replication_role = origin;
select results_eq($$select private.takeoff_item_send_section_listed(pg_temp.job(20, 1), pg_temp.f(310), 'Postes ajoutés'),
  private.takeoff_item_send_section_listed(pg_temp.job(20, 1), pg_temp.f(310), 'Section retirée')$$, $$values (true, false)$$,
  'the manual poste''s section is listed, another entry''s of its revision is not');
insert into plans select 'manual_foreign_section', jsonb_set(body, '{sections}', body -> 'sections' || jsonb_build_array(
  jsonb_build_object('key', 'list:retiree', 'title', 'Section retirée', 'parent_key', null, 'parent_id', null))), payload
from plans where name = 'manual_sent';
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.tried($$select pg_temp.send(712, 'manual_foreign_section')$$),
  '40001 TAKEOFF_ITEM_SEND_PREVIEW_STALE sections_changed', 'a plan naming a section the poste does not carry is refused');
reset role;

-- 4. Left out: the lavabo accepted and sent, the poste's proven count left out by an active « skip » rule of its
--    designation, read from the revision that made the poste.
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.review(pg_temp.cmd('accept_measured', 606, array[300], array[300])) ->> 'outcome', 'applied',
  'the lavabo accepted in the table of items');
reset role;
insert into public.takeoff_mapping_rules (id, tenant_id, name, match_pattern, match_type, action, action_params, priority, is_active)
values (pg_temp.f(7020), pg_temp.f(10), 'Hors lot', 'Siphon de sol', 'contains', 'skip', '{}', 1, true);
insert into plans select 'manual_left_out', jsonb_set(body, '{dependencies,rules}', jsonb_build_array(jsonb_build_object(
    'item_id', pg_temp.f(400), 'rule_id', pg_temp.f(7020), 'rule_version', (select updated_at from public.takeoff_mapping_rules
      where id = pg_temp.f(7020)), 'action', 'skip', 'effect', 'skipped')))
  || jsonb_build_object('left_out', jsonb_build_array(jsonb_build_object('item_id', pg_temp.f(400), 'reason', 'rule_skip',
      'rule_id', pg_temp.f(7020))),
    'parts_not_sent', jsonb_build_array(jsonb_build_object('item_id', pg_temp.f(400), 'kind', 'verified_count',
      'marks_revision', private.takeoff_count_marks_revision((select answer_id from manual)), 'observation_ids', '[]'::jsonb,
      'quantity', 2, 'unit', 'u', 'pages', '[2]'::jsonb, 'reason', 'rule_skip'))), payload
from (select pg_temp.plan(pg_temp.job(20, 1), null, jsonb_build_array(pg_temp.new_line(pg_temp.job(20, 1), 300, 3)),
    '[{"key": "list:", "title": "Métré", "parent_key": null, "parent_id": null}]'::jsonb, pg_temp.payload(700)) as body,
  pg_temp.payload(700) as payload) planned;
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.tried($$select pg_temp.send(711, 'manual_left_out')$$), 'sent',
  'a manual poste''s count left out by a rule of its designation is accounted for, the other poste sent');
reset role;

-- The writer reads a reading's item in the sealed revision and a manual poste's in the revision that made it.
select results_eq($$select private.takeoff_item_send_entry_revision(pg_temp.job(20, 1), pg_temp.f(300), pg_temp.f(310)),
  private.takeoff_item_send_entry_revision(pg_temp.job(20, 1), pg_temp.f(400), pg_temp.f(310)) = (select l.id
    from public.takeoff_list_revisions l where l.project_id = pg_temp.f(20) and l.revision = 2)$$,
  $$values (pg_temp.f(310), true)$$, 'each item is read from the revision its answer names');

select * from finish();
rollback;
