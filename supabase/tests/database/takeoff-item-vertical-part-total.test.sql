-- The poste's total with its vertical part (lot 2c, migration …_takeoff_item_vertical_parts.sql), as the acceptance's
-- DPGF gap check counts it under lock (private.write_takeoff_item_review): in the affaire's scope, the plan measures plus
-- the poste's active vertical part, in one unit, each part rounded to the millionth, the strict 1 % threshold; in a plan's
-- scope, the plan's measures only.
-- 1. The shared vectors: their TypeScript twin (src/lib/takeoff/item-table-vertical-part.test.ts) reads them in this
--    file and builds the table's lines; here the arithmetic of the vectors the acceptance can meet runs on SQL's own
--    total and threshold. Keep one vector per line in the form below. `expected` is the poste's unit (« ml » when
--    absent, « » for none): a part counts only in it.
-- 2. Real acceptances on a published reading (plan 10, vertical part 2): DPGF 12 refused in the plan's scope and
--    accepted in the affaire's; DPGF 10 refused in the affaire's scope and accepted in the plan's; DPGF 10 accepted in
--    the affaire's scope once the part is withdrawn, and when the part is in another unit than the poste's. The part's
--    revision each target saw is compared with the stored one in the affaire's scope (absent: 0), none in a plan's: any
--    gesture (an acceptance, a set aside) by a selection that did not see the part is stale. The part's writer takes the
--    same review key (takeoff-item-vertical-parts-race.test.sql), so this comparison sees every part committed before.
-- Isolation justified: the gap check runs under the review command's locks on the stored facts, which a journey reaches
-- only through a whole reading. The fixture is takeoff-item-review.test.sql's. All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create temp table vertical_total_vectors as select * from jsonb_to_recordset($vectors$[
  {"position": 1, "label": "plan 10, vertical 2, DPGF 12, the affaire's scope", "scope": "affaire", "reference": 12, "plans": [{"quantity": 10, "unit": "ml", "decision": "none"}], "vertical": {"quantity": 2, "unit": "ml"}, "whole": null, "complete": true, "retained": 2, "prospect": 12, "review": false, "sql": true},
  {"position": 2, "label": "plan 10, vertical 2, DPGF 12, the plan's scope", "scope": "plan", "reference": 12, "plans": [{"quantity": 10, "unit": "ml", "decision": "none"}], "vertical": {"quantity": 2, "unit": "ml"}, "whole": null, "complete": true, "retained": null, "prospect": 10, "review": true, "sql": true},
  {"position": 3, "label": "plan 10, vertical 2, DPGF 10, the affaire's scope", "scope": "affaire", "reference": 10, "plans": [{"quantity": 10, "unit": "ml", "decision": "none"}], "vertical": {"quantity": 2, "unit": "ml"}, "whole": null, "complete": true, "retained": 2, "prospect": 12, "review": true, "sql": true},
  {"position": 4, "label": "plan 10, vertical 2, DPGF 10, the plan's scope", "scope": "plan", "reference": 10, "plans": [{"quantity": 10, "unit": "ml", "decision": "none"}], "vertical": {"quantity": 2, "unit": "ml"}, "whole": null, "complete": true, "retained": null, "prospect": 10, "review": false, "sql": true},
  {"position": 5, "label": "two plans accepted: the part added once", "scope": "affaire", "reference": 12, "plans": [{"quantity": 6, "unit": "ml", "decision": "accepted"}, {"quantity": 4, "unit": "ml", "decision": "accepted"}], "vertical": {"quantity": 2, "unit": "ml"}, "whole": null, "complete": true, "retained": 12, "prospect": 12, "review": false, "sql": true},
  {"position": 6, "label": "the part alone, no plan asked", "scope": "affaire", "reference": 2, "plans": [], "vertical": {"quantity": 2, "unit": "ml"}, "whole": null, "complete": false, "retained": 2, "prospect": 2, "review": false, "sql": true},
  {"position": 7, "label": "every answer set aside: nothing counted, the part neither", "scope": "affaire", "reference": 2, "plans": [{"quantity": 10, "unit": "ml", "decision": "set_aside"}], "vertical": {"quantity": 2, "unit": "ml"}, "whole": null, "complete": true, "retained": null, "prospect": null, "review": null, "sql": false},
  {"position": 8, "label": "a plan still read: no gap judged", "scope": "affaire", "reference": 12, "plans": [{"quantity": 10, "unit": "ml", "decision": "accepted"}, {"quantity": null, "unit": "ml", "decision": "none"}], "vertical": {"quantity": 2, "unit": "ml"}, "whole": null, "complete": false, "retained": 12, "prospect": 12, "review": null, "sql": false},
  {"position": 9, "label": "a total typed for the whole affaire replaces the part", "scope": "affaire", "reference": 15, "plans": [{"quantity": 10, "unit": "ml", "decision": "none"}], "vertical": {"quantity": 2, "unit": "ml"}, "whole": {"quantity": 15, "unit": "ml", "included": true}, "complete": true, "retained": 15, "prospect": 15, "review": false, "sql": false},
  {"position": 10, "label": "an hypothesis for the whole affaire not included: nothing", "scope": "affaire", "reference": 15, "plans": [{"quantity": 10, "unit": "ml", "decision": "none"}], "vertical": {"quantity": 2, "unit": "ml"}, "whole": {"quantity": 15, "unit": "ml", "included": false}, "complete": true, "retained": null, "prospect": null, "review": null, "sql": false},
  {"position": 11, "label": "another unit than the plans': no total", "scope": "affaire", "expected": "u", "reference": 12, "plans": [{"quantity": 10, "unit": "ml", "decision": "accepted"}], "vertical": {"quantity": 2, "unit": "u"}, "whole": null, "complete": true, "retained": null, "prospect": null, "review": null, "sql": false},
  {"position": 12, "label": "exactly 1 % above the DPGF", "scope": "affaire", "reference": 100, "plans": [{"quantity": 99, "unit": "ml", "decision": "none"}], "vertical": {"quantity": 2, "unit": "ml"}, "whole": null, "complete": true, "retained": 2, "prospect": 101, "review": false, "sql": true},
  {"position": 13, "label": "just beyond 1 %", "scope": "affaire", "reference": 100, "plans": [{"quantity": 99, "unit": "ml", "decision": "none"}], "vertical": {"quantity": 2.001, "unit": "ml"}, "whole": null, "complete": true, "retained": 2.001, "prospect": 101.001, "review": true, "sql": true},
  {"position": 14, "label": "parts rounded to the millionth each", "scope": "affaire", "reference": 10, "plans": [{"quantity": 9.0000004, "unit": "ml", "decision": "none"}], "vertical": {"quantity": 1, "unit": "ml"}, "whole": null, "complete": true, "retained": 1, "prospect": 10, "review": false, "sql": true},
  {"position": 15, "label": "the poste's unit changed since the part: the part counts nothing", "scope": "affaire", "expected": "m", "reference": 10, "plans": [{"quantity": 10, "unit": "m", "decision": "none"}], "vertical": {"quantity": 2, "unit": "ml"}, "whole": null, "complete": true, "retained": null, "prospect": 10, "review": false, "sql": true},
  {"position": 16, "label": "a poste without an expected unit counts no part", "scope": "affaire", "expected": "", "reference": 10, "plans": [{"quantity": 10, "unit": "ml", "decision": "none"}], "vertical": {"quantity": 2, "unit": "ml"}, "whole": null, "complete": true, "retained": null, "prospect": 10, "review": false, "sql": true},
  {"position": 17, "label": "a part whose unit has no letter nor digit counts nothing", "scope": "affaire", "expected": "", "reference": 10, "plans": [{"quantity": 10, "unit": "ml", "decision": "none"}], "vertical": {"quantity": 2, "unit": "—"}, "whole": null, "complete": true, "retained": null, "prospect": 10, "review": false, "sql": true}
]$vectors$::jsonb) as v(position integer, label text, scope text, expected text, reference numeric, plans jsonb, vertical jsonb, whole jsonb,
  complete boolean, retained numeric, prospect numeric, review boolean, sql boolean);
select is(private.takeoff_quantity_requires_review(v.reference, private.takeoff_item_total(array(
    select (p ->> 'quantity')::numeric from jsonb_array_elements(v.plans) p where p ->> 'decision' <> 'set_aside'
    union all select (v.vertical ->> 'quantity')::numeric where v.scope = 'affaire'
      and private.takeoff_unit_token(v.vertical ->> 'unit') <> ''
      and private.takeoff_unit_token(v.vertical ->> 'unit') = private.takeoff_unit_token(coalesce(v.expected, 'ml'))))), v.review,
  format('vector %s: %s', v.position, v.label))
from vertical_total_vectors v where v.sql order by v.position;
select is(private.takeoff_item_total(array(
    select (p ->> 'quantity')::numeric from jsonb_array_elements(v.plans) p where p ->> 'decision' <> 'set_aside'
    union all select (v.vertical ->> 'quantity')::numeric where v.scope = 'affaire'
      and private.takeoff_unit_token(v.vertical ->> 'unit') <> ''
      and private.takeoff_unit_token(v.vertical ->> 'unit') = private.takeoff_unit_token(coalesce(v.expected, 'ml')))), v.prospect,
  format('vector %s: the total the acceptance compares', v.position))
from vertical_total_vectors v where v.sql order by v.position;

create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('d5c40000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.host() returns text language sql immutable as $$ select 'urn:uuid:d5c40000-0000-4000-8000-000000000099' $$;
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
select pg_temp.f(n), 'vertical-gap-' || n || '@example.test', '{}'::jsonb, now() from generate_series(1, 5) as n;
update public.tenant_memberships set is_default = false where user_id::text like 'd5c40000-%';
insert into public.tenants (id, name, slug) values (pg_temp.f(10), 'Revue de postes (fictif)', 'vertical-gap-test'),
  (pg_temp.f(11), 'Autre entreprise (fictive)', 'vertical-gap-other-test');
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

-- The lists: affaire 20 has four items (lavabo 300, vanne 301, baignoire 302, douche 303) in its revision 310; affaire 22 one item
-- (320) in its revision 330. Written as the list's function stores them (its digest is fictional: the seal compares it).
set local session_replication_role = replica;
insert into public.takeoff_list_items (id, tenant_id, project_id, origin_kind, created_in_revision, created_by) values
  (pg_temp.f(300), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(301), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(302), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(303), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(320), pg_temp.f(10), pg_temp.f(22), 'manual', 1, pg_temp.f(1));
insert into public.takeoff_list_revisions (id, tenant_id, project_id, revision, cause, sources, item_count, content_sha256,
  gesture_sha256, intent_key, created_by) values
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), 1, 'item_added', '{}', 4, repeat('1', 64), repeat('a', 64), pg_temp.f(311), pg_temp.f(1)),
  (pg_temp.f(330), pg_temp.f(10), pg_temp.f(22), 1, 'item_added', '{}', 1, repeat('2', 64), repeat('b', 64), pg_temp.f(331), pg_temp.f(1));
insert into public.takeoff_list_revision_entries (revision_id, tenant_id, project_id, item_id, position, source_key, label,
  expected_unit, origin_kind, origin) values
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(300), 0, 'manual:lavabo', 'Chute (fictive)', 'u', 'manual', '{"kind":"manual"}'),
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(301), 1, 'manual:vanne', 'Colonne (fictive)', 'u', 'manual', '{"kind":"manual"}'),
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(302), 2, 'manual:baignoire', 'Gaine (fictive)', 'u', 'manual', '{"kind":"manual"}'),
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(303), 3, 'manual:douche', 'Descente (fictive)', 'u', 'manual', '{"kind":"manual"}'),
  (pg_temp.f(330), pg_temp.f(10), pg_temp.f(22), pg_temp.f(320), 0, 'manual:wc', 'WC (fictif)', 'u', 'manual', '{"kind":"manual"}');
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
  select jsonb_build_object('id', pg_temp.f(n), 'designation', 'Chute (fictive)', 'quantity', quantity, 'unit', unit,
    'confidence', 0.9, 'evidence', 'Repères fictifs', 'source_file_name', 'plan-1.pdf', 'source_page', page,
    'metadata', '{}'::jsonb)
$$;
create function pg_temp.rows_(round integer) returns jsonb language sql immutable as $$
  select jsonb_build_array(pg_temp.row_(800 + 10 * round + 1, 6, 2), pg_temp.row_(800 + 10 * round + 2, 4, 7),
    pg_temp.row_(800 + 10 * round + 3, 6, 2), pg_temp.row_(800 + 10 * round + 4, 4, 7),
    pg_temp.row_(800 + 10 * round + 5, 6, 2), pg_temp.row_(800 + 10 * round + 6, 4, 7),
    pg_temp.row_(800 + 10 * round + 7, 6, 2), pg_temp.row_(800 + 10 * round + 8, 4, 7))
$$;
create function pg_temp.observation(role text, page integer, quantity numeric, unit text, item integer default null,
  chunk text default 'f1-b1') returns jsonb language sql immutable as $$
  select jsonb_build_object('page', page, 'evidence', 'Repères fictifs', 'method', 'symbol_count', 'confidence', 0.9,
    'quantity', quantity, 'unit', unit, 'measurement_basis', null, 'role', role, 'source', 'model', 'chunk_id', chunk,
    'vector_key', null, 'takeoff_item_id', case when item is null then null else pg_temp.f(item) end)
$$;
-- Four postes measured on the plan, 6 on page 2 and 4 on page 7 each (rows of the result): the chute (300), the
-- colonne (301), the gaine (302) and the descente (303).
create function pg_temp.answers(round integer) returns jsonb language sql immutable as $$
  select jsonb_build_array(
    jsonb_build_object('item_id', pg_temp.f(300), 'outcome', 'measured', 'reasons', '[]'::jsonb,
      'searched_pages', '[2, 7]'::jsonb, 'unreadable_pages', '[]'::jsonb, 'quantity', jsonb_build_object('value', 10, 'unit', 'u'),
      'candidate', null, 'observations', jsonb_build_array(
        pg_temp.observation('contribution', 2, 6, 'u', 800 + 10 * round + 1),
        pg_temp.observation('contribution', 7, 4, 'u', 800 + 10 * round + 2))),
    jsonb_build_object('item_id', pg_temp.f(301), 'outcome', 'measured', 'reasons', '[]'::jsonb,
      'searched_pages', '[2, 7]'::jsonb, 'unreadable_pages', '[]'::jsonb, 'quantity', jsonb_build_object('value', 10, 'unit', 'u'),
      'candidate', null, 'observations', jsonb_build_array(
        pg_temp.observation('contribution', 2, 6, 'u', 800 + 10 * round + 3),
        pg_temp.observation('contribution', 7, 4, 'u', 800 + 10 * round + 4))),
    jsonb_build_object('item_id', pg_temp.f(302), 'outcome', 'measured', 'reasons', '[]'::jsonb,
      'searched_pages', '[2, 7]'::jsonb, 'unreadable_pages', '[]'::jsonb, 'quantity', jsonb_build_object('value', 10, 'unit', 'u'),
      'candidate', null, 'observations', jsonb_build_array(
        pg_temp.observation('contribution', 2, 6, 'u', 800 + 10 * round + 5),
        pg_temp.observation('contribution', 7, 4, 'u', 800 + 10 * round + 6))),
    jsonb_build_object('item_id', pg_temp.f(303), 'outcome', 'measured', 'reasons', '[]'::jsonb,
      'searched_pages', '[2, 7]'::jsonb, 'unreadable_pages', '[]'::jsonb, 'quantity', jsonb_build_object('value', 10, 'unit', 'u'),
      'candidate', null, 'observations', jsonb_build_array(
        pg_temp.observation('contribution', 2, 6, 'u', 800 + 10 * round + 7),
        pg_temp.observation('contribution', 7, 4, 'u', 800 + 10 * round + 8))))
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
insert into private.takeoff_item_list_order_activation (active_from) values (now() - interval '1 minute');


-- A reading against the list, published: the four postes measured, 10 u each (rows 811 to 818).
select results_eq($$select outcome from pg_temp.launch(20, 1)$$, $$values ('admitted'::text)$$, 'a reading against the list is admitted');
select is((select job_id from public.dispatch_next_takeoff_host_job(pg_temp.host())), pg_temp.job(20, 1), 'its plan is handed');
select is(pg_temp.claim(pg_temp.job(20, 1), 901), 1, 'and claimed');
select results_eq($$select replayed, answer_count from pg_temp.publish(pg_temp.job(20, 1), 901, pg_temp.valid(), pg_temp.rows_(1))$$,
  $$values (false, 4)$$, 'and published');
-- The server evaluated the rules of its rows (none fails), as it does after a reading.
update public.takeoff_items set rules_stale = false, rules_evaluated_at = now(), rule_results = '[]'::jsonb
where job_id = pg_temp.job(20, 1);
create function pg_temp.answer(item integer) returns uuid language sql stable as $$
  select a.id from public.takeoff_item_answers a where a.item_id = pg_temp.f(item) order by a.reading_revision desc limit 1
$$;
-- A command on these items as they are now (every current answer with its decision's revision, the scope's entry's
-- revision, the vertical part's revision when the poste has one), applied to those named, with the gesture's own fields.
create function pg_temp.target(item integer) returns jsonb language sql stable as $$
  select jsonb_build_object('item_id', pg_temp.f(item),
    'entry_revision', coalesce((select e.revision from public.takeoff_item_entries e where e.item_id = pg_temp.f(item)
      and e.plan_logical_id is null), 0),
    'answers', coalesce((select jsonb_agg(jsonb_build_object('answer_id', a.id, 'decision_revision', coalesce(d.revision, 0),
        'entry_revision', coalesce(pe.revision, 0)))
      from public.takeoff_item_answers a left join public.takeoff_item_answer_decisions d on d.answer_id = a.id
      left join public.takeoff_item_entries pe on pe.item_id = a.item_id and pe.plan_logical_id = a.plan_logical_id
      where a.id = pg_temp.answer(item)), '[]'::jsonb))
    || coalesce((select jsonb_build_object('vertical_revision', v.revision) from public.takeoff_item_vertical_parts v
      where v.item_id = pg_temp.f(item)), '{}'::jsonb)
$$;
-- The same command with each target's vertical revision replaced (null: removed, as an older tab sends it).
create function pg_temp.vertical_seen(command jsonb, revision jsonb) returns jsonb language sql stable as $$
  select command || jsonb_build_object('targets', (select jsonb_agg(case when revision is null then t.value - 'vertical_revision'
      else t.value || jsonb_build_object('vertical_revision', revision) end order by t.position)
    from jsonb_array_elements(command -> 'targets') with ordinality as t(value, position)))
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

-- 2. The real acceptances. Chute 300: DPGF 12; colonne 301, gaine 302 and descente 303: DPGF 10; each a vertical part
-- of 2 slabs, in the poste's unit (u), but the descente's in « ml », a unit the poste no longer has.
set local session_replication_role = replica;
update public.takeoff_list_revision_entries set reference_quantity = case item_id when pg_temp.f(300) then 12 else 10 end
where revision_id = pg_temp.f(310) and item_id in (pg_temp.f(300), pg_temp.f(301), pg_temp.f(302), pg_temp.f(303));
set local session_replication_role = origin;
insert into public.takeoff_item_vertical_parts (tenant_id, project_id, item_id, active, revision, measure, quantity, unit, scope_kind,
  lines, verticals_count, left_out_count, register_revision, stack_revision, list_revision, set_by, set_at)
select pg_temp.f(10), pg_temp.f(20), pg_temp.f(item), true, 1, case when item = 303 then 'length' else 'slabs' end, 2,
  case when item = 303 then 'ml' else 'u' end, 'all',
  '[{"nature":"EU","material_key":"pvc","diameter_key":"ø:100","material":"PVC","diameter":"Ø100"}]'::jsonb, 4, 0, 1, 1, 1,
  pg_temp.f(1), now()
from unnest(array[300, 301, 302, 303]) as item;
-- A plan's scope counts no part and compares none: its targets carry a revision the part never had.
create function pg_temp.in_plan(command jsonb) returns jsonb language sql stable as $$
  select pg_temp.vertical_seen(command, '99'::jsonb)
    || jsonb_build_object('scope', jsonb_build_object('kind', 'plan', 'plan_logical_id', pg_temp.f(100)))
$$;
create function pg_temp.accepted(item integer) returns boolean language sql stable as $$
  select exists (select 1 from public.takeoff_item_answer_decisions d where d.answer_id = pg_temp.answer(item) and d.kind = 'accepted')
$$;
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.review(pg_temp.in_plan(pg_temp.cmd('accept_measured', 701, array[300], array[300]))) ->> 'outcome', 'stale',
  'DPGF 12, the plan''s scope: 10 against 12, refused');
select ok(not pg_temp.accepted(300), 'nothing written');
-- The part's revision is compared under the review's key (codex review of #1184): a selection that did not see the part
-- (an older tab) or saw another revision of it is stale, though 10 + 2 against 12 would be accepted; a malformed one is
-- refused.
select is(pg_temp.review(pg_temp.vertical_seen(pg_temp.cmd('accept_measured', 711, array[300], array[300]), null)) ->> 'outcome',
  'stale', 'the affaire''s scope, the part not seen: refused');
select is(pg_temp.review(pg_temp.vertical_seen(pg_temp.cmd('accept_measured', 712, array[300], array[300]), '2'::jsonb)) ->> 'outcome',
  'stale', 'the affaire''s scope, another revision of the part seen: refused');
select throws_ok(format('select pg_temp.review(%L::jsonb)',
    pg_temp.vertical_seen(pg_temp.cmd('accept_measured', 713, array[300], array[300]), '"1"'::jsonb)),
  '22023', 'TAKEOFF_ITEM_REVIEW_INVALID', 'a revision that is not a number: invalid');
select ok(not pg_temp.accepted(300), 'nothing written');
select is(pg_temp.review(pg_temp.cmd('accept_measured', 702, array[300], array[300])) ->> 'outcome', 'applied',
  'DPGF 12, the affaire''s scope: 10 + 2 against 12, accepted');
select ok(pg_temp.accepted(300), 'the chute''s answer is accepted');
select is(pg_temp.review(pg_temp.cmd('accept_measured', 703, array[301], array[301])) ->> 'outcome', 'stale',
  'DPGF 10, the affaire''s scope: 10 + 2 against 10, refused');
select ok(not pg_temp.accepted(301), 'nothing written');
select is(pg_temp.review(pg_temp.in_plan(pg_temp.cmd('accept_measured', 704, array[301], array[301]))) ->> 'outcome', 'applied',
  'DPGF 10, the plan''s scope: 10 against 10, accepted');
select ok(pg_temp.accepted(301), 'the colonne''s answer is accepted');
-- The gaine: its active part counts (10 + 2 against 10, refused); withdrawn, it counts nothing (10 against 10, accepted).
select is(pg_temp.review(pg_temp.cmd('accept_measured', 705, array[302], array[302])) ->> 'outcome', 'stale',
  'DPGF 10, the affaire''s scope, the part active: refused');
reset role;
update public.takeoff_item_vertical_parts set active = false, revision = 2 where item_id = pg_temp.f(302);
set local role authenticated;
select is(pg_temp.review(pg_temp.cmd('accept_measured', 706, array[302], array[302])) ->> 'outcome', 'applied',
  'DPGF 10, the affaire''s scope, the part withdrawn: 10 against 10, accepted');
select ok(pg_temp.accepted(302), 'the gaine''s answer is accepted');
-- The descente: its part in « ml », the poste in « u »: the part counts nothing (no unit conflict), 10 against 10.
select is(pg_temp.review(pg_temp.cmd('accept_measured', 707, array[303], array[303])) ->> 'outcome', 'applied',
  'DPGF 10, the affaire''s scope, the part in another unit than the poste''s: not counted, accepted');
select ok(pg_temp.accepted(303), 'the descente''s answer is accepted');
-- The comparison is the selection's, before any gesture's own rule: setting the colonne's answer aside too.
create function pg_temp.set_aside(item integer) returns boolean language sql stable as $$
  select exists (select 1 from public.takeoff_item_answer_decisions d where d.answer_id = pg_temp.answer(item) and d.kind = 'set_aside')
$$;
select is(pg_temp.review(pg_temp.vertical_seen(pg_temp.cmd('set_aside', 714, array[301], array[301], '{"reason":"duplicate"}'::jsonb), null))
  ->> 'outcome', 'stale', 'a set aside by a selection that did not see the part: refused');
select ok(not pg_temp.set_aside(301), 'nothing set aside');
select is(pg_temp.review(pg_temp.cmd('set_aside', 715, array[301], array[301], '{"reason":"duplicate"}'::jsonb)) ->> 'outcome', 'applied',
  'the same set aside by a selection that saw the part: applied');
select ok(pg_temp.set_aside(301), 'the colonne''s answer is set aside');
reset role;

select * from finish();
rollback;
