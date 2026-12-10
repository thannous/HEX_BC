-- Products table, sort by column header (20261210045331_catalogue_page_header_sorts.sql). Failure modes:
--   S1 « Référence » or « Famille » cannot be sorted, or an article without a family comes first (a reference is
--      unique in a company and always set: an article saved without one is numbered ART-… and sorts as such);
--   S2 « Prix » ascending opens on the articles whose price is missing (« Prix manquant ») instead of the cheapest
--      priced ones, or descending puts them first;
--   S3 two articles with the same sort value change places from one read to the next (no stable tie-breaker), so a
--      page repeats or skips an article;
--   S4 a sort lists another company's articles;
--   S5 the function's signature or grants change (20261210045334_catalogue_reference_price_filter.sql adds
--      p_reference_price_states).
-- Fictional companies, members and rows; rolled back at the end.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, email_change,
  email_change_token_new, recovery_token)
select '00000000-0000-0000-0000-000000000000', ('d9290000-0000-4000-8000-00000000000' || n)::uuid,
  'authenticated', 'authenticated', 'catalogue-header-sorts-' || n || '@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''
from generate_series(1, 2) n;

select set_config('test.tenant_a', (select tenant_id::text from public.tenant_memberships
  where user_id = 'd9290000-0000-4000-8000-000000000001' limit 1), true);
select set_config('test.tenant_b', (select tenant_id::text from public.tenant_memberships
  where user_id = 'd9290000-0000-4000-8000-000000000002' limit 1), true);

insert into public.supply_types (id, tenant_id, code, name) values
  ('d9290000-0000-4000-8000-0000000000a1', current_setting('test.tenant_a')::uuid, 'hs929_zinc', 'HS929 Zinguerie'),
  ('d9290000-0000-4000-8000-0000000000a2', current_setting('test.tenant_a')::uuid, 'hs929_acier', 'hs929 acier');

-- Company A: five articles. Ids follow the letters so the tie-breaker (id) is readable.
--   a1 HS929-b    family « HS929 Zinguerie »  9,00 €
--   a2 HS929-A    family « hs929 acier »      5,00 €
--   a3 saved without reference (numbered ART-…), no family, price missing
--   a4 HS929-C    family « hs929 acier »      price missing
--   a5 HS929-C5   family « HS929 Zinguerie »  5,00 €   (same family and price as others: ties)
-- Company B: one article HS929-0, family-less, 1,00 €.
insert into public.products (id, tenant_id, reference, designation, unit, unit_price_cents, supply_type_id) values
  ('d9290000-0000-4000-8000-000000000a01', current_setting('test.tenant_a')::uuid, 'HS929-b', 'HS929 article 1', 'u', 900, 'd9290000-0000-4000-8000-0000000000a1'),
  ('d9290000-0000-4000-8000-000000000a02', current_setting('test.tenant_a')::uuid, 'HS929-A', 'HS929 article 2', 'u', 500, 'd9290000-0000-4000-8000-0000000000a2'),
  ('d9290000-0000-4000-8000-000000000a03', current_setting('test.tenant_a')::uuid, null, 'HS929 article 3', 'u', 0, null),
  ('d9290000-0000-4000-8000-000000000a04', current_setting('test.tenant_a')::uuid, 'HS929-C', 'HS929 article 4', 'u', 0, 'd9290000-0000-4000-8000-0000000000a2'),
  ('d9290000-0000-4000-8000-000000000a05', current_setting('test.tenant_a')::uuid, 'HS929-C5', 'HS929 article 5', 'u', 500, 'd9290000-0000-4000-8000-0000000000a1'),
  ('d9290000-0000-4000-8000-000000000b01', current_setting('test.tenant_b')::uuid, 'HS929-0', 'HS929 article B', 'u', 100, null);

-- The member of company A.
set local role authenticated;
select set_config('request.jwt.claim.sub', 'd9290000-0000-4000-8000-000000000001', true);
select set_config('request.jwt.claims',
  jsonb_build_object('sub', 'd9290000-0000-4000-8000-000000000001', 'role', 'authenticated')::text, true);

select results_eq(
  $$select designation from public.catalogue_products_page(p_q => 'HS929', p_sort => 'reference', p_dir => 'asc')$$,
  $$values ('HS929 article 3'::text), ('HS929 article 2'::text), ('HS929 article 1'::text), ('HS929 article 4'::text),
           ('HS929 article 5'::text)$$,
  'S1 S4 « Référence » ascending: case-insensitive, the numbered ART-… article by its reference, company A only'
);
select results_eq(
  $$select designation from public.catalogue_products_page(p_q => 'HS929', p_sort => 'reference', p_dir => 'desc')$$,
  $$values ('HS929 article 5'::text), ('HS929 article 4'::text), ('HS929 article 1'::text), ('HS929 article 2'::text),
           ('HS929 article 3'::text)$$,
  'S1 « Référence » descending'
);
select results_eq(
  $$select designation from public.catalogue_products_page(p_q => 'HS929', p_sort => 'supply_type_name', p_dir => 'asc')$$,
  $$values ('HS929 article 2'::text), ('HS929 article 4'::text), ('HS929 article 1'::text), ('HS929 article 5'::text),
           ('HS929 article 3'::text)$$,
  'S1 S3 « Famille » ascending: case-insensitive, ties by id, the article without family last'
);
select results_eq(
  $$select designation from public.catalogue_products_page(p_q => 'HS929', p_sort => 'supply_type_name', p_dir => 'desc')$$,
  $$values ('HS929 article 1'::text), ('HS929 article 5'::text), ('HS929 article 2'::text), ('HS929 article 4'::text),
           ('HS929 article 3'::text)$$,
  'S1 « Famille » descending, the article without family still last'
);
select results_eq(
  $$select designation from public.catalogue_products_page(p_q => 'HS929', p_sort => 'unit_price_cents', p_dir => 'asc')$$,
  $$values ('HS929 article 2'::text), ('HS929 article 5'::text), ('HS929 article 1'::text), ('HS929 article 3'::text),
           ('HS929 article 4'::text)$$,
  'S2 S3 « Prix » ascending: cheapest priced first, ties by id, missing prices last'
);
select results_eq(
  $$select designation from public.catalogue_products_page(p_q => 'HS929', p_sort => 'unit_price_cents', p_dir => 'desc')$$,
  $$values ('HS929 article 1'::text), ('HS929 article 2'::text), ('HS929 article 5'::text), ('HS929 article 3'::text),
           ('HS929 article 4'::text)$$,
  'S2 « Prix » descending: dearest first, missing prices still last'
);
select results_eq(
  $$select designation from public.catalogue_products_page(p_q => 'HS929', p_sort => 'reference', p_dir => 'asc',
      p_page => 2, p_size => 2)$$,
  $$values ('HS929 article 1'::text), ('HS929 article 4'::text)$$,
  'S3 a page of a sort continues the previous one'
);
select results_eq(
  $$select designation from public.catalogue_products_page(p_q => 'HS929', p_sort => 'reference', p_dir => 'asc',
      p_price_statuses => array['none'])$$,
  $$values ('HS929 article 3'::text), ('HS929 article 2'::text), ('HS929 article 1'::text), ('HS929 article 4'::text),
           ('HS929 article 5'::text)$$,
  'S1 the reference sort also orders the list filtered on supplier prices'
);

reset role;
select ok(
  not has_function_privilege('anon', 'public.catalogue_products_page(text, text[], text[], text[], text[], text[], text, text, integer, integer, text[], uuid[], uuid, text[])', 'execute'),
  'S5 the page stays closed to anonymous callers'
);
select ok(
  has_function_privilege('authenticated', 'public.catalogue_products_page(text, text[], text[], text[], text[], text[], text, text, integer, integer, text[], uuid[], uuid, text[])', 'execute'),
  'S5 signed-in members still read the page (signature with p_reference_price_states)'
);

select * from finish();
rollback;
