-- A poste added by hand and removed (20261222144100_takeoff_removed_poste_reads_and_sends.sql).
-- 1. Removed while the plan's analysis runs: the publication that follows leaves its answer, its row and its marks out,
--    publishes the other postes as read, keeps the count of answers given, and answers its replay the same.
-- 2. On a plan sent whole, a poste counts as sent by the row the send wrote for it, not by a row the send left out; a
--    receipt that does not list its rows still protects it.
-- Isolation justified: a publication under a lease and a receipt's content are not observable from a journey.
-- All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('d6c00000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.host() returns text language sql immutable as $$ select 'urn:uuid:d6c00000-0000-4000-8000-000000000099' $$;
create function pg_temp.selection() returns jsonb language sql immutable as $$
  select jsonb_build_object('profileId', 'profil-fictif', 'model', 'modele-fictif', 'reasoningEffort', null, 'hostId', pg_temp.host(),
    'authorizationId', 'autorisation-fictive')
$$;
create function pg_temp.sign_in(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.f(n)::text, true);
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.f(n))::text, true);
$$;

-- Company A (10): the engineer who owns the affaire (1), an engineer who does not (2), a director (3), an admin (4).
-- Company B (11): its admin (5). Member 6 is an admin of both, working in B.
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select pg_temp.f(n), 'late-poste-' || n || '@example.test', '{}'::jsonb, now() from generate_series(1, 6) as n;
update public.tenant_memberships set is_default = false where user_id::text like 'd6c00000-%';
insert into public.tenants (id, name, slug) values (pg_temp.f(10), 'Entreprise A (fictive)', 'late-poste-a-test'),
  (pg_temp.f(11), 'Entreprise B (fictive)', 'late-poste-b-test');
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
-- 1. The valve (301) is removed while plan-a is read.
create function pg_temp.remove_(intent integer, item integer, expected integer) returns jsonb language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.sign_in(1);
  set local role authenticated;
  answer := public.remove_takeoff_manual_poste(pg_temp.f(10), pg_temp.f(20), pg_temp.f(item), expected, pg_temp.f(intent), 0, 0);
  reset role;
  return answer;
end;
$$;
select is(pg_temp.remove_(800, 301, 1) ->> 'list_revision', '2', 'the valve is removed while its plan is read');

-- What the analysis gives: each poste measured by one row, a mark of the valve alone, one the lavabo and the valve share.
create function pg_temp.answers() returns jsonb language sql immutable as $$
  select jsonb_agg(jsonb_build_object('item_id', pg_temp.f(i), 'outcome', 'measured', 'reasons', '[]'::jsonb,
    'searched_pages', '[2, 7]'::jsonb, 'unreadable_pages', '[]'::jsonb, 'quantity', jsonb_build_object('value', 1, 'unit', 'u'),
    'candidate', null, 'observations', jsonb_build_array(jsonb_build_object('page', 2, 'evidence', 'Symbole fictif',
      'method', 'symbol_count', 'confidence', 0.9, 'quantity', 1, 'unit', 'u', 'measurement_basis', null, 'role', 'contribution',
      'source', 'model', 'chunk_id', 'f1-b1', 'vector_key', null, 'takeoff_item_id', pg_temp.f(500 + i)))) order by i)
  from generate_series(300, 304) i
$$;
create function pg_temp.rows_() returns jsonb language sql immutable as $$
  select jsonb_agg(jsonb_build_object('id', pg_temp.f(500 + i), 'designation', 'Poste ' || i || ' (fictif)', 'quantity', 1,
    'unit', 'u', 'confidence', 0.9, 'evidence', 'Symbole fictif', 'source_file_name', 'plan-a.pdf', 'source_page', 2,
    'metadata', '{}'::jsonb) order by i) from generate_series(300, 304) i
$$;
create function pg_temp.publish() returns table (replayed boolean, answer_count integer) language sql as $$
  select p.replayed, p.answer_count from public.publish_takeoff_item_answers(pg_temp.f(1001), pg_temp.f(901),
    '2026-11-22T09:00:00Z', 'modele-fictif', 'takeoff-c-postes-v1',
    '{"schema_version": "v2", "prompt_version": "takeoff-c-postes-v1"}'::jsonb, array[2, 7], pg_temp.answers(), '[]'::jsonb,
    jsonb_build_object('extracted_json', '{}'::jsonb, 'warnings', '[]'::jsonb, 'tables', '[]'::jsonb, 'provider_meta', '{}'::jsonb,
      'confidence', null, 'token_count', 10, 'cost_cents', 0, 'duration_ms', 5, 'job_duration_ms', 6, 'run_metrics', '[]'::jsonb),
    pg_temp.rows_(), null) p
$$;
select results_eq($$select * from pg_temp.publish()$$, $$values (false, 5)$$, 'the analysis is published, five answers given');
set constraints all immediate;
set constraints all deferred;
select results_eq($$select item_id from public.takeoff_item_answers where job_id = pg_temp.f(1001) order by item_id$$,
  $$values (pg_temp.f(300)), (pg_temp.f(302)), (pg_temp.f(303)), (pg_temp.f(304))$$, 'the poste removed takes no answer');
select results_eq($$select id from public.takeoff_items where job_id = pg_temp.f(1001) order by id$$,
  $$values (pg_temp.f(800)), (pg_temp.f(802)), (pg_temp.f(803)), (pg_temp.f(804))$$, 'nor a row of the result');
select results_eq($$select * from pg_temp.publish()$$, $$values (true, 5)$$, 'its replay answers the same');

create function pg_temp.proposal(item integer, key text) returns jsonb language sql immutable as $$
  select jsonb_build_object('item_id', pg_temp.f(item), 'state', 'proposed', 'method', 'symbol_count',
    'method_version', 'banc-1', 'source_key', key)
$$;
create function pg_temp.marks() returns jsonb language sql immutable as $$
  select jsonb_build_array(
    jsonb_build_object('page', 2, 'x', 0.1, 'y', 0.2, 'proposals', jsonb_build_array(pg_temp.proposal(301, 'van-1'))),
    jsonb_build_object('page', 2, 'x', 0.5, 'y', 0.2, 'proposals', jsonb_build_array(pg_temp.proposal(300, 'lav-1'),
      pg_temp.proposal(301, 'van-2'))))
$$;
create function pg_temp.pages() returns jsonb language sql immutable as $$
  select jsonb_build_array(jsonb_build_object('page', 2, 'geometry', jsonb_build_object('version', 1,
    'view_box', jsonb_build_array(0, 0, 1190.55, 841.89), 'rotation', 0, 'user_unit', 1, 'width', 1190.55, 'height', 841.89)))
$$;
select lives_ok($$select public.publish_takeoff_count_marks(pg_temp.f(1001), pg_temp.f(901), 1, pg_temp.pages(), pg_temp.marks())$$,
  'the marks are published');
select results_eq($$select m.x, a.item_id from public.takeoff_count_mark_proposals p join public.takeoff_count_marks m on m.id = p.mark_id
    join public.takeoff_item_answers a on a.id = p.answer_id where p.project_id = pg_temp.f(20)$$,
  $$values (0.5::numeric, pg_temp.f(300))$$, 'only the lavabo is proposed: the valve''s own mark is left out');
select is((select count(*)::integer from public.takeoff_count_marks where project_id = pg_temp.f(20)), 1, 'one mark is written');
select lives_ok($$select public.publish_takeoff_count_marks(pg_temp.f(1001), pg_temp.f(901), 2, pg_temp.pages(),
  jsonb_build_array(pg_temp.marks() -> 0))$$, 'a generation of the poste removed alone is accepted');
select is((select count(*)::integer from public.takeoff_count_marks where project_id = pg_temp.f(20)), 1, 'and writes nothing');

-- 2. plan-a sent whole: the receipt lists the rows it wrote, the check valve's (803) left out by a rule.
set local session_replication_role = replica;
insert into public.takeoff_send_receipts (tenant_id, project_id, job_id, request_id, format_version, actor_id, payload_hash,
  preview_fingerprint, destination, target_version_id, write_plan, result)
values (pg_temp.f(10), pg_temp.f(20), pg_temp.f(1001), pg_temp.f(903), 1, pg_temp.f(1), repeat('0', 64), repeat('0', 64), '{}',
  pg_temp.f(9000), jsonb_build_object('format_version', 1, 'parts', jsonb_build_array(
    jsonb_build_object('takeoff_item_id', pg_temp.f(800), 'estimate_item_id', pg_temp.f(9001)),
    jsonb_build_object('takeoff_item_id', pg_temp.f(804), 'estimate_item_id', pg_temp.f(9001)))), '{}');
update public.takeoff_jobs set status = 'applied', estimate_version_id = pg_temp.f(9000) where id = pg_temp.f(1001);
set local session_replication_role = origin;
create function pg_temp.refusal(item integer) returns text language plpgsql as $$
declare
  answer jsonb;
begin
  perform pg_temp.sign_in(1);
  set local role authenticated;
  answer := public.read_takeoff_manual_poste_removal(pg_temp.f(10), pg_temp.f(20), pg_temp.f(item));
  reset role;
  return coalesce(answer ->> 'refusal', 'none');
end;
$$;
select is(pg_temp.refusal(304), 'TAKEOFF_POSTE_REMOVAL_SENT', 'the vent, sharing the lavabo''s line, was sent');
select is(pg_temp.refusal(303), 'none', 'the check valve the send left out was not');
set local session_replication_role = replica;
update public.takeoff_send_receipts set write_plan = '{}' where job_id = pg_temp.f(1001);
set local session_replication_role = origin;
select is(pg_temp.refusal(303), 'TAKEOFF_POSTE_REMOVAL_SENT', 'a receipt without its rows still protects it');
set local session_replication_role = replica;
update public.takeoff_send_receipts set write_plan = '{"parts": []}' where job_id = pg_temp.f(1001);
set local session_replication_role = origin;
select is(pg_temp.remove_(801, 303, 2) ->> 'list_revision', '3', 'the check valve left out is removed');

select * from finish();
rollback;
