-- « Nouveau poste » from the plan (20261208234912_takeoff_manual_poste_on_plan.sql): a member adds a poste to the
-- affaire's list and its manual answer in the analysis of a plan, in one command.
-- 1. Who may call it: the server only (service role); the affaire's owner or admin as its actor; a director who reads,
--    an engineer who does not own the affaire and another tenant's admin are refused, nothing written.
-- 2. What it refuses: an analysis that has not published its postes, a unit neither counted nor measured, a payload that adds
--    nothing or two postes, a stale list; each with its code and nothing written.
-- 3. What it writes: one list revision with the poste (origin manual), one manual answer in the job on its plan, over the
--    pages the analysis read; the same intention replays the same poste, another gesture under the key is a conflict.
-- 4. The worker: the job's publication replays the same (the manual answer is no part of it), the request's other plan is
--    published after it without failing, and the manual answer stays as it was, once.
-- 5. Its marks: added, retained, removed, its pages verified: its quantity is its retained marks; the item table shows
--    the poste on that plan with its manual answer; the review may retain its verified count.
-- 6. A reading keeps the guarantee of its former key: its list revision is its publication's.
-- 7. « Tracer puis choisir » (20261209180855): a poste in metres or in m² gets its manual answer too, its reason saying its
--    quantity comes from its retained tracés or an entry, never a quantity of its own; a lump sum is still refused. A
--    member of two companies, each with an affaire read by an analysis of its own, adds a poste in each affaire's company
--    only: never one company's affaire or analysis in the other's name, either way; each company's postes and answers
--    counted apart.
-- 8. An entry computed from tracés (`traces_seen`): a tracé added between what the entry saw and its write refuses it
--    (TAKEOFF_ITEM_REVIEW_TRACES_CHANGED), as `changed` does, nothing written; the tracés as they are write it; the same
--    command again answers its receipt whatever the tracés became; a precondition off its shape is invalid. A page's
--    vector readings (those the member reads, with their calibration heads) are compared too, by their fingerprint: the
--    server's (scaleReadingsSha256, the same literals in plan-traces/server.test.ts), whatever their number (57 here),
--    under the vector pages' read rule: an analysis of the affaire without an estimate version counts. An entry whose
--    answer is of another copy than the tracés' is refused (TAKEOFF_ITEM_REVIEW_TRACES_OTHER_COPY).
-- 9. With the removal of a poste added by hand (20261209172605): a poste created for a tracé, removed, takes its tracés
--    with it, and a tracé laid on it late is refused (TAKEOFF_TRACES_ITEM_REMOVED).
-- 10. « Utiliser » (20261231141700, 20261231220000): any poste of the list, a DPGF one or one kept from the finds of a
--    reading included, gets one empty answer on the plan, the list never revised; a reading already there is opened,
--    from whichever current analysis of the plan the member stands on; a poste kept from a find is still not removable.
-- Isolation justified: rights and refusals of a command and its single transaction are not observable from a journey.
-- All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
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
create function pg_temp.sign_in(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.f(n)::text, true);
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.f(n))::text, true);
$$;

-- 1. The command's callers.
select is(has_function_privilege('service_role',
  'public.create_takeoff_manual_poste(uuid, uuid, uuid, uuid, integer, uuid, text, uuid, jsonb)', 'EXECUTE'), true,
  'the server calls the command');
select is(has_function_privilege(role_name,
  'public.create_takeoff_manual_poste(uuid, uuid, uuid, uuid, integer, uuid, text, uuid, jsonb)', 'EXECUTE'), false,
  role_name || ' cannot call it') from unnest(array['authenticated', 'anon']) as role_name;
select is((select array_to_string(proconfig, ',') from pg_proc where oid =
  'public.create_takeoff_manual_poste(uuid, uuid, uuid, uuid, integer, uuid, text, uuid, jsonb)'::regprocedure),
  'search_path=""', 'its search path is empty');

-- One tenant: the engineer who owns the affaire (1), an engineer who does not (2), a director (3), an admin (4); another
-- tenant's admin (5).
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select pg_temp.f(n), 'manual-poste-' || n || '@example.test', '{}'::jsonb, now() from generate_series(1, 5) as n;
update public.tenant_memberships set is_default = false where user_id::text like 'd5f00000-%';
insert into public.tenants (id, name, slug) values (pg_temp.f(10), 'Postes à la main (fictif)', 'manual-poste-test'),
  (pg_temp.f(11), 'Autre entreprise (fictive)', 'manual-poste-other-test');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  (pg_temp.f(10), pg_temp.f(1), 'engineer', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(2), 'engineer', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(3), 'director', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(4), 'admin', true, '2020-01-01'),
  (pg_temp.f(11), pg_temp.f(5), 'admin', true, '2020-01-01');
insert into public.estimate_projects (id, tenant_id, user_id, name)
values (pg_temp.f(20), pg_temp.f(10), pg_temp.f(1), 'Affaire de postes à la main (fictive)');
insert into public.affaire_intake_uploads (id, project_id, created_by, status)
values (pg_temp.f(30), pg_temp.f(20), pg_temp.f(1), 'ready');
insert into public.affaire_briefs (id, project_id, upload_id, status, summary, project_object, confirmed_at, confirmed_by)
values (pg_temp.f(60), pg_temp.f(20), pg_temp.f(30), 'confirme', 'Résumé fictif', 'Objet fictif', now(), pg_temp.f(1));
-- The module last: a brief confirmed while it is on reserves the affaire's automatic start, which refuses a command.
update public.feature_flags set enabled = true where tenant_id = pg_temp.f(10) and flag_key = 'TAKEOFF_MODULE_ENABLED';
insert into public.plan_sets (id, tenant_id, project_id, name) values (pg_temp.f(40), pg_temp.f(10), pg_temp.f(20), 'Plans du dossier');
-- Two plans (100: plan-a, 101: plan-b), each read on its pages 2 and 7: two units of one request.
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
select pg_temp.f(100 + n), pg_temp.f(10), pg_temp.f(40), 'plan-' || chr(97 + n) || '.pdf',
  concat_ws('/', pg_temp.f(10), pg_temp.f(40), pg_temp.f(100 + n), 'plan-' || chr(97 + n) || '.pdf'), 'application/pdf', 8, 9
from generate_series(0, 1) as n;

-- The list (revision 1, 310): a lavabo (300) and a valve (301), both counted.
set local session_replication_role = replica;
insert into public.takeoff_list_items (id, tenant_id, project_id, origin_kind, created_in_revision, created_by) values
  (pg_temp.f(300), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(301), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1));
insert into public.takeoff_list_revisions (id, tenant_id, project_id, revision, cause, sources, item_count, content_sha256,
  gesture_sha256, intent_key, created_by) values
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), 1, 'item_added', '{"kind":"manual"}', 2, repeat('1', 64), repeat('a', 64),
    pg_temp.f(311), pg_temp.f(1));
insert into public.takeoff_list_revision_entries (revision_id, tenant_id, project_id, item_id, position, source_key, label,
  expected_unit, origin_kind, origin) values
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(300), 0, 'manual:lavabo', 'Lavabo (fictif)', 'u', 'manual', '{"kind":"manual"}'),
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(301), 1, 'manual:vanne', 'Vanne DN32 (fictive)', 'u', 'manual', '{"kind":"manual"}');
insert into public.takeoff_list_item_sources (tenant_id, project_id, source_key, item_id, kind, accepted_in_revision, accepted_by)
values (pg_temp.f(10), pg_temp.f(20), 'manual:lavabo', pg_temp.f(300), 'origin', 1, pg_temp.f(1)),
  (pg_temp.f(10), pg_temp.f(20), 'manual:vanne', pg_temp.f(301), 'origin', 1, pg_temp.f(1));
set local session_replication_role = origin;

create function pg_temp.digest(plan uuid) returns text language sql immutable as $$
  select encode(sha256(convert_to(plan::text, 'UTF8')), 'hex')
$$;
create function pg_temp.snapshot() returns jsonb language sql as $$
  select jsonb_build_object('schema_version', 1, 'preparation_revision', 1, 'confirmed_by', pg_temp.f(1),
    'confirmed_at', '2026-11-22T08:00:00Z', 'execution_selection', pg_temp.selection(),
    'readiness', jsonb_build_object('status', 'ready', 'can_launch', true, 'blockers', '[]'::jsonb, 'reservations', '[]'::jsonb),
    'preparation', jsonb_build_object('schema_version', 1,
      'destination', '{"kind":"analysis_only","estimate_version_id":null}'::jsonb,
      'processing', '{"level":"C","provider":"chatgpt"}'::jsonb,
      'sources', (select jsonb_agg(jsonb_build_object('document_id', f.id, 'document_name', f.file_name, 'kind', 'plan',
          'active', true, 'confirmed', true, 'plan_set_id', f.plan_set_id, 'file_path', f.file_path, 'page_count', f.page_count,
          'source_updated_at', f.updated_at, 'content_hash', pg_temp.digest(f.id), 'pages', '[2, 7]'::jsonb) order by f.file_name)
        from public.plan_files f where f.plan_set_id = pg_temp.f(40))))
$$;
create function pg_temp.manifest() returns jsonb language sql stable as $$
  select jsonb_build_object('format_version', 2, 'intent', 'initial',
    'order', (select jsonb_build_object('kind', 'item_list', 'version', 2, 'list', jsonb_build_object('revision_id', r.id,
      'revision', r.revision, 'content_sha256', r.content_sha256, 'item_count', r.item_count))
      from public.takeoff_list_revisions r where r.id = pg_temp.f(310)),
    'dispatch', jsonb_build_object('order', 'display_name', 'version', 1),
    'units', (select jsonb_agg(jsonb_build_object('key', 'plan:' || f.id, 'ordinal', n, 'plans', jsonb_build_array(f.id),
      'pages', '[2, 7]'::jsonb, 'page_count', 9, 'vector_pages', 0, 'budget', jsonb_build_object('tokens', 200000, 'cost_cents', 1250))
      order by n)
      from (select f.*, row_number() over (order by f.file_name) as n from public.plan_files f where f.plan_set_id = pg_temp.f(40)) f),
    'plans', (select jsonb_agg(jsonb_build_object('entry_key', f.id, 'plan_file_id', f.id, 'name', f.file_name, 'logical_id', f.id,
      'intake_document_id', null, 'generation', 'generation-fictive-1', 'content_sha256', pg_temp.digest(f.id),
      'pages', '[2, 7]'::jsonb, 'page_count', 9) order by f.file_name) from public.plan_files f where f.plan_set_id = pg_temp.f(40)),
    'coverage', jsonb_build_object('plans_retained', 2, 'plans_omitted', '[]'::jsonb), 'references', '[]'::jsonb,
    'budget', jsonb_build_object('tokens', 400000, 'cost_cents', 2500))
$$;
-- The jobs: plan-a's (1001), plan-b's (1002).
create function pg_temp.launch() returns table (outcome text, request_id uuid, job_id uuid) language sql as $$
  select * from public.launch_manual_takeoff_plan_request(pg_temp.f(10), pg_temp.f(20), pg_temp.f(1), pg_temp.f(500), 'initial',
    null, pg_temp.host(), pg_temp.selection(), pg_temp.manifest(), pg_temp.snapshot(),
    (select jsonb_agg(jsonb_build_object('id', pg_temp.f(1001 + n), 'plan_set_id', pg_temp.f(40),
      'launch_unit_key', 'plan:' || pg_temp.f(100 + n), 'source_file_name', 'plan-' || chr(97 + n) || '.pdf',
      'source_file_type', 'application/pdf', 'source_file_size_bytes', 8, 'prompt_version', 'fixture',
      'execution_host_id', pg_temp.host()) order by n) from generate_series(0, 1) n),
    pg_temp.f(40), 1, array[pg_temp.f(100), pg_temp.f(101)])
$$;
create function pg_temp.claim(job uuid, token integer) returns integer language sql as $$
  select count(*)::integer from public.claim_observed_local_takeoff_job(job, pg_temp.f(10), pg_temp.host(), clock_timestamp(),
    pg_temp.f(token), clock_timestamp() + interval '30 minutes', 'modele-fictif', 'fixture', 'pending', 0)
$$;
set local session_replication_role = replica;
insert into public.takeoff_preparations (tenant_id, project_id, revision, draft, confirmed_snapshot, confirmed_at, confirmed_by,
  updated_by)
values (pg_temp.f(10), pg_temp.f(20), 1, pg_temp.snapshot() -> 'preparation', pg_temp.snapshot(), now(), pg_temp.f(1), pg_temp.f(1));
set local session_replication_role = origin;

-- A plan's answers: the lavabo measured (one on page 2, a row of the result), the valve not found.
create function pg_temp.answers(job integer) returns jsonb language sql immutable as $$
  select jsonb_build_array(
    jsonb_build_object('item_id', pg_temp.f(300), 'outcome', 'measured', 'reasons', '[]'::jsonb,
      'searched_pages', '[2, 7]'::jsonb, 'unreadable_pages', '[]'::jsonb, 'quantity', jsonb_build_object('value', 1, 'unit', 'u'),
      'observations', jsonb_build_array(jsonb_build_object('page', 2, 'evidence', 'Symbole LAV fictif', 'method', 'symbol_count',
        'confidence', 0.9, 'quantity', 1, 'unit', 'u', 'role', 'contribution', 'source', 'model', 'chunk_id', 'f1-b1',
        'takeoff_item_id', pg_temp.f(job + 800)))),
    jsonb_build_object('item_id', pg_temp.f(301), 'outcome', 'not_found',
      'reasons', jsonb_build_array(jsonb_build_object('code', 'NO_INDICATION', 'by', 'model', 'text', 'Aucun indice (fictif).',
        'chunk_id', 'f1-b1')),
      'searched_pages', '[2, 7]'::jsonb, 'unreadable_pages', '[]'::jsonb, 'observations', '[]'::jsonb))
$$;
create function pg_temp.publish(job integer, token integer) returns table (replayed boolean, answer_count integer)
language plpgsql as $$
begin
  return query select p.replayed, p.answer_count from public.publish_takeoff_item_answers(pg_temp.f(job), pg_temp.f(token),
    '2026-11-22T09:00:00Z', 'modele-fictif', 'takeoff-c-postes-v1',
    '{"schema_version": "v2", "prompt_version": "takeoff-c-postes-v1"}'::jsonb, array[2, 7], pg_temp.answers(job), '[]'::jsonb,
    jsonb_build_object('extracted_json', '{}'::jsonb, 'warnings', '[]'::jsonb, 'tables', '[]'::jsonb, 'provider_meta', '{}'::jsonb,
      'confidence', null, 'token_count', 10, 'cost_cents', 0, 'duration_ms', 5, 'job_duration_ms', 6, 'run_metrics', '[]'::jsonb),
    jsonb_build_array(jsonb_build_object('id', pg_temp.f(job + 800), 'designation', 'Lavabo (fictif)', 'quantity', 1, 'unit', 'u',
      'confidence', 0.9, 'evidence', 'Symbole LAV fictif', 'source_file_name', 'plan.pdf', 'source_page', 2, 'metadata', '{}'::jsonb)),
    null) p;
  set constraints all immediate;
  set constraints all deferred;
end;
$$;

select results_eq($$select outcome from pg_temp.launch()$$, $$values ('admitted'::text)$$, 'a reading of two plans is admitted');
select is((select job_id from public.dispatch_next_takeoff_host_job(pg_temp.host())), pg_temp.f(1001), 'plan-a is handed first');
select is(pg_temp.claim(pg_temp.f(1001), 901), 1, 'and claimed under lease 901');

-- The command, as the server calls it: the entries of the revision read plus the poste's.
create function pg_temp.entries(item integer, unit text default 'u', previous integer default 310, added_in integer default 2)
returns jsonb language sql stable as $$
  select (select jsonb_agg(jsonb_build_object('item_id', e.item_id, 'source_key', e.source_key, 'label', e.label,
      'expected_unit', e.expected_unit, 'measurement_basis', e.measurement_basis, 'qualifiers', e.qualifiers,
      'sections', e.sections, 'synonyms', e.synonyms, 'origin', e.origin, 'reference_quantity', e.reference_quantity)
      order by e.position) from public.takeoff_list_revision_entries e where e.revision_id = pg_temp.f(previous))
    || case when item is null then '[]'::jsonb else jsonb_build_array(jsonb_build_object('item_id', pg_temp.f(item),
      'source_key', 'manual:' || pg_temp.f(item), 'label', 'Siphon de sol (fictif)', 'expected_unit', unit,
      'measurement_basis', null, 'qualifiers', '{}'::jsonb, 'sections', '[]'::jsonb, 'synonyms', '[]'::jsonb,
      'origin', jsonb_build_object('kind', 'manual', 'addedBy', pg_temp.f(1), 'addedAt', '2026-12-09T08:00:00Z',
        'addedInRevision', added_in),
      'reference_quantity', null)) end
$$;
create function pg_temp.create_(actor integer, intent integer, item integer, expected integer default 1, job integer default 1001,
  entries jsonb default null, gesture text default repeat('b', 64))
returns table (item_id uuid, answer_id uuid, revision integer, replayed boolean) language sql as $$
  select c.item_id, c.answer_id, c.revision, c.replayed from public.create_takeoff_manual_poste(pg_temp.f(10), pg_temp.f(20),
    pg_temp.f(actor), pg_temp.f(job), expected, pg_temp.f(intent), gesture, pg_temp.f(item),
    coalesce(entries, pg_temp.entries(item))) c
$$;
create function pg_temp.written() returns integer[] language sql stable as $$
  select array[(select count(*)::integer from public.takeoff_list_revisions where project_id = pg_temp.f(20)),
    (select count(*)::integer from public.takeoff_list_items where project_id = pg_temp.f(20)),
    (select count(*)::integer from public.takeoff_item_answers where project_id = pg_temp.f(20))]
$$;

-- 2. Before its plan is published, an analysis has no poste to add to.
select throws_ok($$select * from pg_temp.create_(1, 600, 400)$$, '55000', 'TAKEOFF_MANUAL_POSTE_NOT_PUBLISHED',
  'an analysis that has not published its postes is refused');
select results_eq($$select * from pg_temp.publish(1001, 901)$$, $$values (false, 2)$$, 'plan-a''s two answers are published');
select is(pg_temp.written(), array[1, 2, 2], 'one revision, two postes, two answers');

-- 1. The right: the affaire's writers only, read again in the command.
select throws_ok($$select * from pg_temp.create_(2, 600, 400)$$, '42501', 'TAKEOFF_ITEM_LIST_FORBIDDEN',
  'an engineer who does not own the affaire adds nothing');
select throws_ok($$select * from pg_temp.create_(3, 600, 400)$$, '42501', 'TAKEOFF_ITEM_LIST_FORBIDDEN',
  'nor does a director, who reads');
select throws_ok($$select * from pg_temp.create_(5, 600, 400)$$, '42501', 'TAKEOFF_ITEM_LIST_FORBIDDEN',
  'nor another tenant''s admin');
select throws_ok($$select c.item_id from public.create_takeoff_manual_poste(pg_temp.f(11), pg_temp.f(20), pg_temp.f(5),
  pg_temp.f(1001), 1, pg_temp.f(600), repeat('b', 64), pg_temp.f(400), pg_temp.entries(400)) c$$, '42501',
  'TAKEOFF_ITEM_LIST_FORBIDDEN', 'nor in its own tenant''s name');
update public.tenants set is_active = false where id = pg_temp.f(10);
select throws_ok($$select * from pg_temp.create_(1, 600, 400)$$, '42501', 'TAKEOFF_ITEM_LIST_FORBIDDEN',
  'a suspended tenant''s owner adds nothing');
update public.tenants set is_active = true where id = pg_temp.f(10);
select is(pg_temp.written(), array[1, 2, 2], 'no refused call wrote anything');

-- 2. Each refusal of the owner's command, nothing written.
select throws_ok($$select * from pg_temp.create_(1, 600, 400, 1, 9999)$$, 'P0002', 'TAKEOFF_MANUAL_POSTE_JOB_NOT_FOUND',
  'an analysis outside the affaire is not found');
select throws_ok($$select * from pg_temp.create_(1, 600, 400, 1, 1001, pg_temp.entries(400, 'Ft'))$$, '22023',
  'TAKEOFF_MANUAL_POSTE_UNIT', 'a lump sum is neither counted nor measured on the plan');
select throws_ok($$select * from pg_temp.create_(1, 600, 400, 1, 1001, pg_temp.entries(null))$$, '22023',
  'TAKEOFF_MANUAL_POSTE_INVALID', 'a revision that adds no poste is refused');
select throws_ok($$select * from pg_temp.create_(1, 600, 400, 2)$$, '40001', 'TAKEOFF_ITEM_LIST_STALE',
  'a list read at another revision is stale');
select throws_ok($$select * from pg_temp.create_(1, 600, 400, 1, 1001, pg_temp.entries(400) || jsonb_build_array(
  pg_temp.entries(401) -> 2))$$, '22023', 'TAKEOFF_MANUAL_POSTE_INVALID', 'two postes at once are refused');
select is(pg_temp.written(), array[1, 2, 2], 'nothing written by a refusal');

-- 3. The owner adds « Siphon de sol » on plan-a.
create temp table created as select * from pg_temp.create_(1, 600, 400);
select results_eq($$select item_id, revision, replayed from created$$, $$values (pg_temp.f(400), 2, false)$$,
  'the poste is added to the list in revision 2');
select is(pg_temp.written(), array[2, 3, 3], 'one revision, one poste, one answer more');
grant select on created to authenticated;
create function pg_temp.manual() returns uuid language sql stable as $$ select answer_id from created $$;
select results_eq($$select a.job_id, a.item_id, a.plan_logical_id, a.origin, a.outcome, a.quantity, a.searched_pages,
  a.reason_code, a.reading_revision, a.list_revision_id = r.id
  from public.takeoff_item_answers a join public.takeoff_list_revisions r on r.project_id = a.project_id and r.revision = 2
  where a.id = pg_temp.manual()$$,
  $$values (pg_temp.f(1001), pg_temp.f(400), pg_temp.f(100), 'manual'::text, 'uncertain'::text, null::numeric, array[2, 7],
    'MANUAL_POSTE'::text, 1, true)$$,
  'its answer: in plan-a''s analysis, manual, without a quantity, over the pages the analysis read, of the revision that made it');
select is((select origin_kind from public.takeoff_list_items where id = pg_temp.f(400)), 'manual', 'the poste is a manual one');
select is((select private.takeoff_item_answer_document(a) ->> 'origin' from public.takeoff_item_answers a
  where a.id = pg_temp.manual()), 'manual', 'its document says it');
select is((select private.takeoff_item_answer_document(a) ? 'origin' from public.takeoff_item_answers a
  where a.job_id = pg_temp.f(1001) and a.item_id = pg_temp.f(300)), false, 'a reading''s document is unchanged');

-- The same tap again replays; another gesture under the key is a conflict.
select results_eq($$select * from pg_temp.create_(1, 600, 400)$$, $$select item_id, answer_id, revision, true from created$$,
  'the same intention answers the same poste and answer');
select results_eq($$select * from pg_temp.create_(1, 600, 777, 1, 1001, pg_temp.entries(400))$$,
  $$select item_id, answer_id, revision, true from created$$, 'even once the list moved on');
select throws_ok($$select * from pg_temp.create_(1, 600, 400, 1, 1001, null, repeat('c', 64))$$, '23505',
  'TAKEOFF_ITEM_LIST_INTENT_CONFLICT', 'another gesture under the key is a conflict');
select throws_ok($$select * from pg_temp.create_(1, 600, 400, 1, 1002)$$, '23505', 'TAKEOFF_ITEM_LIST_INTENT_CONFLICT',
  'so is the same gesture on another analysis');
select is(pg_temp.written(), array[2, 3, 3], 'a replay writes nothing');

-- 4. The worker: plan-a's publication replays as it was; plan-b is published after the poste, without failing.
select results_eq($$select * from pg_temp.publish(1001, 901)$$, $$values (true, 2)$$,
  'plan-a''s publication replays the same, the manual answer no part of it');
select is((select job_id from public.dispatch_next_takeoff_host_job(pg_temp.host())), pg_temp.f(1002), 'plan-b is handed next');
select is(pg_temp.claim(pg_temp.f(1002), 902), 1, 'and claimed under lease 902');
select results_eq($$select * from pg_temp.publish(1002, 902)$$, $$values (false, 2)$$,
  'plan-b''s two answers are published after the poste');
select results_eq($$select count(*)::integer, min(a.id::text) from public.takeoff_item_answers a where a.item_id = pg_temp.f(400)$$,
  $$values (1, pg_temp.manual()::text)$$, 'the manual answer stays, once');
select throws_ok($$select * from pg_temp.create_(1, 601, 401, 2, 1002, pg_temp.entries(401, 'u', 0, 3))$$, '22023',
  'TAKEOFF_ITEM_LIST_INVALID', 'a payload that drops the revision''s postes is refused');

-- 5. Its marks: the owner adds two, one on each page, removes one, adds it back, verifies both pages.
create function pg_temp.edit(intent integer, revision integer, gestures jsonb) returns jsonb language sql as $$
  select public.edit_takeoff_count_marks(pg_temp.f(10), pg_temp.f(20), pg_temp.f(intent),
    jsonb_build_object(pg_temp.manual()::text, revision), gestures)
$$;
create function pg_temp.geometry() returns jsonb language sql immutable as $$
  select jsonb_build_object('version', 1, 'view_box', jsonb_build_array(0, 0, 1190.55, 841.89), 'rotation', 0,
    'user_unit', 1, 'width', 1190.55, 'height', 841.89)
$$;
create function pg_temp.add(key integer, page integer, x numeric) returns jsonb language sql stable as $$
  select jsonb_build_object('op', 'add', 'answer_id', pg_temp.manual(), 'key', pg_temp.f(key), 'page', page, 'x', x, 'y', 0.5,
    'geometry', pg_temp.geometry())
$$;
select pg_temp.sign_in(1);
set local role authenticated;
create temp table first_marks as select pg_temp.edit(700, 0, jsonb_build_array(pg_temp.add(701, 2, 0.2), pg_temp.add(702, 2, 0.6),
  pg_temp.add(703, 7, 0.4))) as answer;
reset role;
grant select on first_marks to authenticated;
select is((select (answer -> 'revisions') from first_marks), jsonb_build_object(pg_temp.manual()::text, 1),
  'three marks added to the manual answer');
create function pg_temp.mark(key integer) returns uuid language sql stable as $$
  select (a ->> 'mark_id')::uuid from first_marks, jsonb_array_elements(answer -> 'added') a where (a ->> 'key')::uuid = pg_temp.f(key)
$$;
select is(private.takeoff_count_mark_summary(pg_temp.manual()) ->> 'quantity', null,
  'no quantity before its pages are verified');
select pg_temp.sign_in(1);
set local role authenticated;
select lives_ok($$select pg_temp.edit(704, 1, jsonb_build_array(jsonb_build_object('op', 'remove', 'answer_id', pg_temp.manual(),
  'mark_id', pg_temp.mark(702), 'reason', 'duplicate')))$$, 'a mark is removed');
select lives_ok($$select pg_temp.edit(705, 2, jsonb_build_array(jsonb_build_object('op', 'restore', 'answer_id', pg_temp.manual(),
  'mark_id', pg_temp.mark(702)), jsonb_build_object('op', 'verify', 'answer_id', pg_temp.manual(), 'pages', '[2, 7]'::jsonb)))$$,
  'restored, then both pages verified');
reset role;
select results_eq($$select s ->> 'state', (s ->> 'retained')::integer, (s ->> 'quantity')::integer, s ->> 'unit'
  from private.takeoff_count_mark_summary(pg_temp.manual()) s$$, $$values ('verified'::text, 3, 3, 'u'::text)$$,
  'its quantity is its three retained marks, in its unit');
select is((private.takeoff_verified_count(pg_temp.manual()) ->> 'quantity')::integer, 3,
  'a verified count, the source the review''s acceptance retains for a poste without a measure');

-- The table: the poste on plan-a with its manual answer, answered; not asked on plan-b.
select pg_temp.sign_in(1);
set local role authenticated;
select results_eq($$select t.state, t.origin_kind, jsonb_array_length(t.readings), t.readings #>> '{0,plan_logical_id}',
  t.readings #>> '{0,answer,answer_id}', t.readings #>> '{0,answer,origin}', t.readings #>> '{0,reading}'
  from public.read_takeoff_item_table(pg_temp.f(10), pg_temp.f(20), p_item_ids => array[pg_temp.f(400)]) t$$,
  $$values ('uncertain'::text, 'manual'::text, 1, pg_temp.f(100)::text, pg_temp.manual()::text, 'manual'::text, 'answered'::text)$$,
  'the item table shows the poste on plan-a with its manual answer');
reset role;

-- 7. A poste measured by its tracés, on plan-a's current analysis.
create function pg_temp.entries_at(revision integer, item integer, unit text, added_in integer) returns jsonb language sql stable as $$
  select (select jsonb_agg(jsonb_build_object('item_id', e.item_id, 'source_key', e.source_key, 'label', e.label,
      'expected_unit', e.expected_unit, 'measurement_basis', e.measurement_basis, 'qualifiers', e.qualifiers,
      'sections', e.sections, 'synonyms', e.synonyms, 'origin', e.origin, 'reference_quantity', e.reference_quantity)
      order by e.position) from public.takeoff_list_revision_entries e join public.takeoff_list_revisions r on r.id = e.revision_id
      where r.project_id = pg_temp.f(20) and r.revision = entries_at.revision)
    || jsonb_build_array(jsonb_build_object('item_id', pg_temp.f(item), 'source_key', 'manual:' || pg_temp.f(item),
      'label', 'Gaine de ventilation (fictive)', 'expected_unit', unit, 'measurement_basis', null, 'qualifiers', '{}'::jsonb,
      'sections', '[]'::jsonb, 'synonyms', '[]'::jsonb,
      'origin', jsonb_build_object('kind', 'manual', 'addedBy', pg_temp.f(1), 'addedAt', '2026-12-09T08:00:00Z',
        'addedInRevision', added_in),
      'reference_quantity', null))
$$;
-- The owner of the affaire is also an admin of the other company: a member of two companies. The other company has an
-- affaire of its own (21), its list (revision 1, 320: a tap, 302), read by an analysis of its own plan (102, job 1011).
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at)
values (pg_temp.f(11), pg_temp.f(1), 'admin', false, '2020-01-01');
select pg_temp.sign_in(5);
insert into public.estimate_projects (id, tenant_id, user_id, name)
values (pg_temp.f(21), pg_temp.f(11), pg_temp.f(5), 'Affaire de l''autre entreprise (fictive)');
-- Its dossier written as the first one was, before any automatic start was active: no automatic request.
set local session_replication_role = replica;
insert into public.affaire_intake_uploads (id, project_id, created_by, status) values (pg_temp.f(31), pg_temp.f(21), pg_temp.f(5), 'ready');
insert into public.affaire_briefs (id, project_id, upload_id, status, summary, project_object, confirmed_at, confirmed_by)
values (pg_temp.f(61), pg_temp.f(21), pg_temp.f(31), 'confirme', 'Résumé fictif', 'Objet fictif', now(), pg_temp.f(5));
-- The module last: a brief confirmed while it is on reserves the affaire's automatic start, which refuses a command.
update public.feature_flags set enabled = true where tenant_id = pg_temp.f(11) and flag_key = 'TAKEOFF_MODULE_ENABLED';
insert into public.plan_sets (id, tenant_id, project_id, name) values (pg_temp.f(41), pg_temp.f(11), pg_temp.f(21), 'Plans de l''autre');
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
values (pg_temp.f(102), pg_temp.f(11), pg_temp.f(41), 'plan-c.pdf', concat_ws('/', pg_temp.f(11), pg_temp.f(41), pg_temp.f(102),
  'plan-c.pdf'), 'application/pdf', 8, 9);
insert into public.takeoff_list_items (id, tenant_id, project_id, origin_kind, created_in_revision, created_by)
values (pg_temp.f(302), pg_temp.f(11), pg_temp.f(21), 'manual', 1, pg_temp.f(5));
insert into public.takeoff_list_revisions (id, tenant_id, project_id, revision, cause, sources, item_count, content_sha256,
  gesture_sha256, intent_key, created_by)
values (pg_temp.f(320), pg_temp.f(11), pg_temp.f(21), 1, 'item_added', '{"kind":"manual"}', 1, repeat('2', 64), repeat('a', 64),
  pg_temp.f(321), pg_temp.f(5));
insert into public.takeoff_list_revision_entries (revision_id, tenant_id, project_id, item_id, position, source_key, label,
  expected_unit, origin_kind, origin)
values (pg_temp.f(320), pg_temp.f(11), pg_temp.f(21), pg_temp.f(302), 0, 'manual:robinet', 'Robinet (fictif)', 'u', 'manual',
  '{"kind":"manual"}');
insert into public.takeoff_list_item_sources (tenant_id, project_id, source_key, item_id, kind, accepted_in_revision, accepted_by)
values (pg_temp.f(11), pg_temp.f(21), 'manual:robinet', pg_temp.f(302), 'origin', 1, pg_temp.f(5));
set local session_replication_role = origin;
create function pg_temp.snapshot_b() returns jsonb language sql as $$
  select jsonb_set(jsonb_set(pg_temp.snapshot(), '{confirmed_by}', to_jsonb(pg_temp.f(5))), '{preparation,sources}',
    (select jsonb_agg(jsonb_build_object('document_id', f.id, 'document_name', f.file_name, 'kind', 'plan', 'active', true,
      'confirmed', true, 'plan_set_id', f.plan_set_id, 'file_path', f.file_path, 'page_count', f.page_count,
      'source_updated_at', f.updated_at, 'content_hash', pg_temp.digest(f.id), 'pages', '[2, 7]'::jsonb))
      from public.plan_files f where f.plan_set_id = pg_temp.f(41)))
$$;
create function pg_temp.manifest_b() returns jsonb language sql stable as $$
  select pg_temp.manifest() || jsonb_build_object(
    'order', (select jsonb_build_object('kind', 'item_list', 'version', 2, 'list', jsonb_build_object('revision_id', r.id,
      'revision', r.revision, 'content_sha256', r.content_sha256, 'item_count', r.item_count))
      from public.takeoff_list_revisions r where r.id = pg_temp.f(320)),
    'units', jsonb_build_array(jsonb_build_object('key', 'plan:' || pg_temp.f(102), 'ordinal', 1, 'plans',
      jsonb_build_array(pg_temp.f(102)), 'pages', '[2, 7]'::jsonb, 'page_count', 9, 'vector_pages', 0,
      'budget', jsonb_build_object('tokens', 200000, 'cost_cents', 1250))),
    'plans', jsonb_build_array(jsonb_build_object('entry_key', pg_temp.f(102), 'plan_file_id', pg_temp.f(102), 'name', 'plan-c.pdf',
      'logical_id', pg_temp.f(102), 'intake_document_id', null, 'generation', 'generation-fictive-1',
      'content_sha256', pg_temp.digest(pg_temp.f(102)), 'pages', '[2, 7]'::jsonb, 'page_count', 9)),
    'coverage', jsonb_build_object('plans_retained', 1, 'plans_omitted', '[]'::jsonb),
    'budget', jsonb_build_object('tokens', 200000, 'cost_cents', 1250))
$$;
set local session_replication_role = replica;
insert into public.takeoff_preparations (tenant_id, project_id, revision, draft, confirmed_snapshot, confirmed_at, confirmed_by,
  updated_by)
values (pg_temp.f(11), pg_temp.f(21), 1, pg_temp.snapshot_b() -> 'preparation', pg_temp.snapshot_b(), now(), pg_temp.f(5), pg_temp.f(5));
set local session_replication_role = origin;
select results_eq($$select outcome from public.launch_manual_takeoff_plan_request(pg_temp.f(11), pg_temp.f(21), pg_temp.f(5),
  pg_temp.f(501), 'initial', null, pg_temp.host(), pg_temp.selection(), pg_temp.manifest_b(), pg_temp.snapshot_b(),
  jsonb_build_array(jsonb_build_object('id', pg_temp.f(1011), 'plan_set_id', pg_temp.f(41), 'launch_unit_key', 'plan:' || pg_temp.f(102),
    'source_file_name', 'plan-c.pdf', 'source_file_type', 'application/pdf', 'source_file_size_bytes', 8, 'prompt_version', 'fixture',
    'execution_host_id', pg_temp.host())), pg_temp.f(41), 1, array[pg_temp.f(102)])$$, $$values ('admitted'::text)$$,
  'the other company''s affaire is read by an analysis of its own');
select is((select job_id from public.dispatch_next_takeoff_host_job(pg_temp.host())), pg_temp.f(1011), 'its job is handed');
select is((select count(*)::integer from public.claim_observed_local_takeoff_job(pg_temp.f(1011), pg_temp.f(11), pg_temp.host(),
  clock_timestamp(), pg_temp.f(911), clock_timestamp() + interval '30 minutes', 'modele-fictif', 'fixture', 'pending', 0)), 1,
  'and claimed under lease 911');
select results_eq($$select p.replayed, p.answer_count from public.publish_takeoff_item_answers(pg_temp.f(1011), pg_temp.f(911),
  '2026-11-22T09:00:00Z', 'modele-fictif', 'takeoff-c-postes-v1',
  '{"schema_version": "v2", "prompt_version": "takeoff-c-postes-v1"}'::jsonb, array[2, 7],
  jsonb_build_array(jsonb_build_object('item_id', pg_temp.f(302), 'outcome', 'not_found',
    'reasons', jsonb_build_array(jsonb_build_object('code', 'NO_INDICATION', 'by', 'model', 'text', 'Aucun indice (fictif).',
      'chunk_id', 'f1-b1')),
    'searched_pages', '[2, 7]'::jsonb, 'unreadable_pages', '[]'::jsonb, 'observations', '[]'::jsonb)), '[]'::jsonb,
  jsonb_build_object('extracted_json', '{}'::jsonb, 'warnings', '[]'::jsonb, 'tables', '[]'::jsonb, 'provider_meta', '{}'::jsonb,
    'confidence', null, 'token_count', 10, 'cost_cents', 0, 'duration_ms', 5, 'job_duration_ms', 6, 'run_metrics', '[]'::jsonb),
  '[]'::jsonb, null) p$$, $$values (false, 1)$$, 'and its answer published');
set constraints all immediate;
set constraints all deferred;
-- Each company's postes and answers, counted apart.
create function pg_temp.company(tenant integer) returns integer[] language sql stable as $$
  select array[(select count(*)::integer from public.takeoff_list_items where tenant_id = pg_temp.f(tenant)),
    (select count(*)::integer from public.takeoff_item_answers where tenant_id = pg_temp.f(tenant))]
$$;
create function pg_temp.entries_b(item integer) returns jsonb language sql stable as $$
  select (select jsonb_agg(jsonb_build_object('item_id', e.item_id, 'source_key', e.source_key, 'label', e.label,
      'expected_unit', e.expected_unit, 'measurement_basis', e.measurement_basis, 'qualifiers', e.qualifiers,
      'sections', e.sections, 'synonyms', e.synonyms, 'origin', e.origin, 'reference_quantity', e.reference_quantity)
      order by e.position) from public.takeoff_list_revision_entries e where e.revision_id = pg_temp.f(320))
    || jsonb_build_array(jsonb_build_object('item_id', pg_temp.f(item), 'source_key', 'manual:' || pg_temp.f(item),
      'label', 'Gaine de ventilation (fictive)', 'expected_unit', 'ml', 'measurement_basis', null, 'qualifiers', '{}'::jsonb,
      'sections', '[]'::jsonb, 'synonyms', '[]'::jsonb,
      'origin', jsonb_build_object('kind', 'manual', 'addedBy', pg_temp.f(1), 'addedAt', '2026-12-09T08:00:00Z', 'addedInRevision', 2),
      'reference_quantity', null))
$$;
select is(pg_temp.written(), array[2, 3, 5], 'before: two revisions, three postes, five answers in the affaire');
select results_eq($$select pg_temp.company(10), pg_temp.company(11)$$, $$values (array[3, 5], array[1, 1])$$,
  'the first company holds three postes and five answers, the other one of each');
select throws_ok($$select c.item_id from public.create_takeoff_manual_poste(pg_temp.f(11), pg_temp.f(20), pg_temp.f(1),
  pg_temp.f(1001), 2, pg_temp.f(610), repeat('d', 64), pg_temp.f(410), pg_temp.entries_at(2, 410, 'ml', 3)) c$$, '42501',
  'TAKEOFF_ITEM_LIST_FORBIDDEN', 'a member of two companies adds nothing to the first company''s affaire in the other''s name');
select throws_ok($$select c.item_id from public.create_takeoff_manual_poste(pg_temp.f(10), pg_temp.f(21), pg_temp.f(1),
  pg_temp.f(1011), 1, pg_temp.f(620), repeat('d', 64), pg_temp.f(420), pg_temp.entries_b(420)) c$$, '42501',
  'TAKEOFF_ITEM_LIST_FORBIDDEN', 'nor to the other company''s affaire in the first''s name');
select throws_ok($$select c.item_id from public.create_takeoff_manual_poste(pg_temp.f(10), pg_temp.f(20), pg_temp.f(1),
  pg_temp.f(1011), 2, pg_temp.f(621), repeat('d', 64), pg_temp.f(421), pg_temp.entries_at(2, 421, 'ml', 3)) c$$, 'P0002',
  'TAKEOFF_MANUAL_POSTE_JOB_NOT_FOUND', 'the other company''s analysis is not found in the first''s affaire');
select throws_ok($$select c.item_id from public.create_takeoff_manual_poste(pg_temp.f(11), pg_temp.f(21), pg_temp.f(1),
  pg_temp.f(1001), 1, pg_temp.f(622), repeat('d', 64), pg_temp.f(422), pg_temp.entries_b(422)) c$$, 'P0002',
  'TAKEOFF_MANUAL_POSTE_JOB_NOT_FOUND', 'nor the first''s analysis in the other''s affaire');
select results_eq($$select pg_temp.company(10), pg_temp.company(11)$$, $$values (array[3, 5], array[1, 1])$$,
  'no crossing wrote anything, in either company');
select results_eq($$select c.item_id, c.revision from public.create_takeoff_manual_poste(pg_temp.f(11), pg_temp.f(21), pg_temp.f(1),
  pg_temp.f(1011), 1, pg_temp.f(623), repeat('d', 64), pg_temp.f(423), pg_temp.entries_b(423)) c$$,
  $$values (pg_temp.f(423), 2)$$, 'the member adds a poste in metres to the other company''s affaire, in its name');
select results_eq($$select a.tenant_id, a.project_id, a.job_id, a.outcome from public.takeoff_item_answers a
  where a.item_id = pg_temp.f(423)$$, $$values (pg_temp.f(11), pg_temp.f(21), pg_temp.f(1011), 'uncertain'::text)$$,
  'its manual answer is the other company''s, in its own analysis');
select results_eq($$select pg_temp.company(10), pg_temp.company(11)$$, $$values (array[3, 5], array[2, 2])$$,
  'the first company''s postes and answers are untouched');
select throws_ok($$select * from pg_temp.create_(1, 611, 411, 2, 1001, pg_temp.entries_at(2, 411, 'Ft', 3))$$, '22023',
  'TAKEOFF_MANUAL_POSTE_UNIT', 'a lump sum is still refused');
select is(pg_temp.written(), array[2, 3, 5], 'neither wrote anything');
create temp table measured as select * from pg_temp.create_(1, 610, 410, 2, 1001, pg_temp.entries_at(2, 410, 'ml', 3),
  repeat('d', 64));
select results_eq($$select item_id, revision, replayed from measured$$, $$values (pg_temp.f(410), 3, false)$$,
  'a poste in metres is added in the affaire''s company, by its owner');
select results_eq($$select pg_temp.company(10), pg_temp.company(11)$$, $$values (array[4, 6], array[2, 2])$$,
  'in the first company only');
select results_eq($$select a.job_id, a.origin, a.outcome, a.quantity, a.reason_code, a.reasons #>> '{0,text}'
  from public.takeoff_item_answers a where a.id = (select answer_id from measured)$$,
  $$values (pg_temp.f(1001), 'manual'::text, 'uncertain'::text, null::numeric, 'MANUAL_POSTE'::text,
    'Poste ajouté à la main sur ce plan : sa quantité vient de ses tracés retenus ou d’une saisie.'::text)$$,
  'its manual answer: uncertain, without a quantity, its retained tracés or an entry named as what gives it');
select is(private.takeoff_count_mark_summary((select answer_id from measured)) ->> 'quantity', null,
  'no count marks give it a quantity');
select results_eq($$select item_id, revision from pg_temp.create_(1, 612, 412, 3, 1001, pg_temp.entries_at(3, 412, 'm²', 4),
  repeat('e', 64))$$, $$values (pg_temp.f(412), 4)$$, 'a poste in m² is added too');
select is((select a.reasons #>> '{0,text}' from public.takeoff_item_answers a where a.item_id = pg_temp.f(300)
  and a.job_id = pg_temp.f(1001)), null, 'a reading''s reasons are unchanged');
select is((select count(*)::integer from public.takeoff_item_answers a where a.item_id = pg_temp.f(300) and a.origin = 'manual'),
  0, 'and no reading became manual');
select results_eq($$select private.takeoff_hand_measure_unit(u) from unnest(array['m', 'ML', 'm²', 'M2', 'km', 'Ft', 'u', 'kg', null]) u$$,
  $$values (true), (true), (true), (true), (true), (false), (false), (false), (false)$$,
  'the units measured by hand: the metric lengths and the square metre');

-- 8. An entry on plan-a computed from the gaine's tracés (410, in ml), under what it saw of them.
grant select on measured to authenticated;
create function pg_temp.traced(actor integer, intent integer, id integer, page integer, seen integer) returns jsonb
language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.sign_in(actor);
  set local role authenticated;
  answer := public.edit_takeoff_plan_traces(pg_temp.f(20), jsonb_build_object('command_version', 1, 'intent_key', pg_temp.f(intent),
    'page', jsonb_build_object('plan_logical_id', pg_temp.f(100), 'plan_file_id', pg_temp.f(100),
      'plan_generation', 'generation-fictive-1', 'plan_content_sha256', pg_temp.digest(pg_temp.f(100)), 'page', page,
      'geometry', pg_temp.geometry()),
    'seen_revision', seen, 'gestures', jsonb_build_array(jsonb_build_object('type', 'add', 'id', pg_temp.f(id),
      'item_id', pg_temp.f(410), 'kind', 'length', 'origin', 'hand', 'points', '[{"x": 0.1, "y": 0.25}, {"x": 0.9, "y": 0.25}]'::jsonb))));
  reset role;
  return answer;
end;
$$;
-- What an entry saw: every page of plan-a's copy that has tracés, with its revision (as the screen reads them).
create function pg_temp.seen() returns jsonb language sql stable as $$
  select jsonb_build_object('plan_content_sha256', pg_temp.digest(pg_temp.f(100)), 'pages', coalesce((select jsonb_agg(
      jsonb_build_object('page', c.page, 'revision', s.revision) order by c.page)
    from public.takeoff_count_pages c join public.takeoff_plan_trace_page_states s on s.page_id = c.id
    where c.project_id = pg_temp.f(20) and c.plan_logical_id = pg_temp.f(100) and c.plan_content_sha256 = pg_temp.digest(pg_temp.f(100))),
    '[]'::jsonb))
$$;
create function pg_temp.entry(intent integer, seen jsonb, scope text default 'plan') returns jsonb language sql stable as $$
  select jsonb_build_object('command_version', 1, 'intent_key', pg_temp.f(intent), 'gesture', 'enter_quantity',
    'scope', case scope when 'plan' then jsonb_build_object('kind', 'plan', 'plan_logical_id', pg_temp.f(100))
      else '{"kind": "affaire"}'::jsonb end,
    'targets', jsonb_build_array(jsonb_build_object('item_id', pg_temp.f(410), 'entry_revision', 0,
      'answers', jsonb_build_array(jsonb_build_object('answer_id', (select answer_id from measured), 'decision_revision', 0,
        'entry_revision', 0)))),
    'apply', jsonb_build_array(pg_temp.f(410)), 'skipped', '[]'::jsonb,
    'values', jsonb_build_array(jsonb_build_object('item_id', pg_temp.f(410), 'quantity', 12, 'unit', 'ml')),
    'entry', jsonb_build_object('category', 'documented_calculation', 'note', 'Calcul fictif.'), 'traces_seen', seen)
$$;
create function pg_temp.enter(command jsonb) returns jsonb language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.sign_in(1);
  set local role authenticated;
  answer := public.review_takeoff_items(pg_temp.f(10), pg_temp.f(20), command);
  reset role;
  return answer;
end;
$$;
create function pg_temp.entered() returns integer language sql stable as $$
  select count(*)::integer from public.takeoff_item_entries where item_id = pg_temp.f(410)
$$;
select is(pg_temp.traced(1, 810, 811, 2, 0) ->> 'outcome', 'applied', 'the owner traces the gaine on page 2');
create temp table announced as select pg_temp.seen() as seen;
select is((select seen -> 'pages' from announced), '[{"page": 2, "revision": 1}]'::jsonb, 'the entry sees page 2 at revision 1');
-- A colleague (the admin) traces it on page 7 between what the entry saw and its write.
select is(pg_temp.traced(4, 812, 813, 7, 0) ->> 'outcome', 'applied', 'an admin traces it on page 7 meanwhile');
select throws_ok($$select pg_temp.enter(pg_temp.entry(820, (select seen from announced)))$$, '40001',
  'TAKEOFF_ITEM_REVIEW_TRACES_CHANGED', 'the entry computed before is refused: a page of tracés was added');
select throws_ok($$select pg_temp.enter(pg_temp.entry(821, pg_temp.seen() || '{"changed": true}'))$$, '40001',
  'TAKEOFF_ITEM_REVIEW_TRACES_CHANGED', 'as is one the server found changed (its totals)');
select is(pg_temp.entered(), 0, 'nothing is written');
select throws_ok($$select pg_temp.enter(pg_temp.entry(822, pg_temp.seen(), 'affaire'))$$, '22023', 'TAKEOFF_ITEM_REVIEW_INVALID',
  'the precondition goes with an entry on a plan only');
select throws_ok($$select pg_temp.enter(pg_temp.entry(823, jsonb_build_object('plan_content_sha256', pg_temp.digest(pg_temp.f(100)),
  'pages', '[{"page": 0, "revision": 1}]'::jsonb)))$$, '22023', 'TAKEOFF_ITEM_REVIEW_INVALID', 'a page out of range is invalid');
select throws_ok($$select pg_temp.enter(pg_temp.entry(824, pg_temp.seen() || '{"extra": 1}'))$$, '22023',
  'TAKEOFF_ITEM_REVIEW_INVALID', 'so is a key it does not know');
-- Tracés of another copy of plan-a (one with no tracé, its pages none), the entry on the answer of this copy: a total read
-- on one copy is never written on the answer of another.
select throws_ok($$select pg_temp.enter(pg_temp.entry(837, jsonb_build_object('plan_content_sha256', repeat('e', 64),
  'pages', '[]'::jsonb)))$$, '40001', 'TAKEOFF_ITEM_REVIEW_TRACES_OTHER_COPY',
  'an entry computed from the tracés of another copy than its answer''s is refused');
-- The readings page 2's scale is chosen among, by their fingerprint: a reading of the page by an analysis without an
-- estimate version, then a second analysis' reading once it finishes, a calibration check added to it, then 55 more
-- readings. Same pages, same revisions, the same gross length: refused each time the readings differ from those seen.
create function pg_temp.read_as(fingerprint text) returns jsonb language sql stable as $$
  select jsonb_set(pg_temp.seen(), '{pages}', (select jsonb_agg(case when p.value ->> 'page' = '2'
    then p.value || jsonb_build_object('readings_sha256', fingerprint) else p.value end order by (p.value ->> 'page')::integer)
    from jsonb_array_elements(pg_temp.seen() -> 'pages') p(value)))
$$;
-- The fingerprint of « id:head » pairs as the server writes it: sorted by code point, joined by commas, SHA-256 in hex.
create function pg_temp.prints(keys text[]) returns text language sql immutable as $$
  select encode(sha256(convert_to(coalesce((select string_agg(k, ',' order by k collate "C") from unnest(keys) k), ''),
    'UTF8')), 'hex')
$$;
select is(pg_temp.prints('{}'), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'no reading: the SHA-256 of the empty string, the server''s');
select is(pg_temp.prints(array[pg_temp.f(830) || ':' || repeat('c', 64)]),
  'ba68180ae4668db7262efe7affc0428d84f5c603dbf718d56b28676e68e816e4', 'one reading: the server''s literal');
-- The readings the member reads are those of the vector pages' read rule (can_access_takeoff_child): plan-a's analysis
-- (1001), of the affaire without an estimate version, and a second one (1004) tied to an estimate version, still
-- processing (no candidate until it finishes). Each vector page belongs to a result of its analysis, as the rule asks.
select is((select status in ('completed', 'applied') and estimate_version_id is null from public.takeoff_jobs
  where id = pg_temp.f(1001)), true, 'plan-a''s analysis is finished and has no estimate version');
set local session_replication_role = replica;
insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, calc_engine_version, title,
  sale_coefficient_fo, sale_coefficient_mo, gross_ht_cents, discount_applied_cents, commercial_rounding_cents)
values (pg_temp.f(840), pg_temp.f(10), pg_temp.f(20), 1, 'draft', 3, 'Version fictive', 1, 1, 0, 0, 0);
insert into public.takeoff_launch_requests select (jsonb_populate_record(r, jsonb_build_object('id', pg_temp.f(512),
  'intent_key', pg_temp.f(513)))).* from public.takeoff_launch_requests r where r.id = (select launch_request_id
    from public.takeoff_jobs where id = pg_temp.f(1001));
insert into public.takeoff_jobs select (jsonb_populate_record(j, jsonb_build_object('id', pg_temp.f(1004),
  'launch_request_id', pg_temp.f(512), 'estimate_version_id', pg_temp.f(840), 'status', 'processing',
  'analysis_outcome', null, 'analysis_finished_at', null, 'analysis_completion_event_id', null))).*
from public.takeoff_jobs j where j.id = pg_temp.f(1001);
insert into public.takeoff_results (id, tenant_id, job_id)
values (pg_temp.f(833), pg_temp.f(10), pg_temp.f(1001)), (pg_temp.f(831), pg_temp.f(10), pg_temp.f(1004));
insert into public.takeoff_vector_pages (id, tenant_id, job_id, result_id, plan_file_id, source_page, reading, schema_version)
values (pg_temp.f(832), pg_temp.f(10), pg_temp.f(1001), pg_temp.f(833), pg_temp.f(100), 2, '{"scale": null}', 1),
  (pg_temp.f(830), pg_temp.f(10), pg_temp.f(1004), pg_temp.f(831), pg_temp.f(100), 2, '{"scale": null}', 1);
set local session_replication_role = origin;
select is(pg_temp.prints(array[pg_temp.f(832) || ':']), '90de90a13f0d58cf56a537e1c6863294d7e825c44c7e4e082b098e8c753031a3',
  'the versionless analysis'' reading: the server''s literal (plan-traces/server.test.ts)');
-- Past the comparison, the command is decided as any other: one read on another entry revision is stale, nothing written.
select is(pg_temp.enter(jsonb_set(pg_temp.entry(829, pg_temp.read_as('90de90a13f0d58cf56a537e1c6863294d7e825c44c7e4e082b098e8c753031a3')),
  '{targets,0,entry_revision}', '5')) ->> 'outcome', 'stale',
  'the reading of an analysis without an estimate version is a candidate, as the server reads it: the comparison passes');
select throws_ok($$select pg_temp.enter(pg_temp.entry(836, pg_temp.read_as('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')))$$, '40001',
  'TAKEOFF_ITEM_REVIEW_TRACES_CHANGED', 'an entry that saw no reading of page 2 is refused: that reading counts');
set local session_replication_role = replica;
update public.takeoff_jobs set status = 'completed' where id = pg_temp.f(1004);
set local session_replication_role = origin;
select throws_ok($$select pg_temp.enter(pg_temp.entry(826, pg_temp.read_as('90de90a13f0d58cf56a537e1c6863294d7e825c44c7e4e082b098e8c753031a3')))$$, '40001',
  'TAKEOFF_ITEM_REVIEW_TRACES_CHANGED', 'once the second analysis finishes, its reading is one more: refused');
set local session_replication_role = replica;
update public.takeoff_vector_pages set calibration_check_head = repeat('c', 64) where id = pg_temp.f(830);
set local session_replication_role = origin;
select throws_ok($$select pg_temp.enter(pg_temp.entry(827, pg_temp.read_as(pg_temp.prints(array[pg_temp.f(832) || ':',
  pg_temp.f(830) || ':']))))$$, '40001', 'TAKEOFF_ITEM_REVIEW_TRACES_CHANGED',
  'one that saw it before its calibration check is refused too');
select throws_ok($$select pg_temp.enter(pg_temp.entry(828, pg_temp.read_as('tête')))$$, '22023', 'TAKEOFF_ITEM_REVIEW_INVALID',
  'a fingerprint is a digest');
select is(pg_temp.enter(jsonb_set(pg_temp.entry(834, pg_temp.read_as(pg_temp.prints(array[pg_temp.f(832) || ':',
  pg_temp.f(830) || ':' || repeat('c', 64)]))), '{targets,0,entry_revision}', '5')) ->> 'outcome', 'stale',
  'the fingerprint of the two readings as they are passes the comparison');
-- 55 more readings of page 2 by the second analysis, each of its own result: 57, the same fingerprint size.
set local session_replication_role = replica;
insert into public.takeoff_results (id, tenant_id, job_id)
select pg_temp.f(3000 + i), pg_temp.f(10), pg_temp.f(1004) from generate_series(1, 55) i;
insert into public.takeoff_vector_pages (id, tenant_id, job_id, result_id, plan_file_id, source_page, reading, schema_version,
  calibration_check_head)
select pg_temp.f(2000 + i), pg_temp.f(10), pg_temp.f(1004), pg_temp.f(3000 + i), pg_temp.f(100), 2, '{"scale": null}', 1,
  case when i % 2 = 0 then repeat(to_hex(i % 16), 64) end
from generate_series(1, 55) i;
set local session_replication_role = origin;
create function pg_temp.readings_of_page_2(last integer) returns text language sql stable as $$
  select pg_temp.prints(array[pg_temp.f(832) || ':', pg_temp.f(830) || ':' || repeat('c', 64)]
    || array(select pg_temp.f(2000 + i) || ':' || coalesce(case when i % 2 = 0 then repeat(to_hex(i % 16), 64) end, '')
      from generate_series(1, last) i))
$$;
select throws_ok($$select pg_temp.enter(pg_temp.entry(835, pg_temp.read_as(pg_temp.readings_of_page_2(54))))$$, '40001',
  'TAKEOFF_ITEM_REVIEW_TRACES_CHANGED', 'an entry that saw 56 of the 57 readings is refused: one more was published');
select is(pg_temp.entered(), 0, 'nothing is written');
create temp table written as select pg_temp.enter(pg_temp.entry(825, pg_temp.read_as(pg_temp.readings_of_page_2(55)))) as answer;
select is((select answer ->> 'outcome' from written), 'applied', 'the entry computed from the tracés as they are is written');
select results_eq($$select quantity, unit, category from public.takeoff_item_entries where item_id = pg_temp.f(410)$$,
  $$values (12::numeric, 'ml'::text, 'documented_calculation'::text)$$, 'its quantity and unit, « Calcul documenté »');
select is((select command_sha256 from public.takeoff_item_review_commands where intent_key = pg_temp.f(825)),
  (select command_sha256 from public.takeoff_item_review_commands where intent_key = pg_temp.f(825)), 'its command is recorded');
select is(pg_temp.traced(4, 814, 815, 7, 1) ->> 'outcome', 'applied', 'another tracé after the write');
select is(pg_temp.enter(pg_temp.entry(825, (select seen from announced))) ->> 'replayed', 'true',
  'the same command again answers its receipt, whatever the tracés became and whatever it says it saw');
select is(pg_temp.entered(), 1, 'one entry');
select is(has_function_privilege(role_name, 'private.takeoff_item_review_traces_seen(uuid, uuid, jsonb)', 'EXECUTE'), false,
  'the comparison is the review''s own: ' || role_name || ' cannot call it')
from unnest(array['authenticated', 'service_role', 'anon']) as role_name;
set local session_replication_role = replica;
delete from public.takeoff_vector_pages where id in (pg_temp.f(830), pg_temp.f(832))
  or id in (select pg_temp.f(2000 + i) from generate_series(1, 55) i);
delete from public.takeoff_results where id in (pg_temp.f(831), pg_temp.f(833))
  or id in (select pg_temp.f(3000 + i) from generate_series(1, 55) i);
delete from public.takeoff_jobs where id = pg_temp.f(1004);
delete from public.takeoff_launch_requests where id = pg_temp.f(512);
delete from public.estimate_versions where id = pg_temp.f(840);
set local session_replication_role = origin;

delete from public.tenant_memberships where tenant_id = pg_temp.f(11) and user_id = pg_temp.f(1);
-- The later sections read the list at revision 4.

-- Reuse an existing poste on another sheet. No new list revision, reading replacement or assumed quantity.
select is(has_function_privilege(role_name, 'public.use_takeoff_poste_on_plan(uuid,uuid,uuid,uuid,uuid,integer)', 'EXECUTE'),
  role_name = 'service_role', 'reuse is server-only: ' || role_name)
  from unnest(array['anon', 'authenticated', 'service_role']) role_name;
create function pg_temp.reuse(actor integer, job integer, item integer, rev integer)
returns table (item_id uuid, answer_id uuid, revision integer, replayed boolean) language sql as $$
  select * from public.use_takeoff_poste_on_plan(pg_temp.f(10), pg_temp.f(20), pg_temp.f(actor),
    pg_temp.f(job), pg_temp.f(item), rev)
$$;
select throws_ok($$select * from pg_temp.reuse(2, 1002, 412, 4)$$, '42501', 'TAKEOFF_ITEM_LIST_FORBIDDEN', 'non-owner');
select throws_ok($$select * from pg_temp.reuse(1, 1011, 412, 4)$$, 'P0002', 'TAKEOFF_MANUAL_POSTE_JOB_NOT_FOUND', 'another tenant');
select throws_ok($$select * from pg_temp.reuse(1, 1002, 412, 3)$$, '40001', 'TAKEOFF_ITEM_LIST_STALE', 'changed list');
select throws_ok($$select * from pg_temp.reuse(1, 1002, 423, 4)$$, '40001', 'TAKEOFF_ITEM_LIST_STALE', 'foreign item');
select results_eq($$select item_id, revision, replayed from pg_temp.reuse(1, 1002, 412, 4)$$,
  $$values (pg_temp.f(412), 4, false)$$, 'the same surface on the second plan');
select results_eq($$select answer_id, replayed from pg_temp.reuse(1, 1002, 412, 4)$$,
  $$select a.id, true from public.takeoff_item_answers a where a.item_id = pg_temp.f(412) and a.job_id = pg_temp.f(1002)$$,
  'a retry reopens the same answer');
select results_eq($$select a.plan_logical_id, a.quantity, a.searched_pages, a.reason_code from public.takeoff_item_answers a
  where a.item_id = pg_temp.f(412) and a.job_id = pg_temp.f(1002)$$,
  $$values (pg_temp.f(101), null::numeric, array[2,7], 'MANUAL_POSTE'::text)$$, 'one empty answer on the correct sheet');
select is((select max(revision) from public.takeoff_list_revisions where project_id = pg_temp.f(20)), 4, 'list unchanged');

-- So does any other poste of the list: one of the DPGF that no analysis of this plan read, one kept from a reading's finds.
savepoint any_poste;
set local session_replication_role = replica;
insert into public.takeoff_list_items (id, tenant_id, project_id, origin_kind, created_in_revision, created_by)
values (pg_temp.f(431), pg_temp.f(10), pg_temp.f(20), 'dpgf', 1, pg_temp.f(1));
insert into public.takeoff_list_revision_entries (revision_id, tenant_id, project_id, item_id, position, source_key, label,
  expected_unit, origin_kind, origin, reference_quantity)
select r.id, r.tenant_id, r.project_id, pg_temp.f(431), r.item_count, 'dpgf:siphon', 'Siphon de sol (fictif)', 'u', 'dpgf',
  '{"kind":"dpgf"}', 4 from public.takeoff_list_revisions r where r.project_id = pg_temp.f(20) and r.revision = 4;
update public.takeoff_list_revisions set item_count = item_count + 1 where project_id = pg_temp.f(20) and revision = 4;
insert into public.takeoff_list_item_sources (tenant_id, project_id, source_key, item_id, kind, accepted_in_revision, accepted_by)
values (pg_temp.f(10), pg_temp.f(20), 'dpgf:siphon', pg_temp.f(431), 'origin', 1, pg_temp.f(1));
update public.takeoff_item_answer_publications set unlisted_findings =
  '[{"page":2,"designation":"Gaine de ventilation","evidence":"GV fictive"}]' where job_id = pg_temp.f(1001);
set local session_replication_role = origin;
select results_eq($$select item_id, revision, replayed from pg_temp.reuse(1, 1002, 431, 4)$$,
  $$values (pg_temp.f(431), 4, false)$$, 'a poste of the DPGF, on a plan no analysis read it on');
select results_eq($$select answer_id, replayed from pg_temp.reuse(1, 1002, 431, 4)$$,
  $$select a.id, true from public.takeoff_item_answers a where a.item_id = pg_temp.f(431)$$, 'its one answer, on a retry');
select results_eq($$select a.plan_logical_id, a.outcome, a.quantity, a.reason_code, a.origin from public.takeoff_item_answers a
  where a.item_id = pg_temp.f(431)$$,
  $$values (pg_temp.f(101), 'uncertain'::text, null::numeric, 'MANUAL_POSTE'::text, 'manual'::text)$$,
  'empty: the quantity of the DPGF is not taken for a measure');
select is((select max(revision) from public.takeoff_list_revisions where project_id = pg_temp.f(20)), 4, 'the list is unchanged');
select lives_ok($$select * from public.add_takeoff_finds_to_list(pg_temp.f(10), pg_temp.f(20), pg_temp.f(1), 4, pg_temp.f(690),
  repeat('7', 64), pg_temp.entries_at(4, 430, 'u', 5), jsonb_build_array(jsonb_build_object('job_id', pg_temp.f(1001),
    'finding_index', 0, 'item_id', pg_temp.f(430))))$$, 'a find of the first plan''s reading joins the list');
select results_eq($$select item_id, revision, replayed from pg_temp.reuse(1, 1001, 430, 5)$$,
  $$values (pg_temp.f(430), 5, false)$$, 'it is taken to the plan it was found on');
select results_eq($$select answer_id, replayed from pg_temp.reuse(1, 1001, 430, 5)$$,
  $$select a.id, true from public.takeoff_item_answers a where a.item_id = pg_temp.f(430)$$, 'its one answer, on a retry');
select is((select count(*)::integer from public.takeoff_find_decisions where item_id = pg_temp.f(430) and undone_at is null), 1,
  'the find stays decided');
select is((select refusal from private.takeoff_manual_poste_removal_facts(pg_temp.f(10), pg_temp.f(20), pg_temp.f(430))),
  'TAKEOFF_POSTE_REMOVAL_NOT_MANUAL', 'and the poste is still not one to remove');
rollback to savepoint any_poste;

-- A plan sent takes no poste: bound to an estimate version (the send's own rule), or its job applied.
set local session_replication_role = replica;
update public.takeoff_jobs set estimate_version_id = pg_temp.f(9000) where id = pg_temp.f(1002);
set local session_replication_role = origin;
select throws_ok($$select * from pg_temp.reuse(1, 1002, 412, 4)$$, '55000',
  'TAKEOFF_MANUAL_POSTE_PLAN_SENT', 'even a retry is refused once sent');
select throws_ok($$select * from pg_temp.create_(1, 602, 402, 2, 1002, pg_temp.entries(402, 'u', 0, 3))$$, '55000',
  'TAKEOFF_MANUAL_POSTE_PLAN_SENT', 'a plan bound to an estimate takes no new poste');
set local session_replication_role = replica;
update public.takeoff_jobs set estimate_version_id = null, status = 'applied' where id = pg_temp.f(1002);
set local session_replication_role = origin;
select throws_ok($$select * from pg_temp.create_(1, 602, 402, 2, 1002, pg_temp.entries(402, 'u', 0, 3))$$, '55000',
  'TAKEOFF_MANUAL_POSTE_PLAN_SENT', 'nor does a plan already sent to an estimate');

-- Only the plan's current analysis takes a poste: not one whose copy of the plan was replaced, nor one a later analysis
-- of the same plan followed.
update public.plan_files set metadata = metadata || '{"intake_cleanup_pending": "true"}'::jsonb where id = pg_temp.f(100);
select throws_ok($$select * from pg_temp.create_(1, 603, 403, 2, 1001, pg_temp.entries(403, 'u', 0, 3))$$, '55000', 'TAKEOFF_MANUAL_POSTE_SUPERSEDED', 'an analysis of a replaced copy takes no poste');
update public.plan_files set metadata = metadata - 'intake_cleanup_pending' where id = pg_temp.f(100);
set local session_replication_role = replica;
insert into public.takeoff_launch_requests select (jsonb_populate_record(r, jsonb_build_object('id', pg_temp.f(510),
  'intent_key', pg_temp.f(511)))).* from public.takeoff_launch_requests r where r.id = (select launch_request_id
    from public.takeoff_jobs where id = pg_temp.f(1001));
insert into public.takeoff_jobs select (jsonb_populate_record(j, jsonb_build_object('id', pg_temp.f(1003),
  'launch_request_id', pg_temp.f(510), 'created_at', clock_timestamp() + interval '1 second'))).*
from public.takeoff_jobs j where j.id = pg_temp.f(1001);
set local session_replication_role = origin;
-- What the screen reads before it offers « Nouveau poste »: the same rule, for the member of the session.
create function pg_temp.allowed(job integer) returns boolean language sql as $$
  select public.read_takeoff_manual_poste_allowed(pg_temp.f(10), pg_temp.f(20), pg_temp.f(job))
$$;
grant execute on function pg_temp.allowed(integer) to authenticated;
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.allowed(1001), true, 'a later analysis of the plan that published nothing does not supersede it');
reset role;
-- A re-reading of some items (its order names the items it asks) published since: still not a later analysis.
set local session_replication_role = replica;
insert into public.takeoff_item_answer_publications select (jsonb_populate_record(p, jsonb_build_object('job_id', pg_temp.f(1003),
  'launch_request_id', pg_temp.f(510)))).* from public.takeoff_item_answer_publications p where p.job_id = pg_temp.f(1001);
update public.takeoff_launch_requests set manifest = jsonb_set(manifest, '{order,list,asked_item_ids}',
  jsonb_build_array(pg_temp.f(300))) where id = pg_temp.f(510);
set local session_replication_role = origin;
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.allowed(1001), true, 'nor does a published re-reading of some of its items');
reset role;
-- Both analyses of the plan are current: « Utiliser » opens a poste's reading from either one.
savepoint two_analyses;
set local session_replication_role = replica;
insert into public.takeoff_item_answers select (jsonb_populate_record(a, jsonb_build_object('id', pg_temp.f(950),
  'job_id', pg_temp.f(1003), 'reading_revision', a.reading_revision + 1))).* from public.takeoff_item_answers a
where a.job_id = pg_temp.f(1001) and a.item_id = pg_temp.f(300);
set local session_replication_role = origin;
select results_eq($$select answer_id, replayed from pg_temp.reuse(1, 1003, 412, 4)$$,
  $$select a.id, true from public.takeoff_item_answers a where a.item_id = pg_temp.f(412) and a.job_id = pg_temp.f(1001)$$,
  'from the re-reading, the answer of the plan''s analysis');
select results_eq($$select answer_id, replayed from pg_temp.reuse(1, 1001, 300, 4)$$, $$values (pg_temp.f(950), true)$$,
  'from the plan''s analysis, the answer of the re-reading');
-- The poste's last reading is of a copy the dossier replaced since: it is not opened, the current copy gets its own.
set local session_replication_role = replica;
update public.takeoff_item_answers set plan_file_id = pg_temp.f(109), plan_content_sha256 = repeat('c', 64)
where job_id = pg_temp.f(1001) and item_id = pg_temp.f(412);
set local session_replication_role = origin;
select results_eq($$select replayed from pg_temp.reuse(1, 1003, 412, 4)$$, $$values (false)$$, 'the outdated reading is not opened');
select results_eq($$select plan_file_id, job_id, reason_code, outcome from public.takeoff_item_answers
  where item_id = pg_temp.f(412) and reading_revision = 2$$,
  $$values (pg_temp.f(100), pg_temp.f(1003), 'MANUAL_POSTE'::text, 'uncertain'::text)$$, 'the current copy has its empty answer');
select results_eq($$select replayed from pg_temp.reuse(1, 1001, 412, 4)$$, $$values (true)$$, 'reopened from then on');
rollback to savepoint two_analyses;
-- A whole later analysis of the plan, published: the earlier one takes no poste, and the screen does not offer it.
set local session_replication_role = replica;
update public.takeoff_launch_requests set manifest = manifest #- '{order,list,asked_item_ids}' where id = pg_temp.f(510);
set local session_replication_role = origin;
select throws_ok($$select * from pg_temp.create_(1, 603, 403, 2, 1001, pg_temp.entries(403, 'u', 0, 3))$$, '55000', 'TAKEOFF_MANUAL_POSTE_SUPERSEDED',
  'an analysis a later published one of the same plan followed takes no poste');
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.allowed(1001), false, 'and the screen is told so');
reset role;
select pg_temp.sign_in(3);
set local role authenticated;
select is(pg_temp.allowed(1003), false, 'a director, who reads, is never offered it');
reset role;
-- The screen's right is the command's (the list's writer): the owner and an admin, never another engineer nor a member
-- of a suspended tenant.
create function pg_temp.allowed_as(member integer) returns boolean language plpgsql as $$
declare
  answer boolean;
begin
  perform pg_temp.sign_in(member);
  set local role authenticated;
  answer := pg_temp.allowed(1003);
  reset role;
  return answer;
end;
$$;
select results_eq($$select pg_temp.allowed_as(1), pg_temp.allowed_as(4), pg_temp.allowed_as(2)$$, $$values (true, true, false)$$,
  'the latest analysis is offered to the owner and an admin, not to another engineer');
update public.tenants set is_active = false where id = pg_temp.f(10);
select is(pg_temp.allowed_as(1), false, 'nor to the owner of a suspended tenant');
update public.tenants set is_active = true where id = pg_temp.f(10);

-- 6. A reading of another revision than its publication's is refused, as its former key refused it.
select throws_ok($$insert into public.takeoff_item_answers (tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id,
  plan_logical_id, plan_content_sha256, outcome, searched_pages, unreadable_pages, reasons, reason_code, observation_count,
  contribution_count, reading_revision, content_sha256)
  select tenant_id, project_id, job_id, (select id from public.takeoff_list_revisions where project_id = pg_temp.f(20) and revision = 2),
    pg_temp.f(400), plan_file_id, plan_logical_id, plan_content_sha256, 'not_found', searched_pages, '{}', reasons, 'NO_INDICATION',
    0, 0, 9, repeat('0', 64)
  from public.takeoff_item_answers where job_id = pg_temp.f(1001) and item_id = pg_temp.f(301)$$, '22023',
  'TAKEOFF_ANSWERS_ORDER_INVALID', 'a reading names its publication''s list revision');
select throws_ok($$insert into public.takeoff_item_answers (tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id,
  plan_logical_id, plan_content_sha256, outcome, searched_pages, unreadable_pages, reasons, reason_code, observation_count,
  contribution_count, reading_revision, content_sha256, origin)
  select tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id, plan_logical_id, plan_content_sha256, 'measured',
    searched_pages, '{}', '[]', null, 1, 1, 9, repeat('0', 64), 'manual'
  from public.takeoff_item_answers where id = pg_temp.manual()$$, '23514', null,
  'a manual answer is never a measured reading');

-- 9. With the removal of a poste added by hand (20261209172605): the poste in m² created for a tracé (412, section 7),
--    traced, is removed with its tracé; a late « Rétablir » or « Réessayer » laying a tracé on it is refused.
create function pg_temp.page_revision(number integer) returns integer language sql stable as $$
  select coalesce((select s.revision from public.takeoff_count_pages c join public.takeoff_plan_trace_page_states s on s.page_id = c.id
    where c.project_id = pg_temp.f(20) and c.plan_logical_id = pg_temp.f(100) and c.plan_content_sha256 = pg_temp.digest(pg_temp.f(100))
      and c.page = number), 0)
$$;
create function pg_temp.lay(intent integer, id integer, item integer) returns jsonb language plpgsql as $$
declare
  seen integer := pg_temp.page_revision(2);
  answer jsonb;
begin
  perform pg_temp.sign_in(1);
  set local role authenticated;
  answer := public.edit_takeoff_plan_traces(pg_temp.f(20), jsonb_build_object('command_version', 1, 'intent_key', pg_temp.f(intent),
    'page', jsonb_build_object('plan_logical_id', pg_temp.f(100), 'plan_file_id', pg_temp.f(100),
      'plan_generation', 'generation-fictive-1', 'plan_content_sha256', pg_temp.digest(pg_temp.f(100)), 'page', 2,
      'geometry', pg_temp.geometry()),
    'seen_revision', seen, 'gestures', jsonb_build_array(jsonb_build_object('type', 'add', 'id', pg_temp.f(id),
      'item_id', pg_temp.f(item), 'kind', 'surface', 'origin', 'hand',
      'points', '[{"x": 0.1, "y": 0.5}, {"x": 0.3, "y": 0.5}, {"x": 0.3, "y": 0.7}, {"x": 0.1, "y": 0.7}]'::jsonb))));
  reset role;
  return answer;
end;
$$;
create function pg_temp.remove_poste(intent integer, item integer, traces integer) returns jsonb language plpgsql as $$
declare
  expected integer := (select max(r.revision) from public.takeoff_list_revisions r where r.project_id = pg_temp.f(20));
  answer jsonb;
begin
  perform pg_temp.sign_in(1);
  set local role authenticated;
  answer := public.remove_takeoff_manual_poste(pg_temp.f(10), pg_temp.f(20), pg_temp.f(item), expected, pg_temp.f(intent), traces, 0);
  reset role;
  return answer;
end;
$$;
select is(pg_temp.lay(860, 861, 412) ->> 'outcome', 'applied', 'the poste in m² created for a tracé is traced on page 2');
select is(pg_temp.remove_poste(862, 412, 1) - 'list_revision',
  jsonb_build_object('item_id', pg_temp.f(412), 'traces', 1, 'marks', 0, 'replayed', false), 'its owner removes it with its tracé');
select is((select count(*)::integer from public.takeoff_plan_traces where item_id = pg_temp.f(412) and removed_at is null), 0,
  'no tracé of it is left');
select throws_ok($$select pg_temp.lay(863, 864, 412)$$, '55000', 'TAKEOFF_TRACES_ITEM_REMOVED',
  'a late « Rétablir » or « Réessayer » laying a tracé on it is refused');
select is((select count(*)::integer from public.takeoff_plan_traces where item_id = pg_temp.f(412) and removed_at is null), 0,
  'and writes nothing');

select * from finish();
rollback;
