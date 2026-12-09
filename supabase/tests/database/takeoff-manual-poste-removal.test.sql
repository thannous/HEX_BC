-- « Supprimer ce poste » (20261209172605_takeoff_manual_poste_removal.sql): a member who writes the affaire's list removes
-- a poste added by hand, with its tracés and its marks, in one command.
-- 1. Who may call it: a member's session; the affaire's owner or admin, in the company they work in now. A director, an
--    engineer who does not own the affaire, a suspended company and a member of two companies acting from the other one
--    are refused, nothing written; the preview tells the same.
-- 2. What it refuses: a poste that is not manual (a template's, one a reading proposed, one a template's line was
--    recognised as), a quantity retained, a send of the poste itself (another poste of the same plan sent does not
--    count), a stale list, counts changed since the confirmation (a mark added first); each with its code, nothing written.
-- 3. What it writes: a list revision without the poste (« item_removed »), its tracés removed in their journal, its marks
--    removed as « not this poste » in theirs, the removal in its own; the same intention replays, another gesture under
--    the key is a conflict, a second intention finds nothing; the item table no longer shows it; no mark is restored or
--    added, no tracé laid, on the poste removed; the journal is written by the command only and read in its company only;
--    a poste marked on more readings than one marks' command may name loses every mark, as the preview counted.
-- Isolation justified: rights, refusals and a single transaction across four journals are not observable from a journey.
-- All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('d6b00000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.host() returns text language sql immutable as $$ select 'urn:uuid:d6b00000-0000-4000-8000-000000000099' $$;
create function pg_temp.selection() returns jsonb language sql immutable as $$
  select jsonb_build_object('profileId', 'profil-fictif', 'model', 'modele-fictif', 'reasoningEffort', null, 'hostId', pg_temp.host(),
    'authorizationId', 'autorisation-fictive')
$$;
create function pg_temp.sign_in(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.f(n)::text, true);
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.f(n))::text, true);
$$;

-- 1. The callers.
select is(has_function_privilege('authenticated', fn, 'EXECUTE'), true, 'a member''s session calls ' || fn)
from unnest(array['public.remove_takeoff_manual_poste(uuid, uuid, uuid, integer, uuid, integer, integer)',
  'public.read_takeoff_manual_poste_removal(uuid, uuid, uuid)']) as fn;
select is(has_function_privilege(role_name, fn, 'EXECUTE'), false, role_name || ' cannot call ' || fn)
from unnest(array['public.remove_takeoff_manual_poste(uuid, uuid, uuid, integer, uuid, integer, integer)',
  'public.read_takeoff_manual_poste_removal(uuid, uuid, uuid)', 'private.takeoff_manual_poste_removal_facts(uuid, uuid, uuid)',
  'private.takeoff_item_contributed_to_send(uuid, uuid, uuid)', 'private.takeoff_list_item_removed(uuid, uuid, uuid)'])
  as fn cross join unnest(array['anon', 'service_role']) as role_name;
select is((select array_to_string(proconfig, ',') from pg_proc where oid = fn::regprocedure), 'search_path=""',
  fn || ': empty search path')
from unnest(array['public.remove_takeoff_manual_poste(uuid, uuid, uuid, integer, uuid, integer, integer)',
  'public.read_takeoff_manual_poste_removal(uuid, uuid, uuid)']) as fn;

-- Company A (10): the engineer who owns the affaire (1), an engineer who does not (2), a director (3), an admin (4).
-- Company B (11): its admin (5). Member 6 is an admin of both, working in B.
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select pg_temp.f(n), 'poste-removal-' || n || '@example.test', '{}'::jsonb, now() from generate_series(1, 6) as n;
update public.tenant_memberships set is_default = false where user_id::text like 'd6b00000-%';
insert into public.tenants (id, name, slug) values (pg_temp.f(10), 'Entreprise A (fictive)', 'poste-removal-a-test'),
  (pg_temp.f(11), 'Entreprise B (fictive)', 'poste-removal-b-test');
update public.feature_flags set enabled = true where tenant_id in (pg_temp.f(10), pg_temp.f(11))
  and flag_key = 'TAKEOFF_MODULE_ENABLED';
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  (pg_temp.f(10), pg_temp.f(1), 'engineer', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(2), 'engineer', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(3), 'director', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(4), 'admin', true, '2020-01-01'),
  (pg_temp.f(11), pg_temp.f(5), 'admin', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(6), 'admin', false, '2020-01-01'),
  (pg_temp.f(11), pg_temp.f(6), 'admin', true, '2020-01-02');
insert into public.estimate_projects (id, tenant_id, user_id, name) values
  (pg_temp.f(20), pg_temp.f(10), pg_temp.f(1), 'Affaire de A (fictive)'),
  (pg_temp.f(21), pg_temp.f(11), pg_temp.f(6), 'Affaire de B (fictive)');
insert into public.affaire_intake_uploads (id, project_id, created_by, status)
values (pg_temp.f(30), pg_temp.f(20), pg_temp.f(1), 'ready');
insert into public.affaire_briefs (id, project_id, upload_id, status, summary, project_object, confirmed_at, confirmed_by)
values (pg_temp.f(60), pg_temp.f(20), pg_temp.f(30), 'confirme', 'Résumé fictif', 'Objet fictif', now(), pg_temp.f(1));
insert into public.plan_sets (id, tenant_id, project_id, name) values (pg_temp.f(40), pg_temp.f(10), pg_temp.f(20), 'Plans du dossier');
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
values (pg_temp.f(100), pg_temp.f(10), pg_temp.f(40), 'plan-a.pdf',
  concat_ws('/', pg_temp.f(10), pg_temp.f(40), pg_temp.f(100), 'plan-a.pdf'), 'application/pdf', 8, 9);

-- A's list (revision 1, 310): a lavabo (300), a valve (301), a check valve (303) and a vent (304) added by hand, a tap
-- from a template (302). B's list (314): one poste by hand (330).
set local session_replication_role = replica;
insert into public.takeoff_list_items (id, tenant_id, project_id, origin_kind, created_in_revision, created_by) values
  (pg_temp.f(300), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(301), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(302), pg_temp.f(10), pg_temp.f(20), 'template', 1, pg_temp.f(1)),
  (pg_temp.f(303), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(304), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(330), pg_temp.f(11), pg_temp.f(21), 'manual', 1, pg_temp.f(6));
insert into public.takeoff_list_revisions (id, tenant_id, project_id, revision, cause, sources, item_count, content_sha256,
  gesture_sha256, intent_key, created_by) values
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), 1, 'item_added', '{"kind":"manual"}', 5, repeat('1', 64), repeat('a', 64),
    pg_temp.f(311), pg_temp.f(1)),
  (pg_temp.f(314), pg_temp.f(11), pg_temp.f(21), 1, 'item_added', '{"kind":"manual"}', 1, repeat('2', 64), repeat('b', 64),
    pg_temp.f(315), pg_temp.f(6));
insert into public.takeoff_list_revision_entries (revision_id, tenant_id, project_id, item_id, position, source_key, label,
  expected_unit, origin_kind, origin) values
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(300), 0, 'manual:lavabo', 'Lavabo (fictif)', 'u', 'manual', '{"kind":"manual"}'),
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(301), 1, 'manual:vanne', 'Vanne DN32 (fictive)', 'u', 'manual', '{"kind":"manual"}'),
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(302), 2, 'template:robinet', 'Robinet (fictif)', 'u', 'template',
    '{"kind":"template"}'),
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(303), 3, 'manual:clapet', 'Clapet (fictif)', 'u', 'manual', '{"kind":"manual"}'),
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(304), 4, 'manual:purgeur', 'Purgeur (fictif)', 'u', 'manual', '{"kind":"manual"}'),
  (pg_temp.f(314), pg_temp.f(11), pg_temp.f(21), pg_temp.f(330), 0, 'manual:chute', 'Chute (fictive)', 'ml', 'manual', '{"kind":"manual"}');
insert into public.takeoff_list_item_sources (tenant_id, project_id, source_key, item_id, kind, accepted_in_revision, accepted_by)
values (pg_temp.f(10), pg_temp.f(20), 'manual:lavabo', pg_temp.f(300), 'origin', 1, pg_temp.f(1)),
  (pg_temp.f(10), pg_temp.f(20), 'manual:vanne', pg_temp.f(301), 'origin', 1, pg_temp.f(1)),
  (pg_temp.f(10), pg_temp.f(20), 'template:robinet', pg_temp.f(302), 'origin', 1, pg_temp.f(1)),
  (pg_temp.f(10), pg_temp.f(20), 'manual:clapet', pg_temp.f(303), 'origin', 1, pg_temp.f(1)),
  (pg_temp.f(10), pg_temp.f(20), 'manual:purgeur', pg_temp.f(304), 'origin', 1, pg_temp.f(1)),
  (pg_temp.f(11), pg_temp.f(21), 'manual:chute', pg_temp.f(330), 'origin', 1, pg_temp.f(6));
set local session_replication_role = origin;

-- plan-a's analysis (1001), read on its pages 2 and 7, published.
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
    'units', (select jsonb_agg(jsonb_build_object('key', 'plan:' || f.id, 'ordinal', 1, 'plans', jsonb_build_array(f.id),
      'pages', '[2, 7]'::jsonb, 'page_count', 9, 'vector_pages', 0, 'budget', jsonb_build_object('tokens', 200000, 'cost_cents', 1250)))
      from public.plan_files f where f.plan_set_id = pg_temp.f(40)),
    'plans', (select jsonb_agg(jsonb_build_object('entry_key', f.id, 'plan_file_id', f.id, 'name', f.file_name, 'logical_id', f.id,
      'intake_document_id', null, 'generation', 'generation-fictive-1', 'content_sha256', pg_temp.digest(f.id),
      'pages', '[2, 7]'::jsonb, 'page_count', 9)) from public.plan_files f where f.plan_set_id = pg_temp.f(40)),
    'coverage', jsonb_build_object('plans_retained', 1, 'plans_omitted', '[]'::jsonb), 'references', '[]'::jsonb,
    'budget', jsonb_build_object('tokens', 200000, 'cost_cents', 1250))
$$;
set local session_replication_role = replica;
insert into public.takeoff_preparations (tenant_id, project_id, revision, draft, confirmed_snapshot, confirmed_at, confirmed_by,
  updated_by)
values (pg_temp.f(10), pg_temp.f(20), 1, pg_temp.snapshot() -> 'preparation', pg_temp.snapshot(), now(), pg_temp.f(1), pg_temp.f(1));
set local session_replication_role = origin;
insert into private.takeoff_launch_activation (active_from) values (now() - interval '1 minute');
insert into private.takeoff_completion_activation (active_from) values (now() - interval '1 minute');
insert into private.takeoff_plan_dispatch_activation (active_from) values (now() - interval '1 minute');
insert into private.takeoff_item_list_order_activation (active_from) values (now() - interval '1 minute');
select results_eq($$select outcome from public.launch_manual_takeoff_plan_request(pg_temp.f(10), pg_temp.f(20), pg_temp.f(1),
    pg_temp.f(500), 'initial', null, pg_temp.host(), pg_temp.selection(), pg_temp.manifest(), pg_temp.snapshot(),
    jsonb_build_array(jsonb_build_object('id', pg_temp.f(1001), 'plan_set_id', pg_temp.f(40),
      'launch_unit_key', 'plan:' || pg_temp.f(100), 'source_file_name', 'plan-a.pdf', 'source_file_type', 'application/pdf',
      'source_file_size_bytes', 8, 'prompt_version', 'fixture', 'execution_host_id', pg_temp.host())),
    pg_temp.f(40), 1, array[pg_temp.f(100)])$$, $$values ('admitted'::text)$$, 'plan-a''s reading is admitted');
select is((select job_id from public.dispatch_next_takeoff_host_job(pg_temp.host())), pg_temp.f(1001), 'plan-a is handed');
select is((select count(*)::integer from public.claim_observed_local_takeoff_job(pg_temp.f(1001), pg_temp.f(10), pg_temp.host(),
  clock_timestamp(), pg_temp.f(901), clock_timestamp() + interval '30 minutes', 'modele-fictif', 'fixture', 'pending', 0)), 1,
  'and claimed');
select results_eq($$select p.replayed, p.answer_count from public.publish_takeoff_item_answers(pg_temp.f(1001), pg_temp.f(901),
    '2026-11-22T09:00:00Z', 'modele-fictif', 'takeoff-c-postes-v1',
    '{"schema_version": "v2", "prompt_version": "takeoff-c-postes-v1"}'::jsonb, array[2, 7],
    (select jsonb_agg(jsonb_build_object('item_id', pg_temp.f(i), 'outcome', 'not_found',
      'reasons', jsonb_build_array(jsonb_build_object('code', 'NO_INDICATION', 'by', 'model', 'text', 'Aucun indice (fictif).',
        'chunk_id', 'f1-b1')),
      'searched_pages', '[2, 7]'::jsonb, 'unreadable_pages', '[]'::jsonb, 'observations', '[]'::jsonb) order by i)
      from unnest(array[300, 301, 302, 303, 304]) i), '[]'::jsonb,
    jsonb_build_object('extracted_json', '{}'::jsonb, 'warnings', '[]'::jsonb, 'tables', '[]'::jsonb, 'provider_meta', '{}'::jsonb,
      'confidence', null, 'token_count', 10, 'cost_cents', 0, 'duration_ms', 5, 'job_duration_ms', 6, 'run_metrics', '[]'::jsonb),
    '[]'::jsonb, null) p$$, $$values (false, 5)$$, 'plan-a''s five answers are published');
set constraints all immediate;
set constraints all deferred;

-- « Siphon de sol » (400) added on plan-a by the owner: list revision 2 and its manual answer.
create temp table created as select c.* from public.create_takeoff_manual_poste(pg_temp.f(10), pg_temp.f(20), pg_temp.f(1),
  pg_temp.f(1001), 1, pg_temp.f(600), repeat('b', 64), pg_temp.f(400),
  (select jsonb_agg(jsonb_build_object('item_id', e.item_id, 'source_key', e.source_key, 'label', e.label,
      'expected_unit', e.expected_unit, 'measurement_basis', e.measurement_basis, 'qualifiers', e.qualifiers,
      'sections', e.sections, 'synonyms', e.synonyms, 'origin', e.origin, 'reference_quantity', e.reference_quantity)
      order by e.position) from public.takeoff_list_revision_entries e where e.revision_id = pg_temp.f(310))
    || jsonb_build_array(jsonb_build_object('item_id', pg_temp.f(400), 'source_key', 'manual:' || pg_temp.f(400),
      'label', 'Siphon de sol (fictif)', 'expected_unit', 'u', 'measurement_basis', null, 'qualifiers', '{}'::jsonb,
      'sections', '[]'::jsonb, 'synonyms', '[]'::jsonb, 'origin', jsonb_build_object('kind', 'manual', 'addedBy', pg_temp.f(1),
        'addedAt', '2026-12-09T08:00:00Z', 'addedInRevision', 2), 'reference_quantity', null))) c;
select results_eq($$select revision, replayed from created$$, $$values (2, false)$$, 'the poste is added in revision 2');
grant select on created to authenticated;
create function pg_temp.manual() returns uuid language sql stable as $$ select answer_id from created $$;

-- Its three marks on page 2 and two tracés there, laid by the owner.
create function pg_temp.geometry() returns jsonb language sql immutable as $$
  select jsonb_build_object('version', 1, 'view_box', jsonb_build_array(0, 0, 1190.55, 841.89), 'rotation', 0,
    'user_unit', 1, 'width', 1190.55, 'height', 841.89)
$$;
select pg_temp.sign_in(1);
set local role authenticated;
select is((public.edit_takeoff_count_marks(pg_temp.f(10), pg_temp.f(20), pg_temp.f(700),
  jsonb_build_object(pg_temp.manual()::text, 0), (select jsonb_agg(jsonb_build_object('op', 'add', 'answer_id', pg_temp.manual(),
    'key', pg_temp.f(700 + n), 'page', 2, 'x', 0.2 * n, 'y', 0.5, 'geometry', pg_temp.geometry())) from generate_series(1, 3) n))
  -> 'revisions') ->> pg_temp.manual()::text, '1', 'three marks are added to the poste');
select is(public.edit_takeoff_plan_traces(pg_temp.f(20), jsonb_build_object('command_version', 1, 'intent_key', pg_temp.f(710),
  'page', jsonb_build_object('plan_logical_id', pg_temp.f(100), 'plan_file_id', pg_temp.f(100), 'plan_generation',
    'generation-fictive-1', 'plan_content_sha256', pg_temp.digest(pg_temp.f(100)), 'page', 2, 'geometry', pg_temp.geometry()),
  'seen_revision', 0, 'gestures', (select jsonb_agg(jsonb_build_object('type', 'add', 'id', pg_temp.f(720 + n),
    'item_id', pg_temp.f(400), 'kind', 'length', 'origin', 'hand',
    'points', jsonb_build_array(jsonb_build_object('x', 0.1, 'y', 0.1 * n), jsonb_build_object('x', 0.6, 'y', 0.1 * n))))
    from generate_series(1, 2) n))) ->> 'outcome', 'applied', 'and two tracés');
reset role;

-- The calls, as a member's session makes them.
create function pg_temp.preview(member integer, item integer, tenant integer default 10, project integer default 20)
returns jsonb language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.sign_in(member);
  set local role authenticated;
  answer := public.read_takeoff_manual_poste_removal(pg_temp.f(tenant), pg_temp.f(project), pg_temp.f(item));
  reset role;
  return answer;
end;
$$;
create function pg_temp.remove_(member integer, intent integer, item integer, expected integer, traces integer, marks integer,
  tenant integer default 10, project integer default 20) returns jsonb language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.sign_in(member);
  set local role authenticated;
  answer := public.remove_takeoff_manual_poste(pg_temp.f(tenant), pg_temp.f(project), pg_temp.f(item), expected,
    pg_temp.f(intent), traces, marks);
  reset role;
  return answer;
end;
$$;
create function pg_temp.written() returns integer[] language sql stable as $$
  select array[(select count(*)::integer from public.takeoff_list_revisions where project_id = pg_temp.f(20)),
    (select count(*)::integer from public.takeoff_plan_traces where project_id = pg_temp.f(20) and removed_at is null),
    (select count(*)::integer from public.takeoff_count_mark_attributions where project_id = pg_temp.f(20) and state = 'retained'),
    (select count(*)::integer from public.takeoff_list_item_removals)]
$$;

select is(pg_temp.preview(1, 400), jsonb_build_object('item_id', pg_temp.f(400), 'label', 'Siphon de sol (fictif)',
  'list_revision', 2, 'traces', 2, 'marks', 3, 'refusal', null), 'the owner is told what the removal takes with it');
select is(pg_temp.written(), array[2, 2, 3, 0], 'two revisions, two tracés, three marks, no removal');

-- 1. The rights.
select is(pg_temp.preview(3, 400) ->> 'refusal', 'TAKEOFF_ITEM_LIST_FORBIDDEN', 'a director reads the preview, refused');
select throws_ok($$select pg_temp.remove_(3, 800, 400, 2, 2, 3)$$, '42501', 'TAKEOFF_ITEM_LIST_FORBIDDEN',
  'a director removes nothing');
select throws_ok($$select pg_temp.remove_(2, 800, 400, 2, 2, 3)$$, '42501', 'TAKEOFF_ITEM_LIST_FORBIDDEN',
  'nor does an engineer who does not own the affaire');
select throws_ok($$select pg_temp.remove_(5, 800, 400, 2, 2, 3)$$, '42501', 'TAKEOFF_ITEM_LIST_FORBIDDEN',
  'nor another company''s admin');
update public.tenants set is_active = false where id = pg_temp.f(10);
select throws_ok($$select pg_temp.remove_(1, 800, 400, 2, 2, 3)$$, '42501', 'TAKEOFF_ITEM_LIST_FORBIDDEN',
  'nor the owner of a suspended company');
update public.tenants set is_active = true where id = pg_temp.f(10);
-- A member of both companies, working in B, never removes A's poste: not in A's name, not through B, not by its identity.
select is(pg_temp.preview(6, 400), null, 'from B, the preview of A''s poste says nothing');
select throws_ok($$select pg_temp.remove_(6, 800, 400, 2, 2, 3)$$, '42501', 'TAKEOFF_ITEM_LIST_FORBIDDEN',
  'from B, A''s poste is not removed in A''s name');
select throws_ok($$select pg_temp.remove_(6, 800, 400, 2, 2, 3, 11)$$, '42501', 'TAKEOFF_ITEM_LIST_FORBIDDEN',
  'nor under B with A''s affaire');
select throws_ok($$select pg_temp.remove_(6, 800, 400, 1, 2, 3, 11, 21)$$, 'P0002', 'TAKEOFF_POSTE_REMOVAL_NOT_FOUND',
  'nor named in B''s own affaire');
select is(pg_temp.written(), array[2, 2, 3, 0], 'no refused call wrote anything');

-- 2. The refusals of the owner's command.
select is(pg_temp.preview(1, 302) ->> 'refusal', 'TAKEOFF_POSTE_REMOVAL_NOT_MANUAL', 'a template''s poste is not removable');
select throws_ok($$select pg_temp.remove_(1, 800, 302, 2, 0, 0)$$, '55000', 'TAKEOFF_POSTE_REMOVAL_NOT_MANUAL',
  'and the command refuses it');
set local session_replication_role = replica;
insert into public.takeoff_find_decisions (tenant_id, project_id, plan_logical_id, plan_file_id, plan_name, job_id,
  finding_index, page, designation, evidence, decided_by, item_id)
values (pg_temp.f(10), pg_temp.f(20), pg_temp.f(100), pg_temp.f(100), 'plan-a.pdf', pg_temp.f(1001), 0, 2, 'Vanne DN32',
  'Indice fictif', pg_temp.f(1), pg_temp.f(301));
set local session_replication_role = origin;
select throws_ok($$select pg_temp.remove_(1, 800, 301, 2, 0, 0)$$, '55000', 'TAKEOFF_POSTE_REMOVAL_NOT_MANUAL',
  'nor a poste a reading proposed (« Ouvrages repérés »)');
select throws_ok($$select pg_temp.remove_(1, 800, 400, 1, 2, 3)$$, '40001', 'TAKEOFF_ITEM_LIST_STALE',
  'a list read at another revision is stale');
select throws_ok($$select pg_temp.remove_(1, 800, 400, 2, 1, 3)$$, '40001', 'TAKEOFF_POSTE_REMOVAL_CHANGED',
  'tracés changed since the confirmation refuse');
select throws_ok($$select pg_temp.remove_(1, 800, 400, 2, 2, 2)$$, '40001', 'TAKEOFF_POSTE_REMOVAL_CHANGED',
  'so do marks');
-- A quantity entered for the poste is retained: withdrawn first.
set local session_replication_role = replica;
insert into public.takeoff_item_entries (id, tenant_id, project_id, item_id, plan_logical_id, quantity, unit, category, included,
  revision, actor_id, entered_at, command_id)
values (pg_temp.f(810), pg_temp.f(10), pg_temp.f(20), pg_temp.f(400), null, 3, 'u', 'documented_calculation', true, 1,
  pg_temp.f(1), now(), pg_temp.f(811));
set local session_replication_role = origin;
select is(pg_temp.preview(1, 400) ->> 'refusal', 'TAKEOFF_POSTE_REMOVAL_RETAINED', 'a quantity retained is said');
select throws_ok($$select pg_temp.remove_(1, 800, 400, 2, 2, 3)$$, '55000', 'TAKEOFF_POSTE_REMOVAL_RETAINED',
  'and refuses the removal');
set local session_replication_role = replica;
delete from public.takeoff_item_entries where id = pg_temp.f(810);
set local session_replication_role = origin;
select is(pg_temp.written(), array[2, 2, 3, 0], 'nothing written by a refusal');

-- A mark the marks' writer adds first (the closest sequence to a gesture that commits before the removal): the counts the
-- member confirmed changed, the removal is refused; once the mark is withdrawn, they hold again.
create function pg_temp.marks_revision() returns integer language sql stable as $$
  select coalesce((select revision from public.takeoff_count_answer_states where answer_id = pg_temp.manual()), 0)
$$;
create function pg_temp.edit_marks(member integer, intent integer, gestures jsonb) returns jsonb language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.sign_in(member);
  set local role authenticated;
  answer := public.edit_takeoff_count_marks(pg_temp.f(10), pg_temp.f(20), pg_temp.f(intent),
    jsonb_build_object(pg_temp.manual()::text, pg_temp.marks_revision()), gestures);
  reset role;
  return answer;
end;
$$;
select lives_ok($$select pg_temp.edit_marks(1, 730, jsonb_build_array(jsonb_build_object('op', 'add', 'answer_id', pg_temp.manual(),
  'key', pg_temp.f(704), 'page', 2, 'x', 0.8, 'y', 0.5)))$$, 'a fourth mark is added first');
select throws_ok($$select pg_temp.remove_(1, 800, 400, 2, 2, 3)$$, '40001', 'TAKEOFF_POSTE_REMOVAL_CHANGED',
  'the removal confirmed with three marks is refused');
select lives_ok($$select pg_temp.edit_marks(1, 731, jsonb_build_array(jsonb_build_object('op', 'remove', 'answer_id', pg_temp.manual(),
  'mark_id', (select t.mark_id from public.takeoff_count_mark_attributions t join public.takeoff_count_marks m on m.id = t.mark_id
    where t.answer_id = pg_temp.manual() order by m.x desc limit 1), 'reason', 'other', 'note', 'Ajout fictif retiré.')))$$,
  'and withdrawn');
select is(pg_temp.written(), array[2, 2, 3, 0], 'three marks again');

-- 3. The owner removes « Siphon de sol » with its two tracés and three marks.
create temp table removed as select pg_temp.remove_(1, 800, 400, 2, 2, 3) as answer;
select is((select answer from removed), jsonb_build_object('item_id', pg_temp.f(400), 'list_revision', 3, 'traces', 2,
  'marks', 3, 'replayed', false), 'the poste is removed in revision 3, with its tracés and marks');
select is(pg_temp.written(), array[3, 0, 0, 1], 'one revision more, no live tracé, no retained mark, one removal');
select results_eq($$select r.cause, r.item_count, r.created_by from public.takeoff_list_revisions r
  where r.project_id = pg_temp.f(20) and r.revision = 3$$, $$values ('item_removed'::text, 5, pg_temp.f(1))$$,
  'the revision says the removal, by the owner');
select results_eq($$select e.item_id, e.position from public.takeoff_list_revision_entries e
  join public.takeoff_list_revisions r on r.id = e.revision_id where r.project_id = pg_temp.f(20) and r.revision = 3
  order by e.position$$, $$values (pg_temp.f(300), 0), (pg_temp.f(301), 1), (pg_temp.f(302), 2), (pg_temp.f(303), 3), (pg_temp.f(304), 4)$$,
  'every other poste stays, in its order');
select is((select count(*)::integer from public.takeoff_list_revision_entries e join public.takeoff_list_revisions r
  on r.id = e.revision_id where r.project_id = pg_temp.f(20) and r.revision = 3 and not exists (
    select 1 from public.takeoff_list_revision_entries old where old.revision_id = pg_temp.f(310) and old.item_id = e.item_id
      and (to_jsonb(old) - array['revision_id', 'position']) = (to_jsonb(e) - array['revision_id', 'position']))), 0,
  'whole');
select results_eq($$select event, item_id, actor_id, revision from public.takeoff_plan_trace_events
  where project_id = pg_temp.f(20) and event = 'removed' order by ordinal$$,
  $$values ('removed'::text, pg_temp.f(400), pg_temp.f(1), 2), ('removed'::text, pg_temp.f(400), pg_temp.f(1), 2)$$,
  'the tracés'' journal says each removal, in one command of their page');
select results_eq($$select gesture, reason_code, reason_text from public.takeoff_count_mark_events
  where answer_id = pg_temp.manual() and gesture = 'remove' and reason_code = 'not_this_item'$$,
  $$values ('remove'::text, 'not_this_item'::text, 'Poste supprimé de la liste.'::text),
    ('remove'::text, 'not_this_item'::text, 'Poste supprimé de la liste.'::text),
    ('remove'::text, 'not_this_item'::text, 'Poste supprimé de la liste.'::text)$$,
  'the marks'' journal says each, as « not this poste »');
select results_eq($$select item_id, label, revision, traces_removed, marks_removed, removed_by
  from public.takeoff_list_item_removals$$,
  $$values (pg_temp.f(400), 'Siphon de sol (fictif)'::text, 3, 2, 3, pg_temp.f(1))$$, 'the removal is journaled');
select is((select count(*)::integer from public.takeoff_list_items where id = pg_temp.f(400)), 1,
  'the poste''s identity and history stay');

-- The item table reads the latest list: the poste is gone, the others stay.
select pg_temp.sign_in(1);
set local role authenticated;
select is((select count(*)::integer from public.read_takeoff_item_table(pg_temp.f(10), pg_temp.f(20),
  p_item_ids => array[pg_temp.f(400)])), 0, 'the item table no longer shows the poste');
select is((select count(*)::integer from public.read_takeoff_item_table(pg_temp.f(10), pg_temp.f(20),
  p_item_ids => array[pg_temp.f(300)])), 1, 'it still shows the lavabo');
select is((select count(*)::integer from public.takeoff_list_item_removals), 1, 'the owner reads the removal');
reset role;
select pg_temp.sign_in(6);
set local role authenticated;
select is((select count(*)::integer from public.takeoff_list_item_removals), 0, 'a member working in B reads none of A''s');
reset role;

-- No gesture on the poste removed: a mark restored or added, a tracé laid, each refused by its writer, nothing written.
select throws_ok($$select pg_temp.edit_marks(1, 732, jsonb_build_array(jsonb_build_object('op', 'restore',
  'answer_id', pg_temp.manual(), 'mark_id', (select t.mark_id from public.takeoff_count_mark_attributions t
    where t.answer_id = pg_temp.manual() and t.reason_text = 'Poste supprimé de la liste.' limit 1))))$$,
  '55000', 'TAKEOFF_MARKS_ITEM_REMOVED', 'a mark of the poste removed is never restored');
select throws_ok($$select pg_temp.edit_marks(1, 733, jsonb_build_array(jsonb_build_object('op', 'add', 'answer_id', pg_temp.manual(),
  'key', pg_temp.f(705), 'page', 2, 'x', 0.9, 'y', 0.5)))$$, '55000', 'TAKEOFF_MARKS_ITEM_REMOVED', 'nor a mark added');
create function pg_temp.lay_trace(intent integer, seen integer) returns jsonb language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.sign_in(1);
  set local role authenticated;
  answer := public.edit_takeoff_plan_traces(pg_temp.f(20), jsonb_build_object('command_version', 1, 'intent_key', pg_temp.f(intent),
    'page', jsonb_build_object('plan_logical_id', pg_temp.f(100), 'plan_file_id', pg_temp.f(100), 'plan_generation',
      'generation-fictive-1', 'plan_content_sha256', pg_temp.digest(pg_temp.f(100)), 'page', 2, 'geometry', pg_temp.geometry()),
    'seen_revision', seen, 'gestures', jsonb_build_array(jsonb_build_object('type', 'add', 'id', pg_temp.f(725),
      'item_id', pg_temp.f(400), 'kind', 'length', 'origin', 'hand',
      'points', jsonb_build_array(jsonb_build_object('x', 0.1, 'y', 0.9), jsonb_build_object('x', 0.6, 'y', 0.9))))));
  reset role;
  return answer;
end;
$$;
select throws_ok($$select pg_temp.lay_trace(734, 2)$$, '55000', 'TAKEOFF_TRACES_ITEM_REMOVED', 'nor a tracé laid');
select is(pg_temp.written(), array[3, 0, 0, 1], 'no gesture on the poste removed wrote anything');
select is((select count(*)::integer from public.takeoff_count_mark_attributions where answer_id = pg_temp.manual()
  and state in ('proposed', 'to_attribute', 'retained')), 0, 'no mark of the poste removed is active');

-- The same intention replays; another gesture under the key is a conflict; the poste is no longer there to remove.
select is(pg_temp.remove_(1, 800, 400, 2, 2, 3), jsonb_build_object('item_id', pg_temp.f(400), 'list_revision', 3,
  'traces', 2, 'marks', 3, 'replayed', true), 'the same intention answers the same removal');
select throws_ok($$select pg_temp.remove_(1, 800, 400, 3, 0, 0)$$, '23505', 'TAKEOFF_ITEM_LIST_INTENT_CONFLICT',
  'another gesture under the key is a conflict');
select throws_ok($$select pg_temp.remove_(1, 801, 400, 3, 0, 0)$$, 'P0002', 'TAKEOFF_POSTE_REMOVAL_NOT_FOUND',
  'a second intention (another tab, the closest sequence to two at once) finds no poste to remove');
select is(pg_temp.preview(1, 400) ->> 'refusal', 'TAKEOFF_POSTE_REMOVAL_NOT_FOUND', 'and the preview says so');
select is(pg_temp.written(), array[3, 0, 0, 1], 'a replay writes nothing');

-- A send counts by the poste's own contribution. plan-a is sent with only the lavabo (300) in the draft: the send by item
-- attaches the whole plan (status « applied »); today's send of the same plan left a receipt too. The lavabo is
-- protected; the check valve (303), read on the same plan but not sent, is removed; the marks and tracés of « Siphon »
-- lie on that plan sent and are no longer counted.
create temp table job_before as select status, estimate_version_id from public.takeoff_jobs where id = pg_temp.f(1001);
set local session_replication_role = replica;
insert into public.takeoff_item_send_receipts (id, tenant_id, project_id, job_id, version_id, request_id, format_version, actor_id,
  plan_sha256, version_created, write_plan, result)
values (pg_temp.f(900), pg_temp.f(10), pg_temp.f(20), pg_temp.f(1001), pg_temp.f(9000), pg_temp.f(901), 1, pg_temp.f(1),
  repeat('0', 64), false, '{}', '{}');
insert into public.takeoff_item_send_targets (id, tenant_id, project_id, version_id, item_id, breakdown, compartment_key,
  line_kind, unit_code, created_by_receipt_id)
values (pg_temp.f(902), pg_temp.f(10), pg_temp.f(20), pg_temp.f(9000), pg_temp.f(300), 'together', 'together', 'new_line', 'u',
  pg_temp.f(900));
insert into public.takeoff_send_receipts (tenant_id, project_id, job_id, request_id, format_version, actor_id, payload_hash,
  preview_fingerprint, destination, target_version_id, write_plan, result)
values (pg_temp.f(10), pg_temp.f(20), pg_temp.f(1001), pg_temp.f(903), 1, pg_temp.f(1), repeat('0', 64), repeat('0', 64), '{}',
  pg_temp.f(9000), '{}', '{}');
update public.takeoff_jobs set status = 'applied', estimate_version_id = pg_temp.f(9000) where id = pg_temp.f(1001);
set local session_replication_role = origin;
select is(pg_temp.preview(1, 300) ->> 'refusal', 'TAKEOFF_POSTE_REMOVAL_SENT', 'the lavabo sent is said sent');
select throws_ok($$select pg_temp.remove_(1, 820, 300, 3, 0, 0)$$, '55000', 'TAKEOFF_POSTE_REMOVAL_SENT',
  'and never removed');
select is(pg_temp.preview(1, 303), jsonb_build_object('item_id', pg_temp.f(303), 'label', 'Clapet (fictif)', 'list_revision', 3,
  'traces', 0, 'marks', 0, 'refusal', null), 'the check valve of the same plan, not sent, may be removed');
select is(pg_temp.remove_(1, 821, 303, 3, 0, 0) ->> 'list_revision', '4', 'and is removed');
set local session_replication_role = replica;
delete from public.takeoff_send_receipts where job_id = pg_temp.f(1001);
delete from public.takeoff_item_send_targets where id = pg_temp.f(902);
delete from public.takeoff_item_send_receipts where id = pg_temp.f(900);
update public.takeoff_jobs j set status = b.status, estimate_version_id = b.estimate_version_id from job_before b
where j.id = pg_temp.f(1001);
set local session_replication_role = origin;

-- A template applied to the affaire recognises its line as the lavabo (a continuity, the poste keeping its origin): the
-- lavabo is the template's poste now, never removed.
select is((select revision from public.record_takeoff_list_revision(pg_temp.f(10), pg_temp.f(20), pg_temp.f(1), 4,
  pg_temp.f(830), repeat('c', 64), 'proposal', '{"kind":"manual"}'::jsonb,
  (select jsonb_agg(jsonb_build_object('item_id', e.item_id,
      'source_key', case when e.item_id = pg_temp.f(300) then 'template:lavabo-gabarit' else e.source_key end,
      'label', e.label, 'expected_unit', e.expected_unit, 'measurement_basis', e.measurement_basis, 'qualifiers', e.qualifiers,
      'sections', e.sections, 'synonyms', e.synonyms, 'origin', e.origin, 'reference_quantity', e.reference_quantity)
      order by e.position)
    from public.takeoff_list_revision_entries e join public.takeoff_list_revisions r on r.id = e.revision_id
    where r.project_id = pg_temp.f(20) and r.revision = 4),
  jsonb_build_array(jsonb_build_object('source_key', 'template:lavabo-gabarit', 'item_id', pg_temp.f(300))))), 5,
  'the template''s line is accepted as the lavabo');
select is((select origin_kind from public.takeoff_list_revision_entries e join public.takeoff_list_revisions r on r.id = e.revision_id
  where r.project_id = pg_temp.f(20) and r.revision = 5 and e.item_id = pg_temp.f(300)), 'manual', 'which keeps its origin');
select is(pg_temp.preview(1, 300) ->> 'refusal', 'TAKEOFF_POSTE_REMOVAL_NOT_MANUAL', 'the preview refuses the lavabo');
select throws_ok($$select pg_temp.remove_(1, 831, 300, 5, 0, 0)$$, '55000', 'TAKEOFF_POSTE_REMOVAL_NOT_MANUAL',
  'and so does the command');

-- The vent (304) is read, by hand, on 51 more plans (fictitious copies of its reading, one page and one mark each, none
-- yet edited): more answers than one marks' command names (50). The preview counts the 51 marks, the removal takes them
-- all, in two commands of the marks' writer.
set local session_replication_role = replica;
insert into public.takeoff_item_answers select (jsonb_populate_record(null::public.takeoff_item_answers, to_jsonb(a)
    || jsonb_build_object('id', pg_temp.f(3000 + n), 'plan_file_id', pg_temp.f(2000 + n), 'plan_logical_id', pg_temp.f(2000 + n),
      'reading_revision', 1, 'replaces_answer_id', null))).*
  from public.takeoff_item_answers a cross join generate_series(1, 51) n
  where a.job_id = pg_temp.f(1001) and a.item_id = pg_temp.f(304);
insert into public.takeoff_count_pages select (jsonb_populate_record(null::public.takeoff_count_pages, to_jsonb(g)
    || jsonb_build_object('id', pg_temp.f(4000 + n), 'plan_file_id', pg_temp.f(2000 + n),
      'plan_logical_id', pg_temp.f(2000 + n)))).*
  from public.takeoff_count_pages g cross join generate_series(1, 51) n
  where g.id = (select page_id from public.takeoff_count_mark_attributions where answer_id = pg_temp.manual() limit 1);
insert into public.takeoff_count_marks select (jsonb_populate_record(null::public.takeoff_count_marks, to_jsonb(m)
    || jsonb_build_object('id', pg_temp.f(5000 + n), 'page_id', pg_temp.f(4000 + n)))).*
  from public.takeoff_count_marks m cross join generate_series(1, 51) n
  where m.id = (select mark_id from public.takeoff_count_mark_attributions where answer_id = pg_temp.manual()
    order by mark_id limit 1);
insert into public.takeoff_count_mark_attributions select (jsonb_populate_record(null::public.takeoff_count_mark_attributions,
    to_jsonb(t) || jsonb_build_object('mark_id', pg_temp.f(5000 + n), 'answer_id', pg_temp.f(3000 + n),
      'page_id', pg_temp.f(4000 + n), 'state', 'proposed', 'prior_state', null, 'reason_code', null, 'reason_text', null,
      'decided_by', null, 'decided_at', null))).*
  from public.takeoff_count_mark_attributions t cross join generate_series(1, 51) n
  where t.answer_id = pg_temp.manual() and t.mark_id = (select mark_id from public.takeoff_count_mark_attributions
    where answer_id = pg_temp.manual() order by mark_id limit 1);
set local session_replication_role = origin;
select is(pg_temp.preview(1, 304), jsonb_build_object('item_id', pg_temp.f(304), 'label', 'Purgeur (fictif)', 'list_revision', 5,
  'traces', 0, 'marks', 51, 'refusal', null), 'the preview counts the vent''s 51 marks');
select is(pg_temp.remove_(1, 850, 304, 5, 0, 51) - 'replayed', jsonb_build_object('item_id', pg_temp.f(304), 'list_revision', 6,
  'traces', 0, 'marks', 51), 'the removal takes the 51, as the preview counted');
select results_eq($$select t.state, t.reason_code, count(*)::integer from public.takeoff_count_mark_attributions t
  join public.takeoff_item_answers a on a.id = t.answer_id where a.item_id = pg_temp.f(304) group by 1, 2$$,
  $$values ('removed'::text, 'not_this_item'::text, 51)$$, 'every mark of the vent is removed as « not this poste »');
select is((select count(distinct e.command_id)::integer from public.takeoff_count_mark_events e
  join public.takeoff_item_answers a on a.id = e.answer_id where a.item_id = pg_temp.f(304)), 2,
  'in two commands of the marks'' writer, each within its 50 answers');

-- The journal is written by the command only: the service role's own insert is refused.
create function pg_temp.service_write() returns void language plpgsql as $$
begin
  set local role service_role;
  insert into public.takeoff_list_item_removals (tenant_id, project_id, item_id, revision_id, revision, label, traces_removed,
    marks_removed, intent_key, gesture_sha256, removed_by)
  values (pg_temp.f(10), pg_temp.f(20), pg_temp.f(301), pg_temp.f(310), 2, 'Vanne (fictive)', 0, 0, pg_temp.f(840),
    repeat('d', 64), pg_temp.f(1));
end;
$$;
select throws_ok($$select pg_temp.service_write()$$, '42501', 'TAKEOFF_ITEM_LIST_WRITER_REQUIRED',
  'the service role writes no removal');

-- B's poste, from B, by member 6: removable there, without a tracé or a mark.
select is(pg_temp.remove_(6, 802, 330, 1, 0, 0, 11, 21) ->> 'list_revision', '2', 'member 6 removes B''s own poste from B');
select is((select count(*)::integer from public.takeoff_list_revisions where project_id = pg_temp.f(20)), 6,
  'A''s list is untouched');

-- The same member, now working in A, never reaches B's poste nor B's journal: not in B's name, not through A.
update public.tenant_memberships set is_default = false where user_id = pg_temp.f(6);
update public.tenant_memberships set is_default = true where user_id = pg_temp.f(6) and tenant_id = pg_temp.f(10);
select is(pg_temp.preview(6, 330, 11, 21), null, 'from A, the preview of B''s poste says nothing');
select is(pg_temp.preview(6, 330, 10, 21), null, 'nor under A with B''s affaire');
select throws_ok($$select pg_temp.remove_(6, 803, 330, 2, 0, 0, 11, 21)$$, '42501', 'TAKEOFF_ITEM_LIST_FORBIDDEN',
  'from A, B''s poste is not removed in B''s name');
select throws_ok($$select pg_temp.remove_(6, 803, 330, 2, 0, 0, 10, 21)$$, '42501', 'TAKEOFF_ITEM_LIST_FORBIDDEN',
  'nor under A with B''s affaire');
select pg_temp.sign_in(6);
set local role authenticated;
select is((select count(*)::integer from public.takeoff_list_item_removals where project_id = pg_temp.f(21)), 0,
  'from A, B''s journal reads nothing');
select is((select count(*)::integer from public.takeoff_list_item_removals where project_id = pg_temp.f(20)), 3,
  'A''s journal reads A''s three removals');
reset role;
select is((select count(*)::integer from public.takeoff_list_item_removals where project_id = pg_temp.f(21)), 1,
  'B''s removal stays as it was');

select * from finish();
rollback;
