-- Prix fournisseurs, « État du tarif » (20261210045336_supplier_offer_validity_state.sql). Failure modes:
--   V1 the state disagrees with the `expired` / `future` rule of product_reference_price_proposal at a boundary
--      (last day of validity, six months after the start, start day), so the page calls valid a tariff the reference
--      price leaves out, or the reverse;
--   V2 « À surveiller » starts one day too early or too late (30-day window);
--   V3 the state, missing-supplier-reference or unit filters of supplier_prices_page keep the wrong tariffs, or the
--      supplier reference read on the supplier catalog item is ignored;
--   V4 the counters of supplier_prices_summary miscount a state or the tariffs without supplier reference, or count
--      the other company of a member of two companies; the filter choices list its suppliers or units;
--   V5 the earlier parameters and columns (freshness) stop working for older callers.
-- Fictional companies, members and rows; rolled back at the end.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

-- ---------------------------------------------------------------------------------------------------------------------
-- V1/V2 The helpers on a fixed day.
-- ---------------------------------------------------------------------------------------------------------------------
select is(public.supplier_offer_validity_end('2026-06-09', '2026-12-09'), '2026-12-09'::date,
  'V1 the last day is valid_to when it comes first');
select is(public.supplier_offer_validity_end('2026-06-09', '2027-01-31'), '2026-12-09'::date,
  'V1 the last day is six months after valid_from when valid_to is later');

select is(public.supplier_offer_validity_state('2026-11-01', '2026-12-09', '2026-12-09'), 'watch',
  'V1 valid_to = today is still valid (watch), not expired');
select is(public.supplier_offer_validity_state('2026-11-01', '2026-12-08', '2026-12-09'), 'expired',
  'V1 valid_to = yesterday is expired');
select is(public.supplier_offer_validity_state('2026-06-09', '2026-12-09', '2026-12-09'), 'watch',
  'V1 valid_from + 6 months = today is still valid, as in the reference price (current_date > valid_from + 6 months)');
select is(public.supplier_offer_validity_state('2026-06-08', '2026-12-08', '2026-12-09'), 'expired',
  'V1 valid_from + 6 months = yesterday is expired');
select is(public.supplier_offer_validity_state('2026-06-09', '2027-06-09', '2026-12-10'), 'expired',
  'V1 a valid_to beyond six months does not extend the validity');
select is(public.supplier_offer_validity_state('2026-12-10', '2027-01-10', '2026-12-09'), 'upcoming',
  'V1 valid_from = tomorrow is upcoming');
select is(public.supplier_offer_validity_state('2026-12-09', '2027-01-10', '2026-12-09'), 'current',
  'V1 valid_from = today is no longer upcoming');
select is(public.supplier_offer_validity_state('2026-11-01', '2027-01-07', '2026-12-09'), 'watch',
  'V2 last day in 29 days: watch');
select is(public.supplier_offer_validity_state('2026-11-01', '2027-01-08', '2026-12-09'), 'current',
  'V2 last day in 30 days: current');
select is(public.supplier_offer_validity_state('2026-11-01', '2027-01-09', '2026-12-09'), 'current',
  'V2 last day in 31 days: current');

-- ---------------------------------------------------------------------------------------------------------------------
-- Fixture. Member 1 belongs to company A (active) and company B; member 2 to company A only.
-- A: suppliers « TV Acier » (SA1) and « TV Bois » (SA2), articles PA1 and PA2.
--   a1 SA1/PA1 current, a2 SA2/PA1 watch, a3 SA1/PA1 expired, a4 SA2/PA2 upcoming without supplier reference,
--   a5 SA1/PA2 current with its reference on the supplier catalog item only, a6 SA2/PA2 current without reference.
-- B: supplier SB1, article PB1, b1 expired without supplier reference.
-- ---------------------------------------------------------------------------------------------------------------------
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, email_change,
  email_change_token_new, recovery_token)
select '00000000-0000-0000-0000-000000000000', ('c7d00000-0000-4000-8000-00000000000' || n)::uuid,
  'authenticated', 'authenticated', 'tariff-validity-' || n || '@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''
from generate_series(1, 2) n;

delete from public.tenant_memberships
where user_id in ('c7d00000-0000-4000-8000-000000000001', 'c7d00000-0000-4000-8000-000000000002');

insert into public.tenants (id, name, slug) values
  ('c7d00000-0000-4000-8000-0000000000a0', 'TV Entreprise A', 'tv-entreprise-a'),
  ('c7d00000-0000-4000-8000-0000000000b0', 'TV Entreprise B', 'tv-entreprise-b');

insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  ('c7d00000-0000-4000-8000-0000000000a0', 'c7d00000-0000-4000-8000-000000000001', 'admin', true, '2020-01-02'),
  ('c7d00000-0000-4000-8000-0000000000b0', 'c7d00000-0000-4000-8000-000000000001', 'viewer', false, '2020-01-01'),
  ('c7d00000-0000-4000-8000-0000000000a0', 'c7d00000-0000-4000-8000-000000000002', 'engineer', true, '2020-01-01');

insert into public.suppliers (id, tenant_id, name, is_active) values
  ('c7d00000-0000-4000-8000-000000000211', 'c7d00000-0000-4000-8000-0000000000a0', 'TV Acier', true),
  ('c7d00000-0000-4000-8000-000000000212', 'c7d00000-0000-4000-8000-0000000000a0', 'TV Bois', true),
  ('c7d00000-0000-4000-8000-000000000111', 'c7d00000-0000-4000-8000-0000000000b0', 'TV Cuivre', true);

insert into public.products (id, tenant_id, reference, designation, unit, material, unit_price_cents, is_active) values
  ('c7d00000-0000-4000-8000-000000000221', 'c7d00000-0000-4000-8000-0000000000a0', 'TV-1', 'TV Tube', 'u', 'Inox', 1000, true),
  ('c7d00000-0000-4000-8000-000000000222', 'c7d00000-0000-4000-8000-0000000000a0', 'TV-2', 'TV Gaine', 'ml', 'Acier', 1000, true),
  ('c7d00000-0000-4000-8000-000000000121', 'c7d00000-0000-4000-8000-0000000000b0', 'TV-1', 'TV Tube', 'kg', 'Cuivre', 900, true);

insert into public.supplier_catalog_items (id, tenant_id, supplier_id, product_id, supplier_sku, is_active) values
  ('c7d00000-0000-4000-8000-000000000311', 'c7d00000-0000-4000-8000-0000000000a0', 'c7d00000-0000-4000-8000-000000000211',
   'c7d00000-0000-4000-8000-000000000221', 'TV-A11', true),
  ('c7d00000-0000-4000-8000-000000000312', 'c7d00000-0000-4000-8000-0000000000a0', 'c7d00000-0000-4000-8000-000000000211',
   'c7d00000-0000-4000-8000-000000000222', 'TV-A12', true),
  ('c7d00000-0000-4000-8000-000000000321', 'c7d00000-0000-4000-8000-0000000000a0', 'c7d00000-0000-4000-8000-000000000212',
   'c7d00000-0000-4000-8000-000000000221', 'TV-A21', true),
  ('c7d00000-0000-4000-8000-000000000322', 'c7d00000-0000-4000-8000-0000000000a0', 'c7d00000-0000-4000-8000-000000000212',
   'c7d00000-0000-4000-8000-000000000222', null, true),
  ('c7d00000-0000-4000-8000-000000000131', 'c7d00000-0000-4000-8000-0000000000b0', 'c7d00000-0000-4000-8000-000000000111',
   'c7d00000-0000-4000-8000-000000000121', '  ', true);

insert into public.supplier_pricebook (id, tenant_id, supplier_catalog_item_id, supplier_id, product_id, supplier_sku,
  unit, min_quantity, unit_price_cents, currency, valid_from, valid_to, is_active) values
  ('c7d00000-0000-4000-8000-000000000401', 'c7d00000-0000-4000-8000-0000000000a0', 'c7d00000-0000-4000-8000-000000000311',
   'c7d00000-0000-4000-8000-000000000211', 'c7d00000-0000-4000-8000-000000000221', 'TV-A11',
   'u', 1, 1100, 'EUR', current_date - 10, current_date + 100, true),
  ('c7d00000-0000-4000-8000-000000000402', 'c7d00000-0000-4000-8000-0000000000a0', 'c7d00000-0000-4000-8000-000000000321',
   'c7d00000-0000-4000-8000-000000000212', 'c7d00000-0000-4000-8000-000000000221', 'TV-A21',
   'u', 1, 1200, 'EUR', current_date - 30, current_date + 10, true),
  ('c7d00000-0000-4000-8000-000000000403', 'c7d00000-0000-4000-8000-0000000000a0', 'c7d00000-0000-4000-8000-000000000311',
   'c7d00000-0000-4000-8000-000000000211', 'c7d00000-0000-4000-8000-000000000221', 'TV-A11',
   'u', 1, 900, 'EUR', current_date - 200, current_date - 20, true),
  ('c7d00000-0000-4000-8000-000000000404', 'c7d00000-0000-4000-8000-0000000000a0', 'c7d00000-0000-4000-8000-000000000322',
   'c7d00000-0000-4000-8000-000000000212', 'c7d00000-0000-4000-8000-000000000222', null,
   'ml', 1, 500, 'EUR', current_date + 5, current_date + 60, true),
  ('c7d00000-0000-4000-8000-000000000405', 'c7d00000-0000-4000-8000-0000000000a0', 'c7d00000-0000-4000-8000-000000000312',
   'c7d00000-0000-4000-8000-000000000211', 'c7d00000-0000-4000-8000-000000000222', null,
   'ml', 1, 600, 'EUR', current_date - 2, current_date + 120, true),
  ('c7d00000-0000-4000-8000-000000000406', 'c7d00000-0000-4000-8000-0000000000a0', 'c7d00000-0000-4000-8000-000000000322',
   'c7d00000-0000-4000-8000-000000000212', 'c7d00000-0000-4000-8000-000000000222', '',
   'm', 1, 700, 'EUR', current_date - 1, current_date + 140, true),
  ('c7d00000-0000-4000-8000-000000000501', 'c7d00000-0000-4000-8000-0000000000b0', 'c7d00000-0000-4000-8000-000000000131',
   'c7d00000-0000-4000-8000-000000000111', 'c7d00000-0000-4000-8000-000000000121', null,
   'kg', 1, 800, 'EUR', current_date - 200, current_date - 20, true);

-- ---------------------------------------------------------------------------------------------------------------------
-- Member 1, active company A.
-- ---------------------------------------------------------------------------------------------------------------------
set local role authenticated;
select set_config('request.jwt.claim.sub', 'c7d00000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims',
  jsonb_build_object('sub', 'c7d00000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);

select is(public.current_tenant_id(), 'c7d00000-0000-4000-8000-0000000000a0'::uuid,
  'fixture: member 1 has company A active');

select results_eq(
  $$select id, validity_state, validity_end - current_date, supplier_reference
    from public.supplier_prices_page(p_q => 'TV', p_sort => 'validity', p_dir => 'asc')$$,
  $$values ('c7d00000-0000-4000-8000-000000000403'::uuid, 'expired'::text, -20, 'TV-A11'::text),
           ('c7d00000-0000-4000-8000-000000000402'::uuid, 'watch'::text, 10, 'TV-A21'::text),
           ('c7d00000-0000-4000-8000-000000000404'::uuid, 'upcoming'::text, 60, null::text),
           ('c7d00000-0000-4000-8000-000000000401'::uuid, 'current'::text, 100, 'TV-A11'::text),
           ('c7d00000-0000-4000-8000-000000000405'::uuid, 'current'::text, 120, 'TV-A12'::text),
           ('c7d00000-0000-4000-8000-000000000406'::uuid, 'current'::text, 140, null::text)$$,
  'V1/V3 each tariff carries its state, last day and supplier reference (the item''s when the offer has none), sorted by validity'
);
select set_eq(
  $$select id from public.supplier_prices_page(p_states => '{expired}')$$,
  $$values ('c7d00000-0000-4000-8000-000000000403'::uuid)$$,
  'V3 the expired filter keeps the expired tariff of the active company only'
);
select set_eq(
  $$select id from public.supplier_prices_page(p_states => '{current,watch}')$$,
  $$values ('c7d00000-0000-4000-8000-000000000401'::uuid), ('c7d00000-0000-4000-8000-000000000402'::uuid),
           ('c7d00000-0000-4000-8000-000000000405'::uuid), ('c7d00000-0000-4000-8000-000000000406'::uuid)$$,
  'V3 several states combine'
);
select set_eq(
  $$select id from public.supplier_prices_page(p_missing_supplier_reference => true)$$,
  $$values ('c7d00000-0000-4000-8000-000000000404'::uuid), ('c7d00000-0000-4000-8000-000000000406'::uuid)$$,
  'V3 the missing-supplier-reference filter keeps the tariffs without reference on the offer and on its item'
);
select set_eq(
  $$select id from public.supplier_prices_page(p_units => '{ml}')$$,
  $$values ('c7d00000-0000-4000-8000-000000000404'::uuid), ('c7d00000-0000-4000-8000-000000000405'::uuid)$$,
  'V3 the unit filter keeps the tariffs in that unit'
);
select results_eq(
  $$select id, total_count::integer from public.supplier_prices_page(p_q => 'tv-a12')$$,
  $$values ('c7d00000-0000-4000-8000-000000000405'::uuid, 1)$$,
  'V3 the search finds a tariff by the supplier reference of its item'
);
select is_empty(
  $$select id from public.supplier_prices_page(p_supplier_id => 'c7d00000-0000-4000-8000-000000000111')$$,
  'V4 the other company''s supplier lists nothing'
);
select is(
  (select count(*)::integer from public.supplier_prices_page(p_freshness => '{fresh}', p_size => 100)),
  6,
  'V5 the legacy freshness filter still works'
);

select results_eq(
  $$select total_count::integer, unique_suppliers_count::integer, current_count::integer, watch_count::integer,
      expired_count::integer, upcoming_count::integer, missing_supplier_reference_count::integer, fresh_count::integer,
      suppliers, units
    from public.supplier_prices_summary()$$,
  $$values (6, 2, 3, 1, 1, 1, 2, 6,
      '[{"id": "c7d00000-0000-4000-8000-000000000211", "name": "TV Acier"},
        {"id": "c7d00000-0000-4000-8000-000000000212", "name": "TV Bois"}]'::jsonb,
      array['m', 'ml', 'u']::text[])$$,
  'V4 the counters and filter choices count the active company''s tariffs only'
);
select results_eq(
  $$select total_count::integer, watch_count::integer, missing_supplier_reference_count::integer,
      jsonb_array_length(suppliers)
    from public.supplier_prices_summary(p_supplier_id => 'c7d00000-0000-4000-8000-000000000212')$$,
  $$values (3, 1, 2, 2)$$,
  'V4 the supplier filter narrows the counters, not the supplier choices'
);
select results_eq(
  $$select total_count::integer, current_count::integer, expired_count::integer, units
    from public.supplier_prices_summary(p_product_id => 'c7d00000-0000-4000-8000-000000000221')$$,
  $$values (3, 1, 1, array['u']::text[])$$,
  'V4 the article view counts that article''s tariffs'
);
select results_eq(
  $$select total_count::integer from public.supplier_prices_summary(p_product_id => 'c7d00000-0000-4000-8000-000000000121')$$,
  $$values (0)$$,
  'V4 the other company''s article counts nothing'
);

-- V1 parity with the reference price proposal: expired, future and missing reference match the page.
select is(
  (select count(*)::integer
   from public.supplier_prices_page(p_size => 100) page
   join lateral (
     select offer->>'exclusion' as exclusion
     from jsonb_array_elements(public.product_reference_price_proposal(page.product_id)->'offers') offer
     where (offer->>'id')::uuid = page.id
   ) proposal on true
   where (proposal.exclusion = 'missing_supplier_reference') <> (page.supplier_reference is null)
      or (page.supplier_reference is not null and (
            (proposal.exclusion = 'expired') <> (page.validity_state = 'expired')
         or (proposal.exclusion = 'future') <> (page.validity_state = 'upcoming')))),
  0,
  'V1 the page''s state and missing reference agree with product_reference_price_proposal for every tariff'
);

-- ---------------------------------------------------------------------------------------------------------------------
-- Member 1 makes company B active: the counters follow it.
-- ---------------------------------------------------------------------------------------------------------------------
reset role;
update public.tenant_memberships set is_default = false where user_id = 'c7d00000-0000-4000-8000-000000000001';
update public.tenant_memberships set is_default = true
where user_id = 'c7d00000-0000-4000-8000-000000000001' and tenant_id = 'c7d00000-0000-4000-8000-0000000000b0';
set local role authenticated;
select set_config('request.jwt.claim.sub', 'c7d00000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims',
  jsonb_build_object('sub', 'c7d00000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);

select results_eq(
  $$select total_count::integer, expired_count::integer, missing_supplier_reference_count::integer,
      suppliers, units from public.supplier_prices_summary()$$,
  $$values (1, 1, 1, '[{"id": "c7d00000-0000-4000-8000-000000000111", "name": "TV Cuivre"}]'::jsonb, array['kg']::text[])$$,
  'V4 the counters follow the active company'
);
select set_eq(
  $$select id from public.supplier_prices_page(p_missing_supplier_reference => true)$$,
  $$values ('c7d00000-0000-4000-8000-000000000501'::uuid)$$,
  'V3 a blank supplier reference on the item counts as missing'
);

-- ---------------------------------------------------------------------------------------------------------------------
-- Member 2 (company A only).
-- ---------------------------------------------------------------------------------------------------------------------
select set_config('request.jwt.claim.sub', 'c7d00000-0000-4000-8000-000000000002', true);
select set_config('request.jwt.claims',
  jsonb_build_object('sub', 'c7d00000-0000-4000-8000-000000000002', 'role', 'authenticated')::text, true);
select results_eq(
  $$select expired_count::integer, missing_supplier_reference_count::integer from public.supplier_prices_summary()$$,
  $$select count(*) filter (where public.supplier_offer_validity_state(sp.valid_from, sp.valid_to, current_date) = 'expired')::integer,
      count(*) filter (where coalesce(nullif(btrim(sp.supplier_sku), ''), nullif(btrim(item.supplier_sku), '')) is null)::integer
    from public.supplier_pricebook sp join public.supplier_catalog_items item on item.id = sp.supplier_catalog_item_id$$,
  'V4 a single-company member counts every tariff their row policies show'
);

reset role;
select * from finish();
rollback;
