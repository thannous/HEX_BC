begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select plan(11);

insert into auth.users(id, email, raw_user_meta_data)
values ('70500000-0000-4000-8000-000000000001', 'floor-review@example.test', '{}');
insert into public.tenants(id, name, slug)
values ('70500000-0000-4000-8000-000000000101', 'Floor fixture', 'floor-fixture');
insert into public.tenant_memberships(tenant_id, user_id, role)
values ('70500000-0000-4000-8000-000000000101', '70500000-0000-4000-8000-000000000001', 'engineer');
insert into public.estimate_projects(id, tenant_id, user_id, name)
values ('70500000-0000-4000-8000-000000000201', '70500000-0000-4000-8000-000000000101',
  '70500000-0000-4000-8000-000000000001', 'Plan fictif avec surfaces');
insert into public.estimate_versions(id, calc_engine_version, project_id, version_number)
values ('70500000-0000-4000-8000-000000000301', 1, '70500000-0000-4000-8000-000000000201', 1);
insert into public.takeoff_jobs(id, tenant_id, estimate_version_id, level, status, created_by)
values ('70500000-0000-4000-8000-000000000401', '70500000-0000-4000-8000-000000000101',
  '70500000-0000-4000-8000-000000000301', 'C', 'completed', '70500000-0000-4000-8000-000000000001');
insert into public.takeoff_results(id, tenant_id, job_id)
values ('70500000-0000-4000-8000-000000000501', '70500000-0000-4000-8000-000000000101', '70500000-0000-4000-8000-000000000401');
insert into public.takeoff_vector_pages(id, tenant_id, job_id, result_id, source_page, reading, schema_version)
values ('70500000-0000-4000-8000-000000000601', '70500000-0000-4000-8000-000000000101',
  '70500000-0000-4000-8000-000000000401', '70500000-0000-4000-8000-000000000501', 1, '{}', 1);
insert into public.takeoff_items(id, tenant_id, job_id, designation, quantity, unit, is_verified, verified_by, verified_at,
  rule_results, rules_evaluated_at)
values ('70500000-0000-4000-8000-000000000701', '70500000-0000-4000-8000-000000000101',
  '70500000-0000-4000-8000-000000000401', 'Revêtement fictif', 49.6, 'm2', true,
  '70500000-0000-4000-8000-000000000001', now(),
  '[{"rule":"area_printed","status":"pass","code":"AREA_PRINTED_CONSISTENT","version":3,"acceptable":true,"reason":"Ancienne revue"}]', now());

create function pg_temp.declare_floor(p_reference text default 'Tableau R1, case A', p_current boolean default true,
  p_actor uuid default '70500000-0000-4000-8000-000000000001')
returns jsonb language sql as $$
  select public.save_takeoff_page_surface_basis(item.tenant_id, item.job_id,
    '70500000-0000-4000-8000-000000000201', '70500000-0000-4000-8000-000000000301', p_actor,
    '70500000-0000-4000-8000-000000000601', null,
    jsonb_build_object('revision','70500000-0000-4000-8000-000000000602','declaration',
      jsonb_build_object('basis','net_floor','source','area_schedule','reference',p_reference)),
    public.takeoff_rule_version_stamp(item.tenant_id, '70500000-0000-4000-8000-000000000301'),
    jsonb_build_array(jsonb_build_object('id', item.id,
      'expected_updated_at', case when p_current then item.updated_at else item.updated_at - interval '1 second' end,
      'expected_stale_at', item.rules_stale_at, 'surface_quantity', '{"quantity":50,"proof":{"measured":49.6,"retained":50}}'::jsonb,
      'results', '[{"rule":"area_printed","status":"pass","code":"AREA_PRINTED_CONSISTENT","version":4,"acceptable":true,"reason":"Sol net dans la tolérance"}]'::jsonb)))
  from public.takeoff_items item where id = '70500000-0000-4000-8000-000000000701'
$$;

set local role authenticated;
select throws_ok($$ select pg_temp.declare_floor() $$, '42501', 'permission denied for function save_takeoff_page_surface_basis',
  'the browser cannot submit computed results to the writer');
reset role;
set local role service_role;
select throws_ok($$ select pg_temp.declare_floor('Hors affaire', true, '70500000-0000-4000-8000-000000000099') $$,
  '42501', 'TAKEOFF_SURFACE_BASIS_FORBIDDEN', 'an actor outside the project cannot declare a basis');
select throws_ok($$ select pg_temp.declare_floor('Tableau R1, case A', false) $$,
  '40001', 'TAKEOFF_SURFACE_BASIS_CHANGED', 'a stale line cancels the declaration and its results');
select is((select surface_basis from public.takeoff_vector_pages where id = '70500000-0000-4000-8000-000000000601'),
  null::jsonb, 'the conflict left the page without a declaration');
select is(pg_temp.declare_floor() ->> 'reopened', '1', 'the v3 acceptance reopens even when the new comparison passes');
select results_eq($$ select is_verified, quantity, metadata #>> '{page_surface_measure,measured}' from public.takeoff_items
  where id = '70500000-0000-4000-8000-000000000701' $$,
  $$ values (false, 50::numeric, '49.6'::text) $$, 'the higher quantity is applied to the line and its measurement is recoverable');
select is((select surface_basis #>> '{declaration,reference}' from public.takeoff_vector_pages
  where id = '70500000-0000-4000-8000-000000000601'), 'Tableau R1, case A', 'the page stores the source');
select is(pg_temp.declare_floor() ->> 'reopened', '0', 'replaying the declaration has no new effect');
select is(pg_temp.declare_floor('Tableau R2, case B'), null::jsonb, 'an earlier tab cannot overwrite the saved declaration');
select is((select count(*) from public.audit_logs where table_name = 'takeoff_vector_pages'
  and record_id = '70500000-0000-4000-8000-000000000601' and action = 'UPDATE'), 1::bigint,
  'only the committed declaration is recorded in history');
reset role;
-- A version with only a historical line in sqm still reaches the equipped-surface rule.
update public.takeoff_items set designation = 'Plancher chauffant fictif', unit = 'sqm', metadata = '{}', rule_results = '[]'
  where id = '70500000-0000-4000-8000-000000000701';
set local role service_role;
select ok(public.takeoff_rule_version_has_inputs('70500000-0000-4000-8000-000000000101', '70500000-0000-4000-8000-000000000301'),
  'an historical sqm heated floor with no other inputs reaches the rule recomputation');
reset role;
select * from finish();
rollback;
