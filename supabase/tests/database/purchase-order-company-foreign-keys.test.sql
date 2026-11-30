-- #620: a purchase order and its lines reference rows of their own company only (migration
-- 20261130122750_purchase_order_company_foreign_keys.sql). A member of two companies writes directly, as the Data API
-- would, with fictional companies, suppliers, sites, affaires, estimates, articles, prices and material requests.
-- Failure modes:
--  1. a direct insert or update points an order at another company's supplier or site, or a line at another
--     company's article (no function checked these writes);
--  2. a direct insert or update points an order at another company's affaire or estimate, or a line at another
--     company's order, affaire, estimate line, supplier price, material request line or supply family;
--  3. one of the eleven composite keys, on its own (the triggers of both order tables set aside), accepts another
--     company's row on insert or on update, or refuses the same company's;
--  3c. a supplier or an article an order names moves to another company;
--  4. a deletion changes behaviour: a reference set to null loses its company (a composite SET NULL without its column
--     list), a restricted deletion goes through, or an order's lines outlive it;
--  5. the order summary of a material request names another company's supplier, or shows another company's order on
--     one of its lines.
-- Every member statement goes through pg_temp.pls_run (role and JWT switched in a sub-block), so a red assertion fails
-- on its own reason and the file runs to the end. Fixtures are rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

-- Member 1 is an engineer of company A (…0101, active: default) and of company B (…0102).
insert into auth.users (id, email, raw_user_meta_data) values
  ('c6210000-0000-4000-8000-000000000001', 'cles-deux-societes@example.test', '{}'::jsonb);
update public.tenant_memberships set is_default = false where user_id = 'c6210000-0000-4000-8000-000000000001';
insert into public.tenants (id, name, slug) values
  ('c6210000-0000-4000-8000-000000000101', 'Société A fictive', 'societe-a-fictive-620'),
  ('c6210000-0000-4000-8000-000000000102', 'Société B fictive', 'societe-b-fictive-620');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  ('c6210000-0000-4000-8000-000000000101', 'c6210000-0000-4000-8000-000000000001', 'engineer', true, '2020-01-01'),
  ('c6210000-0000-4000-8000-000000000102', 'c6210000-0000-4000-8000-000000000001', 'engineer', false, '2020-01-02');

-- Each company's rows: A's end in an odd number (A2 in 3), B's in 2.
insert into public.suppliers (id, tenant_id, name) values
  ('c6210000-0000-4000-8000-000000000301', 'c6210000-0000-4000-8000-000000000101', 'Fournisseur A'),
  ('c6210000-0000-4000-8000-000000000303', 'c6210000-0000-4000-8000-000000000101', 'Fournisseur A2'),
  ('c6210000-0000-4000-8000-000000000302', 'c6210000-0000-4000-8000-000000000102', 'Fournisseur B');
insert into public.delivery_sites (id, tenant_id, name) values
  ('c6210000-0000-4000-8000-000000000801', 'c6210000-0000-4000-8000-000000000101', 'Chantier A'),
  ('c6210000-0000-4000-8000-000000000802', 'c6210000-0000-4000-8000-000000000102', 'Chantier B');
insert into public.supply_types (id, tenant_id, code, name) values
  ('c6210000-0000-4000-8000-000000000401', 'c6210000-0000-4000-8000-000000000101', 'F620-A', 'Famille A'),
  ('c6210000-0000-4000-8000-000000000402', 'c6210000-0000-4000-8000-000000000102', 'F620-B', 'Famille B');
insert into public.products (id, tenant_id, reference, designation, unit_price_cents, unit, supply_type_id) values
  ('c6210000-0000-4000-8000-000000000501', 'c6210000-0000-4000-8000-000000000101', 'ART-620-A', 'Coude 90° inox DN 50', 100,
    'u', 'c6210000-0000-4000-8000-000000000401'),
  ('c6210000-0000-4000-8000-000000000503', 'c6210000-0000-4000-8000-000000000101', 'ART-620-A2', 'Vis inox M6x20', 1, 'u', null),
  ('c6210000-0000-4000-8000-000000000502', 'c6210000-0000-4000-8000-000000000102', 'ART-620-B', 'Manchon PVC DN 40', 50,
    'u', 'c6210000-0000-4000-8000-000000000402');
insert into public.supplier_catalog_items (id, tenant_id, supplier_id, product_id, supplier_sku, is_active) values
  ('c6210000-0000-4000-8000-000000000511', 'c6210000-0000-4000-8000-000000000101', 'c6210000-0000-4000-8000-000000000301',
    'c6210000-0000-4000-8000-000000000501', 'A-501', true),
  ('c6210000-0000-4000-8000-000000000512', 'c6210000-0000-4000-8000-000000000102', 'c6210000-0000-4000-8000-000000000302',
    'c6210000-0000-4000-8000-000000000502', 'B-502', true);
insert into public.supplier_pricebook (id, tenant_id, supplier_catalog_item_id, supplier_id, product_id, supplier_sku, unit,
  min_quantity, unit_price_cents, currency, valid_from, valid_to, is_active) values
  ('c6210000-0000-4000-8000-000000000531', 'c6210000-0000-4000-8000-000000000101', 'c6210000-0000-4000-8000-000000000511',
    'c6210000-0000-4000-8000-000000000301', 'c6210000-0000-4000-8000-000000000501', 'A-501', 'u', 1, 120, 'EUR',
    current_date, current_date + 30, true),
  ('c6210000-0000-4000-8000-000000000532', 'c6210000-0000-4000-8000-000000000102', 'c6210000-0000-4000-8000-000000000512',
    'c6210000-0000-4000-8000-000000000302', 'c6210000-0000-4000-8000-000000000502', 'B-502', 'u', 1, 60, 'EUR',
    current_date, current_date + 30, true);
insert into public.estimate_projects (id, tenant_id, user_id, name) values
  ('c6210000-0000-4000-8000-000000000201', 'c6210000-0000-4000-8000-000000000101', 'c6210000-0000-4000-8000-000000000001',
    'Affaire A'),
  ('c6210000-0000-4000-8000-000000000202', 'c6210000-0000-4000-8000-000000000102', 'c6210000-0000-4000-8000-000000000001',
    'Affaire B');
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version, max_section_depth, currency) values
  ('c6210000-0000-4000-8000-000000000211', 'c6210000-0000-4000-8000-000000000101', 'c6210000-0000-4000-8000-000000000201', 1, 1, 1, 'EUR'),
  ('c6210000-0000-4000-8000-000000000212', 'c6210000-0000-4000-8000-000000000102', 'c6210000-0000-4000-8000-000000000202', 1, 1, 1, 'EUR');
insert into public.estimate_items (id, tenant_id, version_id, item_type, position, title) values
  ('c6210000-0000-4000-8000-000000000221', 'c6210000-0000-4000-8000-000000000101', 'c6210000-0000-4000-8000-000000000211',
    'section', 1, 'Lot A'),
  ('c6210000-0000-4000-8000-000000000223', 'c6210000-0000-4000-8000-000000000101', 'c6210000-0000-4000-8000-000000000211',
    'section', 2, 'Lot A2'),
  ('c6210000-0000-4000-8000-000000000222', 'c6210000-0000-4000-8000-000000000102', 'c6210000-0000-4000-8000-000000000212',
    'section', 1, 'Lot B');
insert into public.material_requests (id, project_id, requested_on, created_by) values
  ('c6210000-0000-4000-8000-000000000601', 'c6210000-0000-4000-8000-000000000201', '2026-11-30', 'c6210000-0000-4000-8000-000000000001'),
  ('c6210000-0000-4000-8000-000000000602', 'c6210000-0000-4000-8000-000000000202', '2026-11-30', 'c6210000-0000-4000-8000-000000000001');
insert into public.material_request_lines (id, request_id, position, quantity, unit, dimension, no_dimension, product_type,
  material, imputation) values
  ('c6210000-0000-4000-8000-000000000701', 'c6210000-0000-4000-8000-000000000601', 1, 4, 'u', 'DN 50', false, 'Coude 90°',
    'Inox 304L', 'project'),
  ('c6210000-0000-4000-8000-000000000703', 'c6210000-0000-4000-8000-000000000601', 2, 2, 'u', 'DN 40', false, 'Manchon',
    'PVC', 'project'),
  ('c6210000-0000-4000-8000-000000000702', 'c6210000-0000-4000-8000-000000000602', 1, 1, 'u', 'DN 80', false, 'Vanne',
    'Fonte', 'project');

-- Draft 901 of company A and draft 902 of company B, both by member 1, each with one line of its own article.
insert into public.purchase_orders (id, tenant_id, user_id, reference, supplier_id, delivery_site_id) values
  ('c6210000-0000-4000-8000-000000000901', 'c6210000-0000-4000-8000-000000000101', 'c6210000-0000-4000-8000-000000000001',
    'BC-620-A', 'c6210000-0000-4000-8000-000000000301', 'c6210000-0000-4000-8000-000000000801'),
  ('c6210000-0000-4000-8000-000000000902', 'c6210000-0000-4000-8000-000000000102', 'c6210000-0000-4000-8000-000000000001',
    'BC-620-B', 'c6210000-0000-4000-8000-000000000302', 'c6210000-0000-4000-8000-000000000802');
insert into public.purchase_order_items (id, tenant_id, purchase_order_id, position, designation, quantity, unit,
  unit_price_ht_cents, tax_rate_bp, product_id) values
  ('c6210000-0000-4000-8000-000000000911', 'c6210000-0000-4000-8000-000000000101', 'c6210000-0000-4000-8000-000000000901',
    1, 'Coude 90° inox DN 50', 2, 'u', 1000, 2000, 'c6210000-0000-4000-8000-000000000501'),
  ('c6210000-0000-4000-8000-000000000912', 'c6210000-0000-4000-8000-000000000102', 'c6210000-0000-4000-8000-000000000902',
    1, 'Manchon PVC DN 40', 1, 'u', 500, 2000, 'c6210000-0000-4000-8000-000000000502');

-- Runs one statement as the signed-in member: « ok <rows> », or « <sqlstate> <constraint> » for a constraint, or
-- « <sqlstate> <message> ».
create function pg_temp.pls_run(p_user uuid, p_sql text)
returns text
language plpgsql
as $run$
declare
  run_result text;
  affected bigint;
  failed_constraint text;
begin
  begin
    execute 'set local role authenticated';
    perform set_config('request.jwt.claim.sub', p_user::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
    execute p_sql;
    get diagnostics affected = row_count;
    run_result := 'ok ' || affected;
  exception when others then
    get stacked diagnostics failed_constraint = constraint_name;
    run_result := sqlstate || ' ' || coalesce(nullif(failed_constraint, ''), sqlerrm);
  end;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return run_result;
end;
$run$;

-- The same, as the owner of the tables (no row policy, no JWT).
create function pg_temp.key_run(p_sql text)
returns text
language plpgsql
as $run$
declare
  affected bigint;
  failed_constraint text;
begin
  execute p_sql;
  get diagnostics affected = row_count;
  return 'ok ' || affected;
exception when others then
  get stacked diagnostics failed_constraint = constraint_name;
  return sqlstate || ' ' || coalesce(nullif(failed_constraint, ''), sqlerrm);
end;
$run$;

create function pg_temp.id(p_suffix text)
returns uuid
language sql
as $id$ select ('c6210000-0000-4000-8000-' || lpad(p_suffix, 12, '0'))::uuid $id$;

-- A new line of draft 901 as the Data API would send it, with one more column.
create function pg_temp.new_line(p_position integer, p_column text, p_value uuid)
returns text
language sql
as $line$
  select format($sql$insert into public.purchase_order_items (purchase_order_id, position, designation, quantity, unit,
    unit_price_ht_cents, tax_rate_bp, %I) values (%L, %s, 'Ligne 620', 1, 'u', 100, 2000, %L)$sql$,
    p_column, pg_temp.id('901'), p_position, p_value);
$line$;

-- ---------------------------------------------------------------------------
-- 1. Supplier, site and article: a direct write names another company's row; the database refuses it.
-- ---------------------------------------------------------------------------
select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$insert into public.purchase_orders (user_id, reference, supplier_id, delivery_site_id) values (%L, 'BC-620-1', %L, %L)$$,
  pg_temp.id('1'), pg_temp.id('302'), pg_temp.id('801'))),
  '23503 purchase_orders_supplier_id_fkey', '1 a new order of company A with company B''s supplier is refused');
select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$update public.purchase_orders set supplier_id = %L where id = %L$$, pg_temp.id('302'), pg_temp.id('901'))),
  '23503 purchase_orders_supplier_id_fkey', '1 moving a draft of A to B''s supplier is refused');
select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$insert into public.purchase_orders (user_id, reference, supplier_id, delivery_site_id) values (%L, 'BC-620-2', %L, %L)$$,
  pg_temp.id('1'), pg_temp.id('301'), pg_temp.id('802'))),
  '23503 purchase_orders_delivery_site_id_fkey', '1 a new order of A with B''s delivery site is refused');
select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$update public.purchase_orders set delivery_site_id = %L where id = %L$$, pg_temp.id('802'), pg_temp.id('901'))),
  '23503 purchase_orders_delivery_site_id_fkey', '1 moving a draft of A to B''s delivery site is refused');
select is(pg_temp.pls_run(pg_temp.id('1'), pg_temp.new_line(2, 'product_id', pg_temp.id('502'))),
  '23503 purchase_order_items_product_id_fkey', '1 a new line of A with B''s article is refused');
select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$update public.purchase_order_items set product_id = %L where id = %L$$, pg_temp.id('502'), pg_temp.id('911'))),
  '23503 purchase_order_items_product_id_fkey', '1 moving a line of A to B''s article is refused');
select is((select (o.supplier_id, o.delivery_site_id, i.product_id)::text from public.purchase_orders o
  join public.purchase_order_items i on i.purchase_order_id = o.id where o.id = pg_temp.id('901') and i.id = pg_temp.id('911')),
  format('(%s,%s,%s)', pg_temp.id('301'), pg_temp.id('801'), pg_temp.id('501')), '1 and draft 901 and its line are unchanged');

-- Within company A, the same writes pass.
select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$insert into public.purchase_orders (user_id, reference, supplier_id, delivery_site_id) values (%L, 'BC-620-3', %L, %L)$$,
  pg_temp.id('1'), pg_temp.id('303'), pg_temp.id('801'))),
  'ok 1', '1 a new order of A with A''s supplier and site is saved');
select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$update public.purchase_orders set supplier_id = %L where id = %L$$, pg_temp.id('303'), pg_temp.id('901'))),
  'ok 1', '1 moving a draft of A to another supplier of A is saved');
select is(pg_temp.pls_run(pg_temp.id('1'), pg_temp.new_line(2, 'product_id', pg_temp.id('503'))),
  'ok 1', '1 a new line of A with A''s article is saved');
select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$update public.purchase_order_items set product_id = %L where id = %L$$, pg_temp.id('503'), pg_temp.id('911'))),
  'ok 1', '1 moving a line of A to another article of A is saved');
select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$update public.purchase_order_items set product_id = %L where id = %L$$, pg_temp.id('501'), pg_temp.id('911'))),
  'ok 1', '1 and back');

-- ---------------------------------------------------------------------------
-- 2. The other eight references: a direct write cannot name another company's row either (the triggers of both
--    tables refuse it or replace it before the key is reached; section 3 proves the key on its own).
-- ---------------------------------------------------------------------------
select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$insert into public.purchase_orders (user_id, reference, supplier_id, project_id, delivery_mode) values (%L, 'BC-620-4', %L, %L, 'site')$$,
  pg_temp.id('1'), pg_temp.id('301'), pg_temp.id('202'))),
  '42501 PURCHASE_ORDER_AFFAIRE_THROUGH_REQUEST', '2 a new order of A on B''s affaire is refused');
select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$update public.purchase_orders set project_id = %L where id = %L$$, pg_temp.id('202'), pg_temp.id('901'))),
  '22023 PURCHASE_ORDER_INPUT_INVALID', '2 moving a draft of A to B''s affaire is refused');
select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$insert into public.purchase_orders (user_id, reference, supplier_id, delivery_site_id, source_estimate_version_id) values (%L, 'BC-620-5', %L, %L, %L)$$,
  pg_temp.id('1'), pg_temp.id('301'), pg_temp.id('801'), pg_temp.id('212'))),
  '42501 ORDER_DRAFT_ACCESS_DENIED', '2 a new order of A from B''s estimate is refused');
select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$update public.purchase_orders set source_estimate_version_id = %L where id = %L$$, pg_temp.id('212'), pg_temp.id('901'))),
  '42501 ORDER_DRAFT_ACCESS_DENIED', '2 moving a draft of A to B''s estimate is refused');
select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$update public.purchase_orders set tenant_id = %L where id = %L$$, pg_temp.id('102'), pg_temp.id('901'))),
  '22023 PURCHASE_ORDER_INPUT_INVALID', '2 an order of A does not move to B with its lines');

select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$insert into public.purchase_order_items (tenant_id, purchase_order_id, position, designation, quantity, unit,
    unit_price_ht_cents, tax_rate_bp) values (%L, %L, 2, 'Ligne 620 B', 1, 'u', 100, 2000)$$,
  pg_temp.id('101'), pg_temp.id('902'))),
  'ok 1', '2 a new line of B''s order named in company A is written ...');
select is((select tenant_id from public.purchase_order_items where designation = 'Ligne 620 B'), pg_temp.id('102'),
  '2 ... in company B: a line takes its order''s company');
select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$update public.purchase_order_items set purchase_order_id = %L where id = %L$$, pg_temp.id('902'), pg_temp.id('911'))),
  '22023 PURCHASE_ORDER_ITEMS_INVALID', '2 moving a line of A to B''s order is refused');

select is(pg_temp.pls_run(pg_temp.id('1'), pg_temp.new_line(3, 'project_id', pg_temp.id('202'))),
  'ok 1', '2 a new line of A naming B''s affaire is written ...');
select is((select project_id from public.purchase_order_items where purchase_order_id = pg_temp.id('901') and position = 3),
  null::uuid, '2 ... on its order''s affaire (none), not on B''s');
select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$update public.purchase_order_items set project_id = %L where id = %L$$, pg_temp.id('202'), pg_temp.id('911'))),
  '22023 PURCHASE_ORDER_ITEMS_INVALID', '2 moving a line of A to B''s affaire is refused');

select is(pg_temp.pls_run(pg_temp.id('1'), pg_temp.new_line(4, 'supply_type_id', pg_temp.id('402'))),
  'ok 1', '2 a new line of A naming B''s supply family is written ...');
select is((select supply_type_id from public.purchase_order_items where purchase_order_id = pg_temp.id('901') and position = 4),
  null::uuid, '2 ... with its article''s family (none), not B''s');
select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$update public.purchase_order_items set supply_type_id = %L where id = %L$$, pg_temp.id('402'), pg_temp.id('911'))),
  '22023 PURCHASE_ORDER_ITEMS_INVALID', '2 moving a line of A to B''s supply family is refused');

select is(pg_temp.pls_run(pg_temp.id('1'), pg_temp.new_line(5, 'material_request_line_id', pg_temp.id('702'))),
  '42501 PURCHASE_ORDER_REQUEST_LINES_THROUGH_FUNCTION', '2 a new line of A on B''s material request line is refused');
select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$update public.purchase_order_items set material_request_line_id = %L where id = %L$$, pg_temp.id('702'), pg_temp.id('911'))),
  '22023 PURCHASE_ORDER_ITEMS_INVALID', '2 moving a line of A to B''s material request line is refused');

select is(pg_temp.pls_run(pg_temp.id('1'), pg_temp.new_line(6, 'source_estimate_item_id', pg_temp.id('222'))),
  '22023 PURCHASE_ORDER_UNIT_REQUIRED', '2 a new line of A from B''s estimate line is refused');
select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$update public.purchase_order_items set source_estimate_item_id = %L where id = %L$$, pg_temp.id('222'), pg_temp.id('911'))),
  '22023 PURCHASE_ORDER_ITEMS_INVALID', '2 moving a line of A to B''s estimate line is refused');

select is(pg_temp.pls_run(pg_temp.id('1'), pg_temp.new_line(7, 'source_selected_supplier_price_id', pg_temp.id('532'))),
  '22023 PURCHASE_ORDER_UNIT_REQUIRED', '2 a new line of A from B''s supplier price is refused');
select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$update public.purchase_order_items set source_selected_supplier_price_id = %L where id = %L$$, pg_temp.id('532'), pg_temp.id('911'))),
  '22023 PURCHASE_ORDER_ITEMS_INVALID', '2 moving a line of A to B''s supplier price is refused');

-- ---------------------------------------------------------------------------
-- 3. Each composite key on its own: the triggers of both order tables are set aside (in this transaction only) and
--    the owner writes, as a function or a service could.
-- ---------------------------------------------------------------------------
alter table public.purchase_orders disable trigger user;
alter table public.purchase_order_items disable trigger user;
-- Line 911 is imputed to affaire A: a request line needs an imputation (purchase_order_items_imputation_scope_check).
update public.purchase_order_items set imputation = 'project', project_id = pg_temp.id('201') where id = pg_temp.id('911');

create temporary table key_case (position integer, table_name text, column_name text, other_company uuid, same_company uuid,
  key_name text, same_company_new uuid) on commit drop;
insert into key_case (position, table_name, column_name, other_company, same_company, key_name) values
  (1, 'purchase_orders', 'supplier_id', pg_temp.id('302'), pg_temp.id('303'), 'purchase_orders_supplier_id_fkey'),
  (2, 'purchase_orders', 'delivery_site_id', pg_temp.id('802'), pg_temp.id('801'), 'purchase_orders_delivery_site_id_fkey'),
  (3, 'purchase_orders', 'project_id', pg_temp.id('202'), pg_temp.id('201'), 'purchase_orders_project_id_fkey'),
  (4, 'purchase_orders', 'source_estimate_version_id', pg_temp.id('212'), pg_temp.id('211'),
    'purchase_orders_source_estimate_version_id_fkey'),
  (5, 'purchase_order_items', 'purchase_order_id', pg_temp.id('902'), pg_temp.id('901'),
    'purchase_order_items_purchase_order_id_fkey'),
  (6, 'purchase_order_items', 'product_id', pg_temp.id('502'), pg_temp.id('501'), 'purchase_order_items_product_id_fkey'),
  (7, 'purchase_order_items', 'source_estimate_item_id', pg_temp.id('222'), pg_temp.id('221'),
    'purchase_order_items_source_estimate_item_id_fkey'),
  (8, 'purchase_order_items', 'source_selected_supplier_price_id', pg_temp.id('532'), pg_temp.id('531'),
    'purchase_order_items_source_selected_supplier_price_id_fkey'),
  (9, 'purchase_order_items', 'material_request_line_id', pg_temp.id('702'), pg_temp.id('701'),
    'purchase_order_items_material_request_line_id_fkey'),
  (10, 'purchase_order_items', 'project_id', pg_temp.id('202'), pg_temp.id('201'), 'purchase_order_items_project_id_fkey'),
  (11, 'purchase_order_items', 'supply_type_id', pg_temp.id('402'), pg_temp.id('401'), 'purchase_order_items_supply_type_id_fkey');
-- An estimate line is transferred to one order line only: the new line of A takes A's other estimate line.
update key_case set same_company_new = pg_temp.id('223') where column_name = 'source_estimate_item_id';

-- An insert of company A naming one reference: an order with A's supplier and site, or a line of draft 901 on A's affaire.
create function pg_temp.key_insert(p_case key_case, p_value uuid)
returns text
language sql
as $insert$
  select case when p_case.table_name = 'purchase_orders' then format(
    $sql$insert into public.purchase_orders (tenant_id, user_id, reference, supplier_id, delivery_site_id%s) values (%L, %L, %L, %L, %L%s)$sql$,
      case when p_case.column_name in ('supplier_id', 'delivery_site_id') then '' else ', ' || quote_ident(p_case.column_name) end,
      pg_temp.id('101'), pg_temp.id('1'), 'BC-620-K' || p_case.position || '-' || left(p_value::text, 8),
      case when p_case.column_name = 'supplier_id' then p_value else pg_temp.id('301') end,
      case when p_case.column_name = 'delivery_site_id' then p_value else pg_temp.id('801') end,
      case when p_case.column_name in ('supplier_id', 'delivery_site_id') then '' else ', ' || quote_literal(p_value) end)
  else format(
    $sql$insert into public.purchase_order_items (tenant_id, purchase_order_id, position, designation, quantity, unit,
      unit_price_ht_cents, tax_rate_bp, imputation, project_id%s) values (%L, %L, %s, 'Ligne clé 620', 1, 'u', 100, 2000,
      'project', %L%s)$sql$,
      case when p_case.column_name in ('purchase_order_id', 'project_id') then '' else ', ' || quote_ident(p_case.column_name) end,
      pg_temp.id('101'), case when p_case.column_name = 'purchase_order_id' then p_value else pg_temp.id('901') end,
      100 + p_case.position * 2 + (p_value <> p_case.other_company)::integer,
      case when p_case.column_name = 'project_id' then p_value else pg_temp.id('201') end,
      case when p_case.column_name in ('purchase_order_id', 'project_id') then '' else ', ' || quote_literal(p_value) end)
  end;
$insert$;

select is(pg_temp.key_run(pg_temp.key_insert(c, c.other_company)), '23503 ' || c.key_name,
    format('3 %s.%s: a new row of A naming B''s row is refused', c.table_name, c.column_name))
from key_case c order by c.position;
select is(pg_temp.key_run(format('update public.%I set %I = %L where id = %L', c.table_name, c.column_name, c.other_company,
    case when c.table_name = 'purchase_orders' then pg_temp.id('901') else pg_temp.id('911') end)),
  '23503 ' || c.key_name, format('3 %s.%s: moving a row of A to B''s row is refused', c.table_name, c.column_name))
from key_case c order by c.position;
select is(pg_temp.key_run(pg_temp.key_insert(c, coalesce(c.same_company_new, c.same_company))), 'ok 1',
    format('3 %s.%s: a new row of A naming A''s row is saved', c.table_name, c.column_name))
from key_case c order by c.position;
select is(pg_temp.key_run(format('update public.%I set %I = %L where id = %L', c.table_name, c.column_name, c.same_company,
    case when c.table_name = 'purchase_orders' then pg_temp.id('901') else pg_temp.id('911') end)),
  'ok 1', format('3 %s.%s: a row of A moved to A''s row is saved', c.table_name, c.column_name))
from key_case c order by c.position;

alter table public.purchase_orders enable trigger user;
alter table public.purchase_order_items enable trigger user;

-- Draft 901 now names A's supplier 303, site 801, affaire 201 and estimate 211; its line 911 A's article 501, estimate
-- line 221, price 531, request line 701, affaire 201 and family 401.
select is((select (o.tenant_id, o.supplier_id, o.delivery_site_id, o.project_id, o.source_estimate_version_id,
    i.tenant_id, i.product_id, i.source_estimate_item_id, i.source_selected_supplier_price_id, i.material_request_line_id,
    i.project_id, i.supply_type_id)::text
  from public.purchase_orders o join public.purchase_order_items i on i.purchase_order_id = o.id
  where o.id = pg_temp.id('901') and i.id = pg_temp.id('911')),
  format('(%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)', pg_temp.id('101'), pg_temp.id('303'), pg_temp.id('801'), pg_temp.id('201'),
    pg_temp.id('211'), pg_temp.id('101'), pg_temp.id('501'), pg_temp.id('221'), pg_temp.id('531'), pg_temp.id('701'),
    pg_temp.id('201'), pg_temp.id('401')),
  '3 fixture: draft 901 and line 911 name every reference of company A');

-- 3c. A referenced row does not move to another company while an order names it.
select is(pg_temp.key_run(format('update public.suppliers set tenant_id = %L where id = %L', pg_temp.id('102'), pg_temp.id('303'))),
  '23503 purchase_orders_supplier_id_fkey', '3c a supplier an order of A names does not move to company B');
-- (Without its family, which is company A's: PRODUCT_SUPPLY_TYPE_INVALID would refuse the move first.)
select is(pg_temp.key_run(format('update public.products set tenant_id = %L, supply_type_id = null where id = %L', pg_temp.id('102'),
    pg_temp.id('501'))),
  '23503 purchase_order_items_product_id_fkey', '3c an article a line of A names does not move to company B');
select is((select (s.tenant_id, p.tenant_id)::text from public.suppliers s, public.products p
  where s.id = pg_temp.id('303') and p.id = pg_temp.id('501')),
  format('(%s,%s)', pg_temp.id('101'), pg_temp.id('101')), '3c both stay in company A');

-- The rows that point back to a purchase order or its line keep the same company too. Check the keys directly
-- while the product and quote triggers that normalize their data are set aside in this transaction.
alter table public.products disable trigger user;
alter table public.purchase_order_devis disable trigger user;

update public.products
set reference_price_source_order_id = pg_temp.id('902'), reference_price_source_item_id = pg_temp.id('912')
where id = pg_temp.id('502');

insert into public.purchase_order_devis (id, tenant_id, purchase_order_id, user_id, name, original_filename, storage_path,
  file_size_bytes, mime_type)
values (pg_temp.id('920'), pg_temp.id('102'), pg_temp.id('902'), pg_temp.id('1'), 'Devis fictif', 'devis.pdf',
  'fixture/other-company-keys/devis.pdf', 8, 'application/pdf');
insert into public.purchase_order_sends (id, tenant_id, purchase_order_id, order_revision, recipient, subject, message,
  redirected, requested_by)
values (pg_temp.id('921'), pg_temp.id('102'), pg_temp.id('902'), 0, 'supplier@example.test', 'Commande fictive',
  'Message fictif', true, pg_temp.id('1'));
insert into public.purchase_order_items (id, tenant_id, purchase_order_id, position, designation, quantity, unit,
  unit_price_ht_cents, tax_rate_bp)
values (pg_temp.id('915'), pg_temp.id('102'), pg_temp.id('902'), 915, 'Ligne fictive de demande', 1, 'u', 1000, 2000);
insert into private.material_request_line_orders (line_id, tenant_id, purchase_order_id, item_id)
values (pg_temp.id('702'), pg_temp.id('102'), pg_temp.id('902'), pg_temp.id('915'));

select is(pg_temp.key_run(format('update public.products set reference_price_source_order_id = %L where id = %L',
  pg_temp.id('901'), pg_temp.id('502'))), '23503 products_reference_price_source_order_id_fkey',
  'an article cannot cite an order of another company as its price source');
select is(pg_temp.key_run(format('update public.products set reference_price_source_item_id = %L where id = %L',
  pg_temp.id('911'), pg_temp.id('502'))), '23503 products_reference_price_source_item_id_fkey',
  'an article cannot cite an order line of another company as its price source');
select is(pg_temp.key_run(format('update public.purchase_order_devis set purchase_order_id = %L where id = %L',
  pg_temp.id('901'), pg_temp.id('920'))), '23503 purchase_order_devis_purchase_order_id_fkey',
  'a quote cannot point to an order of another company');
select is(pg_temp.key_run(format('update public.purchase_order_sends set purchase_order_id = %L where id = %L',
  pg_temp.id('901'), pg_temp.id('921'))), '23503 purchase_order_sends_purchase_order_id_fkey',
  'a send cannot point to an order of another company');
select is(pg_temp.key_run(format('update private.material_request_line_orders set purchase_order_id = %L where line_id = %L',
  pg_temp.id('901'), pg_temp.id('702'))), '23503 material_request_line_orders_purchase_order_id_fkey',
  'a material allocation cannot point to an order of another company');

-- Restore the fixtures if the mismatched write was accepted, so subsequent assertions still run.
update public.products
set reference_price_source_order_id = pg_temp.id('902'), reference_price_source_item_id = pg_temp.id('912')
where id = pg_temp.id('502');
update public.purchase_order_devis set purchase_order_id = pg_temp.id('902') where id = pg_temp.id('920');
update public.purchase_order_sends set purchase_order_id = pg_temp.id('902') where id = pg_temp.id('921');
update private.material_request_line_orders set purchase_order_id = pg_temp.id('902') where line_id = pg_temp.id('702');

alter table public.products enable trigger user;
alter table public.purchase_order_devis enable trigger user;

-- ---------------------------------------------------------------------------
-- 4. Deletions keep their behaviour.
-- ---------------------------------------------------------------------------
select is(pg_temp.key_run(format('delete from public.suppliers where id = %L', pg_temp.id('303'))),
  '23503 purchase_orders_supplier_id_fkey', '4 a supplier with an order is not deleted');
select is(pg_temp.key_run(format('delete from public.delivery_sites where id = %L', pg_temp.id('801'))),
  '23503 purchase_orders_delivery_site_id_fkey', '4 a delivery site with an order is not deleted');
select is(left(pg_temp.key_run(format('delete from public.estimate_projects where id = %L', pg_temp.id('201'))), 5),
  '23503', '4 an affaire with an order is not deleted');
select is(pg_temp.key_run(format('delete from public.supply_types where id = %L', pg_temp.id('401'))), 'ok 1',
  '4 an ordered supply family is deleted ...');
select is(pg_temp.key_run(format('delete from public.supplier_pricebook where id = %L', pg_temp.id('531'))), 'ok 1',
  '4 ... the supplier price ...');
select is(pg_temp.key_run(format('delete from public.material_request_lines where id = %L', pg_temp.id('701'))), 'ok 1',
  '4 ... the material request line ...');
select is(pg_temp.key_run(format('delete from public.estimate_items where id = %L', pg_temp.id('221'))), 'ok 1',
  '4 ... the estimate line ...');
select is(pg_temp.key_run(format('delete from public.estimate_versions where id = %L', pg_temp.id('211'))), 'ok 1',
  '4 ... the estimate ...');
select is(pg_temp.key_run(format('update public.purchase_order_items set product_id = %L where id = %L', pg_temp.id('503'),
  pg_temp.id('911'))), 'ok 1', '4 fixture: line 911 orders article 503');
select is(pg_temp.key_run(format('delete from public.products where id = %L', pg_temp.id('503'))), 'ok 1',
  '4 ... and the article');
select is((select (o.tenant_id, o.source_estimate_version_id, i.tenant_id, i.product_id, i.source_estimate_item_id,
    i.source_selected_supplier_price_id, i.material_request_line_id, i.supply_type_id)::text
  from public.purchase_orders o join public.purchase_order_items i on i.purchase_order_id = o.id
  where o.id = pg_temp.id('901') and i.id = pg_temp.id('911')),
  format('(%s,,%s,,,,,)', pg_temp.id('101'), pg_temp.id('101')),
  '4 the order and its line lose these references and keep their company');
select is(pg_temp.key_run(format('delete from public.purchase_order_items where id = %L', pg_temp.id('912'))), 'ok 1',
  'a source order line can be deleted on its own');
select results_eq(
  $$select tenant_id, reference_price_source_order_id, reference_price_source_item_id
    from public.products where id = pg_temp.id('502')$$,
  $$values (pg_temp.id('102'), pg_temp.id('902'), null::uuid)$$,
  'a deleted source line clears its reference and keeps the article in its company');
select is(pg_temp.key_run(format('delete from public.purchase_orders where id = %L', pg_temp.id('902'))), 'ok 1',
  '4 a draft is deleted ...');
select is((select count(*) from public.purchase_order_items where purchase_order_id = pg_temp.id('902')), 0::bigint,
  '4 ... with its lines');
select results_eq(
  $$select tenant_id, reference_price_source_order_id, reference_price_source_item_id
    from public.products where id = pg_temp.id('502')$$,
  $$values (pg_temp.id('102'), null::uuid, null::uuid)$$,
  'a deleted order and its line clear the article price sources and keep its company');
select is_empty($$select id from public.purchase_order_devis where id = pg_temp.id('920')$$,
  'deleting the order deletes its quote');
select is_empty($$select id from public.purchase_order_sends where id = pg_temp.id('921')$$,
  'deleting the order deletes its send');
select is_empty($$select line_id from private.material_request_line_orders where line_id = pg_temp.id('702')$$,
  'deleting the order deletes its material allocation');

-- ---------------------------------------------------------------------------
-- 5. The order summary of a material request: its company's supplier and orders only. The rows a key now refuses
--    (written before it existed) are set up with triggers and keys off, in this transaction only.
-- ---------------------------------------------------------------------------
insert into public.material_request_lines (id, request_id, position, quantity, unit, dimension, no_dimension, product_type,
  material, imputation) values
  ('c6210000-0000-4000-8000-000000000705', 'c6210000-0000-4000-8000-000000000601', 3, 4, 'u', 'DN 50', false, 'Coude 90°',
    'Inox 304L', 'project');
set local session_replication_role = replica;
-- Order 903 of company A, from request 601, with company B's supplier; order 904 of company B holding line 703 of A.
insert into public.purchase_orders (id, tenant_id, user_id, reference, supplier_id, project_id, delivery_mode) values
  ('c6210000-0000-4000-8000-000000000903', 'c6210000-0000-4000-8000-000000000101', 'c6210000-0000-4000-8000-000000000001',
    'BC-620-DEMANDE', 'c6210000-0000-4000-8000-000000000302', 'c6210000-0000-4000-8000-000000000201', 'site'),
  ('c6210000-0000-4000-8000-000000000904', 'c6210000-0000-4000-8000-000000000102', 'c6210000-0000-4000-8000-000000000001',
    'BC-620-AILLEURS', 'c6210000-0000-4000-8000-000000000302', 'c6210000-0000-4000-8000-000000000202', 'site');
insert into public.purchase_order_items (id, tenant_id, purchase_order_id, position, designation, quantity, unit,
  unit_price_ht_cents, tax_rate_bp, project_id, imputation, material_request_line_id) values
  ('c6210000-0000-4000-8000-000000000913', 'c6210000-0000-4000-8000-000000000101', 'c6210000-0000-4000-8000-000000000903',
    1, 'Coude 90° inox DN 50', 4, 'u', 1000, 2000, 'c6210000-0000-4000-8000-000000000201', 'project',
    'c6210000-0000-4000-8000-000000000705'),
  ('c6210000-0000-4000-8000-000000000914', 'c6210000-0000-4000-8000-000000000102', 'c6210000-0000-4000-8000-000000000904',
    1, 'Manchon PVC DN 40', 2, 'u', 500, 2000, 'c6210000-0000-4000-8000-000000000202', 'project', null);
insert into private.material_request_line_orders (line_id, tenant_id, purchase_order_id, item_id) values
  ('c6210000-0000-4000-8000-000000000705', 'c6210000-0000-4000-8000-000000000101', 'c6210000-0000-4000-8000-000000000903',
    'c6210000-0000-4000-8000-000000000913'),
  ('c6210000-0000-4000-8000-000000000703', 'c6210000-0000-4000-8000-000000000101', 'c6210000-0000-4000-8000-000000000904',
    'c6210000-0000-4000-8000-000000000914');
set local session_replication_role = origin;

select is(pg_temp.pls_run(pg_temp.id('1'), format(
  $$select set_config('test.summary', public.material_request_order_summary(%L)::text, true)$$, pg_temp.id('601'))),
  'ok 1', '5 the owner of affaire A reads the order summary of request 601');
select is((select jsonb_agg(jsonb_build_object('reference', o->>'reference', 'supplier_name', o->>'supplier_name'))
  from jsonb_array_elements(current_setting('test.summary')::jsonb->'orders') o),
  '[{"reference": "BC-620-DEMANDE", "supplier_name": ""}]'::jsonb,
  '5 its order is listed without company B''s supplier name');
select is((select jsonb_agg(o->>'purchase_order_reference' order by o->>'purchase_order_reference')
  from jsonb_array_elements(current_setting('test.summary')::jsonb->'ordered') o),
  '["BC-620-DEMANDE"]'::jsonb, '5 a line held by an order of company B does not show that order');

select * from finish();
rollback;
