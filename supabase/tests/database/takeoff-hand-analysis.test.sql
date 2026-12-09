-- « Mesurer ce plan à la main » (20261209190958_takeoff_hand_analysis.sql): a member opens a plan of the dossier for
-- measuring without any automatic reading, in one command.
-- 1. Who may call it: the server only (service role); the company's flag on; the affaire's owner or an admin as its
--    actor. A director, an engineer who does not own the affaire, another tenant's admin, a member of two companies under
--    the wrong one, a suspended tenant and an archived affaire are refused, nothing written.
-- 2. What it refuses, each with its own code and nothing written: an invalid digest or page selection, a snapshot that is
--    not this member's or this copy's or that names an engine, a plan absent, a copy changed since the server read it, a
--    plan, bytes, pages or page count other than the ones the affaire's confirmed preparation names (the copy a hand tracé
--    is laid on, 20261209055226), an affaire without a list, a reading running on the affaire.
-- 3. What it writes: one closed request without payer, Mac or budget, one completed job without Mac, model, token or
--    cost (never admitted against the daily quota), one publication over the plan's pages and one manual answer per item
--    of the list's latest revision, whatever its unit. A length is then traced on that copy, even where its page count
--    was unknown before.
-- 4. Replay: the same gesture under its key answers the same analysis; another gesture under the key is a conflict; a
--    plan already opened is refused and names its analysis (one hand analysis per plan copy).
-- 5. The screen's reader says for each plan what the command would answer this member.
-- 6. Its rows are written by the command alone: no hand request or hand job outside it, a hand job never runs, a request
--    never becomes a hand one.
-- Isolation justified: rights, refusals and the single transaction of a command are not observable from a journey.
-- All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('d6a00000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.sign_in(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.f(n)::text, true);
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.f(n))::text, true);
$$;
create function pg_temp.digest(plan integer) returns text language sql immutable as $$
  select encode(sha256(convert_to(pg_temp.f(plan)::text, 'UTF8')), 'hex')
$$;

-- 1. The callers.
select is(has_function_privilege('service_role', signature, 'EXECUTE'), true, 'the server calls ' || signature)
from unnest(array['public.open_takeoff_hand_analysis(uuid, uuid, uuid, uuid, uuid, text, integer, integer[], jsonb)',
  'public.read_takeoff_hand_analysis_plans(uuid, uuid, uuid)']) as signature;
select is(has_function_privilege(role_name, signature, 'EXECUTE'), false, role_name || ' cannot call ' || signature)
from unnest(array['authenticated', 'anon']) as role_name,
  unnest(array['public.open_takeoff_hand_analysis(uuid, uuid, uuid, uuid, uuid, text, integer, integer[], jsonb)',
    'public.read_takeoff_hand_analysis_plans(uuid, uuid, uuid)']) as signature;
select is((select array_to_string(proconfig, ',') from pg_proc where oid = signature::regprocedure), 'search_path=""',
  'the search path of ' || signature || ' is empty')
from unnest(array['public.open_takeoff_hand_analysis(uuid, uuid, uuid, uuid, uuid, text, integer, integer[], jsonb)',
  'public.read_takeoff_hand_analysis_plans(uuid, uuid, uuid)',
  'private.takeoff_hand_analysis_refusal(uuid, uuid, uuid, uuid, text)',
  'private.takeoff_hand_analysis_confirmed_plan(uuid, uuid, uuid)']) as signature;
select is(has_function_privilege('service_role', signature, 'EXECUTE'), false,
  signature || ' is read through the reader and the command only')
from unnest(array['private.takeoff_hand_analysis_refusal(uuid, uuid, uuid, uuid, text)',
  'private.takeoff_hand_analysis_confirmed_plan(uuid, uuid, uuid)']) as signature;

-- Tenant 10: the engineer who owns the affaire (1), an engineer who does not (2), a director (3), an admin (4).
-- Tenant 11: its admin (5). A member of both (6): an engineer of tenant 10 who owns nothing there, an admin of tenant 11.
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select pg_temp.f(n), 'hand-analysis-' || n || '@example.test', '{}'::jsonb, now() from generate_series(1, 6) as n;
update public.tenant_memberships set is_default = false where user_id::text like 'd6a00000-%';
insert into public.tenants (id, name, slug) values (pg_temp.f(10), 'Mesure à la main (fictif)', 'hand-analysis-test'),
  (pg_temp.f(11), 'Autre entreprise (fictive)', 'hand-analysis-other-test');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  (pg_temp.f(10), pg_temp.f(1), 'engineer', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(2), 'engineer', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(3), 'director', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(4), 'admin', true, '2020-01-01'),
  (pg_temp.f(11), pg_temp.f(5), 'admin', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(6), 'engineer', false, '2020-01-01'),
  (pg_temp.f(11), pg_temp.f(6), 'admin', true, '2020-01-01');
-- Affaire 20 (tenant 10, owner 1) with four plans (100 to 103) and a list; affaire 21 (tenant 11, owner 6) with one plan
-- (110) and a list; affaire 22 (tenant 10, owner 1) with one plan (120) and no list. Plan 103 is the one its preparation
-- does not confirm.
insert into public.estimate_projects (id, tenant_id, user_id, name) values
  (pg_temp.f(20), pg_temp.f(10), pg_temp.f(1), 'Affaire mesurée à la main (fictive)'),
  (pg_temp.f(21), pg_temp.f(11), pg_temp.f(6), 'Affaire de l''autre entreprise (fictive)'),
  (pg_temp.f(22), pg_temp.f(10), pg_temp.f(1), 'Affaire sans liste (fictive)');
insert into public.plan_sets (id, tenant_id, project_id, name) values
  (pg_temp.f(40), pg_temp.f(10), pg_temp.f(20), 'Plans du dossier'),
  (pg_temp.f(41), pg_temp.f(11), pg_temp.f(21), 'Plans du dossier'),
  (pg_temp.f(42), pg_temp.f(10), pg_temp.f(22), 'Plans du dossier');
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
select pg_temp.f(file), pg_temp.f(tenant), pg_temp.f(plan_set), 'plan-' || file || '.pdf',
  concat_ws('/', pg_temp.f(tenant), pg_temp.f(plan_set), pg_temp.f(file), 'plan-' || file || '.pdf'), 'application/pdf', 8, null
from (values (100, 10, 40), (101, 10, 40), (102, 10, 40), (103, 10, 40), (110, 11, 41), (120, 10, 42))
  as plans(file, tenant, plan_set);

-- The affaires' confirmed preparations (the server verified each digest when the member confirmed): plan 100 whole, its
-- page count unknown; plan 101 on its pages 7 and 2, of 9 pages; plan 102 whole; plan 103 not named. Each plan in its own
-- affaire, as the hand tracés read them (20261209055226).
create function pg_temp.confirmed_source(file integer, plan_set integer, pages integer[] default '{}',
  page_count integer default null) returns jsonb language sql immutable as $$
  select jsonb_build_object('document_id', upper(pg_temp.f(file)::text), 'document_name', 'plan-' || file || '.pdf',
    'kind', 'plan', 'revision', null, 'source_version', 'version-fictive', 'pages', to_jsonb(pages), 'active', true,
    'confirmed', true, 'plan_set_id', upper(pg_temp.f(plan_set)::text), 'page_count', page_count,
    'content_hash', upper(pg_temp.digest(file)))
$$;
set local session_replication_role = replica;
insert into public.takeoff_preparations (tenant_id, project_id, revision, draft, confirmed_snapshot, confirmed_at, confirmed_by,
  updated_by)
select pg_temp.f(tenant), pg_temp.f(project), 1, '{}'::jsonb, jsonb_build_object('schema_version', 1, 'preparation_revision', 1,
    'confirmed_by', pg_temp.f(owner), 'confirmed_at', '2026-12-09T08:00:00Z', 'preparation', jsonb_build_object('sources', sources)),
  '2026-12-09T08:00:00Z', pg_temp.f(owner), pg_temp.f(owner)
from (values (10, 20, 1, jsonb_build_array(pg_temp.confirmed_source(100, 40), pg_temp.confirmed_source(101, 40, array[7, 2], 9),
    pg_temp.confirmed_source(102, 40))),
  (11, 21, 6, jsonb_build_array(pg_temp.confirmed_source(110, 41))),
  (10, 22, 1, jsonb_build_array(pg_temp.confirmed_source(120, 42)))) as p(tenant, project, owner, sources);
set local session_replication_role = origin;

-- The lists: affaire 20's revision 1 (310) holds a lavabo counted (300), a pipe measured in length (301) and a floor
-- measured in surface (302); affaire 21's (330) one valve (320).
set local session_replication_role = replica;
insert into public.takeoff_list_items (id, tenant_id, project_id, origin_kind, created_in_revision, created_by) values
  (pg_temp.f(300), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(301), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(302), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(320), pg_temp.f(11), pg_temp.f(21), 'manual', 1, pg_temp.f(6));
insert into public.takeoff_list_revisions (id, tenant_id, project_id, revision, cause, sources, item_count, content_sha256,
  gesture_sha256, intent_key, created_by) values
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), 1, 'item_added', '{"kind":"manual"}', 3, repeat('1', 64), repeat('a', 64),
    pg_temp.f(311), pg_temp.f(1)),
  (pg_temp.f(330), pg_temp.f(11), pg_temp.f(21), 1, 'item_added', '{"kind":"manual"}', 1, repeat('2', 64), repeat('b', 64),
    pg_temp.f(331), pg_temp.f(6));
insert into public.takeoff_list_revision_entries (revision_id, tenant_id, project_id, item_id, position, source_key, label,
  expected_unit, origin_kind, origin) values
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(300), 0, 'manual:lavabo', 'Lavabo (fictif)', 'u', 'manual', '{"kind":"manual"}'),
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(301), 1, 'manual:tube', 'Tube multicouche (fictif)', 'ml', 'manual', '{"kind":"manual"}'),
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(302), 2, 'manual:sol', 'Sol souple (fictif)', 'm2', 'manual', '{"kind":"manual"}'),
  (pg_temp.f(330), pg_temp.f(11), pg_temp.f(21), pg_temp.f(320), 0, 'manual:vanne', 'Vanne (fictive)', 'u', 'manual', '{"kind":"manual"}');
insert into public.takeoff_list_item_sources (tenant_id, project_id, source_key, item_id, kind, accepted_in_revision, accepted_by)
values (pg_temp.f(10), pg_temp.f(20), 'manual:lavabo', pg_temp.f(300), 'origin', 1, pg_temp.f(1)),
  (pg_temp.f(10), pg_temp.f(20), 'manual:tube', pg_temp.f(301), 'origin', 1, pg_temp.f(1)),
  (pg_temp.f(10), pg_temp.f(20), 'manual:sol', pg_temp.f(302), 'origin', 1, pg_temp.f(1)),
  (pg_temp.f(11), pg_temp.f(21), 'manual:vanne', pg_temp.f(320), 'origin', 1, pg_temp.f(6));
set local session_replication_role = origin;
insert into private.takeoff_launch_activation (active_from) values (now() - interval '1 minute');
insert into private.takeoff_completion_activation (active_from) values (now() - interval '1 minute');
insert into private.takeoff_plan_dispatch_activation (active_from) values (now() - interval '1 minute');
insert into private.takeoff_item_list_order_activation (active_from) values (now() - interval '1 minute');

-- The snapshot the server seals for one plan, and the command as the server calls it.
create function pg_temp.snapshot(actor integer, plan integer, pages integer[] default '{}', sha text default null)
returns jsonb language sql stable as $$
  select jsonb_build_object('schema_version', 1, 'preparation_revision', 1, 'confirmed_by', pg_temp.f(actor),
    'confirmed_at', '2026-12-09T08:00:00Z',
    'readiness', jsonb_build_object('status', 'ready', 'can_launch', true, 'blockers', '[]'::jsonb, 'reservations', '[]'::jsonb),
    'preparation', jsonb_build_object('schema_version', 1,
      'destination', '{"kind":"analysis_only","estimate_version_id":null}'::jsonb,
      'processing', '{"level":null,"provider":"auto"}'::jsonb,
      'sources', (select jsonb_agg(jsonb_build_object('document_id', f.id, 'document_name', f.file_name, 'kind', 'plan',
          'active', true, 'confirmed', true, 'plan_set_id', f.plan_set_id, 'file_path', f.file_path, 'page_count', f.page_count,
          'source_updated_at', f.updated_at, 'content_hash', coalesce(sha, pg_temp.digest(plan)), 'pages', to_jsonb(pages)))
        from public.plan_files f where f.id = pg_temp.f(plan))))
$$;
create function pg_temp.open(actor integer, intent integer, plan integer, pages integer[] default null,
  tenant integer default 10, project integer default 20, snapshot jsonb default null, sha text default null,
  page_count integer default 9)
returns table (job_id uuid, request_id uuid, answer_count integer, replayed boolean) language sql as $$
  select o.job_id, o.request_id, o.answer_count, o.replayed from public.open_takeoff_hand_analysis(pg_temp.f(tenant),
    pg_temp.f(project), pg_temp.f(actor), pg_temp.f(intent), pg_temp.f(plan), coalesce(sha, pg_temp.digest(plan)), page_count,
    pages, coalesce(snapshot, pg_temp.snapshot(actor, plan, coalesce(pages, '{}')))) o
$$;
create function pg_temp.written() returns integer[] language sql stable as $$
  select array[(select count(*)::integer from public.takeoff_launch_requests where project_id::text like 'd6a00000-%'),
    (select count(*)::integer from public.takeoff_jobs where project_id::text like 'd6a00000-%'),
    (select count(*)::integer from public.takeoff_item_answer_publications where project_id::text like 'd6a00000-%'),
    (select count(*)::integer from public.takeoff_item_answers where project_id::text like 'd6a00000-%')]
$$;
create function pg_temp.refusal_detail(statement text) returns text language plpgsql as $$
declare
  refused text;
begin
  execute statement;
  return 'not refused';
exception when others then
  get stacked diagnostics refused = pg_exception_detail;
  return sqlerrm || ':' || refused;
end;
$$;

-- 1. The flag, off by default: nothing is opened and the screen is told so.
select throws_ok($$select * from pg_temp.open(1, 600, 100)$$, '55000', 'TAKEOFF_HAND_ANALYSIS_DISABLED',
  'a company without the flag opens nothing');
select results_eq($$select distinct refusal from public.read_takeoff_hand_analysis_plans(pg_temp.f(10), pg_temp.f(20), pg_temp.f(1))$$,
  $$values ('TAKEOFF_HAND_ANALYSIS_DISABLED'::text)$$, 'and its screen offers nothing');
insert into public.feature_flags (tenant_id, flag_key, enabled) values
  (pg_temp.f(10), 'TAKEOFF_HAND_ANALYSIS_ENABLED', true), (pg_temp.f(11), 'TAKEOFF_HAND_ANALYSIS_ENABLED', true)
on conflict (tenant_id, flag_key) do update set enabled = true;

-- 1. The right: the affaire's operators only, read again in the command; everything bounded to the company named.
select throws_ok($$select * from pg_temp.open(2, 600, 100)$$, '42501', 'TAKEOFF_HAND_ANALYSIS_FORBIDDEN',
  'an engineer who does not own the affaire opens nothing');
select throws_ok($$select * from pg_temp.open(3, 600, 100)$$, '42501', 'TAKEOFF_HAND_ANALYSIS_FORBIDDEN',
  'nor does a director, who reads');
select throws_ok($$select * from pg_temp.open(5, 600, 100)$$, '42501', 'TAKEOFF_HAND_ANALYSIS_FORBIDDEN',
  'nor another tenant''s admin');
select throws_ok($$select * from pg_temp.open(5, 600, 100, tenant => 11)$$, '42501', 'TAKEOFF_HAND_ANALYSIS_FORBIDDEN',
  'nor in its own tenant''s name');
select throws_ok($$select * from pg_temp.open(6, 600, 100)$$, '42501', 'TAKEOFF_HAND_ANALYSIS_FORBIDDEN',
  'a member of two companies who owns nothing in this one opens nothing here');
select throws_ok($$select * from pg_temp.open(6, 600, 100, tenant => 11)$$, '42501', 'TAKEOFF_HAND_ANALYSIS_FORBIDDEN',
  'nor this company''s affaire under the company it administers');
select throws_ok($$select * from pg_temp.open(6, 600, 100, tenant => 11, project => 21)$$, 'P0002',
  'TAKEOFF_HAND_ANALYSIS_PLAN_NOT_FOUND', 'nor this company''s plan inside its own affaire');
select throws_ok($$select * from pg_temp.open(6, 600, 110, tenant => 10, project => 21)$$, '42501',
  'TAKEOFF_HAND_ANALYSIS_FORBIDDEN', 'nor its own affaire under this company');
update public.tenants set is_active = false where id = pg_temp.f(10);
select throws_ok($$select * from pg_temp.open(1, 600, 100)$$, '42501', 'TAKEOFF_HAND_ANALYSIS_FORBIDDEN',
  'a suspended tenant''s owner opens nothing');
update public.tenants set is_active = true where id = pg_temp.f(10);
update public.estimate_projects set is_archived = true where id = pg_temp.f(20);
select throws_ok($$select * from pg_temp.open(1, 600, 100)$$, '42501', 'TAKEOFF_HAND_ANALYSIS_FORBIDDEN',
  'nor the owner of an archived affaire');
update public.estimate_projects set is_archived = false where id = pg_temp.f(20);
select is(pg_temp.written(), array[0, 0, 0, 0], 'no refused call wrote anything');

-- 2. Each refusal of the owner's command.
select throws_ok($$select * from pg_temp.open(1, 600, 100, sha => 'ABC')$$, '22023', 'TAKEOFF_HAND_ANALYSIS_INVALID',
  'a digest that is not one is refused');
select throws_ok($$select * from pg_temp.open(1, 600, 100, pages => array[2, 10])$$, '22023', 'TAKEOFF_HAND_ANALYSIS_INVALID',
  'a page the plan does not have is refused');
select throws_ok($$select * from pg_temp.open(1, 600, 100, pages => array[7, 2])$$, '22023', 'TAKEOFF_HAND_ANALYSIS_INVALID',
  'pages out of order are refused');
select throws_ok($$select * from pg_temp.open(1, 600, 100, page_count => 2001)$$, '22023', 'TAKEOFF_HAND_ANALYSIS_INVALID',
  'a plan of more than 2,000 pages is refused');
select throws_ok($$select * from pg_temp.open(1, 600, 100, snapshot => pg_temp.snapshot(4, 100))$$, '22023',
  'TAKEOFF_HAND_ANALYSIS_INVALID', 'a snapshot another member sealed is refused');
select throws_ok($$select * from pg_temp.open(1, 600, 100, snapshot => pg_temp.snapshot(1, 101))$$, '22023',
  'TAKEOFF_HAND_ANALYSIS_INVALID', 'a snapshot of another plan is refused');
select throws_ok($$select * from pg_temp.open(1, 600, 100, snapshot => pg_temp.snapshot(1, 100, sha => repeat('9', 64)))$$,
  '22023', 'TAKEOFF_HAND_ANALYSIS_INVALID', 'a snapshot of other bytes is refused');
select throws_ok($$select * from pg_temp.open(1, 600, 100, snapshot => pg_temp.snapshot(1, 100, array[2]))$$, '22023',
  'TAKEOFF_HAND_ANALYSIS_INVALID', 'a snapshot of other pages is refused');
select throws_ok($$select * from pg_temp.open(1, 600, 100, snapshot => pg_temp.snapshot(1, 100)
  || '{"execution_selection": {"hostId": "urn:uuid:d6a00000-0000-4000-8000-000000000099"}}'::jsonb)$$, '22023',
  'TAKEOFF_HAND_ANALYSIS_INVALID', 'a snapshot that names an engine is refused');
select throws_ok($$select * from pg_temp.open(1, 600, 999)$$, 'P0002', 'TAKEOFF_HAND_ANALYSIS_PLAN_NOT_FOUND',
  'a plan absent from the affaire is not found');
select throws_ok($$select * from pg_temp.open(1, 600, 120, project => 20)$$, 'P0002', 'TAKEOFF_HAND_ANALYSIS_PLAN_NOT_FOUND',
  'nor is a plan of another affaire');
select throws_ok($$select * from pg_temp.open(1, 600, 120, project => 22)$$, '55000', 'TAKEOFF_HAND_ANALYSIS_NO_LIST',
  'an affaire without a list of postes opens nothing');
select throws_ok($$select * from pg_temp.open(1, 600, 100, snapshot => jsonb_set(pg_temp.snapshot(1, 100),
  '{preparation,sources,0,source_updated_at}', '"2020-01-01T00:00:00Z"'))$$, '40001', 'TAKEOFF_HAND_ANALYSIS_PLAN_CHANGED',
  'a copy changed since the server read it is read again');
select throws_ok($$select * from pg_temp.open(1, 600, 100, snapshot => jsonb_set(pg_temp.snapshot(1, 100),
  '{preparation_revision}', '2'))$$, '40001', 'TAKEOFF_HAND_ANALYSIS_PLAN_CHANGED',
  'so is a preparation saved since: the snapshot names the confirmed revision');
select throws_ok($$select * from pg_temp.open(1, 600, 103)$$, '55000', 'TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED',
  'a plan the confirmed preparation does not name is confirmed in « Paramètres du métré » first');
select throws_ok($$select * from pg_temp.open(1, 600, 100, sha => repeat('9', 64),
  snapshot => pg_temp.snapshot(1, 100, sha => repeat('9', 64)))$$, '55000', 'TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED',
  'nor are bytes other than the ones it confirmed');
select throws_ok($$select * from pg_temp.open(1, 600, 100, pages => array[2])$$, '40001', 'TAKEOFF_HAND_ANALYSIS_PAGES_CHANGED',
  'pages other than the ones it retains are refused');
select throws_ok($$select * from pg_temp.open(4, 602, 101, array[2, 7], page_count => 8)$$, '40001',
  'TAKEOFF_HAND_ANALYSIS_PLAN_CHANGED', 'and a page count other than the one it knows is the copy changed');
-- A reading runs on the affaire: its request is admitted.
set local session_replication_role = replica;
insert into public.takeoff_launch_requests (id, tenant_id, project_id, origin, intent, intent_key, command_digest, state,
  payer_id, mandate_kind, mandated_at, execution_host_id, mandate_selection, manifest, manifest_digest, preparation_snapshot,
  units_expected, token_budget, cost_budget_cents, admitted_at)
values (pg_temp.f(700), pg_temp.f(10), pg_temp.f(20), 'manual', 'initial', pg_temp.f(701), repeat('c', 64), 'admitted',
  pg_temp.f(1), 'command', now(), 'urn:uuid:d6a00000-0000-4000-8000-000000000099',
  '{"hostId": "urn:uuid:d6a00000-0000-4000-8000-000000000099"}', '{"format_version": 2, "plans": [], "units": []}', repeat('d', 64),
  '{}', 1, 1000, 100, now());
set local session_replication_role = origin;
select throws_ok($$select * from pg_temp.open(1, 600, 100)$$, '55000', 'TAKEOFF_HAND_ANALYSIS_READING_RUNNING',
  'no hand analysis opens while a reading runs on the affaire');
set local session_replication_role = replica;
delete from public.takeoff_launch_requests where id = pg_temp.f(700);
set local session_replication_role = origin;
select is(pg_temp.written(), array[0, 0, 0, 0], 'nothing written by a refusal');

-- Before its hand analysis, the confirmed plan 100 takes a tracé only on a page it knows it has: its page count is known
-- nowhere (the limit of 20261209055226).
create function pg_temp.trace(intent integer, plan integer, item integer) returns jsonb language sql as $$
  select public.edit_takeoff_plan_traces(pg_temp.f(20), jsonb_build_object('command_version', 1, 'intent_key', pg_temp.f(intent),
    'seen_revision', 0, 'page', jsonb_build_object('plan_logical_id', pg_temp.f(plan), 'plan_file_id', pg_temp.f(plan),
      'plan_generation', null, 'plan_content_sha256', pg_temp.digest(plan), 'page', 2,
      'geometry', jsonb_build_object('version', 1, 'view_box', jsonb_build_array(0, 0, 1190.55, 841.89), 'rotation', 0,
        'user_unit', 1, 'width', 1190.55, 'height', 841.89)),
    'gestures', jsonb_build_array(jsonb_build_object('type', 'add', 'id', pg_temp.f(intent + 1000), 'item_id', pg_temp.f(item),
      'kind', 'length', 'origin', 'hand', 'points', '[{"x": 0.1, "y": 0.25}, {"x": 0.9, "y": 0.25}]'::jsonb))))
$$;
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select pg_temp.trace(800, 100, 301)$$, '22023', 'TAKEOFF_TRACES_INVALID',
  'before its hand analysis, a confirmed plan whose page count is unknown takes no tracé');
reset role;

-- 3. The owner opens plan 100, whole (its nine pages).
create temp table opened as select * from pg_temp.open(1, 600, 100);
grant select on opened to authenticated;
select results_eq($$select answer_count, replayed from opened$$, $$values (3, false)$$,
  'the plan is opened with one answer per poste of the list');
select is(pg_temp.written(), array[1, 1, 1, 3], 'one request, one job, one publication, three answers');
select results_eq($$select r.origin, r.intent, r.state, r.outcome, r.payer_id, r.execution_host_id, r.mandate_selection,
    r.token_budget, r.cost_budget_cents, r.tokens_observed, r.cost_cents_observed, r.units_expected, r.units_succeeded,
    r.item_list_revision_id, r.completion_event_id is not null, r.manifest #>> '{plans,0,content_sha256}',
    r.manifest #> '{plans,0,page_count}'
  from public.takeoff_launch_requests r where r.id = (select request_id from opened)$$,
  $$values ('manual'::text, 'hand_measure'::text, 'closed'::text, 'success'::text, null::uuid, null::text, null::jsonb,
    null::bigint, null::bigint, 0::bigint, 0::bigint, 1, 1, pg_temp.f(310), true, pg_temp.digest(100), '9'::jsonb)$$,
  'its request: a hand measure, closed at once, without payer, Mac, mandate or budget, sealing the list and the bytes');
select results_eq($$select j.execution_provider, j.execution_host_id, j.status::text, j.level::text, j.model, j.token_count,
    j.cost_cents, j.created_by, j.plan_set_id, j.launch_unit_key, j.analysis_outcome, j.estimate_version_id,
    private.takeoff_unit_state(j.status::text, j.analysis_outcome, j.error_code, j.started_at)
  from public.takeoff_jobs j where j.id = (select job_id from opened)$$,
  $$values ('hand'::text, null::text, 'completed'::text, 'C'::text, null::text, null::integer, null::integer, pg_temp.f(1),
    pg_temp.f(40), 'plan:' || pg_temp.f(100), null::text, null::uuid, 'succeeded'::text)$$,
  'its job: by hand, completed, without Mac, model, token or cost, its unit succeeded');
select is((select count(*)::integer from public.takeoff_job_admissions a where a.job_id = (select job_id from opened)), 0,
  'it is not counted against the daily quota of readings');
select is((select count(*)::integer from public.audit_logs l where l.action = 'takeoff.job.created'
  and l.record_id = (select job_id from opened) and l.user_id = pg_temp.f(1)), 1, 'its creation is recorded with its member');
select results_eq($$select p.pages, p.answer_count, p.list_revision_id from public.takeoff_item_answer_publications p
  where p.job_id = (select job_id from opened)$$, $$values (array[1, 2, 3, 4, 5, 6, 7, 8, 9], 3, pg_temp.f(310))$$,
  'its publication covers the plan''s nine pages for the list''s revision');
select results_eq($$select a.item_id, a.origin, a.outcome, a.reason_code, a.quantity, a.plan_file_id, a.plan_logical_id,
    a.plan_content_sha256, a.searched_pages, a.reading_revision, a.list_revision_id, a.replaces_answer_id
  from public.takeoff_item_answers a where a.job_id = (select job_id from opened) order by a.item_id$$,
  $$select pg_temp.f(item), 'manual'::text, 'uncertain'::text, 'HAND_MEASURE'::text, null::numeric, pg_temp.f(100),
    pg_temp.f(100), pg_temp.digest(100), array[1, 2, 3, 4, 5, 6, 7, 8, 9], 1, pg_temp.f(310), null::uuid
  from generate_series(300, 302) item$$,
  'its answers: manual, to measure by hand, without a quantity, on this copy and these bytes, whatever the unit');
select is((select count(*)::integer from private.takeoff_item_reading_pairs(pg_temp.f(10), pg_temp.f(20), pg_temp.f(100)) p
  where p.job_id = (select job_id from opened)), 3, 'the table of postes reads each poste on that plan in that analysis');
select is((select private.takeoff_manual_poste_refusal(j) from public.takeoff_jobs j where j.id = (select job_id from opened)),
  null, 'a « Nouveau poste » may be counted there');
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.trace(800, 100, 301), '{"outcome": "applied", "revision": 1}'::jsonb,
  'the length poste is now traced on that copy, whose nine pages the server counted');
reset role;

-- 4. Replay, conflict, one analysis per plan copy.
select results_eq($$select job_id, request_id, answer_count, replayed from pg_temp.open(1, 600, 100)$$,
  $$select job_id, request_id, 3, true from opened$$, 'the same gesture answers the same analysis');
select throws_ok($$select * from pg_temp.open(1, 600, 100, pages => array[2])$$, '23505', 'TAKEOFF_HAND_ANALYSIS_INTENT_REUSED',
  'another gesture under the key is a conflict');
select is(pg_temp.refusal_detail($$select * from pg_temp.open(4, 601, 100)$$),
  'TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED:' || (select job_id from opened),
  'a plan already opened is refused and names its analysis');
select is(pg_temp.written(), array[1, 1, 1, 3], 'no replay or refusal wrote anything');

-- An admin opens plan 101 on its pages 2 and 7.
create temp table second as select * from pg_temp.open(4, 602, 101, array[2, 7]);
select results_eq($$select answer_count, replayed from second$$, $$values (3, false)$$, 'an admin opens another plan');
select results_eq($$select distinct a.searched_pages, a.reading_revision from public.takeoff_item_answers a
  where a.job_id = (select job_id from second)$$, $$values (array[2, 7], 1)$$, 'over the pages retained');
select is((select j.created_by from public.takeoff_jobs j where j.id = (select job_id from second)), pg_temp.f(4),
  'in the admin''s name');

-- The member of two companies opens its own company's plan, and only there.
select results_eq($$select answer_count, replayed from pg_temp.open(6, 603, 110, tenant => 11, project => 21)$$,
  $$values (1, false)$$, 'a member of two companies opens the plan of the affaire it owns in its other company');
select is((select count(*)::integer from public.takeoff_item_answers a where a.project_id = pg_temp.f(21)
  and a.tenant_id = pg_temp.f(11)), 1, 'written in that company alone');
select is((select count(*)::integer from public.takeoff_item_answers a where a.project_id = pg_temp.f(20)), 6,
  'and nothing more in the first');

-- A later revision of the list: the next plan opened seals it.
set local session_replication_role = replica;
insert into public.takeoff_list_revisions (id, tenant_id, project_id, revision, cause, sources, item_count, content_sha256,
  gesture_sha256, intent_key, created_by) values
  (pg_temp.f(312), pg_temp.f(10), pg_temp.f(20), 2, 'item_added', '{"kind":"manual"}', 1, repeat('3', 64), repeat('e', 64),
    pg_temp.f(313), pg_temp.f(1));
insert into public.takeoff_list_revision_entries (revision_id, tenant_id, project_id, item_id, position, source_key, label,
  expected_unit, origin_kind, origin) values
  (pg_temp.f(312), pg_temp.f(10), pg_temp.f(20), pg_temp.f(301), 0, 'manual:tube', 'Tube multicouche (fictif)', 'ml', 'manual', '{"kind":"manual"}');
set local session_replication_role = origin;

-- 5. The screen's reader.
select results_eq($$select plan_file_id, refusal, job_id, content_sha256, pages, page_count
  from public.read_takeoff_hand_analysis_plans(pg_temp.f(10), pg_temp.f(20), pg_temp.f(1)) order by plan_file_id$$,
  $$values (pg_temp.f(100), 'TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED'::text, (select job_id from opened), pg_temp.digest(100),
      '{}'::integer[], 9),
    (pg_temp.f(101), 'TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED'::text, (select job_id from second), pg_temp.digest(101),
      array[2, 7], 9),
    (pg_temp.f(102), null::text, null::uuid, pg_temp.digest(102), '{}'::integer[], null::integer),
    (pg_temp.f(103), 'TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED'::text, null::uuid, null::text, null::integer[], null::integer)$$,
  'the owner is sent to the analysis of a plan already opened, offered the confirmed plan never read with its digest and '
    || 'pages, and told to confirm the other');
select results_eq($$select distinct refusal from public.read_takeoff_hand_analysis_plans(pg_temp.f(10), pg_temp.f(20), pg_temp.f(3))$$,
  $$values ('TAKEOFF_HAND_ANALYSIS_FORBIDDEN'::text)$$, 'a director is offered nothing');
select is((select count(*)::integer from public.read_takeoff_hand_analysis_plans(pg_temp.f(11), pg_temp.f(20), pg_temp.f(6))), 0,
  'and the member of two companies reads no plan of this company under the other');

create temp table third as select * from pg_temp.open(1, 604, 102);
select results_eq($$select t.answer_count, p.list_revision_id from third t
  join public.takeoff_item_answer_publications p on p.job_id = t.job_id$$, $$values (1, pg_temp.f(312))$$,
  'the plan opened after a new revision of the list seals that revision');

-- 6. Its rows are the command's alone.
select throws_ok($$insert into public.takeoff_launch_requests (tenant_id, project_id, origin, intent, intent_key, command_digest,
    state, manifest, manifest_digest, preparation_snapshot, units_expected, admitted_at, item_list_revision_id)
  values (pg_temp.f(10), pg_temp.f(20), 'manual', 'hand_measure', pg_temp.f(900), repeat('f', 64), 'admitted', '{}', repeat('f', 64),
    '{}', 1, now(), pg_temp.f(312))$$, '42501', 'TAKEOFF_HAND_ANALYSIS_WRITER_REQUIRED',
  'a hand request is not inserted outside the command');
select set_config('mergeone.takeoff_hand_analysis', pg_temp.f(901)::text, true);
select throws_ok($$insert into public.takeoff_launch_requests (tenant_id, project_id, origin, intent, intent_key, command_digest,
    state, payer_id, mandate_kind, mandated_at)
  values (pg_temp.f(10), pg_temp.f(20), 'manual', 'hand_measure', pg_temp.f(901), repeat('f', 64), 'evaluating', pg_temp.f(1),
    'command', now())$$, '23514', null, 'nor with a payer, even under the command''s marker');
select set_config('mergeone.takeoff_hand_analysis', '', true);
select throws_ok($$update public.takeoff_launch_requests set intent = 'reread_plans' where id = (select request_id from opened)$$,
  '42501', 'TAKEOFF_HAND_ANALYSIS_WRITER_REQUIRED', 'a hand request stays one');
select throws_ok($$update public.takeoff_launch_requests set token_budget = 1000 where id = (select request_id from opened)$$,
  '23514', null, 'and never takes a budget');
select throws_ok($$insert into public.takeoff_jobs (tenant_id, project_id, plan_set_id, level, status, created_by,
    preparation_snapshot, execution_provider, launch_request_id, launch_unit_key)
  select j.tenant_id, j.project_id, j.plan_set_id, 'C', 'completed', j.created_by, j.preparation_snapshot, 'hand',
    j.launch_request_id, j.launch_unit_key from public.takeoff_jobs j where j.id = (select job_id from opened)$$,
  '42501', 'TAKEOFF_HAND_ANALYSIS_WRITER_REQUIRED', 'a hand job is not inserted outside the command');
select throws_ok($$update public.takeoff_jobs set status = 'pending' where id = (select job_id from opened)$$, '23514', null,
  'a hand job is never queued for a reading');
select throws_ok($$update public.takeoff_jobs set model = 'modele-fictif' where id = (select job_id from opened)$$, '23514', null,
  'nor given a model');
select throws_ok($$update public.takeoff_jobs set execution_provider = 'chatgpt_local',
    execution_host_id = 'urn:uuid:d6a00000-0000-4000-8000-000000000099' where id = (select job_id from opened)$$, '42501',
  'TAKEOFF_EXECUTION_OWNER_IMMUTABLE', 'nor handed to a Mac');
select throws_ok($$insert into public.takeoff_item_answers (tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id,
  plan_logical_id, plan_content_sha256, outcome, quantity, unit, searched_pages, unreadable_pages, reasons, reason_code,
  observation_count, contribution_count, reading_revision, content_sha256, origin)
  select tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id, plan_logical_id, plan_content_sha256, 'measured',
    12, 'ml', searched_pages, '{}', '[]', 'HAND_MEASURE', 0, 0, 9, repeat('0', 64), 'manual'
  from public.takeoff_item_answers where job_id = (select job_id from opened) and item_id = pg_temp.f(301)$$, '23514', null,
  'a hand answer never carries a quantity of its own');

-- Last of its locks, the dossier's key exclusively, then the copy checked current again (a piece changed meanwhile).
select ok(pg_catalog.pg_get_functiondef('public.open_takeoff_hand_analysis(uuid, uuid, uuid, uuid, uuid, text, integer, integer[], jsonb)'::regprocedure)
  ~ 'insert into public\.takeoff_jobs .*insert into public\.takeoff_item_answers .*pg_advisory_xact_lock\(private\.takeoff_dossier_lock_key\(p_project_id\)\);\s+if not exists \(select 1 from private\.resolve_takeoff_plan_location_source.*update public\.takeoff_launch_requests r set state = ''closed''',
  'the command takes the dossier key after the job and its answers, and checks the copy current under it');

-- A hand analysis read nothing: the affaire's first reading is still its first one (the launch command's rule).
select ok(pg_catalog.pg_get_functiondef('private.launch_manual_takeoff_command(uuid, uuid, uuid, uuid, text, uuid, text, jsonb, jsonb, jsonb, jsonb, uuid, integer, boolean, text, boolean)'::regprocedure)
  like '%j.execution_provider <> ''hand''%', 'the first launch does not count a hand job as an analysis');

select * from finish();
rollback;
