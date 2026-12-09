-- Hand measures on a plan no reading answered (20261209152303_takeoff_plan_trace_sealed_page_count.sql): the last page of
-- the copy the affaire's confirmed preparation names, also from the count its confirmation made on its bytes.
-- 1. Rights: the helper stays no API role's.
-- 2. A copy confirmed without any page count in its source, its row or a launch, but with the sealing's count (2): page 2
--    takes a tracé, page 3 is refused. The source's page_count still comes first, then sealed_page_count, then a
--    launch's manifest; a sealed_page_count out of bounds is no count. A source confirmed before the change (no
--    sealed_page_count, nothing else) still has no last page: refused from page 1.
-- 3. A member of two companies, either company active: neither a sealed count in the other company's preparation nor a
--    launch of the other company (both larger than any count of the owner) bounds a copy, and nothing is written in the
--    other company's affaire.
-- Isolation justified: the writer's refusals and the last page it applies are not observable from a journey. Seeds are
-- written in replica mode (the preparations, the copies and their recorded sources, the launches the writer only reads).
-- All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('d6a20000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.sign_in(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.f(n)::text, true);
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.f(n))::text, true);
$$;
create function pg_temp.digest(plan integer) returns text language sql immutable as $$
  select encode(sha256(convert_to('plan-scelle-fictif-' || plan, 'UTF8')), 'hex')
$$;

-- 1. The helper is the writer's own.
select is(has_function_privilege(role_name, 'private.takeoff_plan_trace_confirmed_copy(uuid, uuid, integer, uuid, uuid, text)',
  'EXECUTE'), false, 'private.takeoff_plan_trace_confirmed_copy: ' || role_name || ' cannot call it')
from unnest(array['authenticated', 'service_role', 'anon']) as role_name;

-- Company 10 (member 1, engineer and owner of its affaires) and company 11 (member 1 too, admin, not active at first).
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select pg_temp.f(n), 'plan-traces-sealed-' || n || '@example.test', '{}'::jsonb, now() from unnest(array[1]) as n;
update public.tenant_memberships set is_default = false where user_id::text like 'd6a20000-%';
insert into public.tenants (id, name, slug) values (pg_temp.f(10), 'Plans scellés (fictif)', 'plan-traces-sealed-test'),
  (pg_temp.f(11), 'Autre entreprise scellée (fictive)', 'plan-traces-sealed-other-test');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  (pg_temp.f(10), pg_temp.f(1), 'engineer', true, '2020-01-01'),
  (pg_temp.f(11), pg_temp.f(1), 'admin', false, '2020-01-02');
-- Affaire 20 of company 10; affaire 25 of company 11.
insert into public.estimate_projects (id, tenant_id, user_id, name) values
  (pg_temp.f(20), pg_temp.f(10), pg_temp.f(1), 'Affaire au plan compté (fictive)'),
  (pg_temp.f(25), pg_temp.f(11), pg_temp.f(1), 'Affaire de l''autre entreprise (fictive)');

set local session_replication_role = replica;
insert into public.plan_sets (id, tenant_id, project_id, name) values
  (pg_temp.f(40), pg_temp.f(10), pg_temp.f(20), 'Plans du dossier'), (pg_temp.f(45), pg_temp.f(11), pg_temp.f(25), 'Plans du dossier');
-- Copies (file n, piece 200 + n, generation f(700 + n)), none with a row page count:
--   100 confirmed with the sealing's count only (2);
--   101 confirmed with page_count 3 and sealed_page_count 6 (page_count first);
--   102 confirmed with sealed_page_count 4 and a launch that sealed 8 (sealed_page_count first);
--   103 confirmed with sealed_page_count 0 and a launch that sealed 2 (no count out of bounds: the launch's);
--   104 confirmed before the change: neither count, no launch;
--   105 company 10's copy, confirmed in its preparation without any count; company 11's preparation names it with
--       sealed_page_count 9;
--   106 company 11's copy, confirmed with sealed_page_count 2 by company 11; company 10's preparation names it with 9;
--   107 company 11's copy, confirmed by company 11 without any count;
--   a launch of company 11 names 105 with 12 pages, a launch of company 10 names 106 and 107 with 12.
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count, metadata)
select pg_temp.f(c.file), pg_temp.f(c.tenant), pg_temp.f(c.plan_set), 'plan-' || c.file || '.pdf',
  concat_ws('/', pg_temp.f(c.tenant), pg_temp.f(c.plan_set), pg_temp.f(c.file), 'plan-' || c.file || '.pdf'), 'application/pdf', 8,
  null, jsonb_build_object('source', 'affaire-intake', 'intake_generation', pg_temp.f(700 + c.file),
    'intake_document_id', pg_temp.f(200 + c.file), 'intake_storage_path', 'dossier/plan-' || c.file || '.pdf')
from (values (100, 10, 40), (101, 10, 40), (102, 10, 40), (103, 10, 40), (104, 10, 40), (105, 10, 40), (106, 11, 45), (107, 11, 45))
  c(file, tenant, plan_set);
insert into public.affaire_intake_documents (id, tenant_id, project_id, upload_id, file_name, upload_status,
  classification_status, document_kind, document_priority, plan_copy_generation, storage_path, mime_type)
select (f.metadata ->> 'intake_document_id')::uuid, f.tenant_id, s.project_id, gen_random_uuid(), f.file_name, 'uploaded',
  'classified', 'plans', 'secondary', (f.metadata ->> 'intake_generation')::uuid, f.metadata ->> 'intake_storage_path',
  'application/pdf'
from public.plan_files f join public.plan_sets s on s.id = f.plan_set_id where f.id::text like 'd6a20000-%';
insert into public.takeoff_plan_location_sources (plan_file_id, plan_set_id, tenant_id, project_id, source_kind, source_id)
select f.id, f.plan_set_id, f.tenant_id, s.project_id, 'intake_document', (f.metadata ->> 'intake_document_id')::uuid
from public.plan_files f join public.plan_sets s on s.id = f.plan_set_id where f.id::text like 'd6a20000-%';

create function pg_temp.source(file integer, plan_set integer, page_count integer default null,
  sealed jsonb default null) returns jsonb language sql immutable as $$
  select jsonb_build_object('document_id', pg_temp.f(file), 'document_name', 'plan-' || file || '.pdf', 'kind', 'plan',
    'revision', null, 'source_version', 'version-fictive', 'pages', '[]'::jsonb, 'active', true, 'confirmed', true,
    'plan_set_id', pg_temp.f(plan_set), 'page_count', page_count, 'content_hash', pg_temp.digest(file))
    || case when sealed is null then '{}'::jsonb else jsonb_build_object('sealed_page_count', sealed) end
$$;
create function pg_temp.snapshot(sources jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object('schema_version', 1, 'preparation_revision', 1, 'confirmed_by', pg_temp.f(1),
    'confirmed_at', '2026-12-01T08:00:00Z', 'preparation', jsonb_build_object('sources', sources))
$$;
insert into public.takeoff_preparations (tenant_id, project_id, revision, draft, confirmed_snapshot, confirmed_at, confirmed_by,
  updated_by)
values (pg_temp.f(10), pg_temp.f(20), 1, '{}'::jsonb, pg_temp.snapshot(jsonb_build_array(pg_temp.source(100, 40, sealed => '2'),
    pg_temp.source(101, 40, page_count => 3, sealed => '6'), pg_temp.source(102, 40, sealed => '4'),
    pg_temp.source(103, 40, sealed => '0'), pg_temp.source(104, 40), pg_temp.source(105, 40),
    pg_temp.source(106, 45, sealed => '9'))),
    '2026-12-01T08:00:00Z', pg_temp.f(1), pg_temp.f(1)),
  (pg_temp.f(11), pg_temp.f(25), 1, '{}'::jsonb, pg_temp.snapshot(jsonb_build_array(pg_temp.source(106, 45, sealed => '2'),
    pg_temp.source(107, 45), pg_temp.source(105, 40, sealed => '9'))),
    '2026-12-01T08:00:00Z', pg_temp.f(1), pg_temp.f(1));
-- A launch of affaire 20 that sealed copies 102 (8 pages) and 103 (2 pages), and the other company's copies 106 and 107
-- (12 pages); a launch of affaire 25 that sealed company 10's copy 105 (12 pages).
insert into public.takeoff_launch_requests (id, tenant_id, project_id, origin, intent, intent_key, state, manifest)
values (pg_temp.f(500), pg_temp.f(10), pg_temp.f(20), 'automatic', 'initial', pg_temp.f(500), 'evaluating',
    jsonb_build_object('plans', jsonb_build_array(
      jsonb_build_object('plan_file_id', pg_temp.f(102), 'content_sha256', pg_temp.digest(102), 'page_count', 8),
      jsonb_build_object('plan_file_id', pg_temp.f(103), 'content_sha256', pg_temp.digest(103), 'page_count', 2),
      jsonb_build_object('plan_file_id', pg_temp.f(106), 'content_sha256', pg_temp.digest(106), 'page_count', 12),
      jsonb_build_object('plan_file_id', pg_temp.f(107), 'content_sha256', pg_temp.digest(107), 'page_count', 12)))),
  (pg_temp.f(502), pg_temp.f(11), pg_temp.f(25), 'automatic', 'initial', pg_temp.f(502), 'evaluating',
    jsonb_build_object('plans', jsonb_build_array(
      jsonb_build_object('plan_file_id', pg_temp.f(105), 'content_sha256', pg_temp.digest(105), 'page_count', 12))));
insert into public.takeoff_list_items (id, tenant_id, project_id, origin_kind, created_in_revision, created_by)
values (pg_temp.f(300), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(325), pg_temp.f(11), pg_temp.f(25), 'manual', 1, pg_temp.f(1));
set local session_replication_role = origin;

create function pg_temp.page(file integer, page integer default 1) returns jsonb language sql immutable as $$
  select jsonb_build_object('plan_logical_id', pg_temp.f(200 + file), 'plan_file_id', pg_temp.f(file), 'plan_generation', null,
    'plan_content_sha256', pg_temp.digest(file), 'page', page,
    'geometry', jsonb_build_object('version', 1, 'view_box', jsonb_build_array(0, 0, 5669.29, 2409.45),
      'rotation', 0, 'user_unit', 1, 'width', 5669.29, 'height', 2409.45))
$$;
create function pg_temp.add(intent integer, page jsonb, item integer default 300) returns jsonb language sql immutable as $$
  select jsonb_build_object('command_version', 1, 'intent_key', pg_temp.f(intent), 'page', page, 'seen_revision', 0,
    'gestures', jsonb_build_array(jsonb_build_object('type', 'add', 'id', pg_temp.f(intent + 1000), 'item_id', pg_temp.f(item),
      'kind', 'length', 'origin', 'hand', 'points', '[{"x": 0.1, "y": 0.5}, {"x": 0.6, "y": 0.5}]'::jsonb)))
$$;
create function pg_temp.edit(project integer, command jsonb) returns jsonb language sql as $$
  select public.edit_takeoff_plan_traces(pg_temp.f(project), command)
$$;
create function pg_temp.last_page(tenant integer, project integer, file integer) returns integer language sql stable as $$
  select c.page_count from private.takeoff_plan_trace_confirmed_copy(pg_temp.f(tenant), pg_temp.f(project), 1,
    pg_temp.f(200 + file), pg_temp.f(file), pg_temp.digest(file)) c
$$;

-- 2. The sealing's count bounds the copy.
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.edit(20, pg_temp.add(601, pg_temp.page(100, page => 2))) ->> 'outcome', 'applied',
  'page 2 of a copy whose only count is the one its confirmation made (2)');
select throws_ok($$select pg_temp.edit(20, pg_temp.add(602, pg_temp.page(100, page => 3)))$$, '22023', 'TAKEOFF_TRACES_INVALID',
  'page 3 is beyond it');
select throws_ok($$select pg_temp.edit(20, pg_temp.add(603, pg_temp.page(104)))$$, '22023', 'TAKEOFF_TRACES_INVALID',
  'a copy confirmed before the count was recorded, with no other count, still has no last page');
reset role;
select results_eq($$select f, pg_temp.last_page(10, 20, f) from unnest(array[100, 101, 102, 103, 104]) f$$,
  $$values (100, 2), (101, 3), (102, 4), (103, 2), (104, null::integer)$$,
  'the last page: page_count, then sealed_page_count, then a launch''s, none when nothing counts it');
select results_eq($$select g.page, g.plan_file_id from public.takeoff_count_pages g where g.project_id = pg_temp.f(20)$$,
  $$values (2, pg_temp.f(100))$$, 'only the accepted page is recorded');

-- 3. A member of two companies. Company 10 active: company 11's sealed count (9) and launch (12) for company 10's copy
--    105 are not read; company 10's own preparation gives it none.
select is(pg_temp.last_page(10, 20, 105), null::integer,
  'another company''s sealed count and launch never bound this company''s copy');
select is(pg_temp.last_page(11, 25, 105), null::integer, 'nor does it make that copy the other company''s');
select is(pg_temp.last_page(11, 25, 106), 2, 'company 11''s copy: its own sealed count, not company 10''s (9)');
select is(pg_temp.last_page(11, 25, 107), null::integer, 'company 11''s uncounted copy: not company 10''s launch (12)');
select is(pg_temp.last_page(10, 20, 106), null::integer, 'this company''s preparation names no copy of the other company');
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select pg_temp.edit(20, pg_temp.add(610, pg_temp.page(105)))$$, '22023', 'TAKEOFF_TRACES_INVALID',
  'company 10 active: its copy takes no page from company 11''s count or launch');
select throws_ok($$select pg_temp.edit(20, pg_temp.add(611, pg_temp.page(106)))$$, 'P0002', 'TAKEOFF_TRACES_PLAN_NOT_FOUND',
  'nor does company 11''s copy, though company 10''s preparation names it with a count');
select throws_ok($$select pg_temp.edit(25, pg_temp.add(612, pg_temp.page(106), item => 325))$$, '42501',
  'TAKEOFF_TRACES_FORBIDDEN', 'and nothing is written in company 11''s affaire');
reset role;
update public.tenant_memberships set is_default = false where user_id = pg_temp.f(1);
update public.tenant_memberships set is_default = true where user_id = pg_temp.f(1) and tenant_id = pg_temp.f(11);
select pg_temp.sign_in(1);
set local role authenticated;
select is(public.current_tenant_id(), pg_temp.f(11), 'company 11 is now member 1''s active company');
select is(pg_temp.edit(25, pg_temp.add(620, pg_temp.page(106, page => 2), item => 325)) ->> 'outcome', 'applied',
  'company 11 active: page 2 of its copy, by its own sealed count (2)');
select throws_ok($$select pg_temp.edit(25, pg_temp.add(621, pg_temp.page(106, page => 3), item => 325))$$, '22023',
  'TAKEOFF_TRACES_INVALID', 'not page 3, though company 10''s preparation says 9 and its launch 12');
select throws_ok($$select pg_temp.edit(25, pg_temp.add(624, pg_temp.page(107), item => 325))$$, '22023',
  'TAKEOFF_TRACES_INVALID', 'a copy company 11 confirmed without a count takes no page from company 10''s launch (12)');
select throws_ok($$select pg_temp.edit(25, pg_temp.add(622, pg_temp.page(105), item => 325))$$, 'P0002',
  'TAKEOFF_TRACES_PLAN_NOT_FOUND', 'company 10''s copy, though company 11''s preparation names it with a count');
select throws_ok($$select pg_temp.edit(20, pg_temp.add(623, pg_temp.page(100)))$$, '42501', 'TAKEOFF_TRACES_FORBIDDEN',
  'and nothing in company 10''s affaire');
reset role;
select results_eq($$select g.project_id, g.plan_file_id, g.page from public.takeoff_count_pages g
    where g.plan_file_id in (pg_temp.f(105), pg_temp.f(106), pg_temp.f(107)) order by g.project_id$$,
  $$values (pg_temp.f(25), pg_temp.f(106), 2)$$, 'the one page recorded across companies, in company 11''s affaire');

select * from finish();
rollback;
