-- Lot 4, PR 4b (…_takeoff_item_remeasure_admission.sql): a request may ask part of the list, and a member measures a
-- selection of items again.
-- 1. What a request asks (private.takeoff_request_asked_items): without asked_item_ids, every entry of its revision.
-- 2. The seal admits asked_item_ids in one shape only, and only inside the admission of a new measure of a selection:
--    an ordinary launch, manual or automatic, that carries it is refused; without it, unchanged. The marker it checks is a
--    custom setting no member can set (no grant reaches the launch or the seal, and no setter is exposed); another function
--    of the same transaction could, as this file's own seal tests do.
-- 3. The admission (public.launch_takeoff_item_remeasure): its refusals, each before anything is recorded (a malformed
--    command or an item outside the sealed revision, a plan named with another plan's identity, a preparation other than
--    the one confirmed or a whole plan's page count other than the stored one), its compare-and-set, its receipt (the
--    member's right first; everything confirmed in its digest, the preview and the setting included), and its replay by
--    what the member confirmed alone (public.replay_takeoff_item_remeasure).
-- 4. While a new measure of a selection runs, only its items read on its plans; a publication answers exactly what was
--    asked; the new answer replaces the earlier reading, undecided, the earlier decision and the entries untouched.
-- 5. A plan already sent is measured again without anything of its sent analysis changing; a new measure that fails
--    leaves the earlier reading the current one.
-- 6. An item no request asked on a plan has no pair there: neither failed nor incomplete.
-- Isolation justified: what a request asks, the coverage of its publication and the pairs are the database's rules, which
-- a journey sees only through a few states. All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('d5700000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.host() returns text language sql immutable as $$ select 'urn:uuid:d5700000-0000-4000-8000-000000000099' $$;
create function pg_temp.selection() returns jsonb language sql immutable as $$
  select jsonb_build_object('profileId', 'profil-fictif', 'model', 'modele-fictif', 'reasoningEffort', null, 'hostId', pg_temp.host(),
    'authorizationId', 'autorisation-fictive')
$$;
create function pg_temp.sign_in(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.f(n)::text, true);
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.f(n))::text, true);
$$;

-- One tenant: the engineer who owns the affaire (1) and one who does not (2).
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select pg_temp.f(n), 'item-remeasure-' || n || '@example.test', '{}'::jsonb, now() from generate_series(1, 2) as n;
update public.tenant_memberships set is_default = false where user_id::text like 'd5700000-%';
insert into public.tenants (id, name, slug) values (pg_temp.f(10), 'Nouvelle mesure (fictif)', 'item-remeasure-test');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  (pg_temp.f(10), pg_temp.f(1), 'engineer', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(2), 'engineer', true, '2020-01-01');
-- Affaire 20, read on two plans: A (100) and B (101), each on its pages 2 and 7.
insert into public.estimate_projects (id, tenant_id, user_id, name)
values (pg_temp.f(20), pg_temp.f(10), pg_temp.f(1), 'Affaire remesurée (fictive)');
insert into public.affaire_intake_uploads (id, project_id, created_by, status) values (pg_temp.f(30), pg_temp.f(20), pg_temp.f(1), 'ready');
insert into public.affaire_briefs (id, project_id, upload_id, status, summary, project_object, confirmed_at, confirmed_by)
values (pg_temp.f(60), pg_temp.f(20), pg_temp.f(30), 'confirme', 'Résumé fictif', 'Objet fictif', now(), pg_temp.f(1));
-- The module last: a brief confirmed while it is on reserves the affaire's automatic start, which refuses a command.
update public.feature_flags set enabled = true where tenant_id = pg_temp.f(10) and flag_key = 'TAKEOFF_MODULE_ENABLED';
insert into public.plan_sets (id, tenant_id, project_id, name) values (pg_temp.f(40), pg_temp.f(10), pg_temp.f(20), 'Plans du dossier');
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
select pg_temp.f(100 + n), pg_temp.f(10), pg_temp.f(40), name,
  concat_ws('/', pg_temp.f(10), pg_temp.f(40), pg_temp.f(100 + n), name), 'application/pdf', 8, 9
from (values (0, 'plan-a.pdf'), (1, 'plan-b.pdf')) as plan(n, name);
-- The list: lavabo 300, vanne 301, baignoire 302 in revision 310 (its revision 1).
set local session_replication_role = replica;
insert into public.takeoff_list_items (id, tenant_id, project_id, origin_kind, created_in_revision, created_by)
select pg_temp.f(item), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1) from generate_series(300, 302) as item;
insert into public.takeoff_list_revisions (id, tenant_id, project_id, revision, cause, sources, item_count, content_sha256,
  gesture_sha256, intent_key, created_by)
values (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), 1, 'item_added', '{}', 3, repeat('1', 64), repeat('a', 64), pg_temp.f(311),
  pg_temp.f(1));
insert into public.takeoff_list_revision_entries (revision_id, tenant_id, project_id, item_id, position, source_key, label,
  expected_unit, origin_kind, origin)
select pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(300 + k), k, 'manual:poste-' || k, label, 'u', 'manual',
  '{"kind":"manual"}'
from (values (0, 'Lavabo (fictif)'), (1, 'Vanne DN32 (fictive)'), (2, 'Baignoire (fictive)')) as entry(k, label);
set local session_replication_role = origin;

create function pg_temp.plan(n integer) returns uuid language sql immutable as $$ select pg_temp.f(100 + n) $$;
create function pg_temp.digest(plan uuid) returns text language sql immutable as $$
  select encode(sha256(convert_to(plan::text, 'UTF8')), 'hex')
$$;
-- The confirmed preparation of the affaire reads both plans; a request seals the part of it its plans read.
create function pg_temp.snapshot(plans uuid[], payer integer default 1) returns jsonb language sql stable as $$
  select jsonb_build_object('schema_version', 1, 'preparation_revision', 1, 'confirmed_by', pg_temp.f(payer),
    'confirmed_at', '2026-11-22T08:00:00Z', 'execution_selection', pg_temp.selection(),
    'readiness', jsonb_build_object('status', 'ready', 'can_launch', true, 'blockers', '[]'::jsonb, 'reservations', '[]'::jsonb),
    'preparation', jsonb_build_object('schema_version', 1,
      'destination', '{"kind":"analysis_only","estimate_version_id":null}'::jsonb,
      'processing', '{"level":"C","provider":"chatgpt"}'::jsonb,
      'sources', (select jsonb_agg(jsonb_build_object('document_id', f.id, 'document_name', f.file_name, 'kind', 'plan',
          'active', true, 'confirmed', true, 'plan_set_id', f.plan_set_id, 'file_path', f.file_path, 'page_count', f.page_count,
          'source_updated_at', f.updated_at, 'content_hash', pg_temp.digest(f.id), 'pages', '[2, 7]'::jsonb) order by f.file_name)
        from public.plan_files f where f.id = any (plans))))
$$;
set local session_replication_role = replica;
insert into public.takeoff_preparations (tenant_id, project_id, revision, draft, confirmed_snapshot, confirmed_at, confirmed_by,
  updated_by)
values (pg_temp.f(10), pg_temp.f(20), 1, pg_temp.snapshot(array[pg_temp.plan(0), pg_temp.plan(1)]) -> 'preparation',
  pg_temp.snapshot(array[pg_temp.plan(0), pg_temp.plan(1)]), now(), pg_temp.f(1), pg_temp.f(1));
set local session_replication_role = origin;

-- The sealed order's list: the revision as stored, and the items asked when some are named (as text, in their order).
create function pg_temp.list(p_revision integer, asked integer[] default null) returns jsonb language sql stable as $$
  select jsonb_build_object('revision_id', r.id, 'revision', r.revision, 'content_sha256', r.content_sha256,
    'item_count', r.item_count)
    || case when asked is null then '{}'::jsonb else jsonb_build_object('asked_item_ids',
      (select jsonb_agg(pg_temp.f(i)::text order by pg_temp.f(i)) from unnest(asked) i)) end
  from public.takeoff_list_revisions r where r.id = pg_temp.f(p_revision)
$$;
create function pg_temp.manifest(list jsonb, plans uuid[]) returns jsonb language sql stable as $$
  select jsonb_build_object('format_version', 2, 'intent', 'initial',
    'order', jsonb_build_object('kind', 'item_list', 'version', 2, 'list', list),
    'dispatch', jsonb_build_object('order', 'display_name', 'version', 1),
    'units', (select jsonb_agg(jsonb_build_object('key', 'plan:' || f.id, 'ordinal', o.position, 'plans', jsonb_build_array(f.id),
        'pages', '[2, 7]'::jsonb, 'page_count', 9, 'vector_pages', 0,
        'budget', jsonb_build_object('tokens', 400000, 'cost_cents', 2500)) order by o.position)
      from unnest(plans) with ordinality o(plan, position) join public.plan_files f on f.id = o.plan),
    'plans', (select jsonb_agg(jsonb_build_object('entry_key', f.id, 'plan_file_id', f.id, 'name', f.file_name, 'logical_id', f.id,
        'intake_document_id', null, 'generation', 'generation-fictive-1', 'content_sha256', pg_temp.digest(f.id),
        'pages', '[2, 7]'::jsonb, 'page_count', 9) order by o.position)
      from unnest(plans) with ordinality o(plan, position) join public.plan_files f on f.id = o.plan),
    'coverage', jsonb_build_object('plans_retained', cardinality(plans), 'plans_omitted', '[]'::jsonb), 'references', '[]'::jsonb,
    'budget', jsonb_build_object('tokens', 400000 * cardinality(plans), 'cost_cents', 2500 * cardinality(plans)))
$$;
-- The job of a round on a plan: 1000 + 10 * round + its plan's number.
create function pg_temp.job(round integer, plan uuid) returns uuid language sql immutable as $$
  select pg_temp.f(1000 + 10 * round + case when plan = pg_temp.plan(0) then 0 else 1 end)
$$;
create function pg_temp.jobs(round integer, plans uuid[]) returns jsonb language sql stable as $$
  select jsonb_agg(jsonb_build_object('id', pg_temp.job(round, f.id), 'plan_set_id', pg_temp.f(40), 'launch_unit_key', 'plan:' || f.id,
    'source_file_name', f.file_name, 'source_file_type', 'application/pdf', 'source_file_size_bytes', 8, 'prompt_version', 'fixture',
    'execution_host_id', pg_temp.host()) order by o.position)
  from unnest(plans) with ordinality o(plan, position) join public.plan_files f on f.id = o.plan
$$;
-- Each item's current answers on these plans, as stored (its greatest reading on each plan).
create function pg_temp.seen(item integer, plans uuid[]) returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(a.id order by a.id), '[]'::jsonb) from public.takeoff_item_answers a
  where a.item_id = pg_temp.f(item) and a.plan_logical_id = any (plans)
    and a.reading_revision = (select max(b.reading_revision) from public.takeoff_item_answers b
      where b.item_id = a.item_id and b.plan_logical_id = a.plan_logical_id and not b.comparison_only)
$$;
create function pg_temp.targets(items integer[], plans uuid[]) returns jsonb language sql stable as $$
  select jsonb_agg(jsonb_build_object('item_id', pg_temp.f(i), 'answers', pg_temp.seen(i, plans)) order by pg_temp.f(i))
  from unnest(items) i
$$;
-- What the member confirmed besides the readings: the digest of the preview confirmed and the setting chosen for it.
create function pg_temp.confirmation(digest text default 'c', effort text default null) returns jsonb language sql immutable as $$
  select jsonb_build_object('preview_digest', repeat(digest, 64), 'setting',
    case when effort is null then null else jsonb_build_object('reasoning_effort', effort) end)
$$;
create function pg_temp.remeasure(key integer, items integer[], plans uuid[], round integer, actor integer default 1,
  revision integer default 310, targets jsonb default null, predecessor uuid default null,
  confirmation jsonb default pg_temp.confirmation())
returns table (outcome text, request_id uuid, job_id uuid, stale uuid[]) language sql as $$
  select * from public.launch_takeoff_item_remeasure(pg_temp.f(10), pg_temp.f(20), pg_temp.f(actor), pg_temp.f(key),
    coalesce(predecessor, pg_temp.job(1, plans[1])), pg_temp.host(), pg_temp.selection(),
    pg_temp.manifest(pg_temp.list(revision, items), plans), pg_temp.snapshot(plans, actor), pg_temp.jobs(round, plans),
    pg_temp.f(40), 1, plans, coalesce(targets, pg_temp.targets(items, plans)), confirmation)
$$;
-- The replay of a confirmation by what the member confirmed alone (the route's first step, before any planning).
create function pg_temp.replay(key integer, items integer[], plans uuid[], actor integer default 1, revision integer default 310,
  targets jsonb default null, confirmation jsonb default pg_temp.confirmation())
returns table (outcome text, request_id uuid, job_id uuid) language sql as $$
  select * from public.replay_takeoff_item_remeasure(pg_temp.f(10), pg_temp.f(20), pg_temp.f(actor), pg_temp.f(key), plans,
    pg_temp.f(revision), coalesce(targets, pg_temp.targets(items, plans)), pg_temp.selection(), confirmation)
$$;
create function pg_temp.claim(job uuid, token integer) returns integer language sql as $$
  select count(*)::integer from public.claim_observed_local_takeoff_job(job, pg_temp.f(10), pg_temp.host(), clock_timestamp(),
    pg_temp.f(token), clock_timestamp() + interval '30 minutes', 'modele-fictif', 'fixture', 'pending', 0)
$$;
-- The worker's answers: an item measured (one row of the result, page 2), or not found.
create function pg_temp.measured(item integer, row_ integer, quantity numeric) returns jsonb language sql immutable as $$
  select jsonb_build_object('item_id', pg_temp.f(item), 'outcome', 'measured', 'reasons', '[]'::jsonb,
    'searched_pages', '[2, 7]'::jsonb, 'unreadable_pages', '[]'::jsonb, 'quantity', jsonb_build_object('value', quantity, 'unit', 'u'),
    'candidate', null, 'observations', jsonb_build_array(jsonb_build_object('page', 2, 'evidence', 'Symboles fictifs',
      'method', 'symbol_count', 'confidence', 0.9, 'quantity', quantity, 'unit', 'u', 'measurement_basis', null,
      'role', 'contribution', 'source', 'model', 'chunk_id', 'f1-b1', 'vector_key', null, 'takeoff_item_id', pg_temp.f(row_))))
$$;
create function pg_temp.not_found(item integer) returns jsonb language sql immutable as $$
  select jsonb_build_object('item_id', pg_temp.f(item), 'outcome', 'not_found',
    'reasons', jsonb_build_array(jsonb_build_object('code', 'NO_INDICATION', 'by', 'model', 'text', 'Aucun indice (fictif).',
      'chunk_id', 'f1-b1')),
    'searched_pages', '[2, 7]'::jsonb, 'unreadable_pages', '[]'::jsonb, 'candidate', null, 'observations', '[]'::jsonb)
$$;
create function pg_temp.row_(n integer, quantity numeric, file text) returns jsonb language sql immutable as $$
  select jsonb_build_object('id', pg_temp.f(n), 'designation', 'Poste (fictif)', 'quantity', quantity, 'unit', 'u',
    'confidence', 0.9, 'evidence', 'Symboles fictifs', 'source_file_name', file, 'source_page', 2, 'metadata', '{}'::jsonb)
$$;
create function pg_temp.publish(job uuid, token integer, answers jsonb, items jsonb)
returns table (result_id uuid, replayed boolean, answer_count integer) language sql as $$
  select * from public.publish_takeoff_item_answers(job, pg_temp.f(token), '2026-11-22T09:00:00Z', 'modele-fictif',
    'takeoff-c-postes-v1', '{"schema_version": "v2", "prompt_version": "takeoff-c-postes-v1"}'::jsonb, array[2, 7], answers,
    '[]'::jsonb, jsonb_build_object('extracted_json', '{}'::jsonb, 'warnings', '[]'::jsonb, 'tables', '[]'::jsonb,
      'provider_meta', '{}'::jsonb, 'confidence', null, 'token_count', 10, 'cost_cents', 0, 'duration_ms', 5, 'job_duration_ms', 6,
      'run_metrics', '[]'::jsonb), items, null)
$$;
create function pg_temp.pairs() returns table (item uuid, plan uuid, job uuid, reading text, unit_state text, answer uuid)
language sql stable as $$
  select p.item_id, p.plan_logical_id, p.job_id, p.reading, p.unit_state, p.answer_id
  from private.takeoff_item_reading_pairs(pg_temp.f(10), pg_temp.f(20), null) p
$$;
create function pg_temp.state(item integer) returns text language sql stable as $$
  select s.state from private.takeoff_item_reading_states(pg_temp.f(10), pg_temp.f(20), null) s where s.item_id = pg_temp.f(item)
$$;
create function pg_temp.request_of(job uuid) returns public.takeoff_launch_requests language sql stable as $$
  select r from public.takeoff_launch_requests r join public.takeoff_jobs j on j.launch_request_id = r.id where j.id = job
$$;
-- The member's own review command (B2), on items in the affaire's scope as they are now.
create function pg_temp.review(gesture text, key integer, items integer[], extra jsonb default '{}'::jsonb) returns jsonb
language sql as $$
  select public.review_takeoff_items(pg_temp.f(10), pg_temp.f(20), jsonb_build_object('command_version', 1,
    'intent_key', pg_temp.f(key), 'gesture', gesture, 'scope', '{"kind":"affaire"}'::jsonb,
    'targets', (select jsonb_agg(jsonb_build_object('item_id', pg_temp.f(i), 'entry_revision', coalesce((select e.revision
        from public.takeoff_item_entries e where e.item_id = pg_temp.f(i) and e.plan_logical_id is null), 0),
      'answers', (select coalesce(jsonb_agg(jsonb_build_object('answer_id', a.value #>> '{}', 'decision_revision',
          coalesce((select d.revision from public.takeoff_item_answer_decisions d where d.answer_id = (a.value #>> '{}')::uuid), 0),
          'entry_revision', 0)), '[]'::jsonb)
        from jsonb_array_elements(pg_temp.seen(i, array[pg_temp.plan(0), pg_temp.plan(1)])) a(value)))
      order by i) from unnest(items) i),
    'apply', (select jsonb_agg(pg_temp.f(i) order by i) from unnest(items) i), 'skipped', '[]'::jsonb) || extra)
$$;

-- A statement run and undone, whatever it answers: its answer, or its error's code and message. A refusal writes nothing
-- either way; an admission the test expects refused leaves nothing behind for the assertions after it.
create function pg_temp.attempt(statement text, setup text[] default '{}') returns text language plpgsql as $$
declare
  answer text;
  step text;
begin
  begin
    foreach step in array setup loop
      execute step;
    end loop;
    execute statement into answer;
    raise exception using errcode = 'P0001', message = 'UNDONE:' || coalesce(answer, '');
  exception when others then
    if sqlerrm like 'UNDONE:%' then
      return pg_catalog.substr(sqlerrm, 8);
    end if;
    return sqlstate || ' ' || sqlerrm;
  end;
end;
$$;
-- A new measure with its command written out: the manifest, the snapshot and the targets as given.
create function pg_temp.remeasure_as(key integer, manifest jsonb, snapshot jsonb, plans uuid[], targets jsonb, round integer)
returns text language sql as $$
  select format($remeasure$select outcome from public.launch_takeoff_item_remeasure(%L, %L, %L, %L, %L, %L, %L::jsonb,
    %L::jsonb, %L::jsonb, %L::jsonb, %L, 1, %L::uuid[], %L::jsonb, %L::jsonb)$remeasure$, pg_temp.f(10), pg_temp.f(20), pg_temp.f(1),
    pg_temp.f(key), pg_temp.job(1, plans[1]), pg_temp.host(), pg_temp.selection(), manifest, snapshot, pg_temp.jobs(round, plans),
    pg_temp.f(40), plans, targets, pg_temp.confirmation())
$$;

select pg_temp.sign_in(1);
select is((select count(*)::integer from public.count_takeoff_item_table(pg_temp.f(10),pg_temp.f(20))
  where facet = 'state' and value = 'to_measure' and items = 3), 1, 'three unanswered items are visible before the first job');
select is((select count(*)::integer from public.count_takeoff_item_table(pg_temp.f(10),pg_temp.f(20)) where facet = 'plan'),
  0, 'the table has no historical plan before any job');
select results_eq($$select (source ->> 'document_id')::uuid from public.takeoff_preparations p
  cross join lateral jsonb_array_elements(p.confirmed_snapshot #> '{preparation,sources}') source
  where p.project_id = pg_temp.f(20) and source ->> 'kind' = 'plan' and source -> 'active' = 'true' order by 1$$,
  $$values (pg_temp.plan(0)), (pg_temp.plan(1))$$, 'both plans are available from the preparation used by admission');
-- A failed attempt is history, but leaves the first answer available on either confirmed plan.
create function pg_temp.first_measure(key integer, round_ integer, plan_ uuid, prior uuid) returns text language sql as $$
  select outcome from public.launch_takeoff_item_remeasure(pg_temp.f(10), pg_temp.f(20), pg_temp.f(1), pg_temp.f(key),
    prior, pg_temp.host(), pg_temp.selection(), pg_temp.manifest(pg_temp.list(310, array[300]), array[plan_]),
    pg_temp.snapshot(array[plan_]), pg_temp.jobs(round_, array[plan_]), pg_temp.f(40), 1, array[plan_],
    pg_temp.targets(array[300], array[plan_]), jsonb_build_object('preview_digest', repeat('a',64), 'page', null,
      'shown_sha256', repeat('b',64), 'setting', jsonb_build_object('model', 'modele-fictif', 'reasoning_effort', null)))
$$;
savepoint first_measure;
select pg_temp.first_measure(720, 12, pg_temp.plan(0), null) as admitted_a \gset
select pg_temp.claim(pg_temp.job(12, pg_temp.plan(0)), 904) as claimed_a \gset
select public.record_local_takeoff_failure(pg_temp.job(12, pg_temp.plan(0)), pg_temp.f(10), pg_temp.f(904),
  jsonb_build_object('completed_at', clock_timestamp(), 'duration_ms', 5, 'error_code', 'AI_PROVIDER',
    'error_message', 'Échec fictif', 'analysis_outcome', 'failure', 'last_error_at', clock_timestamp(), 'next_retry_at', null),
  '{"extracted_json": {}, "warnings": [], "tables": [], "provider_meta": {"status": "failed"}, "token_count": 0,
    "cost_cents": 0, "duration_ms": 5}') is not null as failed_a \gset
select count(*) = 1 and bool_and(plan = pg_temp.plan(0) and reading = 'ended' and unit_state = 'failed' and answer is null)
  as only_failed_a from pg_temp.pairs() where item = pg_temp.f(300) \gset
select pg_temp.first_measure(721, 13, pg_temp.plan(1), pg_temp.job(12, pg_temp.plan(0))) as admitted_b \gset
rollback to first_measure;
select is(:'admitted_a'::text, 'admitted', 'the first request of an affair may be a single item on a plan');
select is(:'claimed_a'::integer, 1, 'the first measure starts on plan A');
select ok(:'failed_a'::boolean, 'the attempt on plan A fails');
select ok(:'only_failed_a'::boolean, 'the only reading is the failed attempt on A, without an answer');
select is(:'admitted_b'::text, 'admitted', 'an item without an answer can still request its first measure on B');

-- The first reading of the affaire, on both plans, against the whole list: the lavabo measured on each plan (2 on A, 1
-- on B), the valve and the bathtub not found.
select results_eq($$select outcome from public.launch_manual_takeoff_plan_request(pg_temp.f(10), pg_temp.f(20), pg_temp.f(1),
    pg_temp.f(500), 'initial', null, pg_temp.host(), pg_temp.selection(),
    pg_temp.manifest(pg_temp.list(310), array[pg_temp.plan(0), pg_temp.plan(1)]), pg_temp.snapshot(array[pg_temp.plan(0), pg_temp.plan(1)]),
    pg_temp.jobs(1, array[pg_temp.plan(0), pg_temp.plan(1)]), pg_temp.f(40), 1, array[pg_temp.plan(0), pg_temp.plan(1)])$$,
  $$values ('admitted'::text)$$, 'the first reading of both plans is admitted');
select is(pg_temp.claim(pg_temp.job(1, pg_temp.plan(0)), 901), 1, 'plan A is read');
-- Opaque legacy keys remain ordinary PDF calls with the released result and ledger state.
select results_eq($$select outcome,reason from public.reserve_takeoff_launch_call(pg_temp.job(1,pg_temp.plan(0)),
  pg_temp.f(901),'tile:2:1','pdf',30000)$$,$$values ('reserved'::text,null::text)$$,'opaque PDF key on a whole-list job');
select results_eq($$select branch,state from private.takeoff_launch_usage where job_id=pg_temp.job(1,pg_temp.plan(0))
  and call_key='tile:2:1'$$,$$values ('pdf'::text,'reserved'::text)$$,'ordinary reservation writes its original branch');
select remaining_tokens from public.record_takeoff_launch_usage(pg_temp.job(1,pg_temp.plan(0)),pg_temp.f(901),'tile:2:1',10,0) \gset
-- Distinct ordinary calls keep the released lanes, opaque keys and settlement.
create function pg_temp.ordinary_call_receipt(opaque text,lane text) returns text[] language plpgsql as $$
declare
  sent record;
  entry private.takeoff_launch_usage%rowtype;
begin
  select * into sent from public.reserve_takeoff_launch_call(pg_temp.job(1,pg_temp.plan(0)),pg_temp.f(901),opaque,lane,30000);
  select * into entry from private.takeoff_launch_usage where job_id=pg_temp.job(1,pg_temp.plan(0)) and call_key=opaque;
  perform public.record_takeoff_launch_usage(entry.job_id,entry.lease_token,opaque,10,0);
  return array[sent.outcome,sent.reason,entry.call_key,entry.branch,entry.state];
end;
$$;
select results_eq($$select pg_temp.ordinary_call_receipt(k,lane) from
    (values ('call:23','pdf'),('symbol:fixture','vector_group'),('tile:7:3','other')) k(k,lane)$$,
  $$values (array['reserved',null,'call:23','pdf','reserved']),
    (array['reserved',null,'symbol:fixture','vector_group','reserved']),
    (array['reserved',null,'tile:7:3','other','reserved'])$$,
  'ordinary keys and branches preserve their receipt and ledger row');
select is((select answer_count from pg_temp.publish(pg_temp.job(1, pg_temp.plan(0)), 901,
    jsonb_build_array(pg_temp.measured(300, 811, 2), pg_temp.not_found(301), pg_temp.not_found(302)),
    jsonb_build_array(pg_temp.row_(811, 2, 'plan-a.pdf')))), 3, 'its answers published, every item of the list');
select is(pg_temp.claim(pg_temp.job(1, pg_temp.plan(1)), 902), 1, 'then plan B');
select is((select answer_count from pg_temp.publish(pg_temp.job(1, pg_temp.plan(1)), 902,
    jsonb_build_array(pg_temp.measured(300, 821, 1), pg_temp.not_found(301), pg_temp.not_found(302)),
    jsonb_build_array(pg_temp.row_(821, 1, 'plan-b.pdf')))), 3, 'and its answers');
update public.takeoff_items set rules_stale = false, rules_evaluated_at = now(), rule_results = '[]'::jsonb
where job_id in (pg_temp.job(1, pg_temp.plan(0)), pg_temp.job(1, pg_temp.plan(1)));

-- Exercise an independent customized relaunch against the same published answers, then restore this fixture.
select lives_ok($test$
do $pilot$
declare
  plan uuid := pg_temp.plan(0);
  choices jsonb := jsonb_build_object('instruction','Vérifier les gaines.','objective',null,
    'itemIds',jsonb_build_array(pg_temp.f(300)),'listRevisionId',pg_temp.f(310),'pages','{}'::jsonb);
  command jsonb := jsonb_build_object('choices',choices,'planFileIds',jsonb_build_array(plan),'planSetId',pg_temp.f(40),
    'preparationRevision',1,'predecessorJobId',pg_temp.job(1,plan),
    'expectedPlanRequests',jsonb_build_object(plan,(pg_temp.request_of(pg_temp.job(1,plan))).id));
  payload jsonb := jsonb_build_object('p_manifest',pg_temp.manifest(pg_temp.list(310,array[300]),array[plan])
      ||jsonb_build_object('intent','reread_plans','plan_reading_choices',choices),
    'p_snapshot',pg_temp.snapshot(array[plan])||jsonb_build_object('plan_reading_choices',choices),
    'p_jobs',pg_temp.jobs(30,array[plan]),'p_host',pg_temp.host(),'p_selection',pg_temp.selection(),'p_module_default',true);
  result text;
begin
  -- The confirmed source retains pages 2 and 7. The operator instead requests page 3 of the same PDF.
  begin
    choices := choices || jsonb_build_object('pages',jsonb_build_object(plan,'[3]'::jsonb),'objective','count');
    command := jsonb_set(command,'{choices}',choices);
    payload := jsonb_set(jsonb_set(jsonb_set(jsonb_set(jsonb_set(jsonb_set(payload,
      '{p_manifest,plan_reading_choices}',choices),'{p_snapshot,plan_reading_choices}',choices),
      '{p_snapshot,preparation,objective}','"count"'),'{p_snapshot,preparation,sources,0,pages}','[3]'),
      '{p_manifest,plans,0,pages}','[3]'),'{p_manifest,units,0,pages}','[3]');
    select outcome into strict result from public.custom_takeoff_plan_command(pg_temp.f(10),pg_temp.f(20),pg_temp.f(1),
      pg_temp.f(9869),command,payload);
    if result <> 'admitted' or not exists (select from public.takeoff_jobs where id=pg_temp.job(30,plan)
      and preparation_snapshot#>'{plan_reading_choices,pages}'=choices->'pages') then raise exception 'missing page seal'; end if;
    raise exception using errcode='ZX002';
  exception when sqlstate 'ZX002' then null;
  end;
  choices := choices || '{"pages":{},"objective":null}';
  command := jsonb_set(command,'{choices}',choices);
  payload := jsonb_build_object('p_manifest',pg_temp.manifest(pg_temp.list(310,array[300]),array[plan])
      ||jsonb_build_object('intent','reread_plans','plan_reading_choices',choices),
    'p_snapshot',pg_temp.snapshot(array[plan])||jsonb_build_object('plan_reading_choices',choices),
    'p_jobs',pg_temp.jobs(30,array[plan]),'p_host',pg_temp.host(),'p_selection',pg_temp.selection(),'p_module_default',true);
  -- Exercise the same admission transaction as a single-plan addition. Two confirmations race:
  -- the earlier one still addresses the original outline and its first receipt wins.
  perform public.takeoff_outline_draft(pg_temp.f(10),pg_temp.f(20),(pg_temp.request_of(pg_temp.job(1,plan))).id,
    'request',pg_temp.f(1),0,jsonb_build_object('plans',jsonb_build_array(jsonb_build_object(
      'actor',pg_temp.f(1),'intent',pg_temp.f(9870),'logical',plan,'file',plan,'digest',pg_temp.digest(plan)))));
  perform public.takeoff_outline_draft(pg_temp.f(10),pg_temp.f(20),(pg_temp.request_of(pg_temp.job(1,plan))).id,
    'request',pg_temp.f(1),1,jsonb_build_object('plans',jsonb_build_array(jsonb_build_object(
      'actor',pg_temp.f(1),'intent',pg_temp.f(9879),'logical',plan,'file',plan,'digest',pg_temp.digest(plan)))));
  select outcome into strict result from public.custom_takeoff_plan_command(pg_temp.f(10),pg_temp.f(20),pg_temp.f(1),
    pg_temp.f(9870),command,payload);
  if result <> 'admitted' then raise exception 'expected admission: %',result; end if;
  if public.takeoff_outline_family(pg_temp.f(10),pg_temp.f(20),(pg_temp.request_of(pg_temp.job(30,plan))).id)->>'id'
      is distinct from (pg_temp.request_of(pg_temp.job(1,plan))).id::text then
    raise exception 'the first command lost its parent outline';
  end if;
  if not exists (select from public.custom_takeoff_plan_command(pg_temp.f(10),pg_temp.f(20),pg_temp.f(1),
      pg_temp.f(9870),null) r where r.job_id=pg_temp.job(30,plan) and r.outcome='replayed')
    or not exists (select from public.custom_takeoff_plan_command(pg_temp.f(10),pg_temp.f(20),pg_temp.f(1),
      pg_temp.f(9870),jsonb_set(command,'{predecessorJobId}',to_jsonb(pg_temp.job(30,plan)))) r
      where r.job_id=pg_temp.job(30,plan) and r.outcome='replayed') then
    raise exception 'missing original receipt after predecessor refresh';
  end if;
  update public.tenant_memberships set role='admin' where tenant_id=pg_temp.f(10) and user_id=pg_temp.f(2);
  if exists (select from public.custom_takeoff_plan_command(pg_temp.f(10),pg_temp.f(20),pg_temp.f(2),pg_temp.f(9870),null)) then
    raise exception 'receipt disclosed to another payer';
  end if;
  begin
    perform public.custom_takeoff_plan_command(pg_temp.f(10),pg_temp.f(20),pg_temp.f(1),pg_temp.f(9870),
      jsonb_set(command,'{choices,instruction}','"Autre consigne"'));
    raise exception 'changed instruction replayed';
  exception when others then
    if sqlerrm <> 'TAKEOFF_LAUNCH_INTENT_CONFLICT' then raise; end if;
  end;
  perform pg_temp.claim(pg_temp.job(30,plan),9871);
  perform pg_temp.publish(pg_temp.job(30,plan),9871,jsonb_build_array(pg_temp.measured(300,9872,3)),
    jsonb_build_array(pg_temp.row_(9872,3,'plan-a.pdf')));
  select outcome into strict result from public.custom_takeoff_plan_command(pg_temp.f(10),pg_temp.f(20),pg_temp.f(1),
    pg_temp.f(9870),jsonb_set(command,'{predecessorJobId}',to_jsonb(pg_temp.job(30,plan))),payload);
  if result <> 'replayed' or (select count(*) from public.takeoff_launch_requests
      where tenant_id=pg_temp.f(10) and project_id=pg_temp.f(20) and intent_key=pg_temp.f(9870)) <> 1 then
    raise exception 'a completed command with a lost receipt must replay its only admission';
  end if;
  -- A second tab opened on the same request confirms after the first tab's reading ended.
  select outcome into strict result from public.custom_takeoff_plan_command(pg_temp.f(10),pg_temp.f(20),pg_temp.f(1),
    pg_temp.f(9873),command,payload);
  if result <> 'stale' or exists (select from public.takeoff_launch_requests
      where tenant_id=pg_temp.f(10) and project_id=pg_temp.f(20) and intent_key=pg_temp.f(9873)) then
    raise exception 'the second tab admitted another reading after the first one ended';
  end if;
  select outcome into strict result from public.custom_takeoff_plan_command(pg_temp.f(10),pg_temp.f(20),pg_temp.f(1),
    pg_temp.f(9870),command || jsonb_build_object('expectedPlanRequests',
      jsonb_build_object(plan,(pg_temp.request_of(pg_temp.job(30,plan))).id)),payload);
  if result <> 'replayed' then raise exception 'the original receipt must precede the stale check'; end if;
  if not exists (select from public.takeoff_item_answers where job_id=pg_temp.job(30,plan) and comparison_only)
    or not exists (select from public.takeoff_item_answers where job_id=pg_temp.job(1,plan)
      and item_id=pg_temp.f(300) and private.takeoff_count_answer_is_current(takeoff_item_answers)) then
    raise exception 'the proposal displaced its predecessor';
  end if;
  raise exception using errcode='ZX001';
exception when sqlstate 'ZX001' then null;
end
$pilot$;
$test$,'a custom selection seals its instruction, rejects changed replay and publishes beside the retained answer');

-- 1. A request without asked_item_ids asks every entry of its revision, as before.
select results_eq($$select item_id from private.takeoff_request_asked_items(pg_temp.request_of(pg_temp.job(1, pg_temp.plan(0))))
  order by item_id$$, $$values (pg_temp.f(300)), (pg_temp.f(301)), (pg_temp.f(302))$$,
  'a request that names no items asks every entry of its revision');
select is((select count(*)::integer from pg_temp.pairs() where reading = 'answered'), 6, 'each item has a pair on each plan, answered');

-- 2. The seal: asked_item_ids, when present, is a non-empty array of at most 1,000 entries of the sealed revision, each
--    once, in their canonical order (by identifier, as lower-case text); any other shape or key is refused.
-- Under the marker of the admission of a new measure (the request's own intention key unless another is given).
create function pg_temp.seal(list jsonb, marker text default null) returns uuid language plpgsql as $$
declare
  sealed uuid;
begin
  perform set_config('mergeone.takeoff_item_remeasure',
    coalesce(marker, (pg_temp.request_of(pg_temp.job(1, pg_temp.plan(0)))).intent_key::text), true);
  sealed := private.assert_takeoff_launch_order(pg_temp.request_of(pg_temp.job(1, pg_temp.plan(0))),
    pg_temp.manifest(list, array[pg_temp.plan(0)]));
  perform set_config('mergeone.takeoff_item_remeasure', '', true);
  return sealed;
end;
$$;
select is(pg_temp.seal(pg_temp.list(310, array[301, 300])), pg_temp.f(310), 'a list naming two entries in their order is sealed');
select is(pg_temp.seal(pg_temp.list(310)), pg_temp.f(310), 'and a list naming none, as before');
select throws_ok(format('select pg_temp.seal(%L::jsonb)', pg_temp.list(310) || jsonb_build_object('asked_item_ids', value)), '22023',
  'TAKEOFF_LAUNCH_SEAL_INVALID', 'the seal refuses asked items ' || label)
from (values ('"x"'::jsonb, 'that are not an array'), ('[]'::jsonb, 'that are none'),
  (jsonb_build_array(upper(pg_temp.f(300)::text)), 'not in their canonical text'),
  (jsonb_build_array(pg_temp.f(300)::text, pg_temp.f(300)::text), 'named twice'),
  (jsonb_build_array(pg_temp.f(301)::text, pg_temp.f(300)::text), 'out of their order'),
  (jsonb_build_array(pg_temp.f(999)::text), 'outside the sealed revision'),
  (jsonb_build_array(300), 'that are not text'),
  ((select jsonb_agg(('d5700000-0000-4000-8000-' || lpad(n::text, 12, '0')) order by n) from generate_series(1, 1001) n),
    'beyond 1,000')) as cases(value, label);
select throws_ok(format('select pg_temp.seal(%L::jsonb)', pg_temp.list(310) || '{"items": []}'::jsonb), '22023',
  'TAKEOFF_LAUNCH_SEAL_INVALID', 'and any other key of the list');
-- Only the admission of a new measure of a selection seals the items asked: its marker names the request's intention key.
select throws_ok(format('select pg_temp.seal(%L::jsonb, %L)', pg_temp.list(310, array[300]), ''), '22023',
  'TAKEOFF_LAUNCH_SEAL_INVALID', 'without the admission''s marker, a list naming its items is refused');
select throws_ok(format('select pg_temp.seal(%L::jsonb, %L)', pg_temp.list(310, array[300]), pg_temp.f(999)), '22023',
  'TAKEOFF_LAUNCH_SEAL_INVALID', 'and so it is under the marker of another intention');
select is(pg_temp.seal(pg_temp.list(310), ''), pg_temp.f(310), 'a list naming none needs no marker, as before');
-- Through the ordinary launches, run and undone: the manual command and the automatic admission refuse a list naming
-- its items, and admit the same launch without it as before.
create function pg_temp.manual_sql(key integer, list jsonb) returns text language sql stable as $$
  select format($launch$select outcome from public.launch_manual_takeoff_plan_request(%L, %L, %L, %L, 'reread_plans', %L, %L,
    %L::jsonb, %L::jsonb, %L::jsonb, %L::jsonb, %L, 1, %L::uuid[])$launch$, pg_temp.f(10), pg_temp.f(20), pg_temp.f(1), pg_temp.f(key),
    pg_temp.job(1, pg_temp.plan(0)), pg_temp.host(), pg_temp.selection(), pg_temp.manifest(list, array[pg_temp.plan(0)]),
    pg_temp.snapshot(array[pg_temp.plan(0)]), pg_temp.jobs(9, array[pg_temp.plan(0)]), pg_temp.f(40), array[pg_temp.plan(0)])
$$;
select is(pg_temp.attempt(pg_temp.manual_sql(520, pg_temp.list(310, array[300]))), '22023 TAKEOFF_LAUNCH_SEAL_INVALID',
  'a manual launch naming one item of three is refused');
select is(pg_temp.attempt(pg_temp.manual_sql(520, pg_temp.list(310))), 'admitted', 'without it, the same launch is admitted');
-- Preserve this measured pair for the rest of the file; collect the adoption results before rollback.
savepoint adopt_comparison;
select pg_temp.manual_sql(9878,pg_temp.list(310)) \gexec
select pg_temp.claim(pg_temp.job(9,pg_temp.plan(0)),9879);
select answer_count from pg_temp.publish(pg_temp.job(9,pg_temp.plan(0)),9879,
  jsonb_build_array(pg_temp.measured(300,9883,3),pg_temp.not_found(301),pg_temp.not_found(302)),
  jsonb_build_array(pg_temp.row_(9883,3,'plan-a.pdf')));
select id as proposal from public.takeoff_item_answers where job_id=pg_temp.job(9,pg_temp.plan(0)) and item_id=pg_temp.f(300) \gset
select id as retained from public.takeoff_item_answers where job_id=pg_temp.job(1,pg_temp.plan(0)) and item_id=pg_temp.f(300) \gset
select id as wrong_item from public.takeoff_item_answers where job_id=pg_temp.job(1,pg_temp.plan(0)) and item_id=pg_temp.f(301) \gset
select id as wrong_plan from public.takeoff_item_answers where job_id=pg_temp.job(1,pg_temp.plan(1)) and item_id=pg_temp.f(300) \gset
select tenant_id as other_tenant from public.tenant_memberships where user_id=pg_temp.f(1) and tenant_id<>pg_temp.f(10) limit 1 \gset
select pg_temp.sign_in(1);
set local role authenticated;
select pg_temp.attempt(format('select public.adopt_takeoff_plan_proposal(%L,%L,%L,%L,0,0,0,5)',
  :'other_tenant',pg_temp.f(20),:'proposal',:'retained')) as outside \gset
select public.adopt_takeoff_plan_proposal(pg_temp.f(10),pg_temp.f(20),:'proposal',:'wrong_item',0,0,0,5) as wrong_item_status,
  public.adopt_takeoff_plan_proposal(pg_temp.f(10),pg_temp.f(20),:'proposal',:'wrong_plan',0,0,0,5) as wrong_plan_status \gset
select pg_temp.sign_in(2);
select pg_temp.attempt(format('select public.adopt_takeoff_plan_proposal(%L,%L,%L,%L,0,0,0,5)',
  pg_temp.f(10),pg_temp.f(20),:'proposal',:'retained')) as forbidden_status \gset
select pg_temp.sign_in(1);
select public.adopt_takeoff_plan_proposal(pg_temp.f(10),pg_temp.f(20),:'proposal',:'retained',0,0,0,5) as adoption_status \gset
select public.adopt_takeoff_plan_proposal(pg_temp.f(10),pg_temp.f(20),:'proposal',:'retained',0,0,0,9) as stale_status \gset
reset role;
select exists (select from public.takeoff_item_answers a join public.takeoff_item_answers old on old.id=a.replaces_answer_id
  join public.takeoff_item_entries e on (e.tenant_id,e.project_id,e.item_id,e.plan_logical_id)=(a.tenant_id,a.project_id,a.item_id,a.plan_logical_id)
  where a.id=:'proposal' and old.id=:'retained' and a.quantity=3 and old.quantity=2 and e.quantity=5
    and not a.comparison_only and private.takeoff_count_answer_is_current(a) and not private.takeoff_count_answer_is_current(old))
  as kept_history \gset
rollback to adopt_comparison;
select is(:'outside'::text,'42501 TAKEOFF_ITEM_REVIEW_FORBIDDEN','even a second membership cannot adopt outside the active tenant');
select is(:'forbidden_status'::text,'42501 TAKEOFF_ITEM_REVIEW_FORBIDDEN','a member without the review role cannot adopt');
select is(:'wrong_item_status'::text,'stale','a proposal cannot replace the retained answer of a different item');
select is(:'wrong_plan_status'::text,'stale','a proposal cannot replace the retained answer of a different plan');
select is(:'adoption_status'::text,'applied','the operator adopts the measured proposal over a measured answer');
select is(:'stale_status'::text,'stale','a competing confirmation cannot overwrite the adopted total');
select ok(:'kept_history'::boolean,'the confirmed whole-plan total, raw proposal and linked earlier measure are preserved');

-- Two previously opened hand postes, only one of which the estimator filled in.
select lives_ok($test$
do $pilot$
declare
  plan uuid := pg_temp.plan(0);
  before_job uuid := pg_temp.job(1,plan);
  next_job uuid := pg_temp.job(9,plan);
  command_id uuid := pg_temp.f(9877);
  admitted text;
begin
  -- Seed the two pre-existing hand placeholders. Published answers are immutable.
  set local session_replication_role = replica;
  update public.takeoff_item_answers set origin='manual',outcome='uncertain',reason_code='HAND_MEASURE',
    reasons='[{"code":"HAND_MEASURE","by":"member"}]'
    where job_id=before_job and item_id in (pg_temp.f(301),pg_temp.f(302));
  set local session_replication_role = origin;
  insert into public.takeoff_item_review_commands(id,tenant_id,project_id,intent_key,actor_id,gesture,command_sha256,outcome)
    values(command_id,pg_temp.f(10),pg_temp.f(20),command_id,pg_temp.f(1),'enter_quantity',repeat('1',64),'{}');
  insert into public.takeoff_item_entries(tenant_id,project_id,item_id,plan_logical_id,quantity,unit,category,included,
      revision,actor_id,entered_at,command_id)
    values(pg_temp.f(10),pg_temp.f(20),pg_temp.f(302),plan,7,'u','site_survey',true,1,pg_temp.f(1),now(),command_id);
  execute pg_temp.manual_sql(9874,pg_temp.list(310)) into strict admitted;
  if admitted <> 'admitted' then raise exception 'reading refused: %', admitted; end if;
  perform pg_temp.claim(next_job,9875);
  perform pg_temp.publish(next_job,9875,jsonb_build_array(pg_temp.not_found(300),
      pg_temp.measured(301,9881,2),pg_temp.measured(302,9882,9)),
    jsonb_build_array(pg_temp.row_(9881,2,'plan-a.pdf'),pg_temp.row_(9882,9,'plan-a.pdf')));
  if not exists (select from public.takeoff_item_answers a join public.takeoff_item_answers previous on previous.id=a.replaces_answer_id
      where a.job_id=next_job and a.item_id=pg_temp.f(301) and not a.comparison_only and a.quantity=2
        and previous.job_id=before_job and previous.reason_code='HAND_MEASURE') then
    raise exception 'first reading did not supersede an untouched hand placeholder';
  end if;
  if not exists (select from public.takeoff_item_answers a where a.job_id=next_job and a.item_id=pg_temp.f(302)
      and a.comparison_only and a.replaces_answer_id is null and a.quantity=9)
    or not exists (select from pg_temp.pairs() p join public.takeoff_item_answers previous on previous.id=p.answer
      join public.takeoff_item_entries e on e.item_id=p.item and e.plan_logical_id=p.plan
      where p.plan=pg_temp.plan(0) and p.item=pg_temp.f(302) and previous.job_id=before_job and e.quantity=7) then
    raise exception 'first reading displaced the quantity entered by hand';
  end if;
  raise exception using errcode='ZX004';
exception when sqlstate 'ZX004' then null;
end
$pilot$;
$test$,'the first reading replaces an empty hand placeholder and preserves a hand entry as current');

-- The affaire's automatic request, waiting for its seal under its evaluation's lease.
create function pg_temp.automatic_sql(list jsonb, revision integer default 1) returns text language sql stable as $$
  select format($admit$select outcome || ':' || coalesce(reason_code, '') from public.admit_takeoff_launch_request(%L, %L,
    private.takeoff_launch_mark_position(pg_temp.f(10), pg_temp.f(20)),
    %L::jsonb, %L::jsonb, %L::jsonb)$admit$, pg_temp.f(95), pg_temp.f(96),
    jsonb_set(pg_temp.manifest(list, array[pg_temp.plan(0)]),'{preparation,revision}',to_jsonb(revision)),
    jsonb_set(pg_temp.snapshot(array[pg_temp.plan(0)]),'{preparation_revision}',to_jsonb(revision)), pg_temp.jobs(9, array[pg_temp.plan(0)]))
$$;
create function pg_temp.automatic_request() returns text[] language sql immutable as $$
  select array['set local session_replication_role = replica', format($request$insert into public.takeoff_launch_requests (id, tenant_id, project_id, origin, intent, intent_key, state,
    payer_id, mandate_kind, mandated_at, execution_host_id, mandate_selection, evaluation_lease_token, evaluation_lease_expires_at)
    values (%L, %L, %L, 'automatic', 'initial', %L, 'evaluating', %L, 'confirmation', now(), %L, %L::jsonb, %L,
      now() + interval '1 hour')$request$, pg_temp.f(95), pg_temp.f(10), pg_temp.f(20), pg_temp.f(95), pg_temp.f(1), pg_temp.host(),
    pg_temp.selection(), pg_temp.f(96)), 'set local session_replication_role = origin']
$$;
select is(pg_temp.attempt(pg_temp.automatic_sql(pg_temp.list(310, array[300])), pg_temp.automatic_request()),
  '22023 TAKEOFF_LAUNCH_SEAL_INVALID', 'an automatic admission naming one item of three is refused');
select is(pg_temp.attempt(pg_temp.automatic_sql(pg_temp.list(310)), pg_temp.automatic_request()), 'admitted:',
  'without it, the same admission is admitted');

select is(pg_temp.attempt($query$select (
  public.read_takeoff_plan_preparation(pg_temp.f(10),pg_temp.f(20),2) = jsonb_set(pg_temp.snapshot(array[pg_temp.plan(0)]),'{preparation_revision}','2')
  and public.read_takeoff_plan_preparation(pg_temp.f(10),pg_temp.f(20),1) is null
  and public.read_takeoff_plan_preparation(pg_temp.f(11),pg_temp.f(20),2) is null
  and not has_function_privilege('authenticated','public.read_takeoff_plan_preparation(uuid,uuid,integer)','execute')
)::text$query$, pg_temp.automatic_request() || array[
  $step$update public.takeoff_preparations set revision=revision+1,confirmed_at=null,confirmed_by=null,confirmed_snapshot=null
    where tenant_id=pg_temp.f(10) and project_id=pg_temp.f(20)$step$,
  $step$update public.takeoff_launch_requests set brief_framing='{"preparationRevision":2}' where id=pg_temp.f(95)$step$,
  pg_temp.automatic_sql(pg_temp.list(310),2)
]), 'true', 'the admitted brief confirms only its own plans, tenant and saved revision');

-- The options confirmed a new revision for A alone. B is still a plan of the dossier.
-- Its old attestation may be reused only when it describes exactly the copy omitted here.
create function pg_temp.skipped_plan_options(change jsonb default '{}') returns text language sql stable as $$
  with seal as (select jsonb_set(pg_temp.snapshot(array[pg_temp.plan(0),pg_temp.plan(1)]),'{preparation_revision}','2') s),
  skipped as (select jsonb_set(s,'{preparation,sources,1}',(s#>'{preparation,sources,1}')
    || '{"active":false,"confirmed":false,"selected_in_plan_set":true,"content_hash":null,"pages":[7]}' || change) s from seal)
  select format('update public.takeoff_preparations set revision=2,draft=%L::jsonb,confirmed_snapshot=%L::jsonb,
    confirmed_at=%L::timestamptz where tenant_id=pg_temp.f(10) and project_id=pg_temp.f(20)',
    s->'preparation',s,s->>'confirmed_at') from skipped
$$;
-- What a relaunch reads of plan B: whether it is read, on whose confirmation, its bytes and today's pages.
create function pg_temp.restored(change jsonb default '{}', setup text[] default '{}', tenant integer default 10,
  project integer default 20) returns text language sql as $$
  select pg_temp.attempt(format($q$select concat_ws(' ', b->'active', b->'confirmed', b->'content_hash' = to_jsonb(pg_temp.digest(pg_temp.plan(1))),
    b->'pages', b ? 'selected_in_plan_set') from (select public.read_takeoff_plan_preparation(pg_temp.f(%s),pg_temp.f(%s),2)
    #>'{preparation,sources,1}') r(b)$q$, tenant, project), array[pg_temp.skipped_plan_options(change)] || setup)
$$;
-- Plan B's scales on its attested bytes: the member's sheet 7, the dossier's sheet and the one scaled whole.
create function pg_temp.sheet_scales(reading text, measured boolean, dossier integer, whole integer) returns jsonb language sql immutable as $$
  select jsonb_build_object(
    'view_scales',jsonb_build_object('sha256',sha,'sheets',jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('page',7,
      'reading',reading,'zones',jsonb_build_array(jsonb_build_object('include',measured)))))),
    'drawing_view',jsonb_build_object('scaleSheets',jsonb_build_object('sha256',sha,'sheets',jsonb_build_array(jsonb_build_object('page',dossier)))),
    'sheet_scales',jsonb_build_object('sha256',sha,'pages',jsonb_build_array(jsonb_build_object('page',whole))))
  from (select pg_temp.digest(pg_temp.plan(1))) d(sha)
$$;
-- A zone drawn on plan B's page 7 and its attested bytes, but for what differs.
create function pg_temp.zone_sql(change jsonb) returns text language sql immutable as $$
  select format($u$update public.takeoff_preparations set confirmed_snapshot=jsonb_set(confirmed_snapshot,'{preparation,scope}',%L)
    where project_id=pg_temp.f(20)$u$, jsonb_build_object('plan_areas',jsonb_build_array(jsonb_build_object('document_id',pg_temp.plan(1),
      'source_sha256',pg_temp.digest(pg_temp.plan(1)),'page',7,'mode','include') || change)))
$$;
-- The affaire's requests, as an earlier relaunch of plan B left them: its own copy active, never confirmed.
create function pg_temp.unconfirmed_requests(requests text) returns text[] language sql immutable as $$
  select array['set local session_replication_role = replica', format($u$update public.takeoff_launch_requests r set preparation_snapshot =
    jsonb_set(r.preparation_snapshot,'{preparation,sources}',(select jsonb_agg(case when s->>'document_id'=pg_temp.plan(1)::text
      then s || '{"confirmed":false}' else s end) from jsonb_array_elements(r.preparation_snapshot#>'{preparation,sources}') s))
    where r.project_id=pg_temp.f(20) and %s$u$, requests), 'set local session_replication_role = origin']
$$;
select is(pg_temp.restored(),'true true t [7] f',
  'a plan left out of the last launch is read from its row, confirmed as its attested copy was, on today''s pages');
select is(pg_temp.restored('{}',array['set local session_replication_role = replica',
    $s$insert into public.takeoff_launch_requests select (jsonb_populate_record(r,jsonb_build_object('id',pg_temp.f(97),'intent_key',pg_temp.f(97),
      'admitted_at',r.admitted_at+interval '1 minute'))).* from public.takeoff_launch_requests r
      where r.project_id=pg_temp.f(20) and r.preparation_snapshot#>'{preparation,sources}' @> jsonb_build_array(
        jsonb_build_object('document_id',pg_temp.plan(1),'active',true)) order by r.admitted_at desc limit 1$s$]
    || pg_temp.unconfirmed_requests('r.id=pg_temp.f(97)')),'true true t [7] f',
  'a later request that carried it unconfirmed does not hide the confirmation behind it');
select is(pg_temp.restored('{}',pg_temp.unconfirmed_requests('true')),'false false f [7] t',
  'a copy no request confirmed stays out');
select is(pg_temp.restored(change),'false false f [7] t',what)
from (values
  (jsonb_build_object('document_id',pg_temp.f(199)),'a plan no request ever admitted stays out'),
  ('{"source_version":"version-suivante"}','another version of the file stays out'),
  ('{"file_path":"autre/plan-b.pdf"}','another copy of the file stays out'),
  (jsonb_build_object('plan_set_id',pg_temp.f(41)),'the file under another plan set stays out'),
  (jsonb_build_object('content_hash',repeat('c',64)),'other bytes stay out'),
  (jsonb_build_object('sheet_scales',jsonb_build_object('sha256',repeat('c',64),'pages','[{"page":7}]'::jsonb)),
    'sheet scales read on other bytes keep it out'),
  (jsonb_build_object('view_scales',jsonb_build_object('sha256',repeat('c',64))),'view scales drawn on other bytes keep it out'),
  (jsonb_build_object('view_scales',jsonb_build_object('sha256',pg_temp.digest(pg_temp.plan(1))),
    'drawing_view',jsonb_build_object('scaleSheets',jsonb_build_object('sha256',repeat('c',64)))),
    'the dossier''s scales drawn on other bytes keep it out, whatever the preparation''s own'),
  (pg_temp.sheet_scales('combined',false,7,8),'a sheet located by the member and scaled in the dossier since keeps it out'),
  (pg_temp.sheet_scales(null,true,8,7),'a sheet with its own scales and another for the whole sheet keeps it out'),
  (pg_temp.sheet_scales(null,false,8,8),'a sheet none of whose frames is measured keeps it out'),
  ('{"plan_scope":"zone"}','a plan to measure by zone without any zone stays out')
) as refused(change,what);
select is(pg_temp.restored(change),'true true t [7] f',what)
from (values
  (pg_temp.sheet_scales('combined',false,8,8),'a located sheet comes back with it when the other scales are on other pages'),
  (pg_temp.sheet_scales(null,true,7,8),'and so do the member''s scales, which replace the dossier''s on their sheet')
) as kept(change,what);
select is(pg_temp.restored(change::jsonb,array['set local session_replication_role = replica',pg_temp.zone_sql(zone::jsonb)]),expected,what)
from (values
  ('{}','{}','true true t [7] f','a zone drawn on its bytes, on a page still retained, comes back with it'),
  ('{"plan_scope":"zone"}','{}','true true t [7] f','and answers the choice to measure by zone'),
  ('{"pages":[]}','{"page":2}','true true t [] f','a plan read whole retains the page of any zone'),
  ('{}','{"page":2}','false false f [7] t','a zone on a page no longer retained keeps it out'),
  ('{}',jsonb_build_object('source_sha256',repeat('c',64)),'false false f [7] t','a zone drawn on other bytes keeps it out'),
  ('{}',jsonb_build_object('source_sha256',repeat('c',64),'document_id',pg_temp.plan(0)),'true true t [7] f',
    'another plan''s zone does not')
) as zones(change,zone,expected,what);
select is(pg_temp.restored(jsonb_build_object('sheet_scales',jsonb_build_object('sha256',pg_temp.digest(pg_temp.plan(1)),
    'pages','[{"page":7}]'::jsonb))),'true true t [7] f','scales read on its attested bytes come back with it');
-- The same options in another affaire, then in another company: neither has a request of its own.
select is(pg_temp.restored('{}',array['set local session_replication_role = replica',format(
    'insert into public.takeoff_preparations select (jsonb_populate_record(p,%L)).* from public.takeoff_preparations p
      where p.project_id=pg_temp.f(20)',row_)],tenant,project),'false false f [7] t',what)
from (values (10,21,'another affaire''s confirmation is not used'),(11,20,'nor another company''s')) as other(tenant,project,what)
cross join lateral (select jsonb_build_object('tenant_id',pg_temp.f(tenant),'project_id',pg_temp.f(project))) r(row_);
select is((select string_agg(role,',' order by role) from unnest(array['anon','authenticated','service_role']) role
    where has_function_privilege(role,'public.read_takeoff_plan_preparation(uuid,uuid,integer)','execute')),'service_role',
  'only the server reads it');

-- 3. The admission's refusals: each writes nothing.
create temp table requests_before as select count(*)::integer as n from public.takeoff_launch_requests;
delete from private.takeoff_plan_dispatch_activation;
select throws_ok($$select * from pg_temp.remeasure(700, array[300], array[pg_temp.plan(0)], 2)$$, '55000',
  'TAKEOFF_ITEM_REMEASURE_INACTIVE', 'refused while one analysis per plan is not active');
insert into private.takeoff_plan_dispatch_activation (active_from) values (now() - interval '1 minute');
delete from private.takeoff_item_list_order_activation;
select throws_ok($$select * from pg_temp.remeasure(700, array[300], array[pg_temp.plan(0)], 2)$$, '55000',
  'TAKEOFF_ITEM_REMEASURE_INACTIVE', 'and while the item-list order is not active');
insert into private.takeoff_item_list_order_activation (active_from) values (now() - interval '1 minute');
select throws_ok($$select * from pg_temp.remeasure(700, array[300], array[pg_temp.plan(0)], 2,
    targets => pg_temp.targets(array[300, 301], array[pg_temp.plan(0)]))$$, '22023', 'TAKEOFF_ITEM_REMEASURE_INVALID',
  'refused when its targets are not the items it seals');
select throws_ok($$select * from pg_temp.remeasure(700, array[300], array[pg_temp.plan(0)], 2, actor => 2)$$, '42501',
  'TAKEOFF_LAUNCH_PAYER_NOT_ELIGIBLE', 'refused for a member who may not launch on the affaire');
-- Plan A's file named with plan B's identity (two plans uploaded separately, each its own plan), and B's answer as seen:
-- refused, so that no answer of A's reading is ever published as a reading of B.
select is(pg_temp.attempt(pg_temp.remeasure_as(700,
    jsonb_set(pg_temp.manifest(pg_temp.list(310, array[300]), array[pg_temp.plan(0)]), '{plans,0,logical_id}', to_jsonb(pg_temp.plan(1))),
    pg_temp.snapshot(array[pg_temp.plan(0)]), array[pg_temp.plan(0)], pg_temp.targets(array[300], array[pg_temp.plan(1)]), 2)),
  '22023 TAKEOFF_ITEM_REMEASURE_INVALID', 'a plan named with another plan''s identity is refused');
select is(pg_temp.attempt(pg_temp.remeasure_as(700,
    jsonb_set(pg_temp.manifest(pg_temp.list(310, array[300]), array[pg_temp.plan(0)]), '{plans,0,intake_document_id}',
      to_jsonb(pg_temp.plan(1))),
    pg_temp.snapshot(array[pg_temp.plan(0)]), array[pg_temp.plan(0)], pg_temp.targets(array[300], array[pg_temp.plan(0)]), 2)),
  '22023 TAKEOFF_ITEM_REMEASURE_INVALID', 'and so is a plan file named as the copy of a piece it is not');
-- The preparation confirmed plan A on its pages 2 and 7: a command reading page 2 alone, its manifest and its snapshot
-- agreeing with each other, is refused; so is one reading other bytes, or a preparation revision other than the stored.
select is(pg_temp.attempt(pg_temp.remeasure_as(700,
    jsonb_set(jsonb_set(pg_temp.manifest(pg_temp.list(310, array[300]), array[pg_temp.plan(0)]), '{plans,0,pages}', '[2]'),
      '{units,0,pages}', '[2]'),
    jsonb_set(pg_temp.snapshot(array[pg_temp.plan(0)]), '{preparation,sources,0,pages}', '[2]'), array[pg_temp.plan(0)],
    pg_temp.targets(array[300], array[pg_temp.plan(0)]), 2)),
  '22023 TAKEOFF_LAUNCH_SEAL_INVALID', 'a plan read on fewer pages than the preparation confirmed is refused');
select is(pg_temp.attempt(pg_temp.remeasure_as(700,
    jsonb_set(pg_temp.manifest(pg_temp.list(310, array[300]), array[pg_temp.plan(0)]), '{plans,0,content_sha256}',
      to_jsonb(repeat('e', 64))),
    jsonb_set(pg_temp.snapshot(array[pg_temp.plan(0)]), '{preparation,sources,0,content_hash}', to_jsonb(repeat('e', 64))),
    array[pg_temp.plan(0)], pg_temp.targets(array[300], array[pg_temp.plan(0)]), 2)),
  '22023 TAKEOFF_LAUNCH_SEAL_INVALID', 'and so is a plan whose bytes are not those the preparation confirmed');
select is(pg_temp.attempt(replace(pg_temp.remeasure_as(700, pg_temp.manifest(pg_temp.list(310, array[300]), array[pg_temp.plan(0)]),
    jsonb_set(pg_temp.snapshot(array[pg_temp.plan(0)]), '{preparation_revision}', '2'), array[pg_temp.plan(0)],
    pg_temp.targets(array[300], array[pg_temp.plan(0)]), 2), ', 1, ''{', ', 2, ''{')),
  '22023 TAKEOFF_LAUNCH_SEAL_INVALID', 'and so is a preparation revision the affaire has not confirmed');
-- A plan read whole: its page count is its coverage. The preparation confirmed plan A whole, of nine pages: a command
-- whose manifest and unit count one page is refused; one whose stored count is unknown (the server counts the PDF) is not.
set local session_replication_role = replica;
update public.takeoff_preparations set confirmed_snapshot = jsonb_set(confirmed_snapshot, '{preparation,sources,0,pages}', '[]')
where project_id = pg_temp.f(20);
set local session_replication_role = origin;
create function pg_temp.whole(page_count integer) returns jsonb language sql stable as $$
  select jsonb_set(jsonb_set(jsonb_set(jsonb_set(pg_temp.manifest(pg_temp.list(310, array[300]), array[pg_temp.plan(0)]),
    '{plans,0,pages}', '[]'), '{units,0,pages}', '[]'), '{plans,0,page_count}', to_jsonb(page_count)), '{units,0,page_count}',
    to_jsonb(page_count))
$$;
select is(pg_temp.attempt(pg_temp.remeasure_as(700, pg_temp.whole(1),
    jsonb_set(pg_temp.snapshot(array[pg_temp.plan(0)]), '{preparation,sources,0,pages}', '[]'), array[pg_temp.plan(0)],
    pg_temp.targets(array[300], array[pg_temp.plan(0)]), 2)),
  '22023 TAKEOFF_LAUNCH_SEAL_INVALID', 'a plan read whole counted one page of the nine the preparation confirmed is refused');
select is(pg_temp.attempt(pg_temp.remeasure_as(700, pg_temp.whole(9),
    jsonb_set(pg_temp.snapshot(array[pg_temp.plan(0)]), '{preparation,sources,0,pages}', '[]'), array[pg_temp.plan(0)],
    pg_temp.targets(array[300], array[pg_temp.plan(0)]), 2)),
  'admitted', 'counted nine pages, it is admitted');
-- A plan file whose page count was never stored (the server counts its PDF): the preparation has no count to compare.
set local session_replication_role = replica;
update public.plan_files set page_count = null where id = pg_temp.plan(0);
update public.takeoff_preparations set confirmed_snapshot = jsonb_set(pg_temp.snapshot(array[pg_temp.plan(0), pg_temp.plan(1)]),
  '{preparation,sources,0,pages}', '[]')
where project_id = pg_temp.f(20);
set local session_replication_role = origin;
select is(pg_temp.attempt(pg_temp.remeasure_as(700, pg_temp.whole(9),
    jsonb_set(pg_temp.snapshot(array[pg_temp.plan(0)]), '{preparation,sources,0,pages}', '[]'), array[pg_temp.plan(0)],
    pg_temp.targets(array[300], array[pg_temp.plan(0)]), 2)),
  'admitted', 'a plan whose stored page count is unknown is admitted on the count the server read');
set local session_replication_role = replica;
update public.plan_files set page_count = 9 where id = pg_temp.plan(0);
update public.takeoff_preparations set confirmed_snapshot = pg_temp.snapshot(array[pg_temp.plan(0), pg_temp.plan(1)])
where project_id = pg_temp.f(20);
set local session_replication_role = origin;
-- A selection made on a reading since replaced: stale, the item named, nothing admitted.
select results_eq($$select outcome, stale from pg_temp.remeasure(700, array[300, 301], array[pg_temp.plan(0)], 2,
    targets => jsonb_build_array(jsonb_build_object('item_id', pg_temp.f(300), 'answers', jsonb_build_array(pg_temp.f(999))),
      jsonb_build_object('item_id', pg_temp.f(301), 'answers', pg_temp.seen(301, array[pg_temp.plan(0)]))))$$,
  $$values ('stale'::text, array[pg_temp.f(300)])$$, 'a selection made on another reading is stale and names its item');
select is((select count(*)::integer from public.takeoff_launch_requests), (select n from requests_before), 'none of them admitted a request');
select is((select count(*)::integer from private.takeoff_launch_commands where intent_key = pg_temp.f(700)), 0, 'nor left a receipt');

-- 4. The lavabo was accepted, and the bathtub given a quantity, before the new measure.
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.review('accept_measured', 600, array[300]) ->> 'outcome', 'applied', 'the lavabo is accepted on both plans');
select is(pg_temp.review('enter_quantity', 601, array[302], jsonb_build_object('values', jsonb_build_array(jsonb_build_object(
    'item_id', pg_temp.f(302), 'quantity', 1, 'unit', 'u')), 'entry', jsonb_build_object('category', 'site_survey'))) ->> 'outcome',
  'applied', 'the bathtub is entered');
reset role;
create temp table before_remeasure as select a.id, a.item_id, a.plan_logical_id from public.takeoff_item_answers a;
-- The lavabo measured again on plan A only.
create temp table remeasure_700 as select * from pg_temp.remeasure(700, array[300], array[pg_temp.plan(0)], 2);
select is((select outcome from remeasure_700), 'admitted', 'a new measure of the lavabo on plan A is admitted');
select is((select job_id from remeasure_700), pg_temp.job(2, pg_temp.plan(0)), 'its one analysis reads plan A');
select is((select r.manifest #> '{order,list,asked_item_ids}' from public.takeoff_launch_requests r
    where r.id = (select request_id from remeasure_700)), jsonb_build_array(pg_temp.f(300)::text), 'its order seals the lavabo alone');
select is((select r.manifest #>> '{order,list,item_count}' from public.takeoff_launch_requests r
    where r.id = (select request_id from remeasure_700)), '3', 'the revision''s count unchanged');
select results_eq($$select item_id from private.takeoff_request_asked_items(pg_temp.request_of(pg_temp.job(2, pg_temp.plan(0))))$$,
  $$values (pg_temp.f(300))$$, 'it asks the lavabo only');
select is((select r.payer_id from public.takeoff_launch_requests r where r.id = (select request_id from remeasure_700)), pg_temp.f(1),
  'paid by the member who confirms');
select is((select r.manifest #> '{plans,0,logical_id}' from public.takeoff_launch_requests r
    where r.id = (select request_id from remeasure_700)), to_jsonb(pg_temp.plan(0)), 'plan A read as plan A');
-- While it runs, only the lavabo reads on plan A; everything else keeps its reading.
select results_eq($$select item, plan, job, reading from pg_temp.pairs() order by item, plan$$,
  $$values (pg_temp.f(300), pg_temp.plan(0), pg_temp.job(2, pg_temp.plan(0)), 'in_flight'::text),
    (pg_temp.f(300), pg_temp.plan(1), pg_temp.job(1, pg_temp.plan(1)), 'answered'),
    (pg_temp.f(301), pg_temp.plan(0), pg_temp.job(1, pg_temp.plan(0)), 'answered'),
    (pg_temp.f(301), pg_temp.plan(1), pg_temp.job(1, pg_temp.plan(1)), 'answered'),
    (pg_temp.f(302), pg_temp.plan(0), pg_temp.job(1, pg_temp.plan(0)), 'answered'),
    (pg_temp.f(302), pg_temp.plan(1), pg_temp.job(1, pg_temp.plan(1)), 'answered')$$,
  'only the item asked reads on the plan asked; the others keep their pair and their answer');
select results_eq($$select pg_temp.state(i) from unnest(array[300, 301, 302]) i$$,
  $$values ('reading'::text), ('not_found'), ('not_found')$$, 'the lavabo is being read, the others keep their state');
-- The same confirmation answers what it answered; another under its key is a conflict; another while it runs, already running.
select results_eq($$select outcome, request_id from pg_temp.remeasure(700, array[300], array[pg_temp.plan(0)], 2)$$,
  $$select 'replayed'::text, request_id from remeasure_700$$, 'the same confirmation sent again is replayed');
select throws_ok($$select * from pg_temp.remeasure(700, array[301], array[pg_temp.plan(0)], 2)$$, '23505',
  'TAKEOFF_LAUNCH_INTENT_CONFLICT', 'another selection under the same key is a conflict');
-- Everything the member confirmed is in its digest: the same items with other answers seen are another confirmation.
select throws_ok($$select * from pg_temp.remeasure(700, array[300], array[pg_temp.plan(0)], 2,
    targets => jsonb_build_array(jsonb_build_object('item_id', pg_temp.f(300), 'answers', '[]'::jsonb)))$$, '23505',
  'TAKEOFF_LAUNCH_INTENT_CONFLICT', 'the same items confirmed on other answers under the same key are a conflict');
select throws_ok($$select * from pg_temp.remeasure(700, array[300], array[pg_temp.plan(0)], 2,
    confirmation => pg_temp.confirmation('d'))$$, '23505', 'TAKEOFF_LAUNCH_INTENT_CONFLICT',
  'and so is the same selection under another preview confirmed');
select throws_ok($$select * from pg_temp.remeasure(700, array[300], array[pg_temp.plan(0)], 2,
    confirmation => pg_temp.confirmation('c', 'high'))$$, '23505', 'TAKEOFF_LAUNCH_INTENT_CONFLICT',
  'or another setting chosen for it');
-- The replay by what the member confirmed alone answers the receipt of that confirmation only.
select results_eq($$select outcome, request_id from pg_temp.replay(700, array[300], array[pg_temp.plan(0)])$$,
  $$select 'replayed'::text, request_id from remeasure_700$$, 'the replay of the same confirmation answers its receipt');
select throws_ok($$select * from pg_temp.replay(700, array[300, 301], array[pg_temp.plan(0)])$$, '23505',
  'TAKEOFF_LAUNCH_INTENT_CONFLICT', 'a selection holding one more item is another confirmation');
select throws_ok($$select * from pg_temp.replay(700, array[300], array[pg_temp.plan(0)], confirmation => pg_temp.confirmation('d'))$$,
  '23505', 'TAKEOFF_LAUNCH_INTENT_CONFLICT', 'and so is another preview confirmed');
select throws_ok($$select * from pg_temp.replay(700, array[300], array[pg_temp.plan(0)],
    confirmation => pg_temp.confirmation('c', 'high'))$$, '23505', 'TAKEOFF_LAUNCH_INTENT_CONFLICT', 'or another setting');
select is((select count(*)::integer from pg_temp.replay(709, array[300], array[pg_temp.plan(0)])), 0,
  'a key that answered nothing yet has no receipt to replay');
set local session_replication_role = replica;
update public.tenant_memberships set role = 'director' where tenant_id = pg_temp.f(10) and user_id = pg_temp.f(1);
set local session_replication_role = origin;
select throws_ok($$select * from pg_temp.replay(700, array[300], array[pg_temp.plan(0)])$$, '42501',
  'TAKEOFF_LAUNCH_PAYER_NOT_ELIGIBLE', 'and no receipt is replayed to a member who may no longer launch');
set local session_replication_role = replica;
update public.tenant_memberships set role = 'engineer' where tenant_id = pg_temp.f(10) and user_id = pg_temp.f(1);
set local session_replication_role = origin;
-- A member who lost the right since gets no answer, a replayed one included.
set local session_replication_role = replica;
update public.tenant_memberships set role = 'director' where tenant_id = pg_temp.f(10) and user_id = pg_temp.f(1);
set local session_replication_role = origin;
select throws_ok($$select * from pg_temp.remeasure(700, array[300], array[pg_temp.plan(0)], 2)$$, '42501',
  'TAKEOFF_LAUNCH_PAYER_NOT_ELIGIBLE', 'the exact replay is refused to a member who may no longer launch on the affaire');
set local session_replication_role = replica;
update public.tenant_memberships set role = 'engineer' where tenant_id = pg_temp.f(10) and user_id = pg_temp.f(1);
set local session_replication_role = origin;
-- While it runs, a malformed selection is refused before anything is recorded under its key; the corrected one then
-- answers as any other.
select throws_ok($$select * from pg_temp.remeasure(705, array[301, 301], array[pg_temp.plan(0)], 3)$$, '22023',
  'TAKEOFF_ITEM_REMEASURE_INVALID', 'a selection naming an item twice is refused while another analysis runs');
select throws_ok($$select * from pg_temp.remeasure(705, array[301], array[pg_temp.plan(0)], 3,
    targets => jsonb_build_array(jsonb_build_object('item_id', pg_temp.f(301), 'answers',
      pg_temp.seen(301, array[pg_temp.plan(0)]) || pg_temp.seen(301, array[pg_temp.plan(0)]))))$$, '22023',
  'TAKEOFF_ITEM_REMEASURE_INVALID', 'and so is a target naming an answer twice');
select throws_ok($$select * from pg_temp.remeasure(705, (select array_agg(n) from generate_series(1, 1001) n),
    array[pg_temp.plan(0)], 3)$$, '22023', 'TAKEOFF_ITEM_REMEASURE_INVALID', 'and a selection of more than 1,000 items');
select throws_ok($$select * from pg_temp.remeasure(706, array[399], array[pg_temp.plan(0)], 3)$$, '22023',
  'TAKEOFF_ITEM_REMEASURE_INVALID', 'and an item that is not an entry of the sealed revision');
select is((select count(*)::integer from private.takeoff_launch_commands where intent_key = pg_temp.f(706)), 0,
  'which records nothing under its key either');
select is((select count(*)::integer from private.takeoff_launch_commands where intent_key = pg_temp.f(705)), 0,
  'none of them recorded anything under its key');
select results_eq($$select outcome from pg_temp.remeasure(705, array[301], array[pg_temp.plan(0)], 3)$$,
  $$values ('already_running'::text)$$, 'the corrected selection is kept for later, as any other');
select results_eq($$select outcome from pg_temp.remeasure(701, array[301], array[pg_temp.plan(0)], 3)$$,
  $$values ('already_running'::text)$$, 'another new measure while this one runs is kept for later');
select is((select count(*)::integer from public.takeoff_launch_requests), (select n from requests_before) + 1,
  'one request admitted, once');

-- Its publication answers exactly what was asked.
select is(pg_temp.claim(pg_temp.job(2, pg_temp.plan(0)), 903), 1, 'the new measure is read');
select throws_ok($$select * from pg_temp.publish(pg_temp.job(2, pg_temp.plan(0)), 903,
    jsonb_build_array(pg_temp.measured(300, 831, 3), pg_temp.not_found(301)), jsonb_build_array(pg_temp.row_(831, 3, 'plan-a.pdf')))$$,
  '22023', 'TAKEOFF_ANSWERS_ITEM_FOREIGN', 'an answer for an item it did not ask is refused');
select throws_ok($$select * from pg_temp.publish(pg_temp.job(2, pg_temp.plan(0)), 903, '[]'::jsonb, '[]'::jsonb)$$,
  '22023', 'TAKEOFF_ANSWERS_ITEM_MISSING', 'and so is a publication without the item it asked');
select is((select answer_count from pg_temp.publish(pg_temp.job(2, pg_temp.plan(0)), 903, jsonb_build_array(pg_temp.measured(300, 831, 3)),
    jsonb_build_array(pg_temp.row_(831, 3, 'plan-a.pdf')))), 1, 'one answer, the lavabo''s');
-- The new answer is an undecided proposal. Both earlier acceptances remain current.
select results_eq($$select a.plan_file_id, a.plan_logical_id from public.takeoff_item_answers a
    where a.job_id = pg_temp.job(2, pg_temp.plan(0))$$, $$values (pg_temp.plan(0), pg_temp.plan(0))$$,
  'published as a reading of plan A''s file, as plan A');
select results_eq($$select a.reading_revision, a.replaces_answer_id from public.takeoff_item_answers a
    where a.job_id = pg_temp.job(2, pg_temp.plan(0))$$,
  $$values (2, null::uuid)$$,
  'a reread from the item selection also preserves the earlier answer on plan A');
select results_eq($$select item, plan, answer from pg_temp.pairs() where not (item = pg_temp.f(300) and plan = pg_temp.plan(0))
    order by item, plan$$,
  $$select b.item_id, b.plan_logical_id, b.id from before_remeasure b
    where not (b.item_id = pg_temp.f(300) and b.plan_logical_id = pg_temp.plan(0)) order by b.item_id, b.plan_logical_id$$,
  'every other current answer is the one before');
select is((select count(*)::integer from public.takeoff_item_answer_decisions d
    join public.takeoff_item_answers a on a.id = d.answer_id where a.job_id = pg_temp.job(2, pg_temp.plan(0))), 0,
  'the new answer is undecided');
select results_eq($$select d.kind from public.takeoff_item_answer_decisions d join before_remeasure b on b.id = d.answer_id
    where b.item_id = pg_temp.f(300) order by b.plan_logical_id$$, $$values ('accepted'::text), ('accepted')$$,
  'the earlier decisions stay, on the readings they were taken on');
select results_eq($$select l.decision from private.takeoff_item_table_lines(pg_temp.f(10), pg_temp.f(20), null) l
    where l.item_id = pg_temp.f(300)$$, $$values ('accepted'::text)$$, 'the table keeps the accepted quantity until the proposal is chosen');
select results_eq($$select quantity, revision from public.takeoff_item_entries where item_id = pg_temp.f(302)$$,
  $$values (1::numeric, 1)$$, 'the entered quantity is untouched');
select is(pg_temp.state(300), 'measured', 'the lavabo is measured again');

create function pg_temp.peer_context(source_plan integer) returns jsonb language sql stable as $$
select private.takeoff_send_context(pg_temp.f(10),pg_temp.f(20),pg_temp.job(1,pg_temp.plan(source_plan)),null)
$$;
create temp table peer_before as select pg_temp.peer_context(1) as context;
-- A second member compares one admitted page to the existing two-page reading.
create temp table prior_stamp as select public.takeoff_rule_job_stamp(pg_temp.f(10), pg_temp.f(20),
  pg_temp.job(1,pg_temp.plan(0))) as value;
update public.tenant_memberships set role = 'admin' where tenant_id = pg_temp.f(10) and user_id = pg_temp.f(2);
create function pg_temp.detail_confirm(page_no integer) returns jsonb language sql stable as $$
  select jsonb_build_object('preview_digest', repeat('a',64), 'page', page_no, 'shown_sha256', repeat('c', 64),
    'setting', jsonb_build_object('model','autre-modele','reasoning_effort','high'))
$$;
create function pg_temp.api_host() returns text language sql immutable as $$ select 'urn:uuid:d5700000-0000-8000-8000-000000000199' $$;
create function pg_temp.api_selection() returns jsonb language sql immutable as $$
  select jsonb_build_object('source','personal_api_key','model','personal_api_key','reasoningEffort',null,
    'profileId',pg_temp.f(990),'authorizationId',pg_temp.f(990),'hostId',pg_temp.api_host())
$$;
create function pg_temp.detail_measure(page_no integer, round_no integer default 8, item_no integer default 300,
  plan_no integer default 0, revision_no integer default 310, extra jsonb default '{}', api boolean default false)
returns table (outcome text, request_id uuid, job_id uuid, stale uuid[])
language sql as $$
  select launched.* from (select case when page_no is null then '[2,7]'::jsonb else jsonb_build_array(page_no) end as pages) scope
  cross join lateral (select case when api then pg_temp.api_host() else pg_temp.host() end as host,
    case when api then pg_temp.api_selection() else
      pg_temp.selection() || '{"profileId":"autre-profil","authorizationId":"seconde-connexion"}' end as selection) payer
  cross join lateral public.launch_takeoff_item_remeasure(pg_temp.f(10), pg_temp.f(20), pg_temp.f(2), pg_temp.f(702 + round_no),
    pg_temp.job(1,pg_temp.plan(plan_no)), payer.host, payer.selection,
    jsonb_set(jsonb_set(pg_temp.manifest(pg_temp.list(revision_no,array[item_no]),array[pg_temp.plan(plan_no)]),
      '{plans,0,pages}', scope.pages), '{units,0,pages}', scope.pages),
    jsonb_set(jsonb_set(pg_temp.snapshot(array[pg_temp.plan(plan_no)],2), '{preparation,sources,0,pages}', scope.pages),
      '{execution_selection}', payer.selection),
    jsonb_set(pg_temp.jobs(round_no,array[pg_temp.plan(plan_no)]), '{0,execution_host_id}', to_jsonb(payer.host)), pg_temp.f(40),1,
    array[pg_temp.plan(plan_no)], pg_temp.targets(array[item_no],array[pg_temp.plan(plan_no)]), pg_temp.detail_confirm(page_no) || extra) as launched
$$;
select throws_ok($$select * from pg_temp.detail_measure(6)$$, '22023','TAKEOFF_LAUNCH_SEAL_INVALID','a page outside the preparation is refused');
select is((select outcome from pg_temp.detail_measure(2)), 'admitted','a member may confirm a single admitted page');
select is((select outcome from pg_temp.detail_measure(2)), 'replayed','a repeated confirmation returns the receipt');
select throws_ok($$select * from pg_temp.detail_measure(7)$$, '23505','TAKEOFF_LAUNCH_INTENT_CONFLICT','another page conflicts under the key');
select results_eq($$select created_by, preparation_snapshot #>> '{execution_selection,profileId}', preparation_snapshot #>> '{execution_selection,authorizationId}',
    preparation_snapshot -> 'remeasure_setting'
  from public.takeoff_jobs where id = pg_temp.job(8,pg_temp.plan(0))$$,
  $$values (pg_temp.f(2), 'autre-profil'::text, 'seconde-connexion'::text, '{"model":"autre-modele","reasoningEffort":"high"}'::jsonb)$$,
  'the job freezes the acting member, their connection and the distinct effective setting');
select is(pg_temp.claim(pg_temp.job(8,pg_temp.plan(0)), 910),1,'the page reading starts');
create function pg_temp.publish_one(round_no integer, item_no integer, plan_no integer, result_extra jsonb default '{}') returns integer language sql as $$
  select answer_count from public.publish_takeoff_item_answers(pg_temp.job(round_no,pg_temp.plan(plan_no)),pg_temp.f(902 + round_no),now(),
    'autre-modele','takeoff-c-postes-v1','{"schema_version":"v2","prompt_version":"takeoff-c-postes-v1"}',array[2],
    jsonb_build_array(jsonb_set(case when round_no = 8 then pg_temp.measured(item_no, 871, 5) else pg_temp.not_found(item_no) end,
      '{searched_pages}', '[2]')), '[]',
    '{"extracted_json":{},"warnings":[],"tables":[],"provider_meta":{},"token_count":10,"cost_cents":0,"duration_ms":5,"run_metrics":[]}'::jsonb || result_extra,
    case when round_no = 8 then jsonb_build_array(pg_temp.row_(871, 5, 'plan-a.pdf')) else '[]'::jsonb end)
$$;
select is(pg_temp.publish_one(8, 300, 0), 1,
  'the page reading and its positive observation are published');
select results_eq($$select comparison_only, replaces_answer_id, searched_pages, quantity from public.takeoff_item_answers
  where job_id=pg_temp.job(8,pg_temp.plan(0))$$,$$values (true,null::uuid,array[2],5::numeric)$$,'the comparison replaces nothing');
select is((select a.job_id from pg_temp.pairs() p join public.takeoff_item_answers a on a.id=p.answer
  where p.item=pg_temp.f(300) and p.plan=pg_temp.plan(0)),pg_temp.job(1,pg_temp.plan(0)),'the complete reading remains current');
select is(public.takeoff_rule_job_stamp(pg_temp.f(10), pg_temp.f(20), pg_temp.job(1,pg_temp.plan(0))),
  (select value from prior_stamp), 'a comparison leaves the earlier job’s dependency stamp intact');
-- An included plan entry makes the current answer sendable, independently of the answer’s decision.
insert into public.takeoff_item_entries (tenant_id, project_id, item_id, plan_logical_id, quantity, unit, category,
  included, revision, actor_id, entered_at, command_id)
select tenant_id, project_id, pg_temp.f(300), pg_temp.plan(0), 5, 'u', 'site_survey', true, 1, actor_id, now(), id
from public.takeoff_item_review_commands where intent_key = pg_temp.f(601);
select is((select quantity from private.takeoff_item_send_job_parts(pg_temp.f(10),pg_temp.f(20),
  pg_temp.job(1,pg_temp.plan(0)),array[2])),5::numeric,'the current reading can send the included entry');
select is((select count(*)::integer from private.takeoff_item_send_job_parts(pg_temp.f(10),pg_temp.f(20),
  pg_temp.job(8,pg_temp.plan(0)),array[2])),0,'the comparison supplies no sendable part');
select results_eq($$select p->>'kind',(p->>'quantity')::numeric from private.takeoff_item_send_resolved_parts(
  pg_temp.f(10),pg_temp.f(20),pg_temp.job(1,pg_temp.plan(0)),array[2]) p$$,$$values ('entered'::text,5::numeric)$$,
  'confirmation retains the original reading and its plan entry');
select is((select count(*) from private.takeoff_item_send_resolved_parts(pg_temp.f(10),pg_temp.f(20),
  pg_temp.job(8,pg_temp.plan(0)),array[2])),0::bigint,'confirmation enumerates no retained part for the comparison');

delete from public.takeoff_item_entries where item_id = pg_temp.f(300) and plan_logical_id = pg_temp.plan(0);

select is((select p.job from pg_temp.pairs() p where p.item = pg_temp.f(300) and p.plan = pg_temp.plan(0)),
  pg_temp.job(1,pg_temp.plan(0)), 'the table names the current analysis of A after the comparison');
select is(pg_temp.peer_context(1)->'peers', (select context->'peers' from peer_before),
  'comparison must preserve the current job used by the send of plan B');
select is(private.takeoff_send_context_stamps(pg_temp.peer_context(1)), (select private.takeoff_send_context_stamps(context) from peer_before),
  'confirmation of a send on B retains the context approved before the page comparison on A');
-- Recover the *same receipt* using the confirmation the member sent before editing their defaults.
create function pg_temp.recover_page(selection_delta jsonb, confirmation jsonb) returns uuid language sql as $$
  select request_id from public.replay_takeoff_item_remeasure(pg_temp.f(10), pg_temp.f(20), pg_temp.f(2), pg_temp.f(710),
    array[pg_temp.plan(0)], pg_temp.f(310), pg_temp.targets(array[300],array[pg_temp.plan(0)]),
    pg_temp.selection() || '{"profileId":"autre-profil","authorizationId":"seconde-connexion"}' || selection_delta, confirmation)
  where outcome = 'replayed'
$$;
select is(pg_temp.recover_page('{"model":"new-default","reasoningEffort":"low"}',pg_temp.detail_confirm(2)),
  (select launch_request_id from public.takeoff_jobs where id = pg_temp.job(8,pg_temp.plan(0))),
  'unchanged detail confirmation recovers its original receipt after a profile default edit');
select throws_ok($$select pg_temp.recover_page('{}',jsonb_set(pg_temp.detail_confirm(2),'{setting,model}','"another-model"'))$$,
  '23505','TAKEOFF_LAUNCH_INTENT_CONFLICT','another confirmed model conflicts under the original key');
select throws_ok($$select pg_temp.recover_page('{}',jsonb_set(pg_temp.detail_confirm(2),'{setting,reasoning_effort}','null'))$$,
  '23505','TAKEOFF_LAUNCH_INTENT_CONFLICT','another confirmed effort conflicts under the original key');
select throws_ok($$select pg_temp.recover_page('{"authorizationId":"another-connection"}',pg_temp.detail_confirm(2))$$,
  '23505','TAKEOFF_LAUNCH_INTENT_CONFLICT','a new account connection cannot recover the earlier receipt');

create temp table peer_before_b as select pg_temp.peer_context(0) as context;
select is((select outcome from pg_temp.detail_measure(2, 12, 300, 1)), 'admitted', 'a comparison of B is admitted');
select is(pg_temp.claim(pg_temp.job(12, pg_temp.plan(1)), 914), 1, 'the comparison of B starts');
select is(pg_temp.publish_one(12, 300, 1), 1, 'the comparison of B publishes');
select is((select comparison_only from public.takeoff_item_answers where job_id = pg_temp.job(12, pg_temp.plan(1))),
  true, 'the reverse case also publishes a comparison beside the current reading');
select is(pg_temp.peer_context(0)->'peers', (select context->'peers' from peer_before_b),
  'the send on A keeps its peer after a comparison on B');
select is(private.takeoff_send_context_stamps(pg_temp.peer_context(0)), (select private.takeoff_send_context_stamps(context) from peer_before_b),
  'the confirmation of the send on A keeps its approved stamps');

-- 5. A plan already sent is measured again: its new analysis is not sent, and nothing of the sent one changes.
set local session_replication_role = replica;
update public.takeoff_jobs set status = 'applied' where id = pg_temp.job(1, pg_temp.plan(1));
set local session_replication_role = origin;
create temp table sent_before as
  select j.id, j.status::text, j.updated_at from public.takeoff_jobs j where j.id = pg_temp.job(1, pg_temp.plan(1));
create temp table sent_rows_before as
  select i.id, i.quantity, i.is_verified, i.is_excluded from public.takeoff_items i where i.job_id = pg_temp.job(1, pg_temp.plan(1));
select results_eq($$select outcome from pg_temp.remeasure(702, array[301], array[pg_temp.plan(1)], 4)$$,
  $$values ('admitted'::text)$$, 'a new measure of the valve on plan B, already sent, is admitted');
select results_eq($$select j.id, j.status::text, j.updated_at from public.takeoff_jobs j where j.id = pg_temp.job(1, pg_temp.plan(1))$$,
  $$select * from sent_before$$, 'the sent analysis is unchanged');
select results_eq($$select i.id, i.quantity, i.is_verified, i.is_excluded from public.takeoff_items i
    where i.job_id = pg_temp.job(1, pg_temp.plan(1)) order by i.id$$, $$select * from sent_rows_before order by id$$,
  'and so are its rows');
select is((select status::text from public.takeoff_jobs where id = pg_temp.job(4, pg_temp.plan(1))), 'pending',
  'its new analysis is not sent');
-- It fails: the earlier reading stays the current one, with its decision; the pair says its new reading did not end.
select is(pg_temp.claim(pg_temp.job(4, pg_temp.plan(1)), 904), 1, 'the new measure of the valve is read');
select ok(public.record_local_takeoff_failure(pg_temp.job(4, pg_temp.plan(1)), pg_temp.f(10), pg_temp.f(904),
  jsonb_build_object('completed_at', clock_timestamp(), 'duration_ms', 5, 'error_code', 'AI_PROVIDER',
    'error_message', 'Échec fictif', 'analysis_outcome', 'failure', 'last_error_at', clock_timestamp(), 'next_retry_at', null),
  '{"extracted_json": {}, "warnings": [], "tables": [], "provider_meta": {"status": "failed"}, "token_count": 0, "cost_cents": 0,
    "duration_ms": 5}') is not null, 'and fails for good');
select results_eq($$select job, reading, unit_state, answer from pg_temp.pairs() where item = pg_temp.f(301) and plan = pg_temp.plan(1)$$,
  $$select pg_temp.job(4, pg_temp.plan(1)), 'answered'::text, 'failed'::text, b.id from before_remeasure b
    where b.item_id = pg_temp.f(301) and b.plan_logical_id = pg_temp.plan(1)$$,
  'the valve keeps its earlier answer on plan B; its new reading failed');
select is(pg_temp.state(301), 'not_found', 'its state is the earlier one');

-- 6. An item added to the list, measured on plan A only: it has no pair on plan B (not expected there).
set local session_replication_role = replica;
insert into public.takeoff_list_items (id, tenant_id, project_id, origin_kind, created_in_revision, created_by)
values (pg_temp.f(303), pg_temp.f(10), pg_temp.f(20), 'manual', 2, pg_temp.f(1));
insert into public.takeoff_list_revisions (id, tenant_id, project_id, revision, cause, sources, item_count, content_sha256,
  gesture_sha256, intent_key, created_by)
values (pg_temp.f(320), pg_temp.f(10), pg_temp.f(20), 2, 'item_added', '{}', 4, repeat('2', 64), repeat('b', 64), pg_temp.f(321),
  pg_temp.f(1));
insert into public.takeoff_list_revision_entries (revision_id, tenant_id, project_id, item_id, position, source_key, label,
  expected_unit, origin_kind, origin)
select pg_temp.f(320), e.tenant_id, e.project_id, e.item_id, e.position, e.source_key, e.label, e.expected_unit, e.origin_kind, e.origin
from public.takeoff_list_revision_entries e where e.revision_id = pg_temp.f(310)
union all
select pg_temp.f(320), pg_temp.f(10), pg_temp.f(20), pg_temp.f(303), 3, 'manual:poste-3', 'Évier (fictif)', 'u', 'manual',
  '{"kind":"manual"}';
set local session_replication_role = origin;
-- An old bookmarked client sends an ordinary complete plan command, with no custom choices.
select lives_ok($mixed$
do $case$
declare
  previous uuid;
  job uuid := pg_temp.job(9, pg_temp.plan(0));
  admitted text;
begin
  select answer into strict previous from pg_temp.pairs() where item=pg_temp.f(300) and plan=pg_temp.plan(0);
  insert into public.takeoff_item_entries
      (tenant_id,project_id,item_id,plan_logical_id,quantity,unit,category,included,revision,actor_id,entered_at,command_id)
    select tenant_id,project_id,pg_temp.f(300),pg_temp.plan(0),7,'u','site_survey',true,1,actor_id,now(),id
    from public.takeoff_item_review_commands where intent_key=pg_temp.f(601);
  execute pg_temp.manual_sql(9878,pg_temp.list(320)) into strict admitted;
  if admitted <> 'admitted' then raise exception 'legacy launch: %', admitted; end if;
  perform pg_temp.claim(job,9890);
  perform pg_temp.publish(job,9890,jsonb_build_array(pg_temp.measured(300,9891,9),pg_temp.not_found(301),
      pg_temp.not_found(302),pg_temp.measured(303,9892,7)),
    jsonb_build_array(pg_temp.row_(9891,9,'plan-a.pdf'),pg_temp.row_(9892,7,'plan-a.pdf')));
  if not exists (select from pg_temp.pairs() p join public.takeoff_item_answer_decisions d on d.answer_id=p.answer
      where p.item=pg_temp.f(300) and p.plan=pg_temp.plan(0) and p.answer=previous and d.kind='accepted') then
    raise exception 'the previously accepted answer is no longer current';
  end if;
  if not exists (select from public.takeoff_item_answers a where a.job_id=job and a.item_id=pg_temp.f(300)
      and a.comparison_only and a.quantity=9) then
    raise exception 'the new quantity of nine was not published as a proposal';
  end if;
  if not exists (select from public.takeoff_item_entries e where e.item_id=pg_temp.f(300) and e.plan_logical_id=pg_temp.plan(0)
      and e.quantity=7 and e.included) then
    raise exception 'the operator no longer retains seven units';
  end if;
  if not exists (select from private.takeoff_item_table_lines(pg_temp.f(10),pg_temp.f(20),pg_temp.plan(0)) l
      where l.item_id=pg_temp.f(303) and l.decision='pending' and l.state='measured') then
    raise exception 'the first measurement of the new item is missing from pending review';
  end if;
  raise exception using errcode='ZX003';
exception when sqlstate 'ZX003' then null;
end
$case$;
$mixed$, 'legacy plan reread keeps the acceptance and exposes the new measured item in the same plan table');
select results_eq($$select outcome, stale from pg_temp.remeasure(703, array[300], array[pg_temp.plan(0)], 5)$$,
  $$values ('stale'::text, array[pg_temp.f(300)])$$, 'a selection on a revision the list has left is stale');
select throws_ok($$select * from pg_temp.remeasure(703, array[303], array[pg_temp.plan(0)], 5)$$, '22023',
  'TAKEOFF_ITEM_REMEASURE_INVALID', 'and an item that revision never held is refused, its key left unused');
select results_eq($$select outcome from pg_temp.remeasure(704, array[303], array[pg_temp.plan(0)], 5, revision => 320)$$,
  $$values ('admitted'::text)$$, 'the sink is measured on plan A, on the list''s latest revision');
select is(pg_temp.claim(pg_temp.job(5, pg_temp.plan(0)), 905), 1, 'it is read');
select is((select answer_count from pg_temp.publish(pg_temp.job(5, pg_temp.plan(0)), 905, jsonb_build_array(pg_temp.not_found(303)),
    '[]'::jsonb)), 1, 'and found nowhere');
select is((select count(*)::integer from pg_temp.pairs() where item = pg_temp.f(303) and plan = pg_temp.plan(1)), 0,
  'it has no pair on plan B, which no request asked about it');
select results_eq($$select s.state, s.expected, s.answered from private.takeoff_item_reading_states(pg_temp.f(10), pg_temp.f(20), null) s
    where s.item_id = pg_temp.f(303)$$, $$values ('not_found'::text, 1, 1)$$,
  'in the affaire, its coverage is the plan asked: not found there, by the answer of plan A, never failed nor incomplete');
-- On the plan it was never asked about, it is not expected: the table of that plan's scope does not show it at all.
select is((select count(*)::integer from private.takeoff_item_table_lines(pg_temp.f(10), pg_temp.f(20), pg_temp.plan(1)) l
    where l.item_id = pg_temp.f(303)), 0, 'the table of plan B''s scope does not show it');
select results_eq($$select l.state, l.expected from private.takeoff_item_table_lines(pg_temp.f(10), pg_temp.f(20), pg_temp.plan(0)) l
    where l.item_id = pg_temp.f(303)$$, $$values ('not_found'::text, 1)$$, 'the table of plan A''s scope shows its answer there');
select results_eq($$select s.state, s.expected from private.takeoff_item_reading_states(pg_temp.f(10), pg_temp.f(20), pg_temp.plan(1)) s
    where s.item_id = pg_temp.f(303)$$, $$values ('to_measure'::text, 0)$$,
  'on plan B nothing is expected of it (no request asked it there): to measure, which that scope does not list');
select results_eq($$select pg_temp.state(i) from unnest(array[300, 301, 302]) i$$,
  $$values ('measured'::text), ('not_found'), ('not_found')$$, 'the other items keep their states on the latest revision');

-- The new item has no reading on B. Its first single-page answer can become current, and a further reading of the same scope becomes a proposal.
select is((select outcome from pg_temp.detail_measure(2, 9, 303, 1, 320)), 'admitted', 'the first page of a new item is admitted');
select is(pg_temp.claim(pg_temp.job(9, pg_temp.plan(1)), 911), 1, 'its first page starts');
select is(pg_temp.publish_one(9, 303, 1), 1, 'its first page publishes');
select results_eq($$select comparison_only, replaces_answer_id from public.takeoff_item_answers
  where job_id = pg_temp.job(9, pg_temp.plan(1))$$, $$values (false, null::uuid)$$, 'a first reading becomes current');
select is((select outcome from pg_temp.detail_measure(2, 10, 303, 1, 320)), 'admitted', 'the same page is admitted again');
select is(pg_temp.claim(pg_temp.job(10, pg_temp.plan(1)), 912), 1, 'the replacement starts');
select is(pg_temp.publish_one(10, 303, 1), 1, 'the same page publishes');
select results_eq($$select comparison_only, replaces_answer_id from public.takeoff_item_answers
  where job_id = pg_temp.job(10, pg_temp.plan(1))$$, $$values (true, null::uuid)$$, 'an exact page also preserves its predecessor');
select is((select outcome from pg_temp.detail_measure(2, 11, 303, 1, 320)), 'admitted', 'a further page is admitted');
select is(pg_temp.claim(pg_temp.job(11, pg_temp.plan(1)), 913), 1, 'it starts');
-- Simulate the committed edit while the worker is reading. Human edits increment this revision under the row lock.
insert into public.takeoff_count_answer_states (answer_id, tenant_id, project_id, revision, member_edited)
  select id, tenant_id, project_id, 1, true from public.takeoff_item_answers where job_id = pg_temp.job(9, pg_temp.plan(1))
  on conflict (answer_id) do update set revision = 1, member_edited = true;
select is(pg_temp.publish_one(11, 303, 1), 1, 'the changed predecessor still allows comparison');
select results_eq($$select comparison_only, replaces_answer_id from public.takeoff_item_answers
  where job_id = pg_temp.job(11, pg_temp.plan(1))$$, $$values (true, null::uuid)$$, 'a member edit protects the earlier answer');

-- The page widths are the visible, rotated widths at scale one, read from the confirmed PDF.
create function pg_temp.mark_option(widths numeric[], pages integer[], tile_calls integer) returns jsonb
language sql immutable as $$
  select jsonb_build_object('count_marks', jsonb_build_object('pages', (select jsonb_agg(
    jsonb_build_object('page', p, 'width_points', w) order by ord) from unnest(pages, widths) with ordinality s(p,w,ord)),
    'tile_calls', tile_calls, 'other_calls', 1.0, 'total_calls', tile_calls + 1))
$$;
select ok(private.takeoff_item_remeasure_confirmation_valid(pg_temp.detail_confirm(null) ||
  pg_temp.mark_option(array[700,701,700,701,700], array[1,2,3,4,5], 24)), '24 calls on mixed widths fit exactly');
select ok(not private.takeoff_item_remeasure_confirmation_valid(pg_temp.detail_confirm(null) ||
  pg_temp.mark_option(array[700,701,700,701,700],array[1,2,3,4,5],25)), 'a command of 25 localisation calls is refused');
select ok(not private.takeoff_item_remeasure_confirmation_valid(pg_temp.detail_confirm(null) ||
  pg_temp.mark_option(array[701,701,700,701,700], array[1,2,3,4,5], 26)), '26 calls need a smaller scope');
select ok(not private.takeoff_item_remeasure_confirmation_valid(pg_temp.detail_confirm(null) ||
  pg_temp.mark_option(array[701], array[2], 4)), 'a wide page cannot be confirmed at the small-page bound');
select ok(not private.takeoff_item_remeasure_confirmation_valid(pg_temp.detail_confirm(null) ||
  pg_temp.mark_option(array[700,700], array[2,2], 8)), 'a duplicate sheet is refused');
select ok(not private.takeoff_item_remeasure_confirmation_valid(pg_temp.confirmation('a') ||
  pg_temp.mark_option(array[700], array[2], 4)), 'only the plan detail may request tile reading');
select throws_ok($$select * from pg_temp.detail_measure(2,14,303,1,320,pg_temp.mark_option(array[700],array[7],4))$$,
  '22023','TAKEOFF_MARKS_SCOPE_INVALID','the schedule must cover precisely the admitted page');
select throws_ok($$select * from pg_temp.detail_measure(2,14,303,1,320,pg_temp.mark_option(array[700],array[2],4))$$,
  '22023','TAKEOFF_MARKS_GEOMETRY_UNKNOWN','an ordinary first request gets a precise refusal until its geometry is recorded');
insert into public.takeoff_count_pages(tenant_id,project_id,plan_logical_id,plan_file_id,plan_content_sha256,page,
  geometry_version,view_box,rotation,user_unit,width,height)
values(pg_temp.f(10),pg_temp.f(20),pg_temp.plan(1),pg_temp.plan(1),pg_temp.digest(pg_temp.plan(1)),2,1,array[0,0,700,500],0,1,700,500);
insert into public.takeoff_count_pages(tenant_id,project_id,plan_logical_id,plan_file_id,plan_content_sha256,page,
  geometry_version,view_box,rotation,user_unit,width,height)
values(pg_temp.f(10),pg_temp.f(20),pg_temp.plan(1),pg_temp.plan(1),pg_temp.digest(pg_temp.plan(1)),7,1,array[0,0,701,500],0,1,701,500);
select throws_ok($$select private.takeoff_count_mark_schedule(pg_temp.f(10),pg_temp.f(20),m #> '{plans,0}',m #> '{units,0}')
  from pg_temp.manifest(pg_temp.list(320,array[303]),array[pg_temp.plan(1)]) m$$,
  '22023','TAKEOFF_MARKS_GEOMETRY_UNKNOWN','a marks editing frame alone never attests the original bytes');
create function pg_temp.attest_frame(p integer,w integer,h integer) returns void language sql as $$
  select public.attest_takeoff_count_mark_pages(pg_temp.f(10),pg_temp.f(20),pg_temp.plan(1),pg_temp.plan(1),
    pg_temp.digest(pg_temp.plan(1)),jsonb_build_array(jsonb_build_object('page',p,'geometry',jsonb_build_object(
      'version',1,'view_box',jsonb_build_array(0,0,w,h),'width',w,'height',h,'rotation',0,'user_unit',1))))
$$;
select ok(not has_function_privilege('authenticated','public.attest_takeoff_count_mark_pages(uuid,uuid,uuid,uuid,text,jsonb)','execute')
  and has_function_privilege('service_role','public.attest_takeoff_count_mark_pages(uuid,uuid,uuid,uuid,text,jsonb)','execute'),
  'only the service may attest a frame from the sealed PDF');
select throws_ok($$select pg_temp.attest_frame(2,701,500)$$,'22023','TAKEOFF_MARKS_PAGE_GEOMETRY_CONFLICT',
  'the original width disagrees with the existing marks frame before admission');
select throws_ok($$select pg_temp.attest_frame(2,700,501)$$,'22023','TAKEOFF_MARKS_PAGE_GEOMETRY_CONFLICT',
  'the original height disagrees with the existing marks frame before admission');
select pg_temp.attest_frame(2,700,500),pg_temp.attest_frame(7,701,500);
select results_eq($$
  select private.takeoff_count_mark_schedule(pg_temp.f(10),pg_temp.f(20),manifest #> '{plans,0}',unit)
  from (select pg_temp.manifest(pg_temp.list(320,array[303]),array[pg_temp.plan(1)]) as manifest) m
  cross join (values ('{"vector_pages":0}'::jsonb),('{"vector_pages":2,"paid_vector_groups":true}'::jsonb)) shape(unit)
  order by (unit->>'vector_pages')::integer$$,
  $$values ('{"pages":[{"page":2,"width_points":700},{"page":7,"width_points":701}],"tile_calls":10,"other_calls":1,"total_calls":11}'::jsonb),
    ('{"pages":[{"page":2,"width_points":700},{"page":7,"width_points":701}],"tile_calls":10,"other_calls":41,"total_calls":51}'::jsonb)$$,
  'recorded widths and admitted work determine the schedule on either side of 700');
select is((select outcome from pg_temp.detail_measure(2,14,303,1,320,pg_temp.mark_option(array[700],array[2],4))),
  'admitted','the explicit tile option is admitted');
select is((select to_jsonb(c) -> 'count_mark_schedule' from private.takeoff_launch_commands c
  where c.job_id=pg_temp.job(14,pg_temp.plan(1))),pg_temp.mark_option(array[700],array[2],4) -> 'count_marks',
  'the admission receipt seals consent independently of the job projection');
select is((select to_jsonb(c) ->> 'count_mark_schedule' from private.takeoff_launch_commands c
  where c.job_id=pg_temp.job(1,pg_temp.plan(0))),null::text,'the ordinary whole-list receipt has no consent to localisation');
select is((select preparation_snapshot -> 'remeasure_count_marks' from public.takeoff_jobs where id = pg_temp.job(14,pg_temp.plan(1))),
  pg_temp.mark_option(array[700],array[2],4) -> 'count_marks','the worker receives the exact bound');
select is((select outcome from pg_temp.detail_measure(2,14,303,1,320,pg_temp.mark_option(array[700],array[2],4))),
  'replayed','the same tile confirmation returns the same receipt');
select throws_ok($$select * from pg_temp.detail_measure(2,14,303,1,320)$$,'23505','TAKEOFF_LAUNCH_INTENT_CONFLICT',
  'disabling the option changes the intent');
select throws_ok($$select * from pg_temp.detail_measure(2,14,303,1,320,pg_temp.mark_option(array[701],array[2],6))$$,
  '23505','TAKEOFF_LAUNCH_INTENT_CONFLICT','a different bound changes the intent');
select is(pg_temp.claim(pg_temp.job(14,pg_temp.plan(1)),916),1,'the opted-in reading starts');
create function pg_temp.reserve_mark_call(call_key text, branch text default 'count_tile') returns text language sql as $$
  select coalesce(reason,outcome) from public.reserve_takeoff_launch_call(pg_temp.job(14,pg_temp.plan(1)),pg_temp.f(916),
    call_key,branch,30000)
$$;
select is(pg_temp.reserve_mark_call('tile:7:1'),'TILE_OUTSIDE_SCOPE','a tile of another page cannot spend');
select is(pg_temp.reserve_mark_call('tile:2:5'),'TILE_OUTSIDE_SCOPE','a fifth tile on a narrow page cannot spend');
select is(pg_temp.reserve_mark_call('tile:2:1'),'reserved','the first tile is reserved');
select is(pg_temp.reserve_mark_call('tile:2:2'),'TILE_IN_FLIGHT','another tile cannot start concurrently');
select is(pg_temp.reserve_mark_call('tile:2:1'),'TILE_ALREADY_ATTEMPTED','an outstanding tile cannot be sent twice');
select remaining_tokens from public.record_takeoff_launch_usage(pg_temp.job(14,pg_temp.plan(1)),pg_temp.f(916),'tile:2:1',100,0) \gset
select is(pg_temp.reserve_mark_call('tile:2:1'),'TILE_ALREADY_ATTEMPTED','a settled tile cannot be retried');
select is(pg_temp.reserve_mark_call('groups:1','vector_group'),'BUDGET_EXHAUSTED','the sealed unit runs no paid vector groups');
select is(pg_temp.reserve_mark_call('call:1','pdf'),'reserved','the first ordinary reservation accepts an integral JSON number with a decimal point');
select is(private.takeoff_count_mark_attempt_refusal((pg_temp.request_of(pg_temp.job(14,pg_temp.plan(1)))).id,'call:1'),
  'CALL_ALREADY_ATTEMPTED','a pending ordinary reservation has no further permission to send');
select is(pg_temp.reserve_mark_call('call:2','vector_group'),'BUDGET_EXHAUSTED','one page and no paid groups admits one ordinary read');
select is(pg_temp.reserve_mark_call('call:3','pdf'),'BUDGET_EXHAUSTED','a third ordinary read exceeds the confirmed total');
select remaining_tokens from public.record_takeoff_launch_usage(pg_temp.job(14,pg_temp.plan(1)),pg_temp.f(916),'call:1',100,0) \gset
select is(pg_temp.reserve_mark_call('tile:2:2'),'reserved','a later tile starts after settlement');
select public.record_takeoff_launch_call_unknown(pg_temp.job(14,pg_temp.plan(1)),pg_temp.f(916),'tile:2:2') as frozen \gset
select is(pg_temp.reserve_mark_call('tile:2:3'),'USAGE_UNKNOWN','an unknown result freezes the next tile');
select throws_ok($$select pg_temp.publish_one(14,303,1)$$,'22023','TAKEOFF_MARKS_COVERAGE_INVALID',
  'the job cannot finish with its requested readers silently omitted');
select results_eq($$select private.takeoff_count_mark_tile_status(state, reading)
  from (values ('observed','read'),('observed','truncated'),('observed','failed'),('unknown','read'),
    ('reserved','read'),(null,'read')) v(state,reading)$$,
  $$values ('read'::text),('truncated'),('failed'),('unknown'),('unknown'),('not_read')$$,
  'terminal coverage is derived from observed, undecided or absent attempts');
create function pg_temp.machine_result() returns jsonb language sql immutable as $$
  select jsonb_build_object('provider_meta', '{"count_marks":[{"page":2,"vector_state":"no_layer",
    "tiles":["read","unknown","not_read","not_read"],"limited":false}]}'::jsonb,
    'count_mark_generation', jsonb_build_object('pages', '[{"page":2,"geometry":{"version":1,"view_box":[0,0,700,500],
    "width":700,"height":500,"user_unit":1,"rotation":0}}]'::jsonb, 'marks', jsonb_build_array(jsonb_build_object(
    'page',2,'x',0.5,'y',0.25,'proposals', jsonb_build_array(jsonb_build_object('item_id',pg_temp.f(303),
    'state','proposed','method','tile','method_version','1','source_key','tile-1:1','source_ref','tile:1'))))))
$$;
-- A real member corrects the current answer between admission and terminal publication.
select id as current_answer from public.takeoff_item_answers where job_id=pg_temp.job(9,pg_temp.plan(1)) \gset
select pg_temp.sign_in(1);
set local role authenticated;
select is(public.edit_takeoff_count_marks(pg_temp.f(10),pg_temp.f(20),pg_temp.f(950),
  jsonb_build_object(:'current_answer',1),jsonb_build_array(jsonb_build_object('op','add',
  'key',pg_temp.f(951),'answer_id',:'current_answer','page',2,'x',0.1,'y',0.2,
  'geometry',pg_temp.machine_result() #> '{count_mark_generation,pages,0,geometry}'))) ->> 'replayed',
  'false','a member adds their own mark while the worker reads');
reset role;
select throws_ok($$select pg_temp.publish_one(14,303,1,jsonb_set(pg_temp.machine_result(),
  '{count_mark_generation,marks,0,proposals,0,item_id}', to_jsonb(pg_temp.f(301))))$$,
  '22023','TAKEOFF_MARKS_ITEM_FOREIGN','a foreign item rolls back the terminal answer');
select is((select count(*) from public.takeoff_item_answers where job_id=pg_temp.job(14,pg_temp.plan(1))),0::bigint,
  'the failed generation committed neither result nor answer');
select throws_ok($$select pg_temp.publish_one(14,303,1,jsonb_set(pg_temp.machine_result(),'{count_mark_generation,marks}',
  (select jsonb_agg(pg_temp.machine_result() #> '{count_mark_generation,marks,0}') from generate_series(1,5001))))$$,
  '22023','TAKEOFF_MARKS_COVERAGE_INVALID','a page of 5,001 proposed objects exceeds the publication ceiling');
select is(pg_temp.publish_one(14,303,1,pg_temp.machine_result()),1,'the answer and proposal commit together');
select is(pg_temp.publish_one(14,303,1,pg_temp.machine_result()),1,'a lost response replays the entire generation');
select is((select count(*) from public.takeoff_count_mark_proposals where job_id=pg_temp.job(14,pg_temp.plan(1))),1::bigint,
  'one source remains after replay');
select is((select quantity from public.takeoff_item_answers where job_id=pg_temp.job(14,pg_temp.plan(1))),null::numeric,
  'a proposed pin supplies no measured quantity');
select is((select private.takeoff_count_mark_summary(id)->'quantity' from public.takeoff_item_answers
  where job_id=pg_temp.job(14,pg_temp.plan(1))), 'null'::jsonb,'a proposal supplies no verified quantity');
select is((select comparison_only from public.takeoff_item_answers where job_id=pg_temp.job(14,pg_temp.plan(1))),true,
  'the proposal belongs to the comparison after a member edit');
select results_eq($$select a.job_id,t.state,m.x,m.y from public.takeoff_count_mark_attributions t
  join public.takeoff_item_answers a on a.id=t.answer_id join public.takeoff_count_marks m on m.id=t.mark_id
  where a.item_id=pg_temp.f(303) order by a.reading_revision$$,
  $$values (pg_temp.job(9,pg_temp.plan(1)),'retained'::text,0.1,0.2),
    (pg_temp.job(14,pg_temp.plan(1)),'proposed'::text,0.5,0.25)$$,
  'the current answer keeps the member’s coordinates and only the comparison carries the proposed pin');
-- The verified-count choice and send consume the member's decision on the current answer.
-- Read their actual inputs again after replaying the identical terminal publication.
create function pg_temp.count_choice(round_no integer) returns jsonb language sql stable as $$
  select jsonb_build_object('comparison',a.comparison_only,'measured',a.quantity,
    'count',private.takeoff_verified_count(a.id) -> 'quantity',
    'choice',private.takeoff_item_quantity_options(a.id) #> '{verified,quantity}',
    'send_parts',(select count(*) from private.takeoff_item_send_resolved_parts(a.tenant_id,a.project_id,a.job_id,array[2])))
  from public.takeoff_item_answers a where a.job_id=pg_temp.job(round_no,pg_temp.plan(1))
$$;
select is(pg_temp.count_choice(14),'{"comparison":true,"measured":null,"count":null,"choice":null,"send_parts":0}'::jsonb,
  'a comparison with a proposed mark contributes neither a count, an acceptance choice nor a sendable part');

-- Start independent first-reading fixtures for the mark editor and the location commands below.
-- Keep earlier observations and decisions for their own assertions, but give each new case no authoritative predecessor.
create function pg_temp.unread_fixture(item_no integer) returns void language plpgsql as $$
begin
  set local session_replication_role = replica;
  update public.takeoff_item_answers set comparison_only=true, replaces_answer_id=null
    where tenant_id=pg_temp.f(10) and project_id=pg_temp.f(20) and item_id=pg_temp.f(item_no)
      and plan_logical_id=pg_temp.plan(1) and not comparison_only;
  set local session_replication_role = origin;
end;
$$;
select pg_temp.unread_fixture(303);
select is((select outcome from pg_temp.detail_measure(2,15,303,1,320,pg_temp.mark_option(array[700],array[2],4))),
  'admitted','the next single-page reading sees the member’s current revision');
select is(pg_temp.claim(pg_temp.job(15,pg_temp.plan(1)),917),1,'the new reading starts');
select is((select outcome from public.reserve_takeoff_launch_call(pg_temp.job(15,pg_temp.plan(1)),pg_temp.f(917),
  'tile:2:1','count_tile',30000)),'reserved','its first tile may be read');
select remaining_tokens from public.record_takeoff_launch_usage(pg_temp.job(15,pg_temp.plan(1)),pg_temp.f(917),'tile:2:1',100,0) \gset
create function pg_temp.current_generation() returns jsonb language sql immutable as $$
  select jsonb_set(pg_temp.machine_result(),'{provider_meta,count_marks,0,tiles,1}','"not_read"')
$$;
select is(pg_temp.publish_one(15,303,1,pg_temp.current_generation()),1,'one proposed object is published on the current answer');
select is(pg_temp.count_choice(15),'{"comparison":false,"measured":null,"count":null,"choice":null,"send_parts":0}'::jsonb,
  'the proposed-only current page has no count, no acceptance choice and nothing to send');
select a.id as verified_answer,t.mark_id as adopted_mark from public.takeoff_item_answers a
  join public.takeoff_count_mark_attributions t on t.answer_id=a.id where a.job_id=pg_temp.job(15,pg_temp.plan(1)) \gset
select pg_temp.sign_in(1);
set local role authenticated;
select is(public.edit_takeoff_count_marks(pg_temp.f(10),pg_temp.f(20),pg_temp.f(952),
  jsonb_build_object(:'verified_answer',1),jsonb_build_array(
    jsonb_build_object('op','retain','answer_id',:'verified_answer','mark_id',:'adopted_mark'),
    jsonb_build_object('op','verify','answer_id',:'verified_answer','pages',jsonb_build_array(2)))) ->> 'replayed',
  'false','the member adopts the one proposal and verifies its page');
reset role;
select is(pg_temp.count_choice(15),'{"comparison":false,"measured":null,"count":1,"choice":1,"send_parts":0}'::jsonb,
  'one adopted and verified object offers exactly one unit, with nothing sent before explicit acceptance');
select is(pg_temp.publish_one(15,303,1,pg_temp.current_generation()),1,'a repeated terminal result replays after verification');
select is(pg_temp.count_choice(15),'{"comparison":false,"measured":null,"count":1,"choice":1,"send_parts":0}'::jsonb,
  'replaying the generation preserves the verified count and its single available unit');
select is((select count(*) from public.takeoff_count_mark_proposals where job_id=pg_temp.job(15,pg_temp.plan(1))),
  1::bigint,'replaying the generation preserves its single source');
select results_eq($$select private.takeoff_fragment_setting(v,1,15) from (values
  ('1e0'),(' +2.9e0 '),('.9e1'),('0x10'),('0o10'),('0b10'),('1e999'),('0xg'),('-2'),('')) f(v)$$,
  $$select unnest(array[1,2,9,16,8,2,15,15,15,15]::double precision[])$$,
  'fragment settings use the application’s finite integer values and fallbacks');
-- On this tenant two pages form two separate PDF fragments. The agreement can spell two as 2.0.
insert into public.feature_flags(tenant_id,flag_key,enabled,value) values
  (pg_temp.f(10),'TAKEOFF_C_CHUNK_THRESHOLD_PAGES',true,'1e0'),
  (pg_temp.f(10),'TAKEOFF_C_CHUNK_SIZE_PAGES',true,'1e0'),
  (pg_temp.f(10),'TAKEOFF_C_CHUNK_OVERLAP_PAGES',true,'0')
on conflict (tenant_id,flag_key) do update set enabled=excluded.enabled,value=excluded.value;
select is((select private.takeoff_count_mark_schedule(pg_temp.f(10),pg_temp.f(20),m #> '{plans,0}',m #> '{units,0}') -> 'other_calls'
  from pg_temp.manifest(pg_temp.list(320,array[303]),array[pg_temp.plan(1)]) m),'2'::jsonb,
  'the released application and SQL plan two one-page fragments for an exponent-form setting');
select is((select outcome from pg_temp.detail_measure(null,16,303,1,320,
  '{"count_marks":{"pages":[{"page":2,"width_points":700},{"page":7,"width_points":701}],
    "tile_calls":10,"other_calls":2.0,"total_calls":12}}')),'admitted','two real PDF fragments admit other_calls spelled 2.0');
select is((select count_mark_schedule ->> 'other_calls' from private.takeoff_launch_commands
  where job_id=pg_temp.job(16,pg_temp.plan(1))),'2','the admission receipt stores its SQL-derived integer');
update public.feature_flags set value='15' where tenant_id=pg_temp.f(10) and flag_key='TAKEOFF_C_CHUNK_THRESHOLD_PAGES';
select is((select preparation_snapshot -> 'remeasure_count_mark_execution' from public.takeoff_jobs where id=pg_temp.job(16,pg_temp.plan(1))),
  '{"chunking":{"thresholdPages":1,"chunkSizePages":1,"overlapPages":0,"maxPdfPages":200},"pdf_calls":2,"classifier_calls":0}'::jsonb,
  'the worker receives both paid lane ceilings and the fragment layout agreed before the flag changed');
select is(pg_temp.claim(pg_temp.job(16,pg_temp.plan(1)),918),1,'the whole-plan reading is claimed');
select is((select outcome from public.reserve_takeoff_launch_call(pg_temp.job(16,pg_temp.plan(1)),pg_temp.f(918),
  'call:1','pdf',30000)),'reserved','the first ordinary call of the two-fragment reading is granted');
select remaining_tokens from public.record_takeoff_launch_usage(pg_temp.job(16,pg_temp.plan(1)),pg_temp.f(918),'call:1',100,0) \gset

update public.takeoff_jobs set status = 'failed', analysis_outcome = 'failure', completed_at = clock_timestamp(),
  error_code = 'AI_PROVIDER', processing_lease_token = null, processing_lease_expires_at = null
where id = pg_temp.job(16,pg_temp.plan(1));
select public.seal_takeoff_api_mandate(pg_temp.f(990),pg_temp.f(10),pg_temp.f(20),pg_temp.f(2),
  jsonb_build_object('connectionId',pg_temp.f(991),'connectionVersion',1,'hostId',pg_temp.api_host(),
    'model','gpt-6.1-terra','reasoningEffort','high','maxTokens',400000,'maxNanoUsd',25000000000::bigint));
select is((select outcome from pg_temp.detail_measure(2,17,303,1,320,pg_temp.mark_option(array[700],array[2],4),true)),
  'admitted','the detail command admits the opted-in reading with the acting member’s API mandate');
create function pg_temp.claim_api_tile_job(token integer, observed text) returns bigint language sql as $$
  select count(*) from public.claim_explicit_takeoff_payment_job(pg_temp.job(17,pg_temp.plan(1)),pg_temp.f(10),pg_temp.api_host(),
    clock_timestamp(),pg_temp.f(token),clock_timestamp() + interval '30 minutes','gpt-6.1-terra','fixture',observed,0)
$$;
create function pg_temp.reserve_api_tile(token integer, tile text) returns uuid language sql as $$
  select call_id from public.reserve_takeoff_api_call(pg_temp.job(17,pg_temp.plan(1)),pg_temp.f(10),pg_temp.f(20),
    pg_temp.f(2),pg_temp.f(token),false,'count_tile',10000000,1000,false,tile)
$$;
select is(pg_temp.claim_api_tile_job(929,'pending'),1::bigint,'the first API attempt has its lease');
select ok(pg_temp.reserve_api_tile(929,'tile:2:2') is not null,'a tile was reserved before the first attempt stopped');
update public.takeoff_jobs set processing_lease_expires_at = clock_timestamp() - interval '1 second'
where id = pg_temp.job(17,pg_temp.plan(1));
select public.recover_takeoff_payment_jobs(clock_timestamp(), pg_temp.api_host());
select is(pg_temp.claim_api_tile_job(919,'failed'),1::bigint,'the publishing attempt uses a new lease');
select is(public.settle_takeoff_api_call(pg_temp.reserve_api_tile(919,'tile:2:1'),pg_temp.job(17,pg_temp.plan(1)),
  pg_temp.f(10),pg_temp.f(20),pg_temp.f(2),pg_temp.f(919),5000000,500),true,'the new tile settles in the API ledger');
select throws_ok($$select pg_temp.publish_one(17,303,1,jsonb_set(pg_temp.machine_result(),
  '{provider_meta,count_marks,0,tiles,2}','"read"'))$$,'22023','TAKEOFF_MARKS_COVERAGE_INVALID',
  'an API-funded publication cannot claim a tile that was never reserved');
select is(pg_temp.publish_one(17,303,1,pg_temp.machine_result()),1,
  'the settled API tile publishes with its proposal and the prior tile is recorded as unknown');
select is((select count(*) from public.takeoff_count_mark_proposals where job_id = pg_temp.job(17,pg_temp.plan(1))),1::bigint,
  'the API-funded proposal persists on the published answer');
-- 7. Where a counted reading found what it counted (20261208172136_takeoff_count_mark_label_positions.sql): free label
--    proposals linked to their observation publish without a confirmed schedule, nothing else does; they never give a
--    quantity nor refuse the answers; an answer read before is located once, by an operator, as a later generation.
create function pg_temp.label_mark(x numeric, source_key text, ordinal integer, item_no integer, method text, state text)
returns jsonb language sql immutable as $$
  select jsonb_build_object('page', 2, 'x', x, 'y', 0.3, 'box', jsonb_build_array(x - 0.01, 0.29, x + 0.01, 0.31),
    'proposals', jsonb_build_array(jsonb_build_object('item_id', pg_temp.f(item_no), 'state', state, 'method', method,
      'method_version', '1', 'source_key', source_key, 'observation_ordinal', ordinal, 'raw_frame', 'visible_page_points',
      'raw_centre', jsonb_build_array(x * 700, 150), 'source_ref', 'texte:WC', 'confidence', 0.9)))
$$;
create function pg_temp.labels(width numeric default 700, method text default 'label_text', state text default 'proposed',
  ordinal integer default 1, item_no integer default 302) returns jsonb language sql immutable as $$
  select jsonb_build_object('pages', jsonb_build_array(jsonb_build_object('page', 2, 'geometry', jsonb_build_object('version', 1,
      'view_box', jsonb_build_array(0, 0, width, 500), 'width', width, 'height', 500, 'user_unit', 1, 'rotation', 0))),
    'marks', jsonb_build_array(pg_temp.label_mark(0.2, 'label:2:o1:1', ordinal, item_no, method, state),
      pg_temp.label_mark(0.6, 'label:2:o1:2', ordinal, item_no, method, state)))
$$;
-- A whole-plan reading of the bath on plan B (pages 2 and 7, as its earlier reading: each new one is current), measured 4 by
-- its one observation of page 2, counted (symbol_count), with the generation given.
create function pg_temp.publish_labels(round_no integer, generation jsonb, extra jsonb default '{}') returns integer
language sql as $$
  select answer_count from public.publish_takeoff_item_answers(pg_temp.job(round_no,pg_temp.plan(1)),pg_temp.f(902 + round_no),now(),
    'autre-modele','takeoff-c-postes-v1','{"schema_version":"v2","prompt_version":"takeoff-c-postes-v1"}',array[2,7],
    jsonb_build_array(pg_temp.measured(302, 880 + round_no, 4)), '[]',
    '{"extracted_json":{},"warnings":[],"tables":[],"provider_meta":{},"token_count":10,"cost_cents":0,"duration_ms":5,"run_metrics":[]}'::jsonb
      || case when generation is null then '{}'::jsonb else jsonb_build_object('count_mark_generation', generation) end || extra,
    jsonb_build_array(pg_temp.row_(880 + round_no, 4, 'plan-b.pdf')))
$$;
create function pg_temp.label_answer(round_no integer) returns uuid language sql stable as $$
  select id from public.takeoff_item_answers where job_id = pg_temp.job(round_no, pg_temp.plan(1))
$$;
-- The member's daily allowance of readings is not what this section checks: their earlier admissions are a day old.
update public.takeoff_job_admissions set admitted_at = admitted_at - interval '25 hours' where created_by = pg_temp.f(2);
select pg_temp.unread_fixture(302);
select is((select outcome from pg_temp.detail_measure(null, 18, 302, 1, 320)), 'admitted', 'a reading without the tile option is admitted');
select is(pg_temp.claim(pg_temp.job(18, pg_temp.plan(1)), 920), 1, 'it starts');
select is(private.takeoff_confirmed_count_mark_schedule(j), null::jsonb, 'no member confirmed any paid localisation for it')
from public.takeoff_jobs j where j.id = pg_temp.job(18, pg_temp.plan(1));
select throws_ok($$select pg_temp.publish_labels(18, pg_temp.labels(method => 'vector'))$$, '22023', 'TAKEOFF_MARKS_NOT_REQUESTED',
  'a vector or tile proposal still needs the confirmed schedule');
select throws_ok($$select pg_temp.publish_labels(18, pg_temp.labels(state => 'to_attribute'))$$, '22023', 'TAKEOFF_MARKS_NOT_REQUESTED',
  'a free label is only ever proposed');
select throws_ok($$select pg_temp.publish_labels(18, pg_temp.labels() #- '{marks,0,proposals,0,observation_ordinal}')$$, '22023',
  'TAKEOFF_MARKS_NOT_REQUESTED', 'a free label names the observation it locates');
select throws_ok($$select pg_temp.publish_labels(18, jsonb_set(pg_temp.labels(), '{marks,1}',
    pg_temp.label_mark(0.6, 'tile-1:1', 1, 302, 'tile', 'proposed')))$$, '22023', 'TAKEOFF_MARKS_NOT_REQUESTED',
  'a paid proposal mixed into free labels still needs the schedule');
select throws_ok($$select pg_temp.publish_labels(18, pg_temp.labels(), '{"provider_meta":{"count_marks":[]}}')$$, '22023',
  'TAKEOFF_MARKS_NOT_REQUESTED', 'free labels report no paid coverage');
select is((select count(*) from public.takeoff_item_answers where job_id = pg_temp.job(18, pg_temp.plan(1))), 0::bigint,
  'each refusal published nothing');
select is(pg_temp.publish_labels(18, pg_temp.labels()), 1, 'the answer publishes with its free label proposals');
select results_eq($$select q.method, q.proposed_state, o.ordinal, o.page, q.observation_id is not null
    from public.takeoff_count_mark_proposals q join public.takeoff_item_answer_observations o on o.id = q.observation_id
    where q.answer_id = pg_temp.label_answer(18) order by q.source_key$$,
  $$values ('label_text'::text, 'proposed'::text, 1, 2, true), ('label_text', 'proposed', 1, 2, true)$$,
  'each proposal is linked to the observation it locates, on its page');
select results_eq($$select t.state, count(*) from public.takeoff_count_mark_attributions t
    where t.answer_id = pg_temp.label_answer(18) group by t.state$$, $$values ('proposed'::text, 2::bigint)$$,
  'the untouched answer takes both occurrences as proposed marks');
select is((select count(*) from public.takeoff_count_pages where plan_logical_id = pg_temp.plan(1) and page = 2), 1::bigint,
  'the page already recorded keeps its one frame');
select results_eq($$select a.quantity, s ->> 'quantity', (s ->> 'proposed')::integer, s ->> 'state'
    from public.takeoff_item_answers a cross join lateral private.takeoff_count_mark_summary(a.id) s
    where a.id = pg_temp.label_answer(18)$$, $$values (4::numeric, null::text, 2, 'to_check'::text)$$,
  'the proposals change neither the reading''s quantity nor give a counted one');
select is(pg_temp.publish_labels(18, pg_temp.labels()), 1, 'a lost response replays the publication');
select is((select count(*) from public.takeoff_count_mark_proposals where answer_id = pg_temp.label_answer(18)), 2::bigint,
  'the replay writes no second proposal');

select pg_temp.unread_fixture(302);
select is((select outcome from pg_temp.detail_measure(null, 19, 302, 1, 320)), 'admitted', 'the poste is measured again');
select is(pg_temp.claim(pg_temp.job(19, pg_temp.plan(1)), 921), 1, 'that reading starts');
select is(pg_temp.publish_labels(19, pg_temp.labels(width => 900)), 1,
  'a frame that is not the recorded page''s never refuses the paid answers');
select is((select count(*) from public.takeoff_count_mark_proposals where answer_id = pg_temp.label_answer(19)), 0::bigint,
  'and its labels are left out');
select is((select quantity from public.takeoff_item_answers where id = pg_temp.label_answer(19)), 4::numeric,
  'the answer is the reading''s');
create function pg_temp.labels_left_out(round_no integer) returns boolean language sql stable as $$
  select exists (select 1 from public.takeoff_results r cross join lateral jsonb_array_elements(r.warnings) w(value)
    where r.job_id = pg_temp.job(round_no, pg_temp.plan(1)) and w.value ->> 'code' = 'POSTE_REPERES_LIBELLES_ECARTES')
$$;
select ok(pg_temp.labels_left_out(19), 'the result says the labels were left out');
select ok(not pg_temp.labels_left_out(18), 'and says nothing when they were published');

-- An answer read without them: located once, by an operator of the affaire, never by another member or in another affaire.
select is(has_function_privilege('authenticated', 'public.locate_takeoff_answer_count_marks(uuid, uuid, uuid, uuid, jsonb, jsonb)',
  'EXECUTE'), false, 'a member''s session cannot write label proposals itself');
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
values (pg_temp.f(5), 'item-remeasure-5@example.test', '{}'::jsonb, now());
update public.tenant_memberships set is_default = false where user_id = pg_temp.f(5);
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at)
values (pg_temp.f(10), pg_temp.f(5), 'engineer', true, '2020-01-01');
create function pg_temp.locate(actor integer, generation jsonb default pg_temp.labels(), answer uuid default null,
  project integer default 20) returns jsonb language sql as $$
  select public.locate_takeoff_answer_count_marks(pg_temp.f(10), pg_temp.f(project), pg_temp.f(actor),
    coalesce(answer, pg_temp.label_answer(19)), generation -> 'pages', generation -> 'marks')
$$;
select throws_ok($$select pg_temp.locate(5)$$, '42501', 'TAKEOFF_MARKS_FORBIDDEN', 'an engineer who does not own the affaire may not');
select throws_ok($$select pg_temp.locate(1, project => 21)$$, '42501', 'TAKEOFF_MARKS_FORBIDDEN', 'nor anyone in another affaire');
select throws_ok($$select pg_temp.locate(1, pg_temp.labels(item_no => 301))$$, '22023', 'TAKEOFF_MARKS_ITEM_FOREIGN',
  'a label of another poste is refused');
select throws_ok($$select pg_temp.locate(1, pg_temp.labels(ordinal => 2))$$, '22023', 'TAKEOFF_MARKS_OBSERVATION_FOREIGN',
  'an observation the answer does not have is refused');
select throws_ok($$select pg_temp.locate(1, pg_temp.labels(method => 'vector'))$$, '22023', 'TAKEOFF_MARKS_INVALID',
  'only label proposals are written this way');
select throws_ok($$select pg_temp.locate(1, answer => pg_temp.label_answer(18))$$, '22023', 'TAKEOFF_MARKS_ANSWER_REPLACED',
  'a replaced reading is history');
select is(pg_temp.locate(1), '{"already":false,"effective":true,"marks":2,"located":1}'::jsonb,
  'the owner locates the observation of the current reading');
select results_eq($$select t.state, count(*) from public.takeoff_count_mark_attributions t
    where t.answer_id = pg_temp.label_answer(19) group by t.state$$, $$values ('proposed'::text, 2::bigint)$$,
  'its occurrences are proposed marks to verify');
select is(pg_temp.locate(1), '{"already":true,"effective":false,"marks":2,"located":1}'::jsonb,
  'a second request answers what was located, writing nothing');
select is((select count(*) from public.takeoff_count_mark_proposals where answer_id = pg_temp.label_answer(19)), 2::bigint,
  'still two proposals');
select is((select private.takeoff_count_mark_summary(pg_temp.label_answer(19)) ->> 'quantity'), null::text,
  'located proposals give no counted quantity');

select pg_temp.unread_fixture(302);
select is((select outcome from pg_temp.detail_measure(null, 20, 302, 1, 320)), 'admitted', 'a third reading is admitted');
select is(pg_temp.claim(pg_temp.job(20, pg_temp.plan(1)), 922), 1, 'it starts');
select is(pg_temp.publish_labels(20, null), 1, 'it publishes without labels');
-- A member already changed its marks (as an edit does under the row's lock).
insert into public.takeoff_count_answer_states (answer_id, tenant_id, project_id, revision, member_edited)
values (pg_temp.label_answer(20), pg_temp.f(10), pg_temp.f(20), 1, true);
select is(pg_temp.locate(1, answer => pg_temp.label_answer(20)), '{"already":false,"effective":false,"marks":2,"located":1}'::jsonb,
  'an answer a member already changed keeps its marks');
select results_eq($$select (select count(*) from public.takeoff_count_mark_attributions where answer_id = pg_temp.label_answer(20)),
    (private.takeoff_count_mark_summary(pg_temp.label_answer(20)) ->> 'pending')::bigint,
    private.takeoff_count_marks_revision(pg_temp.label_answer(20))$$, $$values (0::bigint, 2::bigint, 1)$$,
  'the proposals wait unattributed, the member''s revision unchanged');

-- An answer read before, accepted at its marks revision 0: locating never moves that revision, so the acceptance stands.
select pg_temp.unread_fixture(302);
select is((select outcome from pg_temp.detail_measure(null, 21, 302, 1, 320)), 'admitted', 'a fourth reading is admitted');
select is(pg_temp.claim(pg_temp.job(21, pg_temp.plan(1)), 923), 1, 'it starts');
select is(pg_temp.publish_labels(21, null), 1, 'it publishes without labels');
set local session_replication_role = replica;
insert into public.takeoff_item_answer_decisions (answer_id, tenant_id, project_id, item_id, plan_logical_id, kind, revision,
  actor_id, decided_at, command_id, marks_revision)
select pg_temp.label_answer(21), pg_temp.f(10), pg_temp.f(20), pg_temp.f(302), pg_temp.plan(1), 'accepted', 1, pg_temp.f(1), now(),
  c.id, 0
from public.takeoff_item_review_commands c where c.intent_key = pg_temp.f(601);
set local session_replication_role = origin;
create function pg_temp.acceptance(round_no integer) returns text language sql stable as $$
  select private.takeoff_item_decision_effective(d.kind, false, d.marks_revision,
    private.takeoff_count_marks_revision(d.answer_id))
  from public.takeoff_item_answer_decisions d where d.answer_id = pg_temp.label_answer(round_no)
$$;
select is(pg_temp.acceptance(21), 'accepted', 'the answer is accepted at its marks revision');
select is(pg_temp.locate(1, answer => pg_temp.label_answer(21)), '{"already":false,"effective":false,"marks":2,"located":1}'::jsonb,
  'an accepted answer is located without taking the proposals');
select results_eq($$select private.takeoff_count_marks_revision(pg_temp.label_answer(21)),
    (private.takeoff_count_mark_summary(pg_temp.label_answer(21)) ->> 'pending')::integer, pg_temp.acceptance(21)$$,
  $$values (0, 2, 'accepted'::text)$$, 'its marks revision stays 0, the proposals wait and the acceptance stands');

-- A paid generation carrying a label the marks' command refuses (an observation the answer does not have): the paid
-- proposals publish alone, the labels are left out and the result says so.
select is((select outcome from pg_temp.detail_measure(2, 22, 303, 1, 320, pg_temp.mark_option(array[700], array[2], 4))),
  'admitted', 'a reading with the tile option is admitted');
select is(pg_temp.claim(pg_temp.job(22, pg_temp.plan(1)), 924), 1, 'it starts');
select is((select outcome from public.reserve_takeoff_launch_call(pg_temp.job(22, pg_temp.plan(1)), pg_temp.f(924),
  'tile:2:1', 'count_tile', 30000)), 'reserved', 'its first tile may be read');
select remaining_tokens from public.record_takeoff_launch_usage(pg_temp.job(22, pg_temp.plan(1)), pg_temp.f(924), 'tile:2:1', 100, 0) \gset
select is(pg_temp.publish_one(22, 303, 1, jsonb_set(pg_temp.current_generation(), '{count_mark_generation,marks,1}',
    pg_temp.label_mark(0.6, 'label:2:o1:1', 1, 303, 'label_text', 'proposed'))), 1,
  'a refused label never refuses the paid reading');
select results_eq($$select q.method from public.takeoff_count_mark_proposals q
    where q.job_id = pg_temp.job(22, pg_temp.plan(1))$$, $$values ('tile'::text)$$, 'the paid proposal is published alone');
select ok(pg_temp.labels_left_out(22), 'and the result says the labels were left out');

-- 8. The same labels read in the plan's images (20261208201633_takeoff_count_mark_label_ocr.sql): label_ocr proposals
--    follow the rules of label_text, and the locate command checks its answer current again under the marks state's lock.
select ok(private.takeoff_count_mark_labels_only(pg_temp.labels(method => 'label_ocr')),
  'a generation of labels read in images is a free label generation');
select ok(private.takeoff_count_mark_labels_only(jsonb_set(pg_temp.labels(), '{marks,1}',
    pg_temp.label_mark(0.6, 'label:2:o1:2', 1, 302, 'label_ocr', 'proposed'))),
  'so is a mix of labels read in the text layer and in images');
select ok(not private.takeoff_count_mark_labels_only(jsonb_set(pg_temp.labels(method => 'label_ocr'), '{marks,1}',
    pg_temp.label_mark(0.6, 'tile-1:1', 1, 302, 'tile', 'proposed'))),
  'a paid proposal mixed into labels read in images still makes a paid generation');
select ok(not private.takeoff_count_mark_labels_only(pg_temp.labels(method => 'label_ocr', state => 'to_attribute')),
  'a label read in an image is only ever proposed');
select ok(not private.takeoff_count_mark_labels_only(pg_temp.labels(method => 'label_ocr')
    #- '{marks,0,proposals,0,observation_ordinal}'), 'a label read in an image names the observation it locates');

select pg_temp.unread_fixture(302);
select is((select outcome from pg_temp.detail_measure(null, 23, 302, 1, 320)), 'admitted', 'a fifth reading is admitted');
select is(pg_temp.claim(pg_temp.job(23, pg_temp.plan(1)), 925), 1, 'it starts');
select is(pg_temp.publish_labels(23, pg_temp.labels(method => 'label_ocr')), 1,
  'the answer publishes with labels read in images, without any confirmed schedule');
select results_eq($$select q.method, q.method_version, q.proposed_state, o.ordinal, o.page
    from public.takeoff_count_mark_proposals q join public.takeoff_item_answer_observations o on o.id = q.observation_id
    where q.answer_id = pg_temp.label_answer(23) order by q.source_key$$,
  $$values ('label_ocr'::text, '1'::text, 'proposed'::text, 1, 2), ('label_ocr', '1', 'proposed', 1, 2)$$,
  'each label read in an image is proposed, linked to the observation it locates on its page');
select results_eq($$select a.quantity, s ->> 'quantity', (s ->> 'proposed')::integer
    from public.takeoff_item_answers a cross join lateral private.takeoff_count_mark_summary(a.id) s
    where a.id = pg_temp.label_answer(23)$$, $$values (4::numeric, null::text, 2)$$,
  'they change neither the reading''s quantity nor give a counted one');
select is(pg_temp.locate(1, answer => pg_temp.label_answer(23)), '{"already":true,"effective":false,"marks":2,"located":1}'::jsonb,
  'an answer with labels read in images is already located: a request to locate it writes nothing');
select is((select count(*) from public.takeoff_count_mark_proposals where answer_id = pg_temp.label_answer(23)), 2::bigint,
  'still its two proposals');

-- TI-798: a reading published while the command waits for the marks state's lock. A trigger on that state's insert (the
-- statement just before the lock, after every earlier check) makes the answer history, as a concurrent publication would:
-- the earlier reading of the same poste becomes the latest one (written in replica mode, past the answers' update guard).
select pg_temp.unread_fixture(302);
select is((select outcome from pg_temp.detail_measure(null, 24, 302, 1, 320)), 'admitted', 'a sixth reading is admitted');
select is(pg_temp.claim(pg_temp.job(24, pg_temp.plan(1)), 926), 1, 'it starts');
select is(pg_temp.publish_labels(24, null), 1, 'it publishes without labels');
create function pg_temp.replace_while_waiting() returns trigger language plpgsql as $$
begin
  if new.answer_id = pg_temp.label_answer(24) then
    set local session_replication_role = replica;
    -- unread_fixture set the earlier row aside. Simulate an authoritative successor
    -- arriving under the lock, with the current answer as its predecessor.
    update public.takeoff_item_answers
      set reading_revision = 1000, comparison_only = false, replaces_answer_id = new.answer_id
      where id = pg_temp.label_answer(23);
    set local session_replication_role = origin;
  end if;
  return new;
end;
$$;
create trigger zz_test_replace_while_waiting before insert on public.takeoff_count_answer_states
  for each row execute function pg_temp.replace_while_waiting();
select ok(private.takeoff_count_answer_is_current(a), 'the answer is current when the command starts')
from public.takeoff_item_answers a where a.id = pg_temp.label_answer(24);
select throws_ok($$select pg_temp.locate(1, pg_temp.labels(method => 'label_ocr'), pg_temp.label_answer(24))$$, '22023',
  'TAKEOFF_MARKS_ANSWER_REPLACED', 'a reading replaced while the command waited for the marks state''s lock is refused');
select is((select count(*) from public.takeoff_count_mark_proposals where answer_id = pg_temp.label_answer(24)), 0::bigint,
  'and takes no proposal');
drop trigger zz_test_replace_while_waiting on public.takeoff_count_answer_states;
select is(pg_temp.locate(1, pg_temp.labels(method => 'label_ocr'), pg_temp.label_answer(24)),
  '{"already":false,"effective":true,"marks":2,"located":1}'::jsonb, 'the current answer is located by labels read in images');
select results_eq($$select q.method, t.state from public.takeoff_count_mark_proposals q
    join public.takeoff_count_mark_attributions t on t.mark_id = q.mark_id and t.answer_id = q.answer_id
    where q.answer_id = pg_temp.label_answer(24)$$, $$values ('label_ocr'::text, 'proposed'::text), ('label_ocr', 'proposed')$$,
  'its occurrences are proposed marks to verify');
select results_eq($$select e.after ->> 'label_text', e.after ->> 'label_ocr' from public.takeoff_count_mark_events e
    where e.answer_id = pg_temp.label_answer(24) and e.after ? 'label_ocr'$$, $$values ('false'::text, 'true'::text)$$,
  'its page''s event records that the images located it, not the text layer');
select is(pg_temp.locate(1, answer => pg_temp.label_answer(24)), '{"already":true,"effective":false,"marks":2,"located":1}'::jsonb,
  'a second request, by the text layer, answers what the images located');
select * from finish();
rollback;
