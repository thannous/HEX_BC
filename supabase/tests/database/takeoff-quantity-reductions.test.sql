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
  (pg_temp.f(20), pg_temp.f(10), pg_temp.f(1), 'Vue A'), (pg_temp.f(21), pg_temp.f(11), pg_temp.f(2), 'Vue B'),
  (pg_temp.f(22), pg_temp.f(10), pg_temp.f(1), 'Autre affaire du même tenant');
insert into public.estimate_versions(id, calc_engine_version, project_id, version_number) values
  (pg_temp.f(30), 1, pg_temp.f(20), 1), (pg_temp.f(31), 1, pg_temp.f(21), 1), (pg_temp.f(32), 1, pg_temp.f(22), 1);
insert into public.takeoff_jobs(id, tenant_id, estimate_version_id, created_by, level, status, source_file_name) values
  (pg_temp.f(40), pg_temp.f(10), pg_temp.f(30), pg_temp.f(1), 'C', 'completed', 'ensemble.pdf'),
  (pg_temp.f(41), pg_temp.f(10), pg_temp.f(30), pg_temp.f(1), 'C', 'completed', 'detail.pdf'),
  (pg_temp.f(42), pg_temp.f(11), pg_temp.f(31), pg_temp.f(2), 'C', 'completed', 'autre.pdf'),
  (pg_temp.f(44), pg_temp.f(10), pg_temp.f(32), pg_temp.f(1), 'C', 'completed', 'autre-affaire.pdf');
insert into public.plan_sets(id, tenant_id, project_id, name) values
  (pg_temp.f(51), pg_temp.f(10), pg_temp.f(20), 'Dossier des lectures fictives');
insert into public.plan_files(id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count, file_hash, metadata)
select pg_temp.f(n), pg_temp.f(10), pg_temp.f(51), name,
  concat_ws('/', pg_temp.f(10), pg_temp.f(51), pg_temp.f(n), name), 'application/pdf', 8, 1, repeat(hash, 64),
  jsonb_build_object('logical_document_id', 'detail', 'revision', revision)
from (values (52, 'Détail A.pdf', 'a', 'A'), (53, 'Détail B.pdf', 'b', 'B')) as plans(n, name, hash, revision);
create function pg_temp.choice(choice text) returns jsonb language sql immutable as $$
  select jsonb_build_object('plan_revision_decisions', jsonb_build_array(jsonb_build_object(
    'left', jsonb_build_object('document_id', pg_temp.f(52), 'content_hash', repeat('a', 64)),
    'right', jsonb_build_object('document_id', pg_temp.f(53), 'content_hash', repeat('b', 64)), 'choice', choice)))
$$;
with preparation as (
  select pg_temp.choice('left') || jsonb_build_object('schema_version', 1,
    'destination', '{"kind":"analysis_only","estimate_version_id":null}'::jsonb,
    'processing', '{"level":"C","provider":"chatgpt"}'::jsonb,
    'sources', jsonb_agg(jsonb_build_object('document_id', file.id, 'kind', 'plan', 'active', true, 'confirmed', true,
      'plan_set_id', file.plan_set_id, 'file_path', file.file_path, 'page_count', file.page_count,
      'source_updated_at', file.updated_at))) as draft
  from public.plan_files file where file.tenant_id = pg_temp.f(10) and file.plan_set_id = pg_temp.f(51)
)
insert into public.takeoff_preparations(tenant_id, project_id, revision, draft, confirmed_snapshot, confirmed_at, confirmed_by, updated_by)
select pg_temp.f(10), pg_temp.f(20), 1, draft,
  jsonb_build_object('schema_version', 1, 'preparation_revision', 1, 'confirmed_by', pg_temp.f(1),
    'confirmed_at', '2026-11-29T00:00:00Z', 'readiness', '{"can_launch":true}'::jsonb, 'preparation', draft),
  '2026-11-29T00:00:00Z', pg_temp.f(1), pg_temp.f(1)
from preparation;
select set_config('request.jwt.claim.sub', pg_temp.f(1)::text, true);
select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.f(1), 'role', 'authenticated')::text, true);
set local role authenticated;
select job.id from public.takeoff_preparations prep
cross join lateral public.admit_prepared_takeoff_job(jsonb_build_object(
  'id', pg_temp.f(43), 'tenant_id', prep.tenant_id, 'project_id', prep.project_id, 'plan_set_id', pg_temp.f(51),
  'level', 'C', 'created_by', pg_temp.f(1), 'execution_provider', 'chatgpt_local',
  'execution_host_id', 'urn:uuid:9f590000-0000-4000-8000-000000000090', 'processing_strategy', 'sync',
  'preparation_snapshot', prep.confirmed_snapshot, 'classification', '{"recommended_level":"A"}'::jsonb,
  'selection', '{"selected_level":"A"}'::jsonb)) as job
where prep.tenant_id = pg_temp.f(10) and prep.project_id = pg_temp.f(20);
reset role;
update public.takeoff_jobs set status = 'completed' where id = pg_temp.f(43);
insert into public.takeoff_results(id, tenant_id, job_id) values
  (pg_temp.f(50), pg_temp.f(10), pg_temp.f(41)), (pg_temp.f(54), pg_temp.f(10), pg_temp.f(43));
insert into public.takeoff_vector_pages(id, tenant_id, job_id, result_id, source_page, reading, schema_version, plan_file_id)
values (pg_temp.f(60), pg_temp.f(10), pg_temp.f(41), pg_temp.f(50), 1, '{}', 1, pg_temp.f(52)),
  (pg_temp.f(61), pg_temp.f(10), pg_temp.f(43), pg_temp.f(54), 1, '{}', 1, pg_temp.f(52)),
  (pg_temp.f(62), pg_temp.f(10), pg_temp.f(43), pg_temp.f(54), 2, '{}', 1, pg_temp.f(52));

create function pg_temp.reduction(reason text, target integer) returns jsonb language sql immutable as $$
  select jsonb_build_object('reason', reason, 'geometry_key', repeat(case when reason = 'duplicate' then 'a' else 'b' end, 64),
    case when reason = 'duplicate' then 'partner_item_id' else 'detail_page_id' end, pg_temp.f(target))
$$;
create function pg_temp.offer(reason text, target integer) returns jsonb language sql stable as $$
  select jsonb_build_object('status', 'fail', 'acceptable', true, 'version', 101, 'reason', 'Géométrie fictive',
    'rule', case when reason = 'duplicate' then 'zone_overlap' else 'zone_coverage' end,
    'code', case when reason = 'duplicate' then 'ZONE_OVERLAP_DUPLICATE' else 'ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN' end,
    'details', jsonb_build_object('reduction_target', pg_temp.reduction(reason, target),
      'reduction_revision_stamp', public.read_takeoff_rule_revision_inputs(pg_temp.f(10), pg_temp.f(20)) ->> 'stamp',
      case when reason = 'duplicate' then 'overlap_m' else 'uncovered_m' end, case when reason = 'duplicate' then 4 else 3 end)
      || case when reason = 'duplicate' then '{"duplicate_revision_independent":true}'::jsonb else '{}'::jsonb end)
$$;
insert into public.takeoff_items(id, tenant_id, job_id, designation, unit, quantity, rules_evaluated_at, rule_results, updated_at) values
  (pg_temp.f(70), pg_temp.f(10), pg_temp.f(40), 'EF A', 'ml', 12, '2026-11-30',
    jsonb_build_array(pg_temp.offer('duplicate', 71), pg_temp.offer('coverage', 60)), '2026-11-29'),
  (pg_temp.f(71), pg_temp.f(10), pg_temp.f(41), 'EF A détail', 'ml', 4, '2026-11-30', '[]', '2026-11-29'),
  (pg_temp.f(72), pg_temp.f(11), pg_temp.f(42), 'EF B', 'ml', 7, '2026-11-30', '[]', '2026-11-29'),
  (pg_temp.f(73), pg_temp.f(10), pg_temp.f(40), 'EF historique', 'ml', 9, '2026-11-30', '[]', '2026-11-29'),
  (pg_temp.f(74), pg_temp.f(10), pg_temp.f(43), 'EF avant devis', 'ml', 9, '2026-11-30',
    jsonb_build_array(pg_temp.offer('coverage', 62)), '2026-11-29'),
  (pg_temp.f(75), pg_temp.f(10), pg_temp.f(44), 'EF autre affaire', 'ml', 4, '2026-11-30', '[]', '2026-11-29');

create function pg_temp.save(target jsonb, quantity numeric, revision timestamptz, evaluation timestamptz)
returns setof public.takeoff_items language sql as $$
  select * from public.update_takeoff_item_for_review(pg_temp.f(10), pg_temp.f(40), pg_temp.f(70), revision,
    jsonb_build_object('quantity', quantity, 'quantity_reductions', target), evaluation)
$$;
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

savepoint retained_b;
reset role;
update public.takeoff_preparations set revision = 2, draft = draft || pg_temp.choice('right'),
  confirmed_snapshot = jsonb_set(jsonb_set(confirmed_snapshot, '{preparation_revision}', '2'), '{preparation}',
    draft || pg_temp.choice('right'))
  where tenant_id = pg_temp.f(10) and project_id = pg_temp.f(20);
set local role authenticated;
select ok((select not rules_stale and rules_evaluated_at = '2026-11-30' from public.takeoff_items where id = pg_temp.f(70)),
  'retaining B leaves the old evaluation and row tokens unchanged until recomputation');
select is((select count(*) from pg_temp.save(pg_temp.reduction('coverage', 60), 9, '2026-11-29', '2026-11-30')),
  0::bigint, 'after retaining B the old Retirer 3 m on A returns a review conflict');
select is((select array[quantity::text, quantity_reductions::text] from public.takeoff_items where id = pg_temp.f(70)),
  array['12.000', '[]'], 'retaining B prevents any write of the old quantity or target');
select is((select quantity from pg_temp.save(pg_temp.reduction('duplicate', 71), 8, '2026-11-29', '2026-11-30')),
  8::numeric, 'the independent duplicate can still withdraw its unchanged run');
select is((select count(*) from public.update_takeoff_item_for_review(pg_temp.f(10), pg_temp.f(43), pg_temp.f(74),
  '2026-11-29', jsonb_build_object('quantity', 6, 'quantity_reductions', pg_temp.reduction('coverage', 62)), '2026-11-30')),
  0::bigint, 'the pre-version withdrawal also conflicts when the retained revision changes');
rollback to retained_b;

savepoint changed_source;
reset role;
update public.plan_files set file_hash = repeat('c', 64) where id = pg_temp.f(52);
set local role authenticated;
select throws_ok($$update public.takeoff_items set quantity = 9, quantity_reductions = jsonb_build_object(
  'target', pg_temp.reduction('coverage', 60), 'expected_updated_at', '2026-11-29', 'expected_rules_evaluated_at', '2026-11-30')
  where id = pg_temp.f(70)$$, 'PT409', 'TAKEOFF_REDUCTION_REVISION_CONFLICT',
  'a direct authenticated write checks a changed plan file even when the preparation is unchanged');
rollback to changed_source;

savepoint unrelated_dossier;
reset role;
insert into public.takeoff_preparations(tenant_id, project_id, revision, draft, updated_by)
values (pg_temp.f(10), pg_temp.f(22), 2, pg_temp.choice('right'), pg_temp.f(1));
set local role authenticated;
with saved as (update public.takeoff_items set quantity = 9, quantity_reductions = jsonb_build_object(
  'target', pg_temp.reduction('coverage', 60), 'expected_updated_at', '2026-11-29', 'expected_rules_evaluated_at', '2026-11-30')
  where id = pg_temp.f(70) returning quantity)
select is((select quantity from saved), 9::numeric,
  'the direct authenticated withdrawal still works when another dossier of the same tenant changes');
rollback to unrelated_dossier;

savepoint wrong_dossier;
reset role;
update public.takeoff_items set rule_results = jsonb_build_array(pg_temp.offer('duplicate', 75))
  where id = pg_temp.f(70);
set local role authenticated;
select throws_ok($$select * from pg_temp.save(pg_temp.reduction('duplicate', 75), 8, '2026-11-29', '2026-11-30')$$,
  '22023', 'TAKEOFF_REDUCTION_INVALID', 'a readable partner in another dossier of the active tenant cannot be a target');
rollback to wrong_dossier;

savepoint without_origin;
reset role;
update public.takeoff_items set rule_results = rule_results #- '{0,details,reduction_revision_stamp}'
  where id = pg_temp.f(70);
set local role authenticated;
select is((select count(*) from pg_temp.save(pg_temp.reduction('duplicate', 71), 8, '2026-11-29', '2026-11-30')),
  0::bigint, 'an earlier offer without server provenance needs a fresh evaluation');
rollback to without_origin;

select throws_ok($$select public.read_takeoff_rule_revision_inputs(pg_temp.f(10), pg_temp.f(20))$$,
  '42501', 'permission denied for function read_takeoff_rule_revision_inputs', 'authenticated cannot read the private revision inputs');
select throws_ok($$update public.takeoff_items set rule_results = jsonb_set(rule_results, '{1,details,reduction_revision_stamp}', '"fake"')
  where id = pg_temp.f(70)$$, '42501', 'TAKEOFF_ITEM_TRUSTED_FIELDS_IMMUTABLE', 'authenticated cannot write an evaluation stamp');

select is((select quantity from public.update_takeoff_item_for_review(pg_temp.f(10), pg_temp.f(43), pg_temp.f(74),
  '2026-11-29', jsonb_build_object('quantity', 6, 'quantity_reductions', pg_temp.reduction('coverage', 62)), '2026-11-30')),
  6::numeric, 'a current guided coverage withdrawal is usable before a version exists');

savepoint duplicate_first;
select is((select quantity from pg_temp.save(pg_temp.reduction('duplicate', 71), 8, '2026-11-29', '2026-11-30')),
  8::numeric, 'the independent duplicate can also go first');
reset role;
update public.takeoff_items set rule_results = jsonb_build_array(pg_temp.offer('coverage', 60)),
  rules_evaluated_at = '2026-12-01', rules_stale = false, rules_stale_at = null where id = pg_temp.f(70);
set local role authenticated;
select is((select quantity from pg_temp.save(pg_temp.reduction('coverage', 60), 5,
  (select updated_at from public.takeoff_items where id = pg_temp.f(70)), '2026-12-01')), 5::numeric,
  'coverage can follow the duplicate after recomputation');
rollback to duplicate_first;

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
-- « Compter une seule fois »: the band two sheets both draw, settled by one gesture in a takeoff not sent yet (43), its
-- other sheet being applied to an estimate of the affaire (40, 41). A sheet read but not sent (45), or attached to an
-- estimate and not applied yet, counts nothing.
set local session_replication_role = replica;
insert into public.takeoff_jobs(id, tenant_id, project_id, plan_set_id, level, status, created_by, execution_provider,
  execution_host_id, processing_strategy, preparation_snapshot)
select pg_temp.f(45), tenant_id, project_id, plan_set_id, level, 'completed', created_by, execution_provider, execution_host_id,
  processing_strategy, preparation_snapshot from public.takeoff_jobs where id = pg_temp.f(43);
set local session_replication_role = origin;
insert into public.takeoff_items(id, tenant_id, job_id, designation, unit, quantity, rules_evaluated_at, rule_results, updated_at) values
  (pg_temp.f(80), pg_temp.f(10), pg_temp.f(43), 'EF bande', 'ml', 9, '2026-11-30', jsonb_build_array(pg_temp.offer('duplicate', 71)), '2026-11-29'),
  (pg_temp.f(81), pg_temp.f(10), pg_temp.f(43), 'EF bande entière', 'ml', 4, '2026-11-30', jsonb_build_array(pg_temp.offer('duplicate', 73)), '2026-11-29'),
  (pg_temp.f(82), pg_temp.f(10), pg_temp.f(43), 'EF non envoyée', 'ml', 9, '2026-11-30', jsonb_build_array(pg_temp.offer('duplicate', 84)), '2026-11-29'),
  (pg_temp.f(83), pg_temp.f(10), pg_temp.f(43), 'EF hors affaire', 'ml', 9, '2026-11-30', jsonb_build_array(pg_temp.offer('duplicate', 75)), '2026-11-29'),
  (pg_temp.f(84), pg_temp.f(10), pg_temp.f(45), 'EF autre feuille lue', 'ml', 4, '2026-11-30', '[]', '2026-11-29');
create function pg_temp.once(line integer, partner integer, revision timestamptz default '2026-11-29') returns jsonb language sql stable as $$
  select jsonb_build_object('item_id', pg_temp.f(line), 'updated_at', revision, 'rules_evaluated_at', '2026-11-30', 'quantity', 5,
    'target', pg_temp.reduction('duplicate', partner), 'exclusion_reason', null)
$$;
create function pg_temp.whole(line integer, revision timestamptz default '2026-11-29') returns jsonb language sql stable as $$
  select jsonb_build_object('item_id', pg_temp.f(line), 'updated_at', revision, 'rules_evaluated_at', '2026-11-30', 'quantity', null,
    'target', pg_temp.reduction('duplicate', 73), 'exclusion_reason', 'Entièrement en double : tronçon déjà compté par « EF historique ».')
$$;
create function pg_temp.settle(variadic lines jsonb[]) returns integer language sql as $$
  select public.settle_takeoff_duplicates_for_review(pg_temp.f(10), pg_temp.f(43), to_jsonb(lines))
$$;
create function pg_temp.band() returns text language sql stable as $$
  select string_agg(concat_ws(' ', quantity, is_excluded, quantity_reductions #>> '{0,at_send}',
    case quantity_reductions #>> '{0,partner_item_id}' when pg_temp.f(71)::text then 71 when pg_temp.f(73)::text then 73 end, exclusion_reason), ' | ' order by id)
  from public.takeoff_items where id in (pg_temp.f(80), pg_temp.f(81))
$$;
set local role authenticated;
select throws_ok($$select public.settle_takeoff_duplicates_for_review(pg_temp.f(10), pg_temp.f(43), '[]')$$,
  '22023', 'TAKEOFF_ITEM_PATCH_INVALID', 'a gesture on no line is refused');
select throws_ok($$select pg_temp.settle(pg_temp.once(80, 71))$$,
  '22023', 'TAKEOFF_REDUCTION_INVALID', 'a takeoff attached to an estimate and not applied yet takes nothing away');
reset role;
set local session_replication_role = replica;
update public.takeoff_jobs set status = 'applied' where id in (pg_temp.f(40), pg_temp.f(41));
set local session_replication_role = origin;
set local role authenticated;
select throws_ok($$select pg_temp.settle(pg_temp.once(80, 71), pg_temp.whole(81, '2026-11-28'))$$,
  'PT409', 'TAKEOFF_REDUCTION_REVISION_CONFLICT', 'one line changed since it was shown refuses the whole gesture');
select throws_ok($$select pg_temp.settle(pg_temp.once(80, 71), pg_temp.once(82, 84))$$,
  '22023', 'TAKEOFF_REDUCTION_INVALID', 'a sheet read but not sent takes nothing away');
select throws_ok($$select pg_temp.settle(pg_temp.once(80, 71), pg_temp.once(83, 75))$$,
  '22023', 'TAKEOFF_REDUCTION_INVALID', 'a line of another affaire takes nothing away');
select throws_ok($$select pg_temp.settle(pg_temp.whole(81), pg_temp.whole(80) || jsonb_build_object('target', pg_temp.reduction('duplicate', 71)))$$,
  '22023', 'TAKEOFF_REDUCTION_INVALID', 'a line the other sheet draws in part is never set aside whole');
select is(pg_temp.band(), '9.000 f | 4.000 f', 'a refused gesture writes no line');
select is(pg_temp.settle(pg_temp.once(80, 71), pg_temp.whole(81)), 2, 'one gesture settles every line shown');
select is(pg_temp.band(), '5.000 f reduced 71 | 4.000 t set_aside 73 Entièrement en double : tronçon déjà compté par « EF historique ».',
  'the band is counted once: the shared length leaves one line, the line drawn whole is set aside, each naming the line it gave way to');
select throws_ok($$select pg_temp.settle(pg_temp.once(80, 71), pg_temp.whole(81))$$,
  'PT409', 'TAKEOFF_REDUCTION_REVISION_CONFLICT', 'the same gesture sent twice removes nothing more');
create function pg_temp.put_back(line integer, fields jsonb) returns text language sql as $$
  select concat_ws(' ', quantity, is_excluded, quantity_reductions) from public.update_takeoff_item_for_review(pg_temp.f(10), pg_temp.f(43),
    pg_temp.f(line), (select updated_at from public.takeoff_items where id = pg_temp.f(line)), fields)
$$;
select is(pg_temp.put_back(80, '{"quantity": 9}'), '9.000 f []', 'the measured length can be put back');
select is(pg_temp.put_back(81, '{"is_excluded": false, "exclusion_reason": null}'), '4.000 f []', 'and so can the line set aside');
reset role;
-- The line reduced by the gesture (4 m), then for an enlarged plan by the review (3 m).
set local session_replication_role = replica;
update public.takeoff_items set quantity = 2, quantity_reductions = jsonb_build_array(
  pg_temp.reduction('duplicate', 71) || '{"removed_mm": 4000, "at_send": "reduced"}', pg_temp.reduction('coverage', 62) || '{"removed_mm": 3000}')
where id = pg_temp.f(80);
set local session_replication_role = origin;
set local role authenticated;
select is(pg_temp.put_back(80, '{"quantity": 6}'), '6.000 f ' || jsonb_build_array(pg_temp.reduction('coverage', 62) || '{"removed_mm": 3000}')::text,
  'what the gesture took is put back alone: the withdrawal decided at the review stays, with its reason');
select is(pg_temp.put_back(80, '{"quantity": 8}'), '8.000 f []', 'any other quantity clears every reduction, as before');
select set_config('request.jwt.claim.sub', pg_temp.f(2)::text, true);
select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.f(2), 'role', 'authenticated')::text, true);
select throws_ok($$select pg_temp.settle(pg_temp.once(80, 71))$$,
  'PT409', 'TAKEOFF_REDUCTION_REVISION_CONFLICT', 'a member of another tenant settles nothing');
reset role;
select is((select count(*) from public.audit_logs where tenant_id = pg_temp.f(10) and record_id = pg_temp.f(43)
  and after_data #>> '{metadata,item_id}' in (pg_temp.f(80)::text, pg_temp.f(81)::text)), 6::bigint,
  'each line keeps its own journal entries, for the gesture and for what was put back');
select * from finish();
rollback;
