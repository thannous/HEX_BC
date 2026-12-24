-- TI-662: the vector reading of a takeoff job (pages and item geometries) is
-- written by the worker only and read through the job's access. Ways it could
-- leak or drift, written before the fixtures:
-- - a client (authenticated) inserts, updates or deletes a page or a geometry,
--   or anonymous reads them;
-- - a member of another tenant, or an engineer of the same tenant who cannot
--   access the job's estimate, reads them;
-- - a page is attached to another job's result, a geometry to another job's
--   item or page, or a row keeps a tenant other than its job's;
-- - clearing a job's results (retry, cancel) leaves its pages and geometries.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

select ok((select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.takeoff_vector_pages'::regclass), 'vector pages force RLS');
select ok((select relrowsecurity and relforcerowsecurity from pg_class where oid = 'public.takeoff_item_geometries'::regclass), 'item geometries force RLS');
select is(has_table_privilege('anon', 'public.takeoff_vector_pages', 'SELECT'), false, 'anonymous cannot read vector pages');
select is(has_table_privilege('anon', 'public.takeoff_item_geometries', 'SELECT'), false, 'anonymous cannot read geometries');
select is(has_table_privilege('authenticated', 'public.takeoff_vector_pages', 'SELECT'), true, 'authenticated reads vector pages through RLS');
select is(has_table_privilege('authenticated', 'public.takeoff_item_geometries', 'SELECT'), true, 'authenticated reads geometries through RLS');
select is(has_table_privilege('authenticated', format('public.%I', relation), privilege), false,
  format('authenticated has no %s on %s: the worker writes them', privilege, relation))
from (values ('takeoff_vector_pages'), ('takeoff_item_geometries')) as relations(relation)
cross join (values ('INSERT'), ('UPDATE'), ('DELETE')) as privileges(privilege);
select is(has_table_privilege('service_role', format('public.%I', relation), privilege), true,
  format('the worker keeps %s on %s', privilege, relation))
from (values ('takeoff_vector_pages'), ('takeoff_item_geometries')) as relations(relation)
cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) as privileges(privilege);

-- Fixtures: tenant A (owner engineer 1, engineer 2 of another project), tenant B (engineer 3).
insert into auth.users(id, email, raw_user_meta_data)
select ('7e000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'vectors-' || n || '@example.test', '{}'::jsonb
from generate_series(1, 3) n;
update public.tenant_memberships set is_default = false where user_id::text like '7e000000-%';
insert into public.tenants(id, name, slug) values
('7e000000-0000-4000-8000-000000000101', 'Vector fixture', 'vector-fixture'),
('7e000000-0000-4000-8000-000000000102', 'Foreign vector fixture', 'vector-foreign');
insert into public.tenant_memberships(tenant_id, user_id, role, is_default, created_at) values
('7e000000-0000-4000-8000-000000000101', '7e000000-0000-4000-8000-000000000001', 'engineer', true, '2020-01-01'),
('7e000000-0000-4000-8000-000000000101', '7e000000-0000-4000-8000-000000000002', 'engineer', true, '2020-01-01'),
('7e000000-0000-4000-8000-000000000102', '7e000000-0000-4000-8000-000000000003', 'engineer', true, '2020-01-01');
insert into public.estimate_projects(id, tenant_id, user_id, name) values
('7e000000-0000-4000-8000-000000000201', '7e000000-0000-4000-8000-000000000101', '7e000000-0000-4000-8000-000000000001', 'Vector project'),
('7e000000-0000-4000-8000-000000000202', '7e000000-0000-4000-8000-000000000101', '7e000000-0000-4000-8000-000000000002', 'Other project'),
('7e000000-0000-4000-8000-000000000203', '7e000000-0000-4000-8000-000000000102', '7e000000-0000-4000-8000-000000000003', 'Foreign project');
insert into public.estimate_versions(id, calc_engine_version, project_id, version_number) values
('7e000000-0000-4000-8000-000000000301', 1, '7e000000-0000-4000-8000-000000000201', 1),
('7e000000-0000-4000-8000-000000000303', 1, '7e000000-0000-4000-8000-000000000203', 1);
insert into public.takeoff_jobs(id, tenant_id, estimate_version_id, level, created_by, source_file_path) values
('7e000000-0000-4000-8000-000000000401', '7e000000-0000-4000-8000-000000000101', '7e000000-0000-4000-8000-000000000301', 'C',
 '7e000000-0000-4000-8000-000000000001', '7e000000-0000-4000-8000-000000000101/7e000000-0000-4000-8000-000000000401/plan.pdf'),
('7e000000-0000-4000-8000-000000000402', '7e000000-0000-4000-8000-000000000102', '7e000000-0000-4000-8000-000000000303', 'C',
 '7e000000-0000-4000-8000-000000000003', '7e000000-0000-4000-8000-000000000102/7e000000-0000-4000-8000-000000000402/plan.pdf');
insert into public.takeoff_results(id, tenant_id, job_id) values
('7e000000-0000-4000-8000-000000000501', '7e000000-0000-4000-8000-000000000101', '7e000000-0000-4000-8000-000000000401'),
('7e000000-0000-4000-8000-000000000502', '7e000000-0000-4000-8000-000000000102', '7e000000-0000-4000-8000-000000000402');
insert into public.takeoff_items(id, tenant_id, job_id, result_id, designation, quantity, unit) values
('7e000000-0000-4000-8000-000000000601', '7e000000-0000-4000-8000-000000000101', '7e000000-0000-4000-8000-000000000401',
 '7e000000-0000-4000-8000-000000000501', 'EF PVC DN 40', 5, 'ml'),
('7e000000-0000-4000-8000-000000000602', '7e000000-0000-4000-8000-000000000102', '7e000000-0000-4000-8000-000000000402',
 '7e000000-0000-4000-8000-000000000502', 'EF PVC DN 40', 3, 'ml');

-- The tenant follows the result's job, whatever the writer sends.
insert into public.takeoff_vector_pages(id, tenant_id, job_id, result_id, source_page, reading, schema_version) values
('7e000000-0000-4000-8000-000000000701', '7e000000-0000-4000-8000-000000000102', '7e000000-0000-4000-8000-000000000401',
 '7e000000-0000-4000-8000-000000000501', 1, '{"scale":{"status":"format"}}', 1),
('7e000000-0000-4000-8000-000000000702', '7e000000-0000-4000-8000-000000000102', '7e000000-0000-4000-8000-000000000402',
 '7e000000-0000-4000-8000-000000000502', 1, '{"scale":{"status":"unverified"}}', 1);
select is((select tenant_id from public.takeoff_vector_pages where id = '7e000000-0000-4000-8000-000000000701'),
  '7e000000-0000-4000-8000-000000000101'::uuid, 'a page takes the tenant of its result''s job');
insert into public.takeoff_item_geometries(takeoff_item_id, tenant_id, job_id, vector_page_id, geometry, schema_version) values
('7e000000-0000-4000-8000-000000000601', '7e000000-0000-4000-8000-000000000101', '7e000000-0000-4000-8000-000000000401',
 '7e000000-0000-4000-8000-000000000701', '{"length_m":5}', 1),
('7e000000-0000-4000-8000-000000000602', '7e000000-0000-4000-8000-000000000102', '7e000000-0000-4000-8000-000000000402',
 '7e000000-0000-4000-8000-000000000702', '{"length_m":3}', 1);

select throws_ok($$insert into public.takeoff_vector_pages(job_id, result_id, source_page, reading, schema_version)
  values ('7e000000-0000-4000-8000-000000000401', '7e000000-0000-4000-8000-000000000502', 2, '{}', 1)$$,
  '23514', 'TAKEOFF_VECTOR_JOB_MISMATCH', 'a page cannot hang on another job''s result');
select throws_ok($$update public.takeoff_item_geometries set vector_page_id = '7e000000-0000-4000-8000-000000000702'
  where takeoff_item_id = '7e000000-0000-4000-8000-000000000601'$$,
  '23514', 'TAKEOFF_VECTOR_GEOMETRY_PAGE_MISMATCH', 'a geometry cannot move to another job''s page');
select throws_ok($$insert into public.takeoff_vector_pages(job_id, result_id, source_page, reading, schema_version)
  values ('7e000000-0000-4000-8000-000000000401', '7e000000-0000-4000-8000-000000000501', 3, '[]', 1)$$,
  '23514', null, 'a page reading is an object');
select throws_ok($$insert into public.takeoff_vector_pages(job_id, result_id, source_page, reading, schema_version)
  values ('7e000000-0000-4000-8000-000000000401', '7e000000-0000-4000-8000-000000000501', 1, '{}', 1)$$,
  '23505', null, 'a result reads a page once');

-- The job's owner reads the job's rows only.
select set_config('request.jwt.claim.sub', '7e000000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"7e000000-0000-4000-8000-000000000001"}', true);
set local role authenticated;
select is((select count(*) from public.takeoff_vector_pages), 1::bigint, 'the owner reads the vector page of their job');
select is((select count(*) from public.takeoff_item_geometries), 1::bigint, 'the owner reads the geometry of their job');
select throws_ok($$insert into public.takeoff_vector_pages(job_id, result_id, source_page, reading, schema_version)
  values ('7e000000-0000-4000-8000-000000000401', '7e000000-0000-4000-8000-000000000501', 9, '{}', 1)$$,
  '42501', null, 'a client cannot write a vector page');
select throws_ok($$update public.takeoff_item_geometries set geometry = '{"length_m":50}'$$,
  '42501', null, 'a client cannot rewrite a geometry');
select throws_ok($$delete from public.takeoff_vector_pages$$, '42501', null, 'a client cannot delete a vector page');
reset role;

-- An engineer of the same tenant without access to the job's estimate reads nothing.
select set_config('request.jwt.claim.sub', '7e000000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"7e000000-0000-4000-8000-000000000002"}', true);
set local role authenticated;
select is((select count(*) from public.takeoff_vector_pages), 0::bigint, 'another project''s engineer reads no vector page');
select is((select count(*) from public.takeoff_item_geometries), 0::bigint, 'another project''s engineer reads no geometry');
reset role;

-- A member of another tenant reads their own rows, never tenant A's.
select set_config('request.jwt.claim.sub', '7e000000-0000-4000-8000-000000000003', true);
select set_config('request.jwt.claims', '{"role":"authenticated","sub":"7e000000-0000-4000-8000-000000000003"}', true);
set local role authenticated;
select is((select array_agg(id::text) from public.takeoff_vector_pages), array['7e000000-0000-4000-8000-000000000702'],
  'a foreign tenant reads only its own vector page');
select is((select array_agg(takeoff_item_id::text) from public.takeoff_item_geometries), array['7e000000-0000-4000-8000-000000000602'],
  'a foreign tenant reads only its own geometry');
reset role;

-- A growth that would exceed the deduction budget rolls back and still allows removal.
create function pg_temp.vector_id(n integer) returns uuid language sql immutable as $$
  select ('7e000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
insert into public.plan_sets(id, tenant_id, project_id, name)
values (pg_temp.vector_id(801), pg_temp.vector_id(101), pg_temp.vector_id(201), 'Plans du métré');
insert into public.plan_files(id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
values (pg_temp.vector_id(802), pg_temp.vector_id(101), pg_temp.vector_id(801), 'sol.pdf',
  concat_ws('/', pg_temp.vector_id(101), pg_temp.vector_id(801), pg_temp.vector_id(802), 'sol.pdf'), 'application/pdf', 8, 1);
-- Seed a job that has already completed and attested its plan.
set local session_replication_role = replica;
insert into public.takeoff_jobs(id, tenant_id, project_id, plan_set_id, level, status, created_by, source_file_path, preparation_snapshot)
select pg_temp.vector_id(803), tenant_id, pg_temp.vector_id(201), plan_set_id, 'C', 'completed', pg_temp.vector_id(1), file_path,
  jsonb_build_object('preparation', jsonb_build_object('sources', jsonb_build_array(jsonb_build_object(
    'document_id', id, 'plan_set_id', plan_set_id, 'kind', 'plan', 'active', true, 'confirmed', true, 'content_hash', 'fictional-plan'))))
from public.plan_files where id = pg_temp.vector_id(802);
set local session_replication_role = origin;
insert into public.takeoff_results(id, tenant_id, job_id) values (pg_temp.vector_id(804), pg_temp.vector_id(101), pg_temp.vector_id(803));
insert into public.takeoff_vector_pages(id, tenant_id, job_id, result_id, plan_file_id, source_page, reading, schema_version)
values (pg_temp.vector_id(805), pg_temp.vector_id(101), pg_temp.vector_id(803), pg_temp.vector_id(804), pg_temp.vector_id(802), 1, '{"scale":{"status":"calibrated"}}', 1);

with added_items as (
  insert into public.takeoff_items(id, tenant_id, job_id, result_id, designation, quantity, unit, source_page)
  select pg_temp.vector_id(810 + n), pg_temp.vector_id(101), pg_temp.vector_id(803), pg_temp.vector_id(804), 'Pièce ' || n, 100, 'm2', 1
  from generate_series(0, 16) n returning id, tenant_id, job_id
)
insert into public.takeoff_item_geometries(takeoff_item_id, tenant_id, job_id, vector_page_id, geometry, schema_version, surface_deductions)
select id, tenant_id, job_id, pg_temp.vector_id(805), '{"kind":"surface"}', 1,
  case when id <> pg_temp.vector_id(810) then
    jsonb_build_object('revision', 1, 'zones', jsonb_build_array(jsonb_build_object('reason', repeat('x', 126000))))
  end
from added_items;

create function pg_temp.save_surface_deduction(previous integer, zones jsonb,
  expected_scale jsonb default '{"status":"calibrated"}') returns boolean language sql as $$
  select public.write_takeoff_surface_deductions(pg_temp.vector_id(101), pg_temp.vector_id(803), pg_temp.vector_id(810),
    pg_temp.vector_id(805), pg_temp.vector_id(1),
    public.read_takeoff_surface_dossier_stamp(pg_temp.vector_id(101), pg_temp.vector_id(201)), 'fictional-plan', previous, expected_scale,
    jsonb_build_object('revision', previous + 1, 'zones', zones))
$$;
select ok(pg_temp.save_surface_deduction(0, '[{"reason":"Trémie"}]'), 'a deduction fits below the job budget');
select throws_ok($$ select pg_temp.save_surface_deduction(1, jsonb_build_array(jsonb_build_object('reason', repeat('x', 100000)))) $$,
  '22023', 'TAKEOFF_SURFACE_DEDUCTIONS_TOO_LARGE', 'the job rejects a deduction that would make its overlays too large');
select is((select surface_deductions ->> 'revision' from public.takeoff_item_geometries where takeoff_item_id = pg_temp.vector_id(810)),
  '1', 'the rejected save preserves the last deduction revision');
select is(pg_temp.save_surface_deduction(1, '[]', '{"status":"format"}'), false,
  'a deduction cannot be changed after the surface scale changes');
select ok(pg_temp.save_surface_deduction(1, '[]'), 'the saved deduction can still be removed using the current scale');

-- A trace receipt recalls the real page; sending, retaining and selecting items are separate gestures.
create function pg_temp.pipe_receipt(actor integer, stamp text, reason text default 'Raccord contrôlé')
returns jsonb language sql as $$
  select public.save_takeoff_pipe_trace(pg_temp.vector_id(101),pg_temp.vector_id(803),pg_temp.vector_id(805),
    pg_temp.vector_id(actor),pg_temp.vector_id(890),stamp,jsonb_build_object('page_id',pg_temp.vector_id(805),
    'plan_file_id',pg_temp.vector_id(802),'source_page',1,'source_sha256','fictional-plan','revision','fictional-revision','seed_id','seed','choices','{}'::jsonb,'reason',reason,
    'network','EF','length_m',4,'segments',jsonb_build_array(jsonb_build_object('segment_m',jsonb_build_array(0,0,4,0)))));
$$;
create temporary table pipe_stamp as select public.takeoff_pipe_trace_stamp(pg_temp.vector_id(101),pg_temp.vector_id(803),pg_temp.vector_id(805)) as value;
select is(pg_temp.pipe_receipt(2,(select value from pipe_stamp)), null::jsonb, 'another engineer cannot validate a route on the owner’s job');
-- Attach the analysis to its own project's version, as happens on its first send.
set local session_replication_role = replica;
update public.takeoff_jobs set estimate_version_id=pg_temp.vector_id(301) where id=pg_temp.vector_id(803);
set local session_replication_role = origin;
select is(pg_temp.pipe_receipt(2,(select value from pipe_stamp)), null::jsonb, 'another engineer cannot validate after the job is attached to a version');
select is(pg_temp.pipe_receipt(1,'old stamp'), null::jsonb, 'a stale page cannot record a route');
update public.takeoff_vector_pages set reading = reading || '{"scope_review_networks":["EF"]}'::jsonb where id=pg_temp.vector_id(805);
select is(pg_temp.pipe_receipt(1,(select value from pipe_stamp)), null::jsonb, 'an updated scope warning invalidates the operator’s proposal');
update public.takeoff_vector_pages set reading = (reading - 'scope_review_networks') || '{"reading_version":19}'::jsonb where id=pg_temp.vector_id(805);
select is(pg_temp.pipe_receipt(1,(select value from pipe_stamp)), null::jsonb, 'a new reading version invalidates the operator’s proposal');
update public.takeoff_vector_pages set reading = reading - 'reading_version' where id=pg_temp.vector_id(805);
select is(pg_temp.pipe_receipt(1,(select value from pipe_stamp))->>'length_m','4','the operator records the reconstructed length');
select is(pg_temp.pipe_receipt(1,(select value from pipe_stamp))->>'id',
  (select id::text from public.takeoff_pipe_trace_receipts where vector_page_id=pg_temp.vector_id(805)), 'retry returns the same saved receipt');
select is(pg_temp.pipe_receipt(1,(select value from pipe_stamp),'Un autre motif'),null::jsonb,'an intent cannot replay a different route');
select is((select count(*) from public.takeoff_pipe_trace_receipts where vector_page_id=pg_temp.vector_id(805)),1::bigint,'one immutable proof survived the retry');

-- A lost response can be replayed after the sheet was recalibrated. A lookup never creates a receipt.
update public.takeoff_vector_pages set reading='{"reading_version":20,"scale":{"status":"unverified"}}'::jsonb where id=pg_temp.vector_id(805);
create function pg_temp.replay_pipe_intent(branches jsonb) returns jsonb language sql as $$
  select public.save_takeoff_pipe_trace(pg_temp.vector_id(101),pg_temp.vector_id(803),pg_temp.vector_id(805),pg_temp.vector_id(1),pg_temp.vector_id(890),
    p_proof=>jsonb_build_object('source_sha256','fictional-plan','revision','fictional-revision','seed_id','seed','reason','Raccord contrôlé','choices',branches));
$$;
select is(pg_temp.replay_pipe_intent('{}')->>'id', (select id::text from public.takeoff_pipe_trace_receipts where vector_page_id=pg_temp.vector_id(805)),
  'an identical command recovers the original receipt after the source reading changed');
select throws_ok($$ select pg_temp.replay_pipe_intent('{"tee":"stop"}') $$,'23505','TAKEOFF_PIPE_TRACE_INTENT_CONFLICT',
  'replay with an extra branch conflicts even after a new reading');

-- Both scales are printed on the same page. A stored axis identifies its view independently of its metre coordinates.
update public.takeoff_vector_pages set reading='{"reading_version":20,"scale":{"status":"zoned","zones":[
  {"title":"Ensemble","status":"verified","denominator":100},{"title":"Détail","status":"verified","denominator":50}]}}'
where id=pg_temp.vector_id(805);
update public.takeoff_item_geometries set geometry='{"kind":"network","scale_zone":1}' where takeoff_item_id=pg_temp.vector_id(810);
update public.takeoff_item_geometries set geometry='{"kind":"network","scale_zone":0}' where takeoff_item_id=pg_temp.vector_id(811);
create function pg_temp.save_detail_pipe(intent_id integer, axis integer) returns jsonb language sql as $$
  select public.save_takeoff_pipe_trace(pg_temp.vector_id(101),pg_temp.vector_id(803),pg_temp.vector_id(805),pg_temp.vector_id(1),pg_temp.vector_id(intent_id),
    public.takeoff_pipe_trace_stamp(pg_temp.vector_id(101),pg_temp.vector_id(803),pg_temp.vector_id(805)),
    jsonb_build_object('page_id',pg_temp.vector_id(805),'plan_file_id',pg_temp.vector_id(802),'source_page',1,
      'source_sha256','fictional-plan','reason','Détail contrôlé','scale',jsonb_build_object('status','verified','zone','Détail','denominator',50),
      'network','ECS','length_m',6.55,'segments',jsonb_build_array(jsonb_build_object('itemId',pg_temp.vector_id(axis)))));
$$;
select is(pg_temp.save_detail_pipe(891,810) #>> '{scale,zone}','Détail','a route on the verified detail keeps its own scale');
select is(pg_temp.save_detail_pipe(892,811),null::jsonb,'an overview axis cannot seal a detail receipt');
update public.takeoff_vector_pages set reading=jsonb_set(reading,'{scale,zones,1,status}','"dimension_mismatch"') where id=pg_temp.vector_id(805);
select is(pg_temp.save_detail_pipe(893,810),null::jsonb,'a contradicted detail cannot seal a receipt');

-- The same engineer can see another company, but must select it to read its proof.
update public.tenant_memberships set is_default=false where user_id=pg_temp.vector_id(1);
insert into public.tenant_memberships(tenant_id,user_id,role,is_default) values(pg_temp.vector_id(102),pg_temp.vector_id(1),'admin',true);
select set_config('request.jwt.claim.sub',pg_temp.vector_id(1)::text,true);
select set_config('request.jwt.claims',jsonb_build_object('role','authenticated','sub',pg_temp.vector_id(1))::text,true);
set local role authenticated;
select is((select count(*) from public.takeoff_pipe_trace_receipts where vector_page_id=pg_temp.vector_id(805)),0::bigint,'the dual-company member cannot read a receipt from the inactive tenant');
reset role;

-- Clearing the job's results (retry, cancel) deletes its vector rows.
delete from public.takeoff_items where job_id = '7e000000-0000-4000-8000-000000000401';
delete from public.takeoff_results where job_id = '7e000000-0000-4000-8000-000000000401';
select is((select count(*) from public.takeoff_vector_pages where job_id = '7e000000-0000-4000-8000-000000000401'), 0::bigint,
  'clearing the results deletes the job''s vector pages');
select is((select count(*) from public.takeoff_item_geometries where job_id = '7e000000-0000-4000-8000-000000000401'), 0::bigint,
  'clearing the items deletes their geometries');

select * from finish();
rollback;
