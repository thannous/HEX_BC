begin;
set local search_path = extensions, public, pg_catalog;
select plan(7);

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token
) values (
  '00000000-0000-0000-0000-000000000000', 'b6970000-0000-4000-8000-000000000001', 'authenticated',
  'authenticated', 'bulk-inclusion@example.test', crypt('test-password', gen_salt('bf')), now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''
);
select set_config('test.tenant_id', (select tenant_id::text from public.tenant_memberships
  where user_id = 'b6970000-0000-4000-8000-000000000001' limit 1), true);

insert into public.estimate_projects (id, tenant_id, user_id, name) values
  ('b6970000-0000-4000-8000-000000000010', current_setting('test.tenant_id')::uuid,
    'b6970000-0000-4000-8000-000000000001', 'Inclusion groupée (fictif)');
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version, max_section_depth,
  currency, status, margin_mode, margin_multiplier, margin_bp, global_coefficient, discount_bp, discount_mode, tax_rate_bp,
  rounding_mode, rounding_step_cents, total_ht_cents, total_tax_cents, total_ttc_cents) values
  ('b6970000-0000-4000-8000-000000000101', current_setting('test.tenant_id')::uuid,
    'b6970000-0000-4000-8000-000000000010', 1, 1, 3, 'EUR', 'draft', 'fixed', 1, 0, 1, 0, 'simple', 2000, 'none', 1, 0, 0, 0);
insert into public.takeoff_preparations (tenant_id, project_id, revision, draft, confirmed_snapshot, confirmed_at, confirmed_by, updated_by)
select current_setting('test.tenant_id')::uuid, 'b6970000-0000-4000-8000-000000000010', 1, preparation,
  jsonb_build_object('schema_version', 1, 'preparation_revision', 1,
    'confirmed_by', 'b6970000-0000-4000-8000-000000000001', 'confirmed_at', now(),
    'readiness', '{"can_launch":true}'::jsonb, 'preparation', preparation),
  now(), 'b6970000-0000-4000-8000-000000000001', 'b6970000-0000-4000-8000-000000000001'
from (values ('{"schema_version":1,"objective":"estimate","sources":[]}'::jsonb)) as fixture(preparation);

insert into public.takeoff_jobs (id, tenant_id, estimate_version_id, level, status, source_file_name, created_by, preparation_snapshot)
select 'b6970000-0000-4000-8000-000000000201', tenant_id, 'b6970000-0000-4000-8000-000000000101',
  'C', 'completed', 'plan-fictif.pdf', confirmed_by, confirmed_snapshot
from public.takeoff_preparations where project_id = 'b6970000-0000-4000-8000-000000000010';
insert into public.takeoff_jobs (id, tenant_id, estimate_version_id, level, status, source_file_name, created_by)
values ('b6970000-0000-4000-8000-000000000202', current_setting('test.tenant_id')::uuid,
  'b6970000-0000-4000-8000-000000000101', 'C', 'completed', 'autre-plan-fictif.pdf', 'b6970000-0000-4000-8000-000000000001');

insert into public.takeoff_items (id, tenant_id, job_id, designation, quantity, unit, evidence,
  source_file_name, source_page, metadata, is_excluded, exclusion_reason)
select id::uuid, current_setting('test.tenant_id')::uuid, 'b6970000-0000-4000-8000-000000000201',
  designation, quantity, unit, evidence, 'plan-fictif.pdf', 1, metadata::jsonb, (exclusion_reason is not null), exclusion_reason
from (values
  ('b6970000-0000-4000-8000-000000000301', 'EF cuivre DN 20', 8, 'ml', 'Tracé localisé',
    '{"vector":{"kind":"network"},"quantity_source":{"group":"EF","origin":"vector"}}', null),
  ('b6970000-0000-4000-8000-000000000302', 'EF cuivre DN 20 (modèle)', 7, 'ml', 'Tracé localisé',
    '{"quantity_source":{"group":"EF","origin":"model"},"arrival_review":{"category":"model_measure","reason":"Mesure à confirmer."}}', 'Mesure à confirmer.'),
  ('b6970000-0000-4000-8000-000000000303', 'Vannes', 3, 'u', 'Repères V1, V2, V3',
    '{"arrival_review":{"category":"count","reason":"Comptage à vérifier."}}', 'Comptage à vérifier.'),
  ('b6970000-0000-4000-8000-000000000304', 'Soudures estimées', 5, 'u', 'Repère sur le plan',
    '{"quantity_nature":"estimated","rule_inputs":{"non_observable":"weld"}}', null),
  ('b6970000-0000-4000-8000-000000000305', 'Robinetterie estimée', 10, 'u', 'Hypothèse du réseau repéré',
    '{"quantity_nature":"estimated"}', null),
  ('b6970000-0000-4000-8000-000000000306', 'Robinets sans preuve', 4, 'u', null,
    '{"arrival_review":{"category":"count","reason":"Comptage à vérifier."}}', 'Comptage à vérifier.')
) rows(id, designation, quantity, unit, evidence, metadata, exclusion_reason);

insert into public.takeoff_items (id, tenant_id, job_id, designation, quantity, unit, evidence, source_file_name, source_page, metadata)
values ('b6970000-0000-4000-8000-000000000307', current_setting('test.tenant_id')::uuid, 'b6970000-0000-4000-8000-000000000202',
  'Robinetterie estimée sans préparation', 3, 'u', 'Hypothèse du réseau repéré', 'autre-plan-fictif.pdf', 1, '{"quantity_nature":"estimated"}');

create function pg_temp.include_from_selection(p_item uuid, selection text)
returns setof public.takeoff_items language sql security invoker as $$
  select updated.* from public.takeoff_items current_item,
  lateral public.update_takeoff_item_for_review(current_item.tenant_id, current_item.job_id, current_item.id,
    current_item.updated_at, jsonb_build_object('bulk_selection', selection, 'is_excluded', false, 'exclusion_reason', null)) updated
  where current_item.id = p_item
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', 'b6970000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claim.role', 'authenticated', true);

select throws_ok($$select pg_temp.include_from_selection('b6970000-0000-4000-8000-000000000302', 'displayed')$$,
  '23514', 'TAKEOFF_ALTERNATIVE_SOURCES_CONFLICT', 'a bulk decision cannot add a second reading of the same quantity');
select is((select is_excluded from public.takeoff_items where id = 'b6970000-0000-4000-8000-000000000302'),
  true, 'the refused alternative stays excluded');
select is((select is_excluded from pg_temp.include_from_selection('b6970000-0000-4000-8000-000000000303', 'displayed')),
  false, 'a visible count with its proof remains possible on the same page');
select throws_ok($$select pg_temp.include_from_selection('b6970000-0000-4000-8000-000000000304', 'estimate')$$,
  '22023', 'TAKEOFF_BULK_QUANTITY_ENTRY_REQUIRED', 'even an estimated quantity that cannot be observed needs justified entry');
select is((select jsonb_build_array(is_excluded, metadata ->> 'quantity_nature')
  from pg_temp.include_from_selection('b6970000-0000-4000-8000-000000000305', 'estimate')),
  '[false, "estimated"]'::jsonb, 'the grouped estimate keeps the origin that makes it a provision on application');
select throws_ok($$select pg_temp.include_from_selection('b6970000-0000-4000-8000-000000000306', 'displayed')$$,
  '22023', 'TAKEOFF_BULK_LOCALIZED_PROOF_REQUIRED', 'an unlocated Level C count is refused on inclusion');
select throws_ok($$select pg_temp.include_from_selection('b6970000-0000-4000-8000-000000000307', 'estimate')$$,
  '22023', 'TAKEOFF_BULK_ESTIMATED_JOB_REQUIRED', 'an estimated row alone cannot qualify a job for Tout inclure');

select * from finish();
rollback;
