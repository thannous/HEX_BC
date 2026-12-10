-- Kits built from articles, lot B (20261210034247_kit_insertion_price_sources.sql): at insertion, an article line of a
-- kit takes its reference price, or a tariff of its article that is valid that day. Failure modes:
--   K1 a tariff that is not valid today (expired since yesterday, upcoming tomorrow) is offered or taken, or one whose
--      last valid day is today is not;
--   K2 a tariff of another article, of another company, of an inactive offer, item or supplier, in another currency
--      or another unit is offered or taken; a purchase-unit tariff is priced without its conversion;
--   K3 a choice lands on a free or labour line, or on a line of another kit, or a malformed choice list is accepted;
--   K4 a member of two companies reads or takes the tariffs of the company that is not active;
--   K5 a refused choice leaves part of the kit inserted;
--   K6 the inserted line does not record the tariff (v1 and v3) nor, on engine 3, its supplier price origin; nested
--      kits ignore the choice; lines without a choice leave the reference price;
--   K7 an issued estimate takes the insertion; an estimate line changes when its tariff later expires.
-- Identities: ...0001 admin of company A (active) and engineer of company B; ...0002 admin of company B only.
-- Fictional companies, articles and suppliers; rolled back at the end.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, email_change,
  email_change_token_new, recovery_token)
select '00000000-0000-0000-0000-000000000000', ('c8a00000-0000-4000-8000-00000000000' || n)::uuid,
  'authenticated', 'authenticated', 'kit-price-source-' || n || '@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''
from generate_series(1, 2) n;

delete from public.tenant_memberships
where user_id in ('c8a00000-0000-4000-8000-000000000001', 'c8a00000-0000-4000-8000-000000000002');

insert into public.tenants (id, name, slug) values
  ('c8a00000-0000-4000-8000-0000000000a0', 'KP Entreprise A', 'kp-entreprise-a'),
  ('c8a00000-0000-4000-8000-0000000000b0', 'KP Entreprise B', 'kp-entreprise-b');

insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  ('c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000001', 'admin', true, '2020-01-02'),
  ('c8a00000-0000-4000-8000-0000000000b0', 'c8a00000-0000-4000-8000-000000000001', 'engineer', false, '2020-01-01'),
  ('c8a00000-0000-4000-8000-0000000000b0', 'c8a00000-0000-4000-8000-000000000002', 'admin', true, '2020-01-01');

create function pg_temp.activate(p_user uuid)
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
end;
$$;

-- Suppliers: A « KP Acier » (S1), « KP Bois » (S2), « KP Fermé » (S3, inactive); B « KP Cuivre » (SB).
insert into public.suppliers (id, tenant_id, name, is_active) values
  ('c8a00000-0000-4000-8000-000000000111', 'c8a00000-0000-4000-8000-0000000000a0', 'KP Acier', true),
  ('c8a00000-0000-4000-8000-000000000112', 'c8a00000-0000-4000-8000-0000000000a0', 'KP Bois', true),
  ('c8a00000-0000-4000-8000-000000000113', 'c8a00000-0000-4000-8000-0000000000a0', 'KP Fermé', false),
  ('c8a00000-0000-4000-8000-000000000119', 'c8a00000-0000-4000-8000-0000000000b0', 'KP Cuivre', true);

-- Articles: A « Tube » P1 (ml, reference 10,00 €), « Collier » P2 (u, 3,00 €); B « Vanne » PB (u, 9,99 €).
insert into public.products (id, tenant_id, reference, designation, unit, unit_price_cents, is_active) values
  ('c8a00000-0000-4000-8000-000000000121', 'c8a00000-0000-4000-8000-0000000000a0', 'KP-1', 'KP Tube', 'ml', 1000, true),
  ('c8a00000-0000-4000-8000-000000000122', 'c8a00000-0000-4000-8000-0000000000a0', 'KP-2', 'KP Collier', 'u', 300, true),
  ('c8a00000-0000-4000-8000-000000000129', 'c8a00000-0000-4000-8000-0000000000b0', 'KP-9', 'KP Vanne', 'u', 999, true);

insert into public.supplier_catalog_items (id, tenant_id, supplier_id, product_id, supplier_sku, is_active) values
  ('c8a00000-0000-4000-8000-000000000211', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000111',
   'c8a00000-0000-4000-8000-000000000121', 'ACI-TUBE', true),
  ('c8a00000-0000-4000-8000-000000000212', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000112',
   'c8a00000-0000-4000-8000-000000000121', 'BOI-TUBE', true),
  ('c8a00000-0000-4000-8000-000000000213', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000113',
   'c8a00000-0000-4000-8000-000000000121', 'FER-TUBE', true),
  ('c8a00000-0000-4000-8000-000000000214', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000111',
   'c8a00000-0000-4000-8000-000000000122', 'ACI-COL', true),
  ('c8a00000-0000-4000-8000-000000000215', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000112',
   'c8a00000-0000-4000-8000-000000000122', 'BOI-COL', false),
  ('c8a00000-0000-4000-8000-000000000219', 'c8a00000-0000-4000-8000-0000000000b0', 'c8a00000-0000-4000-8000-000000000119',
   'c8a00000-0000-4000-8000-000000000129', 'CUI-VAN', true);

-- Tariffs (suffix): 301 S1/P1 9,00 €/ml current; 302 S2/P1 9,50 €/ml watch; 303 S1/P1 8,00 € expired (valid_to);
-- 304 S2/P1 7,00 € upcoming; 305 S1/P1 27,02 € the 3 ml bar (→ 9,01 €/ml); 306 S3/P1 6,00 € inactive supplier;
-- 307 S1/P1 5,00 €/kg (other unit); 308 S1/P1 6,50 USD; 309 S1/P1 archived offer; 310 S1/P2 2,50 €/u current;
-- 311 S2/P2 2,00 € inactive supplier item; 312 S1/P1 6,90 € whose last valid day is today (« À surveiller »);
-- 313 S1/P1 blank unit; 319 SB/PB 5,00 € current in company B.
insert into public.supplier_pricebook (id, tenant_id, supplier_catalog_item_id, supplier_id, product_id, unit,
  min_quantity, unit_price_cents, currency, valid_from, valid_to, is_active, estimate_unit_code,
  estimate_units_per_purchase_unit, purchase_rounding) values
  ('c8a00000-0000-4000-8000-000000000301', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000211',
   'c8a00000-0000-4000-8000-000000000111', 'c8a00000-0000-4000-8000-000000000121', 'ml', 1, 900, 'EUR',
   current_date - 10, current_date + 100, true, null, null, null),
  ('c8a00000-0000-4000-8000-000000000302', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000212',
   'c8a00000-0000-4000-8000-000000000112', 'c8a00000-0000-4000-8000-000000000121', 'ml', 1, 950, 'EUR',
   current_date - 30, current_date + 10, true, null, null, null),
  ('c8a00000-0000-4000-8000-000000000303', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000211',
   'c8a00000-0000-4000-8000-000000000111', 'c8a00000-0000-4000-8000-000000000121', 'ml', 1, 800, 'EUR',
   current_date - 60, current_date - 1, true, null, null, null),
  ('c8a00000-0000-4000-8000-000000000304', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000212',
   'c8a00000-0000-4000-8000-000000000112', 'c8a00000-0000-4000-8000-000000000121', 'ml', 1, 700, 'EUR',
   current_date + 1, current_date + 60, true, null, null, null),
  ('c8a00000-0000-4000-8000-000000000305', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000211',
   'c8a00000-0000-4000-8000-000000000111', 'c8a00000-0000-4000-8000-000000000121', 'barre', 1, 2702, 'EUR',
   current_date - 5, current_date + 90, true, 'ml', 3, 'ceil'),
  ('c8a00000-0000-4000-8000-000000000306', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000213',
   'c8a00000-0000-4000-8000-000000000113', 'c8a00000-0000-4000-8000-000000000121', 'ml', 1, 600, 'EUR',
   current_date - 5, current_date + 90, true, null, null, null),
  ('c8a00000-0000-4000-8000-000000000307', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000211',
   'c8a00000-0000-4000-8000-000000000111', 'c8a00000-0000-4000-8000-000000000121', 'kg', 1, 500, 'EUR',
   current_date - 6, current_date + 90, true, null, null, null),
  ('c8a00000-0000-4000-8000-000000000308', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000211',
   'c8a00000-0000-4000-8000-000000000111', 'c8a00000-0000-4000-8000-000000000121', 'ml', 1, 650, 'USD',
   current_date - 5, current_date + 90, true, null, null, null),
  ('c8a00000-0000-4000-8000-000000000309', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000211',
   'c8a00000-0000-4000-8000-000000000111', 'c8a00000-0000-4000-8000-000000000121', 'ml', 1, 100, 'EUR',
   current_date - 7, current_date + 90, false, null, null, null),
  ('c8a00000-0000-4000-8000-000000000310', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000214',
   'c8a00000-0000-4000-8000-000000000111', 'c8a00000-0000-4000-8000-000000000122', 'u', 1, 250, 'EUR',
   current_date - 5, current_date + 90, true, null, null, null),
  ('c8a00000-0000-4000-8000-000000000311', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000215',
   'c8a00000-0000-4000-8000-000000000112', 'c8a00000-0000-4000-8000-000000000122', 'u', 1, 200, 'EUR',
   current_date - 5, current_date + 90, true, null, null, null),
  ('c8a00000-0000-4000-8000-000000000312', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000211',
   'c8a00000-0000-4000-8000-000000000111', 'c8a00000-0000-4000-8000-000000000121', 'ml', 1, 690, 'EUR',
   current_date - 20, current_date, true, null, null, null),
  ('c8a00000-0000-4000-8000-000000000313', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000211',
   'c8a00000-0000-4000-8000-000000000111', 'c8a00000-0000-4000-8000-000000000121', E'\t', 1, 6000, 'EUR',
   current_date - 8, current_date + 90, true, null, null, null),
  ('c8a00000-0000-4000-8000-000000000319', 'c8a00000-0000-4000-8000-0000000000b0', 'c8a00000-0000-4000-8000-000000000219',
   'c8a00000-0000-4000-8000-000000000119', 'c8a00000-0000-4000-8000-000000000129', 'u', 1, 500, 'EUR',
   current_date - 5, current_date + 90, true, null, null, null),
  -- A quantity-break tariff: 3 € the ml from 100 ml.
  ('c8a00000-0000-4000-8000-000000000330', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000211',
   'c8a00000-0000-4000-8000-000000000111', 'c8a00000-0000-4000-8000-000000000121', 'ml', 100, 300, 'EUR',
   current_date - 9, current_date + 90, true, null, null, null);

-- Kits. A: K1 « Kit tube » = L1 Tube (P1, 2 ml), L2 Collier (P2, 4 u), L3 free line, L4 labour; K2 « Kit parent » =
-- L5 Tube (P1, 1 ml) and K1 twice; K3 « Kit collier » = L6 Collier (P2). B: KB « Kit vanne » = LB Vanne (PB).
insert into public.estimate_assemblies (id, tenant_id, created_by, name) values
  ('c8a00000-0000-4000-8000-000000000401', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000001', 'KP Kit tube'),
  ('c8a00000-0000-4000-8000-000000000402', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000001', 'KP Kit parent'),
  ('c8a00000-0000-4000-8000-000000000403', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000001', 'KP Kit collier'),
  ('c8a00000-0000-4000-8000-000000000409', 'c8a00000-0000-4000-8000-0000000000b0', 'c8a00000-0000-4000-8000-000000000002', 'KP Kit vanne');

insert into public.estimate_assembly_items (id, tenant_id, assembly_id, title, unit, default_quantity, position,
  cost_type, unit_cost_ht_cents, h_mo, product_id) values
  ('c8a00000-0000-4000-8000-000000000501', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000401',
   'Tube', 'ml', 2, 1, 'material', 0, 0, 'c8a00000-0000-4000-8000-000000000121'),
  ('c8a00000-0000-4000-8000-000000000502', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000401',
   'Collier', 'u', 4, 2, 'material', 0, 0, 'c8a00000-0000-4000-8000-000000000122'),
  ('c8a00000-0000-4000-8000-000000000503', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000401',
   'Petites fournitures', 'ens', 1, 3, 'material', 350, 0, null),
  ('c8a00000-0000-4000-8000-000000000504', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000401',
   'Pose', 'h', 1, 4, 'labor', 0, 2, null),
  ('c8a00000-0000-4000-8000-000000000505', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000402',
   'Tube seul', 'ml', 1, 1, 'material', 0, 0, 'c8a00000-0000-4000-8000-000000000121'),
  ('c8a00000-0000-4000-8000-000000000506', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000403',
   'Collier seul', 'u', 1, 1, 'material', 0, 0, 'c8a00000-0000-4000-8000-000000000122'),
  ('c8a00000-0000-4000-8000-000000000507', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000403',
   'Tube sans unité', null, 1, 2, 'material', 0, 0, 'c8a00000-0000-4000-8000-000000000121'),
  ('c8a00000-0000-4000-8000-000000000509', 'c8a00000-0000-4000-8000-0000000000b0', 'c8a00000-0000-4000-8000-000000000409',
   'Vanne', 'u', 1, 1, 'material', 0, 0, 'c8a00000-0000-4000-8000-000000000129');

insert into public.estimate_assembly_members (tenant_id, parent_assembly_id, child_assembly_id, quantity, position) values
  ('c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000402', 'c8a00000-0000-4000-8000-000000000401', 2, 2);

-- Estimates: A engine 1 draft (601), A engine 3 draft (602), A sent (603); B engine 1 draft (609).
insert into public.estimate_projects (id, tenant_id, user_id, name) values
  ('c8a00000-0000-4000-8000-000000000600', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000001', 'KP Affaire A'),
  ('c8a00000-0000-4000-8000-000000000608', 'c8a00000-0000-4000-8000-0000000000b0', 'c8a00000-0000-4000-8000-000000000002', 'KP Affaire B');
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version) values
  ('c8a00000-0000-4000-8000-000000000601', 'c8a00000-0000-4000-8000-0000000000a0', 'c8a00000-0000-4000-8000-000000000600', 1, 1),
  ('c8a00000-0000-4000-8000-000000000609', 'c8a00000-0000-4000-8000-0000000000b0', 'c8a00000-0000-4000-8000-000000000608', 1, 1);
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version, max_section_depth,
  currency, status, margin_mode, margin_multiplier, margin_bp, global_coefficient, discount_bp, discount_mode, tax_rate_bp,
  rounding_mode, rounding_step_cents, sale_coefficient_fo, sale_coefficient_mo, gross_ht_cents, discount_applied_cents,
  commercial_rounding_cents, total_ht_cents, total_tax_cents, total_ttc_cents)
values ('c8a00000-0000-4000-8000-000000000602', 'c8a00000-0000-4000-8000-0000000000a0',
  'c8a00000-0000-4000-8000-000000000600', 2, 3, 3, 'EUR', 'draft', 'fixed', 1, 0, 1, 0, 'simple', 2000, 'none', 1,
  1.3, 1.2, 0, 0, 0, 0, 0, 0);
insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, calc_engine_version)
values ('c8a00000-0000-4000-8000-000000000603', 'c8a00000-0000-4000-8000-0000000000a0',
  'c8a00000-0000-4000-8000-000000000600', 3, 'sent', 1);

-- ---------------------------------------------------------------------------------------------------------------------
-- Schema and privileges.
-- ---------------------------------------------------------------------------------------------------------------------
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc
  where oid = 'public.kit_line_valid_tariffs(uuid,uuid,text,text,date)'::regprocedure),
  'kit_line_valid_tariffs is security definer with an empty search_path');
select ok(not has_function_privilege('anon', 'public.kit_line_valid_tariffs(uuid,uuid,text,text,date)', 'execute'),
  'anon cannot read tariffs');
select ok(not has_function_privilege('anon', 'public.estimate_assembly_price_options(uuid,uuid[])', 'execute'),
  'anon cannot read the insertion options');
select ok(has_function_privilege('authenticated', 'public.insert_estimate_assembly_with_receipt(uuid,uuid,uuid,jsonb)',
  'execute'), 'members insert through the receipt wrapper');
select ok(not has_function_privilege('service_role', 'public.insert_estimate_assembly_into_version(uuid,uuid,uuid,jsonb)',
  'execute'), 'the service still cannot insert a kit');
select ok(not has_function_privilege('anon', 'public.insert_estimate_assembly_into_version(uuid,uuid,uuid,jsonb)',
  'execute'), 'anon cannot insert a kit');

-- ---------------------------------------------------------------------------------------------------------------------
-- K1, K2, K4 Options of the insertion form, member 1 with company A active.
-- ---------------------------------------------------------------------------------------------------------------------
set local role authenticated;
do $$ begin perform pg_temp.activate('c8a00000-0000-4000-8000-000000000001'); end $$;

create temporary table kp_options on commit drop as
select public.estimate_assembly_price_options('c8a00000-0000-4000-8000-000000000601',
  array['c8a00000-0000-4000-8000-000000000401', 'c8a00000-0000-4000-8000-000000000402']::uuid[]) as body;

select is((select body->>'day' from kp_options), current_date::text, 'K1 the options state the day they judge validity on');
select is((select jsonb_array_length(body->'kits') from kp_options), 2, 'one entry per requested kit');
select results_eq($$select line->>'title' from kp_options, jsonb_array_elements(body->'kits'->0->'lines') line$$,
  $$values ('Tube'::text), ('Collier'::text)$$, 'K3 only article lines are listed; free and labour lines are not');
select results_eq(
  $$select tariff->>'supplier_price_id', (tariff->>'line_price_cents')::integer, tariff->>'unit', tariff->>'validity_state'
    from kp_options, jsonb_array_elements(body->'kits'->0->'lines'->0->'tariffs') tariff$$,
  $$values ('c8a00000-0000-4000-8000-000000000312'::text, 690, 'ml'::text, 'watch'::text),
           ('c8a00000-0000-4000-8000-000000000301'::text, 900, 'ml'::text, 'current'::text),
           ('c8a00000-0000-4000-8000-000000000305'::text, 901, 'ml'::text, 'current'::text),
           ('c8a00000-0000-4000-8000-000000000302'::text, 950, 'ml'::text, 'watch'::text)$$,
  'K1 K2 the Tube line offers the valid (last day today included), active, same-currency, same-unit tariffs without quantity break, cheapest first; the bar is priced per ml (round(2702 / 3) = 901)');
select is((select (body->'kits'->0->'lines'->0->>'reference_price_cents')::integer from kp_options), 1000,
  'the line states its article''s reference price');
select results_eq(
  $$select tariff->>'supplier_price_id' from kp_options, jsonb_array_elements(body->'kits'->0->'lines'->1->'tariffs') tariff$$,
  $$values ('c8a00000-0000-4000-8000-000000000310'::text)$$,
  'K2 the Collier line leaves out the tariff whose supplier item is inactive');
select results_eq($$select line->>'title' from kp_options, jsonb_array_elements(body->'kits'->1->'lines') line$$,
  $$values ('Tube seul'::text), ('Tube'::text), ('Collier'::text)$$,
  'K6 a parent kit lists its own lines and those of its nested kit (once each)');

select is((select count(*)::integer from public.kit_line_valid_tariffs('c8a00000-0000-4000-8000-0000000000b0',
  'c8a00000-0000-4000-8000-000000000129', 'u', 'EUR', current_date)), 0,
  'K4 a member of two companies reads no tariff of the company that is not active');
select throws_ok($$select public.estimate_assembly_price_options('c8a00000-0000-4000-8000-000000000609',
  array['c8a00000-0000-4000-8000-000000000409']::uuid[])$$, 'P0001', 'Estimate version not found or access denied',
  'K4 nor the options of an estimate of that company');
select throws_ok($$select public.estimate_assembly_price_options('c8a00000-0000-4000-8000-000000000601',
  array['c8a00000-0000-4000-8000-000000000409']::uuid[])$$, 'P0001', 'Estimate assembly not found or access denied',
  'K4 nor the options of a kit of that company');

-- ---------------------------------------------------------------------------------------------------------------------
-- K1–K5 Refused choices (engine 1 draft of company A): nothing is inserted.
-- ---------------------------------------------------------------------------------------------------------------------
create function pg_temp.kp_insert(p_version uuid, p_kit uuid, p_choices jsonb)
returns integer language sql as $$
  select (public.insert_estimate_assembly_with_receipt(p_version, p_kit, null, p_choices)->>'count')::integer;
$$;
create function pg_temp.kp_choice(p_line text, p_tariff text)
returns jsonb language sql as $$
  select jsonb_build_array(jsonb_build_object('assembly_item_id', 'c8a00000-0000-4000-8000-000000000' || p_line,
    'supplier_price_id', 'c8a00000-0000-4000-8000-000000000' || p_tariff));
$$;

select throws_ok($$select pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000601', 'c8a00000-0000-4000-8000-000000000401',
  pg_temp.kp_choice('501', '303'))$$, '22023', 'KIT_PRICE_CHOICE_INVALID', 'K1 an expired tariff is refused');
select throws_ok($$select pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000601', 'c8a00000-0000-4000-8000-000000000401',
  pg_temp.kp_choice('501', '304'))$$, '22023', 'KIT_PRICE_CHOICE_INVALID', 'K1 an upcoming tariff is refused');
select throws_ok($$select pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000601', 'c8a00000-0000-4000-8000-000000000401',
  pg_temp.kp_choice('502', '301'))$$, '22023', 'KIT_PRICE_CHOICE_INVALID', 'K2 a tariff of another article is refused');
select throws_ok($$select pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000601', 'c8a00000-0000-4000-8000-000000000401',
  pg_temp.kp_choice('502', '319'))$$, '22023', 'KIT_PRICE_CHOICE_INVALID', 'K2 a tariff of another company is refused');
select throws_ok($$select pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000601', 'c8a00000-0000-4000-8000-000000000401',
  pg_temp.kp_choice('501', '306'))$$, '22023', 'KIT_PRICE_CHOICE_INVALID', 'K2 a tariff of an inactive supplier is refused');
select throws_ok($$select pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000601', 'c8a00000-0000-4000-8000-000000000401',
  pg_temp.kp_choice('501', '307'))$$, '22023', 'KIT_PRICE_CHOICE_INVALID', 'K2 a tariff in another unit is refused');
select is((select line->'tariffs'
  from public.estimate_assembly_price_options('c8a00000-0000-4000-8000-000000000601',
    array['c8a00000-0000-4000-8000-000000000403']::uuid[]) options,
    jsonb_array_elements(options->'kits'->0->'lines') line
  where line->>'assembly_item_id' = 'c8a00000-0000-4000-8000-000000000507'), '[]'::jsonb,
  'K2 a linked line without a unit is offered no tariff, including ones with a purchase conversion');
select is((select count(*) from public.kit_line_valid_tariffs('c8a00000-0000-4000-8000-0000000000a0',
  'c8a00000-0000-4000-8000-000000000121', E'\t', 'EUR', current_date)), 0::bigint,
  'K2 two whitespace-only units do not form a matching unit');
select throws_ok($$select pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000601', 'c8a00000-0000-4000-8000-000000000403',
  pg_temp.kp_choice('507', '305'))$$, '22023', 'KIT_PRICE_CHOICE_INVALID',
  'K2 insertion requires a line unit even when the offer has a purchase conversion');
select throws_ok($$select pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000601', 'c8a00000-0000-4000-8000-000000000401',
  pg_temp.kp_choice('501', '308'))$$, '22023', 'KIT_PRICE_CHOICE_INVALID', 'K2 a tariff in another currency is refused');
select throws_ok($$select pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000601', 'c8a00000-0000-4000-8000-000000000401',
  pg_temp.kp_choice('501', '330'))$$, '22023', 'KIT_PRICE_CHOICE_INVALID',
  'K2 a quantity-break tariff (minimum above 1) is refused: a kit line would take its discount below the minimum');
select throws_ok($$select pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000601', 'c8a00000-0000-4000-8000-000000000401',
  pg_temp.kp_choice('501', '309'))$$, '22023', 'KIT_PRICE_CHOICE_INVALID', 'K2 an archived tariff is refused');
select throws_ok($$select pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000601', 'c8a00000-0000-4000-8000-000000000401',
  pg_temp.kp_choice('502', '311'))$$, '22023', 'KIT_PRICE_CHOICE_INVALID',
  'K2 a tariff whose supplier item is inactive is refused');
select throws_ok($$select pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000601', 'c8a00000-0000-4000-8000-000000000401',
  pg_temp.kp_choice('503', '301'))$$, '22023', 'KIT_PRICE_CHOICE_INVALID', 'K3 a free line takes no tariff');
select throws_ok($$select pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000601', 'c8a00000-0000-4000-8000-000000000401',
  pg_temp.kp_choice('504', '301'))$$, '22023', 'KIT_PRICE_CHOICE_INVALID', 'K3 a labour line takes no tariff');
select throws_ok($$select pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000601', 'c8a00000-0000-4000-8000-000000000401',
  pg_temp.kp_choice('506', '310'))$$, '22023', 'KIT_PRICE_CHOICE_INVALID',
  'K3 a choice for a line of another kit is refused');
select throws_ok($$select pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000601', 'c8a00000-0000-4000-8000-000000000401',
  pg_temp.kp_choice('501', '301') || pg_temp.kp_choice('501', '302'))$$, '22023', 'KIT_PRICE_CHOICE_INVALID',
  'K3 two choices for one line are refused');
select throws_ok($$select pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000601', 'c8a00000-0000-4000-8000-000000000401',
  '{"c8a00000-0000-4000-8000-000000000501":"c8a00000-0000-4000-8000-000000000301"}'::jsonb)$$, '22023',
  'KIT_PRICE_CHOICE_INVALID', 'K3 a choice list that is not an array is refused');
select throws_ok($$select pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000601', 'c8a00000-0000-4000-8000-000000000401',
  '[{"assembly_item_id":"c8a00000-0000-4000-8000-000000000501","supplier_price_id":"pas-un-tarif"}]'::jsonb)$$, '22023',
  'KIT_PRICE_CHOICE_INVALID', 'K3 a malformed tariff identifier is refused');
select throws_ok($$select count(*) from public.materialize_estimate_assembly_tree('c8a00000-0000-4000-8000-000000000601',
  'c8a00000-0000-4000-8000-000000000401', null, 99, 1, 0,
  '{"c8a00000-0000-4000-8000-000000000501":"c8a00000-0000-4000-8000-000000000303"}'::jsonb)$$, '22023',
  'KIT_PRICE_CHOICE_INVALID', 'K1 the materializer called directly checks the choice too');
select is((select count(*)::integer from public.estimate_items where version_id = 'c8a00000-0000-4000-8000-000000000601'),
  0, 'K5 no refused insertion left a line behind');

-- ---------------------------------------------------------------------------------------------------------------------
-- K6 Accepted choices: engine 1.
-- ---------------------------------------------------------------------------------------------------------------------
select is(pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000601', 'c8a00000-0000-4000-8000-000000000401',
  pg_temp.kp_choice('501', '305') || pg_temp.kp_choice('502', '310')), 5,
  'K6 the kit is inserted with a tariff on each article line (section and four lines)');
select results_eq($$select title, product_id, unit_price_ht_cents, selected_supplier_price_id from public.estimate_items
  where version_id = 'c8a00000-0000-4000-8000-000000000601' and item_type = 'line' order by position$$,
  $$values ('Tube'::text, 'c8a00000-0000-4000-8000-000000000121'::uuid, 901, 'c8a00000-0000-4000-8000-000000000305'::uuid),
           ('Collier'::text, 'c8a00000-0000-4000-8000-000000000122'::uuid, 250, 'c8a00000-0000-4000-8000-000000000310'::uuid),
           ('Petites fournitures'::text, null::uuid, 350, null::uuid),
           ('Pose'::text, null::uuid, 0, null::uuid)$$,
  'K6 a chosen line takes the tariff''s line price and records the tariff; free and labour lines are untouched');

select is(pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000601', 'c8a00000-0000-4000-8000-000000000402',
  pg_temp.kp_choice('501', '302')), 7, 'K6 a parent kit is inserted with a choice on a line of its nested kit');
select results_eq($$select line.title, line.unit_price_ht_cents, line.selected_supplier_price_id
  from public.estimate_items line join public.estimate_items section on section.id = line.parent_id
  where line.version_id = 'c8a00000-0000-4000-8000-000000000601' and line.item_type = 'line'
    and line.title in ('Tube seul', 'Tube', 'Collier')
    and (section.title = 'KP Kit parent' or section.parent_id is not null)
  order by line.title, line.position$$,
  $$values ('Collier'::text, 300, null::uuid),
           ('Tube'::text, 950, 'c8a00000-0000-4000-8000-000000000302'::uuid),
           ('Tube seul'::text, 1000, null::uuid)$$,
  'K6 the nested line takes the chosen tariff; lines without a choice keep the reference price');

-- Engine 3: the tariff is the line's supplier price origin.
select is(pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000602', 'c8a00000-0000-4000-8000-000000000401',
  pg_temp.kp_choice('501', '301')), 5, 'K6 the kit is inserted into an engine 3 draft with a tariff');
select results_eq($$select title, unit_price_ht_cents, selected_supplier_price_id, fo_price_origin->>'kind',
    fo_price_origin->>'source_id'
  from public.estimate_items where version_id = 'c8a00000-0000-4000-8000-000000000602' and item_type = 'line'
    and product_id is not null order by position$$,
  $$values ('Tube'::text, 900, 'c8a00000-0000-4000-8000-000000000301'::uuid, 'supplier'::text,
            'c8a00000-0000-4000-8000-000000000301'::text),
           ('Collier'::text, 300, null::uuid, 'reference'::text, 'c8a00000-0000-4000-8000-000000000122'::text)$$,
  'K6 on engine 3 the chosen line records a supplier price origin, the other its reference price origin');
select ok((select total_ht_cents > 0 from public.estimate_versions where id = 'c8a00000-0000-4000-8000-000000000602'),
  'K6 the engine 3 amounts are computed in the insertion');

-- ---------------------------------------------------------------------------------------------------------------------
-- K4 Member of two companies: a choice only in the active company. K7 Issued estimates.
-- ---------------------------------------------------------------------------------------------------------------------
select throws_ok($$select pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000609', 'c8a00000-0000-4000-8000-000000000409',
  pg_temp.kp_choice('509', '319'))$$, 'P0001', 'Estimate version not found or access denied',
  'K4 member 1 cannot take a tariff of company B (nor reach its estimate) while company A is active');
select throws_ok($$select pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000603', 'c8a00000-0000-4000-8000-000000000401',
  '[]'::jsonb)$$, 'P0001', 'Estimate version is read only', 'K7 a sent estimate takes no kit');
select throws_ok($$select pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000603', 'c8a00000-0000-4000-8000-000000000401',
  pg_temp.kp_choice('501', '301'))$$, 'P0001', 'Estimate version is read only', 'K7 nor a kit with tariffs');

do $$ begin perform pg_temp.activate('c8a00000-0000-4000-8000-000000000002'); end $$;
select is(pg_temp.kp_insert('c8a00000-0000-4000-8000-000000000609', 'c8a00000-0000-4000-8000-000000000409',
  pg_temp.kp_choice('509', '319')), 2, 'K4 the admin of company B takes its own tariff');
select results_eq($$select unit_price_ht_cents, selected_supplier_price_id from public.estimate_items
  where version_id = 'c8a00000-0000-4000-8000-000000000609' and item_type = 'line'$$,
  $$values (500, 'c8a00000-0000-4000-8000-000000000319'::uuid)$$, 'K4 company B''s line is priced at its tariff');

-- K7 The tariff expires after the insertion: the estimate does not move.
reset role;
update public.supplier_pricebook set valid_from = current_date - 61, valid_to = current_date - 1
where id = 'c8a00000-0000-4000-8000-000000000301';
select results_eq($$select unit_price_ht_cents, selected_supplier_price_id from public.estimate_items
  where version_id = 'c8a00000-0000-4000-8000-000000000602' and title = 'Tube'$$,
  $$values (900, 'c8a00000-0000-4000-8000-000000000301'::uuid)$$,
  'K7 a line keeps its price and its tariff when the tariff expires later');

select * from finish();
rollback;
