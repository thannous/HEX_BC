begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('9f590000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
insert into auth.users(id, email, raw_user_meta_data)
select pg_temp.f(n), 'reduction-' || n || '@example.test', '{}'::jsonb from generate_series(1, 2) n;
update public.tenant_memberships set is_default = false where user_id in (pg_temp.f(1), pg_temp.f(2));
insert into public.tenants(id, name, slug) values
  (pg_temp.f(10), 'Retraits fictifs A', 'reduction-fixture-a'), (pg_temp.f(11), 'Retraits fictifs B', 'reduction-fixture-b');
insert into public.tenant_memberships(tenant_id, user_id, role, is_default) values
  (pg_temp.f(10), pg_temp.f(1), 'engineer', true), (pg_temp.f(11), pg_temp.f(1), 'admin', false),
  (pg_temp.f(11), pg_temp.f(2), 'engineer', true);
insert into public.estimate_projects(id, tenant_id, user_id, name) values
  (pg_temp.f(20), pg_temp.f(10), pg_temp.f(1), 'Vue A'), (pg_temp.f(21), pg_temp.f(11), pg_temp.f(2), 'Vue B');
insert into public.estimate_versions(id, project_id, version_number) values
  (pg_temp.f(30), pg_temp.f(20), 1), (pg_temp.f(31), pg_temp.f(21), 1);
insert into public.takeoff_jobs(id, tenant_id, estimate_version_id, created_by, level, status, source_file_name) values
  (pg_temp.f(40), pg_temp.f(10), pg_temp.f(30), pg_temp.f(1), 'C', 'completed', 'ensemble.pdf'),
  (pg_temp.f(41), pg_temp.f(10), pg_temp.f(30), pg_temp.f(1), 'C', 'completed', 'detail.pdf'),
  (pg_temp.f(42), pg_temp.f(11), pg_temp.f(31), pg_temp.f(2), 'C', 'completed', 'autre.pdf');
insert into public.takeoff_results(id, tenant_id, job_id) values (pg_temp.f(50), pg_temp.f(10), pg_temp.f(41));
insert into public.takeoff_vector_pages(id, tenant_id, job_id, result_id, source_page, reading, schema_version)
values (pg_temp.f(60), pg_temp.f(10), pg_temp.f(41), pg_temp.f(50), 1, '{}', 1);

create function pg_temp.reduction(reason text, target integer) returns jsonb language sql immutable as $$
  select jsonb_build_object('reason', reason, 'geometry_key', repeat(case when reason = 'duplicate' then 'a' else 'b' end, 64),
    case when reason = 'duplicate' then 'partner_item_id' else 'detail_page_id' end, pg_temp.f(target))
$$;
create function pg_temp.offer(reason text, target integer) returns jsonb language sql immutable as $$
  select jsonb_build_object('status', 'fail', 'acceptable', true, 'version', 101, 'reason', 'Géométrie fictive',
    'rule', case when reason = 'duplicate' then 'zone_overlap' else 'zone_coverage' end,
    'code', case when reason = 'duplicate' then 'ZONE_OVERLAP_DUPLICATE' else 'ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN' end,
    'details', jsonb_build_object('reduction_target', pg_temp.reduction(reason, target),
      case when reason = 'duplicate' then 'overlap_m' else 'uncovered_m' end, case when reason = 'duplicate' then 4 else 3 end))
$$;
insert into public.takeoff_items(id, tenant_id, job_id, designation, unit, quantity, rules_evaluated_at, rule_results, updated_at) values
  (pg_temp.f(70), pg_temp.f(10), pg_temp.f(40), 'EF A', 'ml', 12, '2026-11-30',
    jsonb_build_array(pg_temp.offer('duplicate', 71), pg_temp.offer('coverage', 60)), '2026-11-29'),
  (pg_temp.f(71), pg_temp.f(10), pg_temp.f(41), 'EF A détail', 'ml', 4, '2026-11-30', '[]', '2026-11-29'),
  (pg_temp.f(72), pg_temp.f(11), pg_temp.f(42), 'EF B', 'ml', 7, '2026-11-30', '[]', '2026-11-29'),
  (pg_temp.f(73), pg_temp.f(10), pg_temp.f(40), 'EF historique', 'ml', 9, '2026-11-30', '[]', '2026-11-29');

create function pg_temp.save(target jsonb, quantity numeric, revision timestamptz, evaluation timestamptz)
returns setof public.takeoff_items language sql as $$
  select * from public.update_takeoff_item_for_review(pg_temp.f(10), pg_temp.f(40), pg_temp.f(70), revision,
    jsonb_build_object('quantity', quantity, 'quantity_reductions', target), evaluation)
$$;
select set_config('request.jwt.claim.sub', pg_temp.f(1)::text, true);
select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.f(1), 'role', 'authenticated')::text, true);
set local role authenticated;
select is((select array[quantity::text, quantity_reductions::text] from public.takeoff_items where id = pg_temp.f(73)),
  array['9.000', '[]'], 'historical line keeps its quantity and has no inferred target');
select throws_ok($$select * from public.update_takeoff_item_for_review(pg_temp.f(10), pg_temp.f(40), pg_temp.f(70),
  '2026-11-29', jsonb_build_object('quantity', 8, 'quantity_reductions', pg_temp.reduction('duplicate', 71)))$$,
  '22023', 'TAKEOFF_ITEM_PATCH_INVALID', 'a guided target needs the six-argument RPC');
select throws_ok($$update public.takeoff_items set quantity = 8, quantity_reductions = pg_temp.reduction('duplicate', 71)
  where id = pg_temp.f(70)$$, '22023', 'TAKEOFF_REDUCTION_INVALID', 'a direct write without both tokens is refused');
select throws_ok($$update public.takeoff_items set quantity = 8, quantity_reductions = jsonb_build_object(
  'target', pg_temp.reduction('duplicate', 71), 'expected_updated_at', '2026-11-29', 'expected_rules_evaluated_at', '2026-11-28')
  where id = pg_temp.f(70)$$, '22023', 'TAKEOFF_REDUCTION_INVALID', 'the table refuses an older evaluation even with the current row revision');
select throws_ok($$select * from pg_temp.save(pg_temp.reduction('duplicate', 72), 8, '2026-11-29', '2026-11-30')$$,
  '22023', 'TAKEOFF_REDUCTION_INVALID', 'a target in the other tenant is refused');
select throws_ok($$select * from pg_temp.save(pg_temp.reduction('duplicate', 71) || jsonb_build_object('geometry_key', repeat('c', 64)),
  8, '2026-11-29', '2026-11-30')$$, '22023', 'TAKEOFF_REDUCTION_INVALID', 'the right partner with another geometry cannot replay a deduction');
select throws_ok($$select * from pg_temp.save(pg_temp.reduction('duplicate', 71), 7, '2026-11-29', '2026-11-30')$$,
  '22023', 'TAKEOFF_REDUCTION_INVALID', 'a quantity differing from the shown removal is refused');
select is((select count(*) from pg_temp.save(pg_temp.reduction('coverage', 60), 9, '2026-11-29', '2026-11-28')),
  0::bigint, 'a stale evaluation is refused');
select is((select count(*) from pg_temp.save(pg_temp.reduction('coverage', 60), 9, '2026-11-28', '2026-11-30')),
  0::bigint, 'the current evaluation does not authorize an old row revision');
select is((select array[quantity::text, quantity_reductions::text] from public.takeoff_items where id = pg_temp.f(70)),
  array['12.000', '[]'], 'all refused writes leave both quantity and targets intact');
select is((select quantity from pg_temp.save(pg_temp.reduction('coverage', 60), 9, '2026-11-29', '2026-11-30')),
  9::numeric, 'the quantity and coverage target are saved together');
select is((select quantity_reductions from public.takeoff_items where id = pg_temp.f(70)),
  jsonb_build_array(pg_temp.reduction('coverage', 60) || '{"removed_mm":3000}'::jsonb), 'a fresh review reads the saved target and reason');
select is((select count(*) from pg_temp.save(pg_temp.reduction('coverage', 60), 9, '2026-11-29', '2026-11-30')),
  0::bigint, 'replaying the request cannot deduct twice');
select is((select rules_stale from public.takeoff_items where id = pg_temp.f(71)), true, 'the partner waits for recalculation');

-- Simulate the recalculator having removed the coverage warning while keeping the duplicate.
reset role;
update public.takeoff_items set rule_results = jsonb_build_array(pg_temp.offer('duplicate', 71)),
  rules_evaluated_at = '2026-12-01', rules_stale = false, rules_stale_at = null where id = pg_temp.f(70);
set local role authenticated;
select is((select quantity from pg_temp.save(pg_temp.reduction('duplicate', 71), 5,
  (select updated_at from public.takeoff_items where id = pg_temp.f(70)), '2026-12-01')), 5::numeric,
  'a current duplicate correction can follow the saved coverage correction');
select is((select quantity_reductions from public.takeoff_items where id = pg_temp.f(70)), jsonb_build_array(
  pg_temp.reduction('coverage', 60) || '{"removed_mm":3000}'::jsonb,
  pg_temp.reduction('duplicate', 71) || '{"removed_mm":4000}'::jsonb), 'both reasons keep their own target and amount');
select is((select count(*) from public.takeoff_items where id = pg_temp.f(72)),
  0::bigint, 'membership in the other tenant cannot expose its rows from the active tenant');
select is((select count(*) from public.update_takeoff_item_for_review(pg_temp.f(11), pg_temp.f(42), pg_temp.f(72),
  '2026-11-29', '{"quantity": 3}', '2026-11-30')), 0::bigint, 'the inactive tenant cannot be written through the review RPC');

-- The same actor has enough rights in B once it becomes active, and loses reads of the stored target in A.
reset role;
update public.tenant_memberships set is_default = false where tenant_id = pg_temp.f(10) and user_id = pg_temp.f(1);
update public.tenant_memberships set is_default = true where tenant_id = pg_temp.f(11) and user_id = pg_temp.f(1);
set local role authenticated;
select is((select quantity from public.takeoff_items where id = pg_temp.f(72)), 7::numeric,
  'the same actor can read B after switching active tenant');
select is((select count(quantity_reductions) from public.takeoff_items where id = pg_temp.f(70)), 0::bigint,
  'the switch hides the target in A');
reset role;
update public.tenant_memberships set is_default = false where tenant_id = pg_temp.f(11) and user_id = pg_temp.f(1);
update public.tenant_memberships set is_default = true where tenant_id = pg_temp.f(10) and user_id = pg_temp.f(1);
set local role authenticated;

-- The other tenant cannot read the persisted target and the manual replacement only clears the active deductions.
select set_config('request.jwt.claim.sub', pg_temp.f(2)::text, true);
select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.f(2), 'role', 'authenticated')::text, true);
select is((select count(quantity_reductions) from public.takeoff_items where id = pg_temp.f(70)), 0::bigint,
  'the second tenant reads neither the guided quantity nor its target');
select set_config('request.jwt.claim.sub', pg_temp.f(1)::text, true);
select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.f(1), 'role', 'authenticated')::text, true);
select is((select quantity_reductions from public.update_takeoff_item_for_review(pg_temp.f(10), pg_temp.f(40), pg_temp.f(70),
  (select updated_at from public.takeoff_items where id = pg_temp.f(70)), '{"quantity": 6}')), '[]'::jsonb,
  'replacing the quantity by hand clears the active allocations');
reset role;
select is((select count(*) from public.audit_logs where tenant_id = pg_temp.f(10) and record_id = pg_temp.f(40)
  and after_data #>> '{metadata,reduction,reason}' in ('coverage', 'duplicate')), 2::bigint,
  'both targets remain in the audit after the manual edit');
select * from finish();
rollback;
