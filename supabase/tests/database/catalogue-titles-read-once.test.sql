-- The catalogue of a company through read_catalogue_titles (supabase/migrations/20261222103000_catalogue_titles_read_once.sql).
-- It is security definer and callable by any authenticated user through PostgREST: for every kind of user and for both
-- companies, this file reads the same rows through the function and through the tables under their policies, with the
-- filters of suggestEstimateCataloguePrices, and compares them.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

\ir ../fixtures/copy-items-estimate.sql

-- Besides the fixture's engineer (01), admin (02), viewer (04) and member of another company (05): a platform admin who
-- belongs to neither (07).
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data,
  raw_user_meta_data, created_at, updated_at, confirmation_token, email_change, email_change_token_new, recovery_token)
values ('00000000-0000-0000-0000-000000000000', '29300000-0000-4000-8000-000000000007', 'authenticated', 'authenticated',
  'catalogue-titles-7@example.test', crypt('test-password', gen_salt('bf')), now(),
  '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', '');

create temporary table ct_company as
select 1 as n, current_setting('test.tenant_id')::uuid as id
union all
select 2, (select tenant_id from public.tenant_memberships where user_id = '29300000-0000-4000-8000-000000000005' limit 1);
create temporary table ct_actor (label text, actor uuid, platform_admin boolean, companies integer[]);
insert into ct_actor values
  ('the engineer', '29300000-0000-4000-8000-000000000001', false, '{1}'),
  ('an admin', '29300000-0000-4000-8000-000000000002', false, '{1}'),
  ('a viewer', '29300000-0000-4000-8000-000000000004', false, '{1}'),
  ('a member of the other company', '29300000-0000-4000-8000-000000000005', false, '{2}'),
  ('the platform admin, outside both', '29300000-0000-4000-8000-000000000007', true, '{1,2}'),
  ('a request without a user', null, false, '{}');

-- In each company: an article that is validated, archived, a draft, and one without an offer; a supplier that is active
-- and one that is not; an offer that is retained, withdrawn (its item), closed (its price), and free. Two articles and two
-- offers share the value their list is ordered by.
create function pg_temp.ct_id(p_company integer, p_kind integer, p_n integer) returns uuid language sql immutable as
$$ select format('2972%s000-0000-4000-8000-%s', p_company, lpad((p_kind * 100 + p_n)::text, 12, '0'))::uuid $$;
insert into public.supply_types (id, tenant_id, code, name)
select pg_temp.ct_id(c.n, 1, 1), c.id, 'CT', 'Raccords ' || c.n from ct_company c;
insert into public.suppliers (id, tenant_id, name, is_active)
select pg_temp.ct_id(c.n, 2, s.n), c.id, 'Négoce fictif ' || s.n, s.n = 1 from ct_company c cross join generate_series(1, 2) s(n);
insert into public.products (id, tenant_id, designation, reference, product_type, material, grade, dimensions, standard, unit,
  unit_price_cents, catalogue_status, is_active, supply_type_id)
select pg_temp.ct_id(c.n, 3, p.n), c.id, p.designation, 'REF-' || p.n, 'Coude', 'Inox', '304L', 'DN 50', 'NF', 'u', 100 * p.n,
  p.status, p.active, case when p.n <> 4 then pg_temp.ct_id(c.n, 1, 1) end
from ct_company c cross join (values (1, 'Vanne à bille', 'validated', true), (2, 'Coude archivé', 'validated', false),
  (3, 'Coude à valider', 'draft', true), (4, 'Vanne à bille', 'validated', true)) p(n, designation, status, active);
create temporary table ct_offer (n integer, product integer, supplier integer, attached boolean, open boolean, cents integer, free text, age integer);
insert into ct_offer values (1, 1, 1, true, true, 900, null, 2), (2, 1, 2, true, true, 800, null, 2), (3, 2, 1, true, true, 700, null, 1),
  (4, 3, 1, true, true, 600, null, 1), (5, 2, 2, false, true, 500, null, 1), (6, 4, 1, true, false, 400, null, 1), (7, 4, 2, true, true, 0, 'included', 3);
insert into public.supplier_catalog_items (id, tenant_id, supplier_id, product_id, supplier_sku, is_active)
select pg_temp.ct_id(c.n, 4, o.n), c.id, pg_temp.ct_id(c.n, 2, o.supplier), pg_temp.ct_id(c.n, 3, o.product), 'ITEM-' || o.n, o.attached
from ct_company c cross join ct_offer o;
insert into public.supplier_pricebook (id, tenant_id, supplier_id, product_id, supplier_catalog_item_id, supplier_sku, unit,
  unit_price_cents, zero_price_kind, currency, valid_from, is_active, updated_at)
select pg_temp.ct_id(c.n, 5, o.n), c.id, pg_temp.ct_id(c.n, 2, o.supplier), pg_temp.ct_id(c.n, 3, o.product), pg_temp.ct_id(c.n, 4, o.n),
  'SKU-' || o.n, 'u', o.cents, o.free, 'EUR', current_date, o.open, now() - o.age * interval '1 day'
from ct_company c cross join ct_offer o;
-- The writes above may keep an offer and its item in step: this file needs them apart.
alter table public.supplier_catalog_items disable trigger user;
alter table public.supplier_pricebook disable trigger user;
alter table public.products disable trigger user;
update public.supplier_catalog_items i set is_active = o.attached, supplier_sku = 'ITEM-' || o.n
from ct_company c cross join ct_offer o where i.id = pg_temp.ct_id(c.n, 4, o.n);
update public.supplier_pricebook b set is_active = o.open, supplier_sku = 'SKU-' || o.n, updated_at = now() - o.age * interval '1 day'
from ct_company c cross join ct_offer o where b.id = pg_temp.ct_id(c.n, 5, o.n);
-- An article of the first company under a family of the other one, which its foreign key alone allows.
update public.products set supply_type_id = pg_temp.ct_id(2, 1, 1) where id = pg_temp.ct_id(1, 3, 1);
alter table public.products enable trigger user;
alter table public.supplier_pricebook enable trigger user;
alter table public.supplier_catalog_items enable trigger user;

-- The catalogue of `p_company` for `p_actor`, or 'refused'. `p_function`: through the function; otherwise the reads it
-- replaces, under the policies.
create function pg_temp.ct_read(p_actor uuid, p_platform_admin boolean, p_company uuid, p_function boolean,
  p_role text default 'authenticated') returns jsonb language plpgsql as $$
declare
  result jsonb;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_actor, 'role', p_role, 'app_metadata',
    case when p_platform_admin then '{"role":"admin"}'::jsonb else '{}'::jsonb end)::text, true);
  perform set_config('role', p_role, true);
  begin
    if p_function then
      result := public.read_catalogue_titles(p_company);
    else
      select jsonb_build_object(
        'products', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'designation', p.designation, 'reference', p.reference,
          'family', (select f.name from public.supply_types f where f.id = p.supply_type_id and f.tenant_id = p_company),
          'product_type', p.product_type, 'material', p.material, 'grade', p.grade, 'dimensions', p.dimensions, 'standard', p.standard,
          'unit_price_cents', p.unit_price_cents, 'updated_at', p.updated_at, 'is_active', p.is_active) order by p.designation, p.id), '[]')
          from public.products p where p.tenant_id = p_company and p.catalogue_status = 'validated'),
        'suppliers', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name, 'is_active', s.is_active) order by s.id), '[]')
          from public.suppliers s where s.tenant_id = p_company),
        'offers', (select coalesce(jsonb_agg(jsonb_build_object('product_id', o.product_id, 'supplier_id', o.supplier_id,
          'supplier_sku', o.supplier_sku, 'item_sku', i.supplier_sku, 'unit_price_cents', o.unit_price_cents,
          'zero_price_kind', o.zero_price_kind, 'updated_at', o.updated_at) order by o.updated_at desc, o.id), '[]')
          from public.supplier_pricebook o
          join public.supplier_catalog_items i on i.id = o.supplier_catalog_item_id
          join public.products p on p.id = o.product_id
          where o.tenant_id = p_company and o.is_active and i.is_active and p.catalogue_status = 'validated')) into result;
    end if;
  exception when insufficient_privilege then result := '"refused"';
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return result;
end
$$;

-- A member reads the same rows both ways. Anyone else reads nothing in the tables, and is refused by the function.
select is(pg_temp.ct_read(a.actor, a.platform_admin, c.id, true),
  case when c.n = any(a.companies) then pg_temp.ct_read(a.actor, a.platform_admin, c.id, false) else '"refused"' end,
  a.label || ', company ' || c.n || ': the function gives what the tables give')
from ct_actor a cross join ct_company c order by a.label, c.n;
select is(pg_temp.ct_read(a.actor, a.platform_admin, c.id, false), '{"products":[],"suppliers":[],"offers":[]}'::jsonb,
  a.label || ', company ' || c.n || ': the tables give nothing either')
from ct_actor a cross join ct_company c where not c.n = any(a.companies) order by a.label, c.n;
select is(pg_temp.ct_read('29300000-0000-4000-8000-000000000001', false, null, true), '"refused"', 'no company is no catalogue');

-- The comparison above would hold over two empty catalogues: the rows themselves, for the engineer.
create temporary table ct_seen as
select pg_temp.ct_read('29300000-0000-4000-8000-000000000001', false, (select id from ct_company where n = 1), true) as catalogue;
select is((select jsonb_agg(row_value ->> 'reference') from ct_seen, jsonb_array_elements(catalogue -> 'products') row_value),
  '["REF-2","REF-1","REF-4"]'::jsonb, 'the validated articles, archived ones included, by designation then identifier');
select is((select jsonb_agg(row_value ->> 'family') from ct_seen, jsonb_array_elements(catalogue -> 'products') row_value),
  '["Raccords 1",null,null]'::jsonb, 'each with its family, unless it has none or the family of another company');
select is((select jsonb_agg(row_value -> 'is_active') from ct_seen, jsonb_array_elements(catalogue -> 'suppliers') row_value),
  '[true,false]'::jsonb, 'every supplier, with its state');
select is((select jsonb_agg(jsonb_build_array(row_value ->> 'supplier_sku', row_value ->> 'item_sku')) from ct_seen, jsonb_array_elements(catalogue -> 'offers') row_value),
  '[["SKU-3","ITEM-3"],["SKU-1","ITEM-1"],["SKU-2","ITEM-2"],["SKU-7","ITEM-7"]]'::jsonb,
  'the open offers of attached suppliers on validated articles, the most recent first, with both references');

-- Who may call it at all.
select ok(not has_function_privilege('anon', 'public.read_catalogue_titles(uuid)', 'execute'), 'anon may not call the function');
select ok(not has_function_privilege('service_role', 'public.read_catalogue_titles(uuid)', 'execute'), 'service_role may not call the function');
select ok(has_function_privilege('authenticated', 'public.read_catalogue_titles(uuid)', 'execute'), 'an authenticated user may');
update public.tenants set is_active = false where id = (select id from ct_company where n = 1);
select is(pg_temp.ct_read('29300000-0000-4000-8000-000000000001', false, (select id from ct_company where n = 1), true), '"refused"',
  'the company of a member, once closed, is refused');

select * from finish();
rollback;
