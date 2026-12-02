begin;
set local search_path = extensions, public, pg_catalog;
select plan(6);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, email_change, email_change_token_new, recovery_token)
values ('00000000-0000-0000-0000-000000000000', 'a6970000-0000-4000-8000-000000000001', 'authenticated',
  'authenticated', 'arrival-selection@example.test', crypt('test-password', gen_salt('bf')), now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '');
select set_config('test.tenant_id', (select tenant_id::text from public.tenant_memberships
  where user_id = 'a6970000-0000-4000-8000-000000000001' limit 1), true);

insert into public.estimate_projects (id, tenant_id, user_id, name) values
  ('a6970000-0000-4000-8000-000000000010', current_setting('test.tenant_id')::uuid,
    'a6970000-0000-4000-8000-000000000001', 'Présélection fictive');
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version, max_section_depth,
  currency, status, margin_mode, margin_multiplier, margin_bp, global_coefficient, discount_bp, discount_mode, tax_rate_bp,
  rounding_mode, rounding_step_cents, total_ht_cents, total_tax_cents, total_ttc_cents) values
  ('a6970000-0000-4000-8000-000000000101', current_setting('test.tenant_id')::uuid,
    'a6970000-0000-4000-8000-000000000010', 1, 1, 3, 'EUR', 'draft', 'fixed', 1, 0, 1, 0, 'simple', 2000, 'none', 1, 0, 0, 0);
insert into public.estimate_items (id, tenant_id, version_id, item_type, position, title)
values ('a6970000-0000-4000-8000-000000000103', current_setting('test.tenant_id')::uuid,
  'a6970000-0000-4000-8000-000000000101', 'section', 0, 'Plomberie fictive');
insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title, description, quantity,
  unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, k_mo, pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents)
values ('a6970000-0000-4000-8000-000000000102', current_setting('test.tenant_id')::uuid,
  'a6970000-0000-4000-8000-000000000101', 'a6970000-0000-4000-8000-000000000103', 'line', 1, 'EF cuivre DN 22',
  'ml', 1, 5000, 2000, 1, 0, 1, 5000, 5000, 1000, 6000);

insert into public.takeoff_jobs (id, tenant_id, estimate_version_id, level, status, source_file_name, created_by)
values ('a6970000-0000-4000-8000-000000000201', current_setting('test.tenant_id')::uuid,
  'a6970000-0000-4000-8000-000000000101', 'C', 'processing', 'plan-fictif.pdf', 'a6970000-0000-4000-8000-000000000001');
insert into public.takeoff_results (id, tenant_id, job_id)
values ('a6970000-0000-4000-8000-000000000202', current_setting('test.tenant_id')::uuid, 'a6970000-0000-4000-8000-000000000201');

insert into public.takeoff_items (id, tenant_id, job_id, result_id, designation, quantity, unit, evidence, source_file_name, source_page,
  metadata, is_excluded, exclusion_reason)
select id::uuid, current_setting('test.tenant_id')::uuid, 'a6970000-0000-4000-8000-000000000201',
  'a6970000-0000-4000-8000-000000000202', title, 8, unit, 'Repère localisé sur le plan fictif', 'plan-fictif.pdf', 1,
  data::jsonb, alternate, case when alternate then 'Lecture alternative' else null end
from (values
  ('a6970000-0000-4000-8000-000000000301', 'EF cuivre DN 22 (modèle)', 'ml', '{"arrival_policy_version":1}', false),
  ('a6970000-0000-4000-8000-000000000302', 'Vannes', 'u', '{"arrival_policy_version":1}', false),
  ('a6970000-0000-4000-8000-000000000303', 'Import existant', 'u', '{}', false),
  ('a6970000-0000-4000-8000-000000000304', 'EF cuivre DN 22', 'ml',
    '{"arrival_policy_version":1,"arrival_evidence":true,"vector":{"kind":"network"},"quantity_source":{"exploitable":true}}', true)
) as lines(id, title, unit, data, alternate);

select is((select array_agg(metadata #>> '{arrival_review,category}' order by id) from public.takeoff_items
  where is_excluded and job_id = 'a6970000-0000-4000-8000-000000000201' and metadata ? 'arrival_review'),
  array['model_measure','count'], 'model lengths and counts await different review decisions on publication');
select is((select is_excluded from public.takeoff_items where id = 'a6970000-0000-4000-8000-000000000303'), false,
  'an older writer leaves its stored decision alone');

insert into public.takeoff_vector_pages (id, tenant_id, job_id, result_id, source_file_name, source_page, reading, schema_version)
values ('a6970000-0000-4000-8000-000000000203', current_setting('test.tenant_id')::uuid, 'a6970000-0000-4000-8000-000000000201',
  'a6970000-0000-4000-8000-000000000202', 'plan-fictif.pdf', 1, '{"scale":{"status":"verified"}}', 1);
insert into public.takeoff_item_geometries (takeoff_item_id, tenant_id, job_id, vector_page_id, geometry, schema_version)
values ('a6970000-0000-4000-8000-000000000304', current_setting('test.tenant_id')::uuid, 'a6970000-0000-4000-8000-000000000201',
  'a6970000-0000-4000-8000-000000000203', '{"segments_m":[[0,0,8,0]]}', 1);

set local role service_role;
select public.select_takeoff_quantity_sources('a6970000-0000-4000-8000-000000000201', current_setting('test.tenant_id')::uuid,
  '[{"id":"a6970000-0000-4000-8000-000000000304","group":"EF","origin":"vector","excluded":false},
    {"id":"a6970000-0000-4000-8000-000000000301","group":"EF","origin":"model","excluded":true}]');
select is((select array_agg(case when is_excluded then metadata #>> '{quantity_source,origin}' end order by id)
  from public.takeoff_items where id in ('a6970000-0000-4000-8000-000000000301','a6970000-0000-4000-8000-000000000304')),
  array['model','vector'], 'choosing a vector source records both alternatives and keeps both out until price and rules are verified');
update public.takeoff_jobs set status = 'completed' where id = 'a6970000-0000-4000-8000-000000000201';

create function pg_temp.review_arrival(p_current boolean, p_clear boolean) returns boolean language sql as $$
  select public.apply_takeoff_arrival_selection(tenant_id, 'a6970000-0000-4000-8000-000000000201', id,
    content_revision, updated_at, case when p_current then public.takeoff_rule_version_stamp(tenant_id, id) else 'old-stamp' end,
    jsonb_build_array(jsonb_build_object('item_id', 'a6970000-0000-4000-8000-000000000304',
      'line_id', 'a6970000-0000-4000-8000-000000000102', 'fixed_rules_clear', p_clear)))
  from public.estimate_versions where id = 'a6970000-0000-4000-8000-000000000101';
$$;

select is(pg_temp.review_arrival(false, true), false, 'a stale rule snapshot cannot promote a measurement');
select pg_temp.review_arrival(true, false);
select is((select exclusion_reason from public.takeoff_items where id = 'a6970000-0000-4000-8000-000000000304'),
  'Vérifiez les règles fixes avant de retenir cette mesure.', 'a priced vector remains excluded when a rule failed');
select pg_temp.review_arrival(true, true);
select is((select array_agg(jsonb_build_array(is_excluded, metadata ->> 'arrival_priced_line_id') order by id)
  from public.takeoff_items where id in ('a6970000-0000-4000-8000-000000000301','a6970000-0000-4000-8000-000000000304')),
  array['[true, null]'::jsonb,'[false,"a6970000-0000-4000-8000-000000000102"]'::jsonb],
  'the eligible priced vector is included with its price reference, and its model counterpart stays out');

select * from finish();
rollback;
