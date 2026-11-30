-- #620: a member of two companies prepares a purchase order for one of them. The order pickers now offer the order's
-- company's suppliers and sites only; this file proves the save refuses another company's supplier or site whatever
-- the browser sends, with fictional members, companies, suppliers and sites. Failure modes:
--  1. create_purchase_order_draft accepts the supplier, or the site, of another company the member belongs to;
--  2. replace_purchase_order_draft moves a draft to the supplier, or the site, of that other company;
--  3. a refusal writes or changes anything;
--  4. the same member, in the same company, cannot save with that company's own supplier and site;
--  5. a direct table write moves a draft to another company's supplier or site (refused by the composite foreign keys of
--     20261130093933_purchase_order_company_foreign_keys.sql; purchase-order-company-foreign-keys.test.sql covers the
--     other references).
-- Every member statement goes through pg_temp.pls_run (role and JWT switched in a sub-block), so a red assertion fails
-- on its own reason and the file runs to the end. Fixtures are rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

-- Member 1 is an engineer of company 101 (active: default) and of company 102.
insert into auth.users (id, email, raw_user_meta_data) values
  ('c6200000-0000-4000-8000-000000000001', 'commandes-deux-societes@example.test', '{}'::jsonb);
-- The sign-up gives them a company of their own: not the default one here.
update public.tenant_memberships set is_default = false where user_id = 'c6200000-0000-4000-8000-000000000001';
insert into public.tenants (id, name, slug) values
  ('c6200000-0000-4000-8000-000000000101', 'Société active fictive', 'societe-active-fictive'),
  ('c6200000-0000-4000-8000-000000000102', 'Autre société fictive', 'autre-societe-fictive');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  ('c6200000-0000-4000-8000-000000000101', 'c6200000-0000-4000-8000-000000000001', 'engineer', true, '2020-01-01'),
  ('c6200000-0000-4000-8000-000000000102', 'c6200000-0000-4000-8000-000000000001', 'engineer', false, '2020-01-02');

insert into public.suppliers (id, tenant_id, name) values
  ('c6200000-0000-4000-8000-000000000301', 'c6200000-0000-4000-8000-000000000101', 'Fournisseur de la société active'),
  ('c6200000-0000-4000-8000-000000000302', 'c6200000-0000-4000-8000-000000000102', 'Fournisseur de l''autre société');
insert into public.delivery_sites (id, tenant_id, name) values
  ('c6200000-0000-4000-8000-000000000801', 'c6200000-0000-4000-8000-000000000101', 'Chantier de la société active'),
  ('c6200000-0000-4000-8000-000000000802', 'c6200000-0000-4000-8000-000000000102', 'Chantier de l''autre société');

-- Runs one statement as the signed-in member: « ok <rows> », or « <sqlstate> <message> ».
create function pg_temp.pls_run(p_user uuid, p_sql text)
returns text
language plpgsql
as $run$
declare
  run_result text;
  affected bigint;
begin
  begin
    execute 'set local role authenticated';
    perform set_config('request.jwt.claim.sub', p_user::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
    execute p_sql;
    get diagnostics affected = row_count;
    run_result := 'ok ' || affected;
  exception when others then
    run_result := sqlstate || ' ' || sqlerrm;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return run_result;
end;
$run$;

create function pg_temp.draft(p_supplier text, p_site text, p_notes text)
returns text
language sql
as $draft$
  select format($sql$select public.create_purchase_order_draft(
      jsonb_build_object('supplier_id', %L, 'delivery_site_id', %L, 'notes', %L),
      jsonb_build_array(jsonb_build_object('designation', 'Coude 90° inox DN 50', 'quantity', 2, 'unit', 'u',
        'unit_price_ht_cents', 1150, 'tax_rate_bp', 2000)))$sql$, p_supplier, p_site, p_notes);
$draft$;

-- ---------------------------------------------------------------------------
-- 1. Creation names the active company's rows only.
-- ---------------------------------------------------------------------------
select is(pg_temp.pls_run('c6200000-0000-4000-8000-000000000001',
  pg_temp.draft('c6200000-0000-4000-8000-000000000302', 'c6200000-0000-4000-8000-000000000801', '620 fournisseur ailleurs')),
  '22023 PURCHASE_ORDER_HEADER_INVALID', '1 a new order with the other company''s supplier is refused');
select is(pg_temp.pls_run('c6200000-0000-4000-8000-000000000001',
  pg_temp.draft('c6200000-0000-4000-8000-000000000301', 'c6200000-0000-4000-8000-000000000802', '620 chantier ailleurs')),
  '22023 PURCHASE_ORDER_HEADER_INVALID', '1 a new order with the other company''s site is refused');
select is((select count(*) from public.purchase_orders where notes like '620 %'), 0::bigint,
  '3 and neither refusal writes an order');

-- ---------------------------------------------------------------------------
-- 4. Its own supplier and site are accepted.
-- ---------------------------------------------------------------------------
select is(pg_temp.pls_run('c6200000-0000-4000-8000-000000000001',
  pg_temp.draft('c6200000-0000-4000-8000-000000000301', 'c6200000-0000-4000-8000-000000000801', '620 brouillon')),
  'ok 1', '4 a new order with the active company''s supplier and site is saved');
select set_config('test.draft', (select id::text from public.purchase_orders where notes = '620 brouillon'), true);
select is((select tenant_id from public.purchase_orders where id = current_setting('test.draft')::uuid),
  'c6200000-0000-4000-8000-000000000101'::uuid, '4 in the active company');

-- ---------------------------------------------------------------------------
-- 2. An edit cannot move the draft to the other company's rows.
-- ---------------------------------------------------------------------------
select is(pg_temp.pls_run('c6200000-0000-4000-8000-000000000001', format(
  $$select public.replace_purchase_order_draft(%L::uuid, jsonb_build_object('supplier_id', %L), null, %s)$$,
  current_setting('test.draft'), 'c6200000-0000-4000-8000-000000000302',
  (select edit_revision from public.purchase_orders where id = current_setting('test.draft')::uuid))),
  '22023 PURCHASE_ORDER_HEADER_INVALID', '2 moving the draft to the other company''s supplier is refused');
select is(pg_temp.pls_run('c6200000-0000-4000-8000-000000000001', format(
  $$select public.replace_purchase_order_draft(%L::uuid, jsonb_build_object('delivery_site_id', %L), null, %s)$$,
  current_setting('test.draft'), 'c6200000-0000-4000-8000-000000000802',
  (select edit_revision from public.purchase_orders where id = current_setting('test.draft')::uuid))),
  '22023 PURCHASE_ORDER_HEADER_INVALID', '2 moving the draft to the other company''s site is refused');
select is((select (supplier_id, delivery_site_id)::text from public.purchase_orders where id = current_setting('test.draft')::uuid),
  '(c6200000-0000-4000-8000-000000000301,c6200000-0000-4000-8000-000000000801)', '3 and the draft keeps its supplier and site');
select is(pg_temp.pls_run('c6200000-0000-4000-8000-000000000001', format(
  $$select public.replace_purchase_order_draft(%L::uuid, jsonb_build_object('notes', '620 brouillon relu'), null, %s)$$,
  current_setting('test.draft'),
  (select edit_revision from public.purchase_orders where id = current_setting('test.draft')::uuid))),
  'ok 1', '4 an edit within the company is saved');

-- ---------------------------------------------------------------------------
-- 5. A direct table write, past the functions' check, is refused by the order's composite foreign keys.
-- ---------------------------------------------------------------------------
select matches(pg_temp.pls_run('c6200000-0000-4000-8000-000000000001', format(
  $$update public.purchase_orders set supplier_id = %L where id = %L$$,
  'c6200000-0000-4000-8000-000000000302', current_setting('test.draft'))),
  '^23503 .*purchase_orders_supplier_tenant_fkey', '5 a direct update to the other company''s supplier is refused');
select matches(pg_temp.pls_run('c6200000-0000-4000-8000-000000000001', format(
  $$update public.purchase_orders set delivery_site_id = %L where id = %L$$,
  'c6200000-0000-4000-8000-000000000802', current_setting('test.draft'))),
  '^23503 .*purchase_orders_delivery_site_tenant_fkey', '5 a direct update to the other company''s site is refused');
select is((select (supplier_id, delivery_site_id)::text from public.purchase_orders where id = current_setting('test.draft')::uuid),
  '(c6200000-0000-4000-8000-000000000301,c6200000-0000-4000-8000-000000000801)', '5 and the draft keeps its supplier and site');

select * from finish();
rollback;
