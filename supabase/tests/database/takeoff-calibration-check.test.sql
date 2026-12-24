begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select plan(14);

insert into auth.users(id, email, raw_user_meta_data)
values ('7c000000-0000-4000-8000-000000000001', 'scale-review@example.test', '{}');
insert into public.tenants(id, name, slug)
values ('7c000000-0000-4000-8000-000000000101', 'Scale fixture', 'scale-fixture');
insert into public.tenant_memberships(tenant_id, user_id, role)
values ('7c000000-0000-4000-8000-000000000101', '7c000000-0000-4000-8000-000000000001', 'engineer');
insert into public.estimate_projects(id, tenant_id, user_id, name)
values ('7c000000-0000-4000-8000-000000000201', '7c000000-0000-4000-8000-000000000101',
  '7c000000-0000-4000-8000-000000000001', 'Plan fictif avec deux cotes');
insert into public.estimate_versions(id, calc_engine_version, project_id, version_number)
values ('7c000000-0000-4000-8000-000000000301', 1, '7c000000-0000-4000-8000-000000000201', 1);
insert into public.takeoff_jobs(id, tenant_id, estimate_version_id, level, status, created_by)
values ('7c000000-0000-4000-8000-000000000401', '7c000000-0000-4000-8000-000000000101',
  '7c000000-0000-4000-8000-000000000301', 'C', 'completed', '7c000000-0000-4000-8000-000000000001');
insert into public.takeoff_results(id, tenant_id, job_id)
values ('7c000000-0000-4000-8000-000000000501', '7c000000-0000-4000-8000-000000000101', '7c000000-0000-4000-8000-000000000401');
insert into public.takeoff_vector_pages(id, tenant_id, job_id, result_id, source_page, reading, schema_version)
values ('7c000000-0000-4000-8000-000000000601', '7c000000-0000-4000-8000-000000000101',
  '7c000000-0000-4000-8000-000000000401', '7c000000-0000-4000-8000-000000000501',
  1, '{"scale":{"calibration":{"denominator":50}}}', 1);
insert into public.takeoff_items(id, tenant_id, job_id, designation, quantity, unit, is_verified, verified_by, verified_at)
values ('7c000000-0000-4000-8000-000000000701', '7c000000-0000-4000-8000-000000000101',
  '7c000000-0000-4000-8000-000000000401', 'Tronçon fictif', 5, 'ml', true, '7c000000-0000-4000-8000-000000000001', now());

-- Use the same command with a correct or obsolete item version.
create function pg_temp.save_check(p_is_current boolean, p_actor uuid default '7c000000-0000-4000-8000-000000000001')
returns integer language sql as $$
  select public.save_takeoff_calibration_check(
    item.tenant_id, item.job_id, '7c000000-0000-4000-8000-000000000201', '7c000000-0000-4000-8000-000000000301', p_actor,
    '7c000000-0000-4000-8000-000000000601', '{"calibration":{"denominator":50}}',
    jsonb_build_object('id', repeat('a',64), 'comparison', '{"consistent":false}'::jsonb),
    public.takeoff_rule_version_stamp(item.tenant_id, '7c000000-0000-4000-8000-000000000301'),
    jsonb_build_array(jsonb_build_object('id', item.id,
      'expected_updated_at', case when p_is_current then item.updated_at else item.updated_at - interval '1 second' end,
      'expected_stale_at', item.rules_stale_at,
      'results', '[{"rule":"scale_dimension","status":"fail","code":"SCALE_DIMENSION_MISMATCH","version":2,"acceptable":true,"reason":"Seconde cote contradictoire","details":{"scale_source":"calibration"}}]'::jsonb)))
  from public.takeoff_items item where id = '7c000000-0000-4000-8000-000000000701'
$$;

select is(has_function_privilege('authenticated',
  'public.save_takeoff_calibration_check(uuid,uuid,uuid,uuid,uuid,uuid,jsonb,jsonb,text,jsonb)', 'execute'), false,
  'a browser cannot write server-computed scale results through the Data API');

set local role service_role;
select throws_ok($$select pg_temp.save_check(true, '7c000000-0000-4000-8000-000000000099')$$,
  '42501', 'TAKEOFF_CALIBRATION_CHECK_FORBIDDEN', 'an actor without access cannot save a calibration');
select throws_ok($$select pg_temp.save_check(false)$$, '40001', 'TAKEOFF_CALIBRATION_CHECK_CHANGED',
  'an obsolete item decision rejects the whole check');
select is((select reading #> '{scale,calibration,checks}' from public.takeoff_vector_pages
  where id = '7c000000-0000-4000-8000-000000000601'), null::jsonb, 'the obsolete command left no saved check');
select is(pg_temp.save_check(true), 1, 'saving the contradiction reopened the reviewed length');
select is((select public.takeoff_item_rule_blocked(rule_results, rules_stale, is_verified) from public.takeoff_items
  where id = '7c000000-0000-4000-8000-000000000701'), true, 'the reviewed length cannot be applied without a new confirmation');
select is((select public.takeoff_item_rule_blocked(rule_results, rules_stale, true) from public.takeoff_items
  where id = '7c000000-0000-4000-8000-000000000701'), false, 'the existing confirmation settles the apply guard');

create function pg_temp.replace_check(p_new_id text, p_is_current boolean)
returns integer language sql as $$
  select public.save_takeoff_calibration_check(
    item.tenant_id, item.job_id, '7c000000-0000-4000-8000-000000000201', '7c000000-0000-4000-8000-000000000301',
    '7c000000-0000-4000-8000-000000000001', page.id, page.reading -> 'scale',
    jsonb_build_object('id', p_new_id, 'replaces_check_id', repeat('a',64), 'comparison', '{"consistent":true}'::jsonb),
    case when p_is_current then public.takeoff_rule_version_stamp(item.tenant_id, '7c000000-0000-4000-8000-000000000301') else 'obsolete' end,
    jsonb_build_array(jsonb_build_object('id', item.id, 'expected_updated_at', item.updated_at,
      'expected_stale_at', item.rules_stale_at, 'results', '[{"rule":"scale_dimension","status":"pass","code":"SCALE_DIMENSION_CONSISTENT","version":2,"acceptable":false,"reason":"Seconde cote dans la tolérance"}]'::jsonb)))
  from public.takeoff_items item join public.takeoff_vector_pages page on page.job_id = item.job_id and page.tenant_id = item.tenant_id
  where item.id = '7c000000-0000-4000-8000-000000000701' and page.id = '7c000000-0000-4000-8000-000000000601'
$$;

do $$
begin
  perform set_config('takeoff_calibration_test.pre_replacement_stamp',
    public.takeoff_rule_version_stamp('7c000000-0000-4000-8000-000000000101', '7c000000-0000-4000-8000-000000000301'), true);
end;
$$;
select is(pg_temp.replace_check(repeat('b',64), false), null::integer, 'an obsolete review cannot replace a control');
select is(pg_temp.replace_check(repeat('b',64), true), 0, 'a consistent replacement updates previously affected rule results');
select is((select jsonb_array_length(reading #> '{scale,calibration,checks}') from public.takeoff_vector_pages
  where id = '7c000000-0000-4000-8000-000000000601'), 2, 'the contradictory original remains in the audit history');
select is(pg_temp.replace_check(repeat('b',64), true), 0, 'retrying the same replacement is idempotent');
select is(pg_temp.replace_check(repeat('c',64), true), null::integer, 'a superseded control cannot branch into another replacement');
select is((select count(*) from public.takeoff_items item
  cross join lateral public.write_takeoff_rule_results(
    item.tenant_id, '7c000000-0000-4000-8000-000000000301',
    jsonb_build_array(jsonb_build_object('id', item.id, 'expected_updated_at', item.updated_at,
      'expected_stale_at', item.rules_stale_at, 'results', '[{"rule":"scale_dimension","status":"fail","code":"SCALE_DIMENSION_MISMATCH","version":2,"acceptable":true,"reason":"Seconde cote contradictoire"}]'::jsonb)),
    '[]'::jsonb, current_setting('takeoff_calibration_test.pre_replacement_stamp')
  ) as saved where item.id = '7c000000-0000-4000-8000-000000000701'),
  0::bigint, 'an in-flight version rule evaluation cannot restore the replaced contradiction');
select results_eq($$ select rule_results -> 0 ->> 'status', is_verified, quantity from public.takeoff_items
  where id = '7c000000-0000-4000-8000-000000000701' $$,
  $$ values ('pass'::text, false, 5::numeric) $$, 'the remaining review and measured quantity are preserved after clearing the contradiction');
reset role;

select * from finish();
rollback;
