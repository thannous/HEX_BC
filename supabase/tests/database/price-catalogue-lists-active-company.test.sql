-- TI-620 follow-up of #750: the price manager's table, the catalogue list and the price form's search boxes read the
-- active company only. Covers 20261130111522_price_catalogue_lists_active_company.sql. Failure modes:
--   L1 a member of two companies sees the other company's offers, articles or suppliers in supplier_prices_page,
--      catalogue_products_page or price_lookup_options, or the other company's counts in their summaries;
--   L2 the other company's homonyms take the lookup limit, so the active company's supplier or article is not offered
--      (a save then fails with « Supplier not found in active tenant »);
--   L3 the lists follow the first membership instead of the active company;
--   L4 a member of a single company reads anything else than the rows their row policies already showed them.
-- Fictional companies, members and rows; rolled back at the end.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

-- Member 1 belongs to company A (active) and company B; member 2 belongs to company A only. Their personal companies
-- created at sign-up are left without them, so A and B hold only the rows below.
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, email_change,
  email_change_token_new, recovery_token)
select '00000000-0000-0000-0000-000000000000', ('c6200000-0000-4000-8000-00000000000' || n)::uuid,
  'authenticated', 'authenticated', 'active-company-lists-' || n || '@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''
from generate_series(1, 2) n;

delete from public.tenant_memberships
where user_id in ('c6200000-0000-4000-8000-000000000001', 'c6200000-0000-4000-8000-000000000002');

insert into public.tenants (id, name, slug) values
  ('c6200000-0000-4000-8000-0000000000a0', 'TA620 Entreprise A', 'ta620-entreprise-a'),
  ('c6200000-0000-4000-8000-0000000000b0', 'TA620 Entreprise B', 'ta620-entreprise-b');

insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  ('c6200000-0000-4000-8000-0000000000a0', 'c6200000-0000-4000-8000-000000000001', 'admin', true, '2020-01-02'),
  ('c6200000-0000-4000-8000-0000000000b0', 'c6200000-0000-4000-8000-000000000001', 'viewer', false, '2020-01-01'),
  ('c6200000-0000-4000-8000-0000000000a0', 'c6200000-0000-4000-8000-000000000002', 'engineer', true, '2020-01-01');

-- Company B's ids (…01xx) sort before company A's (…02xx), so B's homonyms come first in a name-then-id order.
-- A: supplier « TA620 Acier » offers a tube (fresh) and a flange (stale, 100 days).
-- B: a homonym supplier « TA620 Acier » offers a homonym tube TA620-1 (fresh) and an elbow (aging, 45 days).
insert into public.suppliers (id, tenant_id, name, is_active) values
  ('c6200000-0000-4000-8000-000000000111', 'c6200000-0000-4000-8000-0000000000b0', 'TA620 Acier', true),
  ('c6200000-0000-4000-8000-000000000211', 'c6200000-0000-4000-8000-0000000000a0', 'TA620 Acier', true);

insert into public.products (id, tenant_id, reference, designation, unit, material, unit_price_cents, is_active) values
  ('c6200000-0000-4000-8000-000000000121', 'c6200000-0000-4000-8000-0000000000b0', 'TA620-1', 'TA620 Tube', 'ml', 'Laiton', 900, true),
  ('c6200000-0000-4000-8000-000000000122', 'c6200000-0000-4000-8000-0000000000b0', 'TA620-3', 'TA620 Coude', 'ml', 'Cuivre', 900, true),
  ('c6200000-0000-4000-8000-000000000221', 'c6200000-0000-4000-8000-0000000000a0', 'TA620-1', 'TA620 Tube', 'u', 'Inox', 1000, true),
  ('c6200000-0000-4000-8000-000000000222', 'c6200000-0000-4000-8000-0000000000a0', 'TA620-2', 'TA620 Bride', 'u', 'Acier', 1000, true);

insert into public.supplier_catalog_items (id, tenant_id, supplier_id, product_id, supplier_sku, is_active) values
  ('c6200000-0000-4000-8000-000000000131', 'c6200000-0000-4000-8000-0000000000b0', 'c6200000-0000-4000-8000-000000000111',
   'c6200000-0000-4000-8000-000000000121', 'TA620-B-TUBE', true),
  ('c6200000-0000-4000-8000-000000000132', 'c6200000-0000-4000-8000-0000000000b0', 'c6200000-0000-4000-8000-000000000111',
   'c6200000-0000-4000-8000-000000000122', 'TA620-B-COUDE', true),
  ('c6200000-0000-4000-8000-000000000231', 'c6200000-0000-4000-8000-0000000000a0', 'c6200000-0000-4000-8000-000000000211',
   'c6200000-0000-4000-8000-000000000221', 'TA620-A-TUBE', true),
  ('c6200000-0000-4000-8000-000000000232', 'c6200000-0000-4000-8000-0000000000a0', 'c6200000-0000-4000-8000-000000000211',
   'c6200000-0000-4000-8000-000000000222', 'TA620-A-BRIDE', true);

insert into public.supplier_pricebook (id, tenant_id, supplier_catalog_item_id, supplier_id, product_id, supplier_sku,
  unit, min_quantity, unit_price_cents, currency, valid_from, is_active, created_at, updated_at) values
  ('c6200000-0000-4000-8000-000000000141', 'c6200000-0000-4000-8000-0000000000b0', 'c6200000-0000-4000-8000-000000000131',
   'c6200000-0000-4000-8000-000000000111', 'c6200000-0000-4000-8000-000000000121', 'TA620-B-TUBE',
   'ml', 1, 800, 'EUR', current_date - 120, true, now(), now()),
  ('c6200000-0000-4000-8000-000000000142', 'c6200000-0000-4000-8000-0000000000b0', 'c6200000-0000-4000-8000-000000000132',
   'c6200000-0000-4000-8000-000000000111', 'c6200000-0000-4000-8000-000000000122', 'TA620-B-COUDE',
   'ml', 1, 700, 'EUR', current_date - 120, true, now() - interval '45 days', now() - interval '45 days'),
  ('c6200000-0000-4000-8000-000000000241', 'c6200000-0000-4000-8000-0000000000a0', 'c6200000-0000-4000-8000-000000000231',
   'c6200000-0000-4000-8000-000000000211', 'c6200000-0000-4000-8000-000000000221', 'TA620-A-TUBE',
   'u', 1, 950, 'EUR', current_date - 120, true, now(), now()),
  ('c6200000-0000-4000-8000-000000000242', 'c6200000-0000-4000-8000-0000000000a0', 'c6200000-0000-4000-8000-000000000232',
   'c6200000-0000-4000-8000-000000000211', 'c6200000-0000-4000-8000-000000000222', 'TA620-A-BRIDE',
   'u', 1, 1200, 'EUR', current_date - 120, true, now() - interval '100 days', now() - interval '100 days');

select is(
  (select count(*)::integer from public.supplier_pricebook
   where tenant_id in ('c6200000-0000-4000-8000-0000000000a0', 'c6200000-0000-4000-8000-0000000000b0')),
  4,
  'fixture: two offers in each company'
);

-- ---------------------------------------------------------------------------------------------------------------------
-- Member 1, active company A.
-- ---------------------------------------------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', 'c6200000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims',
  jsonb_build_object('sub', 'c6200000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);

select is(public.current_tenant_id(), 'c6200000-0000-4000-8000-0000000000a0'::uuid,
  'fixture: member 1 has company A active and still reads company B through the row policies');
select is((select count(*)::integer from public.supplier_pricebook), 4,
  'fixture: the row policies show member 1 the offers of both companies');

-- L1 supplier_prices_page / supplier_prices_summary
select results_eq(
  $$select id, supplier_name, total_count::integer from public.supplier_prices_page(p_q => 'TA620', p_sort => 'product', p_dir => 'asc')$$,
  $$values ('c6200000-0000-4000-8000-000000000242'::uuid, 'TA620 Acier'::text, 2),
           ('c6200000-0000-4000-8000-000000000241'::uuid, 'TA620 Acier'::text, 2)$$,
  'L1 supplier_prices_page lists and counts the active company''s offers only'
);
select is_empty(
  $$select id from public.supplier_prices_page(p_supplier_id => 'c6200000-0000-4000-8000-000000000111')$$,
  'L1 supplier_prices_page filtered on the other company''s supplier returns nothing'
);
select results_eq(
  $$select total_count::integer, fresh_count::integer, aging_count::integer, stale_count::integer,
      unique_suppliers_count::integer from public.supplier_prices_summary()$$,
  $$values (2, 1, 0, 1, 1)$$,
  'L1 supplier_prices_summary counts the active company''s offers and suppliers only'
);
select results_eq(
  $$select total_count::integer from public.supplier_prices_summary(p_product_id => 'c6200000-0000-4000-8000-000000000121')$$,
  $$values (0)$$,
  'L1 supplier_prices_summary for the other company''s article counts nothing'
);

-- L1 catalogue_products_page / catalogue_products_summary
select results_eq(
  $$select id, total_count::integer from public.catalogue_products_page(p_q => 'TA620', p_sort => 'designation', p_dir => 'asc')$$,
  $$values ('c6200000-0000-4000-8000-000000000222'::uuid, 2),
           ('c6200000-0000-4000-8000-000000000221'::uuid, 2)$$,
  'L1 catalogue_products_page lists and counts the active company''s articles only'
);
select results_eq(
  $$select active_count::integer, covered_count::integer, without_supplier_price_count::integer, stale_count::integer,
      materials, units from public.catalogue_products_summary()$$,
  $$values (2, 2, 0, 1, array['Acier', 'Inox']::text[], array['u']::text[])$$,
  'L1 catalogue_products_summary counts and offers the filters of the active company''s articles only'
);

-- L1/L2 price_lookup_options
select results_eq(
  $$select id from public.price_lookup_options('supplier', 'TA620', null, 1)$$,
  $$values ('c6200000-0000-4000-8000-000000000211'::uuid)$$,
  'L2 the other company''s homonym supplier does not take the lookup limit'
);
select results_eq(
  $$select id from public.price_lookup_options('product', 'TA620 tube', null, 1)$$,
  $$values ('c6200000-0000-4000-8000-000000000221'::uuid)$$,
  'L2 the other company''s homonym article does not take the lookup limit'
);
select results_eq(
  $$select id from public.price_lookup_options('supplier', null, 'c6200000-0000-4000-8000-000000000111', 50)$$,
  $$values ('c6200000-0000-4000-8000-000000000211'::uuid)$$,
  'L1 a selected supplier of the other company is not offered'
);
select set_eq(
  $$select id from public.price_lookup_options('product', 'TA620', null, 50)$$,
  $$values ('c6200000-0000-4000-8000-000000000221'::uuid), ('c6200000-0000-4000-8000-000000000222'::uuid)$$,
  'L1 price_lookup_options offers the active company''s articles only'
);

-- ---------------------------------------------------------------------------------------------------------------------
-- L3 Member 1 makes company B active: the lists follow it.
-- ---------------------------------------------------------------------------------------------------------------------
reset role;
update public.tenant_memberships set is_default = false where user_id = 'c6200000-0000-4000-8000-000000000001';
update public.tenant_memberships set is_default = true
where user_id = 'c6200000-0000-4000-8000-000000000001' and tenant_id = 'c6200000-0000-4000-8000-0000000000b0';
set local role authenticated;
select set_config('request.jwt.claim.sub', 'c6200000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims',
  jsonb_build_object('sub', 'c6200000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);

select is(public.current_tenant_id(), 'c6200000-0000-4000-8000-0000000000b0'::uuid,
  'fixture: member 1 now has company B active');
select set_eq(
  $$select id from public.supplier_prices_page(p_q => 'TA620')$$,
  $$values ('c6200000-0000-4000-8000-000000000141'::uuid), ('c6200000-0000-4000-8000-000000000142'::uuid)$$,
  'L3 supplier_prices_page follows the active company'
);
select results_eq(
  $$select total_count::integer, fresh_count::integer, aging_count::integer, stale_count::integer,
      unique_suppliers_count::integer from public.supplier_prices_summary()$$,
  $$values (2, 1, 1, 0, 1)$$,
  'L3 supplier_prices_summary follows the active company'
);
select set_eq(
  $$select id from public.catalogue_products_page(p_q => 'TA620')$$,
  $$values ('c6200000-0000-4000-8000-000000000121'::uuid), ('c6200000-0000-4000-8000-000000000122'::uuid)$$,
  'L3 catalogue_products_page follows the active company'
);
select results_eq(
  $$select active_count::integer, stale_count::integer, materials, units from public.catalogue_products_summary()$$,
  $$values (2, 0, array['Cuivre', 'Laiton']::text[], array['ml']::text[])$$,
  'L3 catalogue_products_summary follows the active company'
);
select results_eq(
  $$select id from public.price_lookup_options('supplier', 'TA620', 'c6200000-0000-4000-8000-000000000211', 50)$$,
  $$values ('c6200000-0000-4000-8000-000000000111'::uuid)$$,
  'L3 price_lookup_options follows the active company'
);

-- ---------------------------------------------------------------------------------------------------------------------
-- L4 Member 2 (company A only) reads exactly what the row policies show them.
-- ---------------------------------------------------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', 'c6200000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims',
  jsonb_build_object('sub', 'c6200000-0000-4000-8000-000000000002', 'role', 'authenticated')::text, true);

select set_eq(
  $$select id from public.supplier_prices_page(p_size => 100)$$,
  $$select id from public.supplier_pricebook$$,
  'L4 supplier_prices_page of a single-company member is unchanged: every offer their row policies show'
);
select results_eq(
  $$select total_count::integer, fresh_count::integer, stale_count::integer from public.supplier_prices_summary()$$,
  $$select count(*)::integer,
      count(*) filter (where updated_at > now() - interval '30 days')::integer,
      count(*) filter (where updated_at < now() - interval '90 days')::integer
    from public.supplier_pricebook$$,
  'L4 supplier_prices_summary of a single-company member is unchanged'
);
select set_eq(
  $$select id from public.catalogue_products_page(p_size => 100)$$,
  $$select id from public.products$$,
  'L4 catalogue_products_page of a single-company member is unchanged: every article their row policies show'
);
select results_eq(
  $$select active_count::integer from public.catalogue_products_summary()$$,
  $$select count(*)::integer from public.products where is_active$$,
  'L4 catalogue_products_summary of a single-company member is unchanged'
);
select set_eq(
  $$select id from public.price_lookup_options('supplier', null, null, 50)
    union all select id from public.price_lookup_options('product', null, null, 50)$$,
  $$select id from public.suppliers where is_active union all select id from public.products where is_active$$,
  'L4 price_lookup_options of a single-company member is unchanged'
);

reset role;
select * from finish();
rollback;
