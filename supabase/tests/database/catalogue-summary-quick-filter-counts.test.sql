-- Products table quick filters: the counters above the list come from catalogue_products_summary.
-- Covers 20261209203700_catalogue_summary_quick_filter_counts.sql. Failure modes:
--   Q1 a counter (« Brouillons », « Archivés », « Sans tarif fournisseur », « Tarif à revalider ») shows another number
--      than the list its click filters, so the operator distrusts both;
--   Q2 the staleness count reads another offer than the list (cheapest raw purchase price instead of the cheapest per
--      estimate unit), so an article listed as stale is not counted, or the reverse;
--   Q3 a member of two companies counts the other company's drafts or archived articles.
-- Fictional companies, member and rows; rolled back at the end.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

-- Member 1 belongs to company A (active) and company B. The personal company created at sign-up is left without them,
-- so A and B hold only the rows below.
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, email_change,
  email_change_token_new, recovery_token)
values ('00000000-0000-0000-0000-000000000000', 'c9290000-0000-4000-8000-000000000001',
  'authenticated', 'authenticated', 'quick-filter-counts-1@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '');

delete from public.tenant_memberships where user_id = 'c9290000-0000-4000-8000-000000000001';

insert into public.tenants (id, name, slug) values
  ('c9290000-0000-4000-8000-0000000000a0', 'QF929 Entreprise A', 'qf929-entreprise-a'),
  ('c9290000-0000-4000-8000-0000000000b0', 'QF929 Entreprise B', 'qf929-entreprise-b');

insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  ('c9290000-0000-4000-8000-0000000000a0', 'c9290000-0000-4000-8000-000000000001', 'admin', true, '2020-01-02'),
  ('c9290000-0000-4000-8000-0000000000b0', 'c9290000-0000-4000-8000-000000000001', 'admin', false, '2020-01-01');

insert into public.suppliers (id, tenant_id, name, is_active) values
  ('c9290000-0000-4000-8000-000000000211', 'c9290000-0000-4000-8000-0000000000a0', 'QF929 Négoce', true);

-- Company A:
--   A1 validated, active, two offers: a bar of 3 ml at 12,00 € (4,00 € per ml) last updated 100 days ago, and 5,00 €
--      per ml updated today. The list retains the bar (cheapest per ml): A1 is stale. The cheapest raw price is the
--      fresh 5,00 € offer.
--   A2 draft, active, no offer.  A3 validated, archived, no offer.  A4 draft, archived, one fresh offer.
-- Company B: B1 draft, archived, no offer.
insert into public.products (id, tenant_id, reference, designation, unit, unit_price_cents, is_active, catalogue_status) values
  ('c9290000-0000-4000-8000-000000000221', 'c9290000-0000-4000-8000-0000000000a0', 'QF929-1', 'QF929 Tube', 'ml', 1000, true, 'validated'),
  ('c9290000-0000-4000-8000-000000000222', 'c9290000-0000-4000-8000-0000000000a0', 'QF929-2', 'QF929 Coude', 'u', 0, true, 'draft'),
  ('c9290000-0000-4000-8000-000000000223', 'c9290000-0000-4000-8000-0000000000a0', 'QF929-3', 'QF929 Bride', 'u', 0, false, 'validated'),
  ('c9290000-0000-4000-8000-000000000224', 'c9290000-0000-4000-8000-0000000000a0', 'QF929-4', 'QF929 Vanne', 'u', 0, false, 'draft'),
  ('c9290000-0000-4000-8000-000000000121', 'c9290000-0000-4000-8000-0000000000b0', 'QF929-1', 'QF929 Tube', 'u', 0, false, 'draft');

insert into public.supplier_catalog_items (id, tenant_id, supplier_id, product_id, supplier_sku, is_active) values
  ('c9290000-0000-4000-8000-000000000231', 'c9290000-0000-4000-8000-0000000000a0', 'c9290000-0000-4000-8000-000000000211',
   'c9290000-0000-4000-8000-000000000221', 'QF929-A-TUBE', true),
  ('c9290000-0000-4000-8000-000000000234', 'c9290000-0000-4000-8000-0000000000a0', 'c9290000-0000-4000-8000-000000000211',
   'c9290000-0000-4000-8000-000000000224', 'QF929-A-VANNE', true);

insert into public.supplier_pricebook (id, tenant_id, supplier_catalog_item_id, supplier_id, product_id, supplier_sku,
  unit, min_quantity, unit_price_cents, currency, valid_from, is_active, created_at, updated_at,
  estimate_unit_code, estimate_units_per_purchase_unit, purchase_rounding) values
  ('c9290000-0000-4000-8000-000000000241', 'c9290000-0000-4000-8000-0000000000a0', 'c9290000-0000-4000-8000-000000000231',
   'c9290000-0000-4000-8000-000000000211', 'c9290000-0000-4000-8000-000000000221', 'QF929-A-TUBE',
   'barre', 1, 1200, 'EUR', current_date - 120, true, now() - interval '100 days', now() - interval '100 days',
   'ml', 3, 'ceil'),
  ('c9290000-0000-4000-8000-000000000242', 'c9290000-0000-4000-8000-0000000000a0', 'c9290000-0000-4000-8000-000000000231',
   'c9290000-0000-4000-8000-000000000211', 'c9290000-0000-4000-8000-000000000221', 'QF929-A-TUBE',
   'ml', 1, 500, 'EUR', current_date - 119, true, now(), now(), null, null, null),
  ('c9290000-0000-4000-8000-000000000244', 'c9290000-0000-4000-8000-0000000000a0', 'c9290000-0000-4000-8000-000000000234',
   'c9290000-0000-4000-8000-000000000211', 'c9290000-0000-4000-8000-000000000224', 'QF929-A-VANNE',
   'u', 1, 900, 'EUR', current_date - 120, true, now(), now(), null, null, null);
-- The conversion is set on insert: an update would stamp updated_at with now() (set_supplier_pricebook_updated_at).

select is(
  (select count(*)::integer from public.products
   where tenant_id in ('c9290000-0000-4000-8000-0000000000a0', 'c9290000-0000-4000-8000-0000000000b0')),
  5,
  'fixture: four articles in company A, one in company B'
);

set local role authenticated;
select set_config('request.jwt.claim.sub', 'c9290000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims',
  jsonb_build_object('sub', 'c9290000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);

select is(public.current_tenant_id(), 'c9290000-0000-4000-8000-0000000000a0'::uuid,
  'fixture: member 1 has company A active');

select results_eq(
  $$select active_count::integer, covered_count::integer, without_supplier_price_count::integer,
      stale_count::integer, draft_count::integer, archived_count::integer
    from public.catalogue_products_summary()$$,
  $$values (2, 2, 2, 1, 2, 2)$$,
  'Q1 Q2 Q3 the summary counts the active company''s actives, covered, uncovered, stale, drafts and archived'
);

select is(
  (select stale_count::integer from public.catalogue_products_summary()),
  (select count(*)::integer from public.catalogue_products_page(p_price_statuses => array['stale'], p_size => 100)),
  'Q1 Q2 « Tarif à revalider » counts the articles the stale filter lists'
);
select is(
  (select price_status from public.catalogue_products_page(p_q => 'QF929-1')),
  'stale',
  'Q2 fixture: the list reads the bar (cheapest per ml), last updated 100 days ago'
);
select is(
  (select without_supplier_price_count::integer from public.catalogue_products_summary()),
  (select count(*)::integer from public.catalogue_products_page(p_price_statuses => array['none'], p_size => 100)),
  'Q1 « Sans tarif fournisseur » counts the articles the filter lists'
);
select is(
  (select draft_count::integer from public.catalogue_products_summary()),
  (select count(*)::integer from public.catalogue_products_page(p_catalogue_statuses => array['draft'], p_size => 100)),
  'Q1 « Brouillons » counts the articles the draft filter lists, archived ones included'
);
select is(
  (select archived_count::integer from public.catalogue_products_summary()),
  (select count(*)::integer from public.catalogue_products_page(p_statuses => array['archived'], p_size => 100)),
  'Q1 « Archivés » counts the articles the archived filter lists'
);

select ok(
  not has_function_privilege('anon', 'public.catalogue_products_summary()', 'execute'),
  'the summary stays closed to anonymous callers'
);
select ok(
  has_function_privilege('authenticated', 'public.catalogue_products_summary()', 'execute'),
  'signed-in members still read the summary'
);

reset role;
select * from finish();
rollback;
