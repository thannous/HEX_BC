-- update_supplier_offer, « expected_updated_at » (20261231230000_supplier_offer_expected_version.sql). Failure modes:
--   E1 an offer edited since the caller read it is overwritten, or its supplier reference is;
--   E2 the version the caller read is refused although nothing changed (precision lost in JSON);
--   E3 an edit that states no version no longer works, or the version reaches a column.
-- Fictional company, member and rows; rolled back at the end.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select plan(8);

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, email_change,
  email_change_token_new, recovery_token)
values ('00000000-0000-0000-0000-000000000000', 'c7e00000-0000-4000-8000-000000000001', 'authenticated', 'authenticated',
  'offer-version@example.test', '', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '');
delete from public.tenant_memberships where user_id = 'c7e00000-0000-4000-8000-000000000001';
insert into public.tenants (id, name, slug) values ('c7e00000-0000-4000-8000-0000000000a0', 'OV Entreprise', 'ov-entreprise');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default) values
  ('c7e00000-0000-4000-8000-0000000000a0', 'c7e00000-0000-4000-8000-000000000001', 'admin', true);
insert into public.suppliers (id, tenant_id, name, is_active) values
  ('c7e00000-0000-4000-8000-000000000211', 'c7e00000-0000-4000-8000-0000000000a0', 'OV Négoce', true);
insert into public.products (id, tenant_id, designation, unit, unit_price_cents) values
  ('c7e00000-0000-4000-8000-000000000311', 'c7e00000-0000-4000-8000-0000000000a0', 'OV Raccord', 'u', 100);
insert into public.supplier_catalog_items (id, tenant_id, supplier_id, product_id) values
  ('c7e00000-0000-4000-8000-000000000511', 'c7e00000-0000-4000-8000-0000000000a0', 'c7e00000-0000-4000-8000-000000000211',
   'c7e00000-0000-4000-8000-000000000311');
insert into public.supplier_pricebook (id, tenant_id, supplier_catalog_item_id, supplier_id, product_id, unit, min_quantity,
  unit_price_cents, currency, valid_from, is_active, updated_at) values
  ('c7e00000-0000-4000-8000-000000000411', 'c7e00000-0000-4000-8000-0000000000a0', 'c7e00000-0000-4000-8000-000000000511',
   'c7e00000-0000-4000-8000-000000000211', 'c7e00000-0000-4000-8000-000000000311', 'u', 1, 250, 'EUR', current_date, true, '2026-12-30 08:15:30.123456+00');

select set_config('request.jwt.claims', '{"sub":"c7e00000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;

select throws_ok($$select public.update_supplier_offer('c7e00000-0000-4000-8000-000000000411',
  '{"unit_price_cents":205,"supplier_sku":"A20","expected_updated_at":"2026-12-30T08:15:30.123455+00:00"}')$$,
  '40001', 'SUPPLIER_OFFER_CHANGED', 'E1 another version is refused, to the microsecond');
select throws_ok($$select public.update_supplier_offer('c7e00000-0000-4000-8000-000000000411',
  '{"unit_price_cents":205,"expected_updated_at":null}')$$, '40001', 'SUPPLIER_OFFER_CHANGED', 'E1 an empty version is refused');
select results_eq($$select p.unit_price_cents, c.supplier_sku from public.supplier_pricebook p
  join public.supplier_catalog_items c on c.id = p.supplier_catalog_item_id
  where p.id = 'c7e00000-0000-4000-8000-000000000411'$$, $$values (250, null::text)$$, 'E1 neither the price nor the reference moved');

select lives_ok($$select public.update_supplier_offer(p.id, jsonb_build_object('unit_price_cents', 205, 'supplier_sku', 'A20',
  'expected_updated_at', to_jsonb(p)->>'updated_at')) from public.supplier_pricebook p
  where p.id = 'c7e00000-0000-4000-8000-000000000411'$$, 'E2 the version read is accepted');
select results_eq($$select p.unit_price_cents, c.supplier_sku, p.updated_at = now() from public.supplier_pricebook p
  join public.supplier_catalog_items c on c.id = p.supplier_catalog_item_id
  where p.id = 'c7e00000-0000-4000-8000-000000000411'$$, $$values (205, 'A20'::text, true)$$, 'E2 and the edit gives a new version');
select throws_ok($$select public.update_supplier_offer('c7e00000-0000-4000-8000-000000000411',
  '{"unit_price_cents":190,"expected_updated_at":"2026-12-30T08:15:30.123456+00:00"}')$$,
  '40001', 'SUPPLIER_OFFER_CHANGED', 'E1 the first version no longer allows a second edit');

select is((public.update_supplier_offer('c7e00000-0000-4000-8000-000000000411', '{"unit_price_cents":180}')
  ->>'unit_price_cents')::integer, 180, 'E3 an edit without a version works as before');
select throws_ok($$select public.update_supplier_offer('c7e00000-0000-4000-8000-000000000411', '{"updated_at":"2026-01-01"}')$$,
  '22023', 'Unsupported offer field.', 'E3 the date of the offer cannot be written');

select * from finish();
rollback;
