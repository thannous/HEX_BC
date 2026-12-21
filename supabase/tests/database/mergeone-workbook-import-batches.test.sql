-- Re-import of the MergeOne workbook: articles, tariffs and kits applied and undone as a whole.
--
-- Covers 20261210045339_mergeone_workbook_import_batches.sql. Failure modes:
--   I  an import writes the wrong values, replaces an existing article's reference price, or records the wrong counts
--      or loses an overwritten value (article, tariff, kit header and lines);
--   T  a member of two companies writes into the other company (an id of the other company, or the other company as
--      target), or a viewer imports;
--   N  part of a refused import stays written (a stale row, a new id already taken);
--   A  an undo is run by a viewer, an engineer who did not import, or a member of another company;
--   B  an undo destroys later work (a row modified since);
--   U  a clean undo leaves what the import created, or does not give back the values it overwrote (an archived article
--      reactivated, a tariff's price, a kit's name and lines); a second undo changes something; the workbook undo
--      walks a MergeOne batch.
-- The whole file is one transaction, where now() never moves: fixtures that must look older than the import, and edits
-- that must look later, set updated_at with the triggers off. Fixtures rolled back.

begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.u(p_suffix text)
returns uuid
language sql
immutable
as $$
  select ('c4b80000-0000-4000-8000-' || lpad(p_suffix, 12, '0'))::uuid
$$;

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data,
  raw_user_meta_data, created_at, updated_at, confirmation_token, email_change, email_change_token_new,
  recovery_token
)
select
  '00000000-0000-0000-0000-000000000000', pg_temp.u(fixture.suffix), 'authenticated', 'authenticated', fixture.email,
  crypt('test-password', gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}'::jsonb,
  '{}'::jsonb, now(), now(), '', '', '', ''
from (
  values
    ('1', 'mergeone-workbook-admin-a@example.test'),
    ('2', 'mergeone-workbook-engineer-a1@example.test'),
    ('3', 'mergeone-workbook-engineer-a2@example.test'),
    ('4', 'mergeone-workbook-viewer-a@example.test'),
    ('5', 'mergeone-workbook-admin-b@example.test')
) as fixture(suffix, email);

create temporary table mw_fx (key text primary key, id uuid not null) on commit drop;

insert into mw_fx (key, id)
select case membership.user_id when pg_temp.u('1') then 'tenant_a' else 'tenant_b' end, membership.tenant_id
from public.tenant_memberships membership
where membership.user_id in (pg_temp.u('1'), pg_temp.u('5'))
  and membership.is_default
  and membership.role = 'admin';

insert into mw_fx (key, id) values
  ('admin_a', pg_temp.u('1')),
  ('engineer_1', pg_temp.u('2')),
  ('engineer_2', pg_temp.u('3')),
  ('viewer', pg_temp.u('4')),
  ('admin_b', pg_temp.u('5'));

create function pg_temp.fx(p_key text)
returns uuid
language sql
stable
as $$
  select id from mw_fx where key = p_key
$$;

select is((select count(*)::integer from mw_fx where key in ('tenant_a', 'tenant_b')), 2,
  'fixture: owners 1 and 5 each administer their own personal tenant');

delete from public.tenant_memberships
where user_id in (pg_temp.fx('engineer_1'), pg_temp.fx('engineer_2'), pg_temp.fx('viewer'));

-- engineer_1 belongs to both companies: A is the active one (default), B is the other.
insert into public.tenant_memberships (id, tenant_id, user_id, role, is_default)
select pg_temp.u(fixture.suffix), pg_temp.fx(fixture.tenant_key), pg_temp.fx(fixture.user_key), fixture.role, fixture.is_default
from (
  values
    ('21', 'tenant_a', 'engineer_1', 'engineer'::public.tenant_role, true),
    ('22', 'tenant_b', 'engineer_1', 'engineer'::public.tenant_role, false),
    ('31', 'tenant_a', 'engineer_2', 'engineer'::public.tenant_role, true),
    ('41', 'tenant_a', 'viewer', 'viewer'::public.tenant_role, true)
) as fixture(suffix, tenant_key, user_key, role, is_default);

create function pg_temp.mw_json(p_user_key text, p_sql text)
returns jsonb
language plpgsql
as $run$
declare
  run_result jsonb;
  user_id uuid := pg_temp.fx(p_user_key);
begin
  begin
    execute 'set local role authenticated';
    perform set_config('request.jwt.claim.sub', user_id::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', user_id, 'role', 'authenticated')::text, true);
    execute p_sql into run_result;
  exception when others then
    run_result := jsonb_build_object('error', sqlstate || ' ' || sqlerrm);
  end;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return run_result;
end;
$run$;

create function pg_temp.mw_touch(p_table regclass, p_id uuid, p_updated_at timestamptz, p_set text default null)
returns void
language plpgsql
as $$
begin
  set local session_replication_role = replica;
  execute format('update %s set updated_at = %L%s where id = %L', p_table, p_updated_at,
    coalesce(', ' || p_set, ''), p_id);
  set local session_replication_role = origin;
end;
$$;

select is(pg_temp.mw_json('engineer_1', 'select to_jsonb(public.current_tenant_id())'), to_jsonb(pg_temp.fx('tenant_a')),
  'fixture: the member of two companies works in company A');

-- Company A: a supplier, two families, an article engineer_1 added (so may edit) with a reference price, its tariff,
-- a kit of one line.
insert into public.suppliers (id, tenant_id, name) values (pg_temp.u('a1'), pg_temp.fx('tenant_a'), 'Comptoir Démo');
insert into public.supply_types (id, tenant_id, code, name) values
  (pg_temp.u('d1'), pg_temp.fx('tenant_a'), 'DEMO_TUBE', 'Démo Tube'),
  (pg_temp.u('d2'), pg_temp.fx('tenant_a'), 'DEMO_RACCORD', 'Démo Raccord');
insert into public.labor_roles (id, tenant_id, user_id, name, hourly_rate_cents) values
  (pg_temp.u('b1'), pg_temp.fx('tenant_a'), pg_temp.fx('engineer_1'), 'Monteur A', 4500),
  (pg_temp.u('b2'), pg_temp.fx('tenant_a'), pg_temp.fx('engineer_1'), 'Préparateur A', 4500),
  (pg_temp.u('b3'), pg_temp.fx('tenant_b'), pg_temp.fx('engineer_1'), 'Monteur B', 4500);
insert into public.products (id, tenant_id, reference, designation, material, unit, unit_price_cents, supply_type_id, created_by,
  labor_hours_per_unit, labor_role_id, default_k_fo, default_k_mo)
values (pg_temp.u('101'), pg_temp.fx('tenant_a'), 'DEMO-EXISTANT', 'Article existant', 'Acier', 'u', 1200,
  pg_temp.u('d1'), pg_temp.fx('engineer_1'), 0.25, pg_temp.u('b1'), 1.1, 1);
select pg_temp.mw_touch('public.products', pg_temp.u('101'), now() - interval '1 day');
select is((select public.bulk_create_supplier_prices(jsonb_build_array(jsonb_build_object(
    'supplier_id', pg_temp.u('a1'), 'product_id', pg_temp.u('101'), 'unit', 'u', 'unit_price_cents', 1100,
    'currency', 'EUR', 'valid_from', '2026-11-01', 'valid_to', '2027-04-30', 'min_quantity', 1)), pg_temp.fx('tenant_a'))
  from (select set_config('request.jwt.claim.sub', pg_temp.fx('admin_a')::text, true)) as signed_in), 1,
  'fixture: the article has one tariff');
select set_config('request.jwt.claim.sub', '', true);
insert into mw_fx (key, id)
select 'price_existing', id from public.supplier_pricebook where product_id = pg_temp.u('101');
select pg_temp.mw_touch('public.supplier_pricebook', pg_temp.fx('price_existing'), now() - interval '1 day');

insert into public.estimate_assemblies (id, tenant_id, name, reference_code, unit, created_by)
values (pg_temp.u('e1'), pg_temp.fx('tenant_a'), 'Kit existant', 'KIT-EX', 'u', pg_temp.fx('admin_a'));
insert into public.estimate_assembly_items (tenant_id, assembly_id, title, unit, default_quantity, position, cost_type, unit_cost_ht_cents)
values (pg_temp.fx('tenant_a'), pg_temp.u('e1'), 'Ligne libre d''origine', 'u', 2, 1, 'material', 300);
select pg_temp.mw_touch('public.estimate_assemblies', pg_temp.u('e1'), now() - interval '1 day');

-- Company B: an article the member of two companies can see but must never write from company A.
insert into public.products (id, tenant_id, reference, designation, unit, unit_price_cents, created_by)
values (pg_temp.u('901'), pg_temp.fx('tenant_b'), 'DEMO-B', 'Article de B', 'u', 0, pg_temp.fx('admin_b'));
select pg_temp.mw_touch('public.products', pg_temp.u('901'), now() - interval '1 day');

-- The payload the application sends for a file that creates and updates an article, a tariff and a kit.
create function pg_temp.mw_payload(p_new_suffix text default '201')
returns jsonb
language plpgsql
stable
as $$
declare
  existing public.products%rowtype;
  existing_price public.supplier_pricebook%rowtype;
  existing_kit public.estimate_assemblies%rowtype;
begin
  select * into strict existing from public.products where id = pg_temp.u('101');
  select * into strict existing_price from public.supplier_pricebook where id = pg_temp.fx('price_existing');
  select * into strict existing_kit from public.estimate_assemblies where id = pg_temp.u('e1');
  return jsonb_build_object(
    'products', jsonb_build_array(
      jsonb_build_object('id', pg_temp.u(p_new_suffix), 'is_new', true, 'reference', 'DEMO-NEW-' || p_new_suffix,
        'designation', 'Article créé', 'unit', 'ml', 'unit_price_cents', 450, 'supply_type_id', pg_temp.u('d2'), 'is_active', true,
        'labor_hours_per_unit', 0, 'labor_role_id', pg_temp.u('b1'), 'default_k_fo', 1.123456, 'default_k_mo', 1.001),
      -- Archived by the file; its reference price in the payload is ignored.
      jsonb_build_object('id', existing.id, 'is_new', false, 'expected_updated_at', existing.updated_at,
        'designation', 'Désignation importée', 'supply_type_id', pg_temp.u('d1'), 'material', null, 'unit', 'u',
        'unit_price_cents', 99999, 'is_active', false,
        'labor_hours_per_unit', 0.3125, 'labor_role_id', pg_temp.u('b2'), 'default_k_fo', 1.234567, 'default_k_mo', 1.125)
    ),
    'price_creates', jsonb_build_array(
      jsonb_build_object('supplier_id', pg_temp.u('a1'), 'product_id', pg_temp.u(p_new_suffix), 'unit', 'ml',
        'unit_price_cents', 420, 'currency', 'EUR', 'valid_from', '2026-12-01', 'valid_to', '2027-05-31', 'min_quantity', 1,
        'supplier_sku', 'CD-NEW', 'is_active', true)
    ),
    'price_updates', jsonb_build_array(
      jsonb_build_object('id', existing_price.id, 'expected_updated_at', existing_price.updated_at,
        'unit_price_cents', 1150, 'unit', 'u', 'currency', 'EUR', 'min_quantity', 1, 'valid_from', '2026-11-01',
        'valid_to', '2027-04-30', 'notes', 'remise chantier', 'is_active', true)
    ),
    'kits', jsonb_build_array(
      jsonb_build_object('id', pg_temp.u('e' || p_new_suffix), 'is_new', true, 'name', 'Kit créé ' || p_new_suffix,
        'reference_code', 'KIT-NEW', 'unit', 'ml', 'replace_contents', true,
        'items', jsonb_build_array(
          jsonb_build_object('title', 'Article créé', 'position', 1, 'default_quantity', 1, 'product_id', pg_temp.u(p_new_suffix),
            'cost_type', 'material', 'unit', 'ml'),
          jsonb_build_object('title', 'Pose', 'position', 2, 'default_quantity', 1, 'h_mo', 0.25, 'cost_type', 'labor',
            'unit_cost_ht_cents', 4500, 'unit', 'h')),
        'members', '[]'::jsonb),
      jsonb_build_object('id', existing_kit.id, 'is_new', false, 'expected_updated_at', existing_kit.updated_at,
        'name', 'Kit renommé', 'reference_code', 'KIT-EX', 'unit', 'u', 'replace_contents', true,
        'items', jsonb_build_array(
          jsonb_build_object('title', 'Article existant', 'position', 1, 'default_quantity', 3, 'product_id', existing.id,
            'cost_type', 'material', 'unit', 'u')),
        'members', '[]'::jsonb)
    )
  );
end;
$$;

create function pg_temp.mw_import_sql(p_tenant_key text, p_payload jsonb)
returns text
language sql
immutable
as $$
  select format('select public.import_mergeone_workbook_batch(%L, %L, %L)', pg_temp.fx(p_tenant_key), p_payload,
    'catalogue-demo.xlsx')
$$;

create temporary table mw_out (key text primary key, value jsonb) on commit drop;

-- ---------------------------------------------------------------------------
-- T. Who may import, and where.
-- ---------------------------------------------------------------------------
select is(pg_temp.mw_json('viewer', pg_temp.mw_import_sql('tenant_a', pg_temp.mw_payload()))->>'error',
  '42501 CATALOGUE_IMPORT_EDITORS_ONLY', 'T: a viewer cannot import');
select is(pg_temp.mw_json('engineer_1', pg_temp.mw_import_sql('tenant_b', pg_temp.mw_payload()))->>'error',
  '42501 CATALOGUE_IMPORT_EDITORS_ONLY', 'T: a member of two companies cannot import into the one that is not active');
select is(pg_temp.mw_json('engineer_1', pg_temp.mw_import_sql('tenant_a', jsonb_build_object('products', jsonb_build_array(
    jsonb_build_object('id', pg_temp.u('901'), 'is_new', false,
      'expected_updated_at', (select updated_at from public.products where id = pg_temp.u('901')),
      'designation', 'Écrit depuis A', 'unit', 'u', 'is_active', true)))))->>'error',
  'P0001 MERGEONE_WORKBOOK_CHANGED', 'T: an article id of the other company is unknown in the active one');
select is((select designation from public.products where id = pg_temp.u('901')), 'Article de B',
  'T: and the other company''s article is unchanged');
select is(pg_temp.mw_json('engineer_1', pg_temp.mw_import_sql('tenant_a',
    jsonb_set(pg_temp.mw_payload('401'), '{products,1,labor_role_id}', to_jsonb(pg_temp.u('b3')))))->>'error',
  '22023 MERGEONE_WORKBOOK_LABOR_ROLE_INVALID', 'T: a role of another company is refused, even for a member of both');
select is((select count(*)::integer from public.products where id = pg_temp.u('401')), 0,
  'T: the rejected role rolls back the full import');
select is(pg_temp.mw_json('engineer_1', pg_temp.mw_import_sql('tenant_a',
    jsonb_set(pg_temp.mw_payload('402'), '{products,0,default_k_fo}', '1.1234567')))->>'error',
  '22023 MERGEONE_WORKBOOK_LAYING_NUMBER_INVALID', 'T: the RPC refuses extra precision without rounding');
select is(pg_temp.mw_json('engineer_1', pg_temp.mw_import_sql('tenant_a', jsonb_build_object('price_updates', jsonb_build_array(
    jsonb_build_object('id', pg_temp.u('999'), 'expected_updated_at', now(), 'unit_price_cents', 1, 'unit', 'u',
      'currency', 'EUR', 'min_quantity', 1, 'valid_from', '2026-11-01', 'valid_to', '2026-12-01', 'is_active', true)))))->>'error',
  'P0001 MERGEONE_WORKBOOK_CHANGED', 'T: an unknown tariff id is refused');

-- ---------------------------------------------------------------------------
-- N. All or nothing.
-- ---------------------------------------------------------------------------
select is(pg_temp.mw_json('engineer_1', pg_temp.mw_import_sql('tenant_a',
    jsonb_set(pg_temp.mw_payload('301'), '{price_updates,0,expected_updated_at}', to_jsonb(now() - interval '1 hour'))))->>'error',
  'P0001 MERGEONE_WORKBOOK_CHANGED', 'N: a tariff no longer at its previewed version refuses the file');
select is((select count(*)::integer from public.products where id = pg_temp.u('301')), 0,
  'N: and the article of the same file is not created');
select is((select count(*)::integer from public.estimate_assemblies where id = pg_temp.u('e301')), 0,
  'N: nor its kit');
select is((select count(*)::integer from public.catalogue_import_batches where kind = 'mergeone_workbook'), 0,
  'N: nor any batch');
select is(pg_temp.mw_json('engineer_1', pg_temp.mw_import_sql('tenant_a',
    jsonb_set(pg_temp.mw_payload('302'), '{products,0,id}', to_jsonb(pg_temp.u('901')))))->>'error',
  'P0001 MERGEONE_WORKBOOK_CHANGED', 'N: a new article whose id is already taken (here in the other company) is refused');

-- ---------------------------------------------------------------------------
-- I. The import.
-- ---------------------------------------------------------------------------
insert into mw_out values ('import', pg_temp.mw_json('engineer_1', pg_temp.mw_import_sql('tenant_a', pg_temp.mw_payload())));
select is((select value - 'batch_id' from mw_out where key = 'import'),
  '{"created_products": 1, "updated_products": 1, "created_prices": 1, "updated_prices": 1, "created_kits": 1, "updated_kits": 1}'::jsonb,
  'I: the import answers its counts');

create function pg_temp.mw_batch()
returns uuid
language sql
stable
as $$
  select (value->>'batch_id')::uuid from mw_out where key = 'import'
$$;

select is((select jsonb_build_object('designation', designation, 'material', material, 'is_active', is_active,
    'unit_price_cents', unit_price_cents) from public.products where id = pg_temp.u('101')),
  '{"designation": "Désignation importée", "material": null, "is_active": false, "unit_price_cents": 1200}'::jsonb,
  'I: the existing article is updated (an empty cell clears, Archiver archives) and keeps its reference price');
select is((select jsonb_build_object('reference', reference, 'unit_price_cents', unit_price_cents, 'supply_type_id', supply_type_id)
    from public.products where id = pg_temp.u('201')),
  jsonb_build_object('reference', 'DEMO-NEW-201', 'unit_price_cents', 450, 'supply_type_id', pg_temp.u('d2')),
  'I: the new article is created with the file''s reference price');
select is((select jsonb_build_array(labor_hours_per_unit, labor_role_id, default_k_fo, default_k_mo)
    from public.products where id = pg_temp.u('201')),
  jsonb_build_array(0, pg_temp.u('b1'), 1.123456, 1.001), 'I: the new article has all its laying defaults, including zero');
select is((select jsonb_build_array(labor_hours_per_unit, labor_role_id, default_k_fo, default_k_mo)
    from public.products where id = pg_temp.u('101')),
  jsonb_build_array(0.3125, pg_temp.u('b2'), 1.234567, 1.125), 'I: all laying defaults on the existing article are updated');
select is((select jsonb_build_object('unit_price_cents', unit_price_cents, 'notes', notes) from public.supplier_pricebook
    where id = pg_temp.fx('price_existing')),
  '{"unit_price_cents": 1150, "notes": "remise chantier"}'::jsonb, 'I: the existing tariff is updated');
select is((select jsonb_build_object('unit_price_cents', unit_price_cents, 'supplier_sku', supplier_sku) from public.supplier_pricebook
    where product_id = pg_temp.u('201')),
  '{"unit_price_cents": 420, "supplier_sku": "CD-NEW"}'::jsonb, 'I: the new tariff is created with its supplier reference');
select is((select jsonb_agg(jsonb_build_object('title', title, 'unit_cost_ht_cents', unit_cost_ht_cents) order by position)
    from public.estimate_assembly_items where assembly_id = pg_temp.u('e201')),
  '[{"title": "Article créé", "unit_cost_ht_cents": 450}, {"title": "Pose", "unit_cost_ht_cents": 4500}]'::jsonb,
  'I: the new kit''s linked line follows its article''s reference price, the free line keeps its cost');
select is((select jsonb_object_agg(reference_code, review_state) from public.estimate_assemblies
    where id in (pg_temp.u('e201'), pg_temp.u('e1'))),
  '{"KIT-NEW": "draft", "KIT-EX": "legacy"}'::jsonb,
  'I: the new kit starts as a draft, to be validated before an estimate; the updated kit keeps its state');
select is((select name from public.estimate_assemblies where id = pg_temp.u('e1')), 'Kit renommé', 'I: the kit is renamed');
select is((select jsonb_agg(jsonb_build_object('product_id', product_id, 'default_quantity', default_quantity,
    'unit_cost_ht_cents', unit_cost_ht_cents)) from public.estimate_assembly_items where assembly_id = pg_temp.u('e1')),
  jsonb_build_array(jsonb_build_object('product_id', pg_temp.u('101'), 'default_quantity', 3, 'unit_cost_ht_cents', 1200)),
  'I: and its composition rewritten');

select is((select jsonb_build_object('kind', kind, 'source_name', source_name, 'created_by', created_by, 'counts', template_counts)
    from public.catalogue_import_batches where id = pg_temp.mw_batch()),
  jsonb_build_object('kind', 'mergeone_workbook', 'source_name', 'catalogue-demo.xlsx', 'created_by', pg_temp.fx('engineer_1'),
    'counts', '{"created_products": 1, "updated_products": 1, "created_prices": 1, "updated_prices": 1, "created_kits": 1, "updated_kits": 1}'::jsonb),
  'I: the batch records its author, its file and its counts');
select is((select e->'before' from public.catalogue_import_batches b, jsonb_array_elements(b.template_changes->'products') e
    where b.id = pg_temp.mw_batch() and (e->>'id')::uuid = pg_temp.u('101')),
  jsonb_build_object('designation', 'Article existant', 'supply_type_id', pg_temp.u('d1'), 'product_type', null,
    'material', 'Acier', 'grade', null, 'dimensions', null, 'standard', null, 'unit', 'u', 'is_active', true,
    'labor_hours_per_unit', 0.25, 'labor_role_id', pg_temp.u('b1'), 'default_k_fo', 1.1, 'default_k_mo', 1),
  'I: the article''s overwritten values are recorded');
select is((select e->'before'->>'unit_price_cents' from public.catalogue_import_batches b,
    jsonb_array_elements(b.template_changes->'prices') e
    where b.id = pg_temp.mw_batch() and (e->>'id')::uuid = pg_temp.fx('price_existing')),
  '1100', 'I: the tariff''s overwritten price is recorded');
select is((select e->'before'->'items'->0->>'title' from public.catalogue_import_batches b,
    jsonb_array_elements(b.template_changes->'kits') e
    where b.id = pg_temp.mw_batch() and (e->>'id')::uuid = pg_temp.u('e1')),
  'Ligne libre d''origine', 'I: the kit''s overwritten lines are recorded');
select is(pg_temp.mw_json('admin_b', format(
    'select to_jsonb(count(*)) from public.catalogue_import_batches where id = %L', pg_temp.mw_batch())),
  '0'::jsonb, 'I: a member of another company does not read the batch');
select is(pg_temp.mw_json('engineer_1', format('select public.finish_mergeone_workbook_import(%L)', pg_temp.mw_batch()))->>'error',
  '55000 MERGEONE_WORKBOOK_BATCH_NOT_RECORDING', 'I: a finished batch cannot be recorded again');

-- ---------------------------------------------------------------------------
-- A. Who may undo.
-- ---------------------------------------------------------------------------
create function pg_temp.mw_undo_sql(p_batch uuid)
returns text
language sql
immutable
as $$
  select format('select public.undo_mergeone_workbook_batch(%L)', p_batch)
$$;

select is(pg_temp.mw_json('viewer', pg_temp.mw_undo_sql(pg_temp.mw_batch()))->>'error', '42501 CATALOGUE_IMPORT_UNDO_FORBIDDEN',
  'A: a viewer cannot undo');
select is(pg_temp.mw_json('engineer_2', pg_temp.mw_undo_sql(pg_temp.mw_batch()))->>'error', '42501 CATALOGUE_IMPORT_UNDO_FORBIDDEN',
  'A: an engineer who did not import cannot undo');
select is(pg_temp.mw_json('admin_b', pg_temp.mw_undo_sql(pg_temp.mw_batch()))->>'error', 'P0002 CATALOGUE_IMPORT_BATCH_NOT_FOUND',
  'A: a member of another company does not find the batch');
select is(pg_temp.mw_json('admin_a', format('select public.undo_catalogue_import_batch(%L, 500)', pg_temp.mw_batch()))->>'error',
  '22023 CATALOGUE_IMPORT_UNDO_INVALID', 'A: the costing workbook undo refuses a MergeOne batch');

-- ---------------------------------------------------------------------------
-- B. Later work blocks the undo, and nothing changes.
-- ---------------------------------------------------------------------------
select pg_temp.mw_touch('public.supplier_pricebook', pg_temp.fx('price_existing'), now() + interval '1 hour', 'unit_price_cents = 1175');
insert into mw_out values ('blocked', pg_temp.mw_json('engineer_1', pg_temp.mw_undo_sql(pg_temp.mw_batch())));
select is((select value->>'status' from mw_out where key = 'blocked'), 'blocked', 'B: a tariff modified since blocks the undo');
select is((select (value->'blockers'->0) - 'id' from mw_out where key = 'blocked'),
  '{"kind": "tariff", "label": "DEMO-EXISTANT", "reasons": ["modified"]}'::jsonb, 'B: and the refusal names it');
select is((select count(*)::integer from public.products where id = pg_temp.u('201')), 1, 'B: nothing was undone');
select is((select undone_at from public.catalogue_import_batches where id = pg_temp.mw_batch()), null, 'B: the batch stays in place');

-- The later edit is reverted to the imported version: the undo can run.
select pg_temp.mw_touch('public.supplier_pricebook', pg_temp.fx('price_existing'),
  (select (e->>'updated_at')::timestamptz from public.catalogue_import_batches b, jsonb_array_elements(b.template_changes->'prices') e
   where b.id = pg_temp.mw_batch() and (e->>'id')::uuid = pg_temp.fx('price_existing')), 'unit_price_cents = 1150');

-- ---------------------------------------------------------------------------
-- U. A clean undo.
-- ---------------------------------------------------------------------------
insert into mw_out values ('undo', pg_temp.mw_json('engineer_1', pg_temp.mw_undo_sql(pg_temp.mw_batch())));
select is((select value from mw_out where key = 'undo'),
  '{"status": "done", "deleted_products": 1, "restored_products": 1, "deleted_prices": 1, "restored_prices": 1, "deleted_kits": 1, "restored_kits": 1}'::jsonb,
  'U: the undo answers what it removed and gave back');
select is((select count(*)::integer from public.products where id = pg_temp.u('201')), 0, 'U: the created article is removed');
select is((select count(*)::integer from public.supplier_pricebook where product_id = pg_temp.u('201')), 0, 'U: with its tariff');
select is((select count(*)::integer from public.supplier_catalog_items where product_id = pg_temp.u('201')), 0,
  'U: and its supplier reference');
select is((select count(*)::integer from public.estimate_assemblies where id = pg_temp.u('e201')), 0, 'U: the created kit is removed');
select is((select jsonb_build_object('designation', designation, 'material', material, 'is_active', is_active,
    'unit_price_cents', unit_price_cents) from public.products where id = pg_temp.u('101')),
  '{"designation": "Article existant", "material": "Acier", "is_active": true, "unit_price_cents": 1200}'::jsonb,
  'U: the updated article gets its previous values back, reactivated');
select is((select jsonb_build_array(labor_hours_per_unit, labor_role_id, default_k_fo, default_k_mo)
    from public.products where id = pg_temp.u('101')),
  jsonb_build_array(0.25, pg_temp.u('b1'), 1.1, 1), 'U: all four previous laying defaults are restored');
select is((select jsonb_build_object('unit_price_cents', unit_price_cents, 'notes', notes) from public.supplier_pricebook
    where id = pg_temp.fx('price_existing')),
  '{"unit_price_cents": 1100, "notes": null}'::jsonb, 'U: the updated tariff gets its previous price back');
select is((select name from public.estimate_assemblies where id = pg_temp.u('e1')), 'Kit existant', 'U: the kit gets its name back');
select is((select jsonb_agg(jsonb_build_object('title', title, 'default_quantity', default_quantity, 'unit_cost_ht_cents',
    unit_cost_ht_cents, 'product_id', product_id)) from public.estimate_assembly_items where assembly_id = pg_temp.u('e1')),
  '[{"title": "Ligne libre d''origine", "default_quantity": 2, "unit_cost_ht_cents": 300, "product_id": null}]'::jsonb,
  'U: and its previous lines');
select ok((select undone_at is not null and undone_by = pg_temp.fx('engineer_1') from public.catalogue_import_batches
    where id = pg_temp.mw_batch()), 'U: the batch is marked undone by its author');
select is(pg_temp.mw_json('engineer_1', pg_temp.mw_undo_sql(pg_temp.mw_batch())),
  '{"status": "done", "deleted_products": 0, "restored_products": 0, "deleted_prices": 0, "restored_prices": 0, "deleted_kits": 0, "restored_kits": 0}'::jsonb,
  'U: a second undo changes nothing');

-- Omitted keys preserve values, both for an older workbook and when undoing a batch recorded before this migration.
select pg_temp.mw_touch('public.products', pg_temp.u('101'), now() - interval '1 day');
insert into mw_out values ('legacy', pg_temp.mw_json('engineer_1', pg_temp.mw_import_sql('tenant_a', jsonb_build_object(
  'products', jsonb_build_array((pg_temp.mw_payload()->'products'->1)
    - array['labor_hours_per_unit', 'labor_role_id', 'default_k_fo', 'default_k_mo'])))));
select is((select value->>'updated_products' from mw_out where key = 'legacy'), '1', 'Legacy: the article is updated');
select is((select jsonb_build_array(labor_hours_per_unit, labor_role_id, default_k_fo, default_k_mo)
    from public.products where id = pg_temp.u('101')),
  jsonb_build_array(0.25, pg_temp.u('b1'), 1.1, 1), 'Legacy: omitted keys preserve all four values');
update public.catalogue_import_batches
set template_changes = jsonb_set(template_changes, '{products,0,before}', (template_changes#>'{products,0,before}')
  - array['labor_hours_per_unit', 'labor_role_id', 'default_k_fo', 'default_k_mo'])
where id = (select (value->>'batch_id')::uuid from mw_out where key = 'legacy');
select is(pg_temp.mw_json('engineer_1', pg_temp.mw_undo_sql(
    (select (value->>'batch_id')::uuid from mw_out where key = 'legacy')))->>'status', 'done', 'Legacy: the old batch still undoes');
select is((select jsonb_build_array(labor_hours_per_unit, labor_role_id, default_k_fo, default_k_mo)
    from public.products where id = pg_temp.u('101')),
  jsonb_build_array(0.25, pg_temp.u('b1'), 1.1, 1), 'Legacy: undo leaves the laying defaults intact');

select pg_temp.mw_touch('public.products', pg_temp.u('101'), now() - interval '1 day');
insert into mw_out values ('clear', pg_temp.mw_json('engineer_1', pg_temp.mw_import_sql('tenant_a', jsonb_build_object(
  'products', jsonb_build_array((pg_temp.mw_payload()->'products'->1) || '{"labor_hours_per_unit": null,
    "labor_role_id": null, "default_k_fo": null, "default_k_mo": null}'::jsonb)))));
select is((select value->>'updated_products' from mw_out where key = 'clear'), '1', 'Blank: the article is updated');
select is((select jsonb_build_array(labor_hours_per_unit, labor_role_id, default_k_fo, default_k_mo)
    from public.products where id = pg_temp.u('101')),
  '[null, null, null, null]'::jsonb, 'Blank: explicit null clears all four values');

-- A six-metre purchase bar cannot be relabelled as a metre while retaining its conversion.
update public.supplier_pricebook set unit = 'barre', unit_price_cents = 6000, estimate_unit_code = 'ml',
  estimate_units_per_purchase_unit = 6, purchase_rounding = 'ceil' where id = pg_temp.fx('price_existing');
select is(pg_temp.mw_json('engineer_1', pg_temp.mw_import_sql('tenant_a', jsonb_build_object('price_updates',
    jsonb_build_array((pg_temp.mw_payload()->'price_updates'->0) || '{"unit":"ml","unit_price_cents":1000}'::jsonb))))->>'error',
  'P0001 MERGEONE_WORKBOOK_CHANGED', 'N: the RPC refuses a change of purchase unit with a saved conversion');
select is((select jsonb_build_array(unit_price_cents, unit, estimate_units_per_purchase_unit)
    from public.supplier_pricebook where id = pg_temp.fx('price_existing')), '[6000, "barre", 6]'::jsonb,
  'N: the tariff keeps the price, unit and conversion of the complete bar');

select * from finish();
rollback;
