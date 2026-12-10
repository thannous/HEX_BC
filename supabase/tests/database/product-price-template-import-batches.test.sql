-- History and undo of the « modèle produits et tarifs » (v3) import.
--
-- Covers 20261210034242_product_price_template_import_batches.sql and, in section P,
-- 20261210034243_catalogue_products_page_import_batch.sql and 20261210034244_catalogue_reference_price_filter.sql
-- (the banner's « compléter les M sans prix »: the import's articles without a reference price). Failure modes:
--   I  an import is not recorded, records the wrong counts, loses an overwritten value, or is recorded for a member
--      who may not import;
--   F  a record is written outside the transaction that started it, or a batch never finished becomes visible or
--      undoable;
--   A  an undo is run by a viewer, an engineer who did not import, or a member of another company;
--   B  an undo destroys later work: an article used or modified since, or a tariff modified since;
--   P  the catalogue page filtered on an import lists another article, or another company's, or « sans prix » counts
--      an imported article that has a reference price;
--   U  a clean undo leaves an article, a tariff or a supplier reference the import created, or does not restore
--      the article it updated; a second undo changes something; the workbook undo marks a template batch undone.
-- The whole file is one transaction, where now() never moves: fixtures that must look older than the import, and
-- edits that must look later, set updated_at with the triggers off. Fixtures rolled back.

begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.u(p_suffix text)
returns uuid
language sql
immutable
as $$
  select ('b3a70000-0000-4000-8000-' || lpad(p_suffix, 12, '0'))::uuid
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
    ('1', 'template-batches-admin-a@example.test'),
    ('2', 'template-batches-engineer-a1@example.test'),
    ('3', 'template-batches-engineer-a2@example.test'),
    ('4', 'template-batches-viewer-a@example.test'),
    ('5', 'template-batches-admin-b@example.test')
) as fixture(suffix, email);

create temporary table pt_fx (key text primary key, id uuid not null) on commit drop;

insert into pt_fx (key, id)
select case membership.user_id when pg_temp.u('1') then 'tenant_a' else 'tenant_b' end, membership.tenant_id
from public.tenant_memberships membership
where membership.user_id in (pg_temp.u('1'), pg_temp.u('5'))
  and membership.is_default
  and membership.role = 'admin';

insert into pt_fx (key, id) values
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
  select id from pt_fx where key = p_key
$$;

select is((select count(*)::integer from pt_fx where key in ('tenant_a', 'tenant_b')), 2,
  'fixture: owners 1 and 5 each administer their own personal tenant');

delete from public.tenant_memberships
where user_id in (pg_temp.fx('engineer_1'), pg_temp.fx('engineer_2'), pg_temp.fx('viewer'));

insert into public.tenant_memberships (id, tenant_id, user_id, role, is_default)
select pg_temp.u(fixture.suffix), pg_temp.fx('tenant_a'), pg_temp.fx(fixture.user_key), fixture.role, true
from (
  values
    ('21', 'engineer_1', 'engineer'::public.tenant_role),
    ('31', 'engineer_2', 'engineer'::public.tenant_role),
    ('41', 'viewer', 'viewer'::public.tenant_role)
) as fixture(suffix, user_key, role);

-- Runs one query as a signed-in member and returns its jsonb value, or {"error": "<sqlstate> <message>"}.
create function pg_temp.pt_json(p_user_key text, p_sql text)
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

-- Moves updated_at without the triggers: an older fixture, or a later edit.
create function pg_temp.pt_touch(p_table regclass, p_id uuid, p_updated_at timestamptz, p_set text default null)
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

insert into public.suppliers (id, tenant_id, name) values
  (pg_temp.u('a1'), pg_temp.fx('tenant_a'), 'Modèle Comptoir Démo');
insert into public.supply_types (id, tenant_id, code, name) values
  (pg_temp.u('d1'), pg_temp.fx('tenant_a'), 'MODELE_TUBE', 'Modèle Tube'),
  (pg_temp.u('d2'), pg_temp.fx('tenant_a'), 'MODELE_RACCORD', 'Modèle Raccord');
-- An article the admin created a day ago, which the file updates.
insert into public.products (id, tenant_id, reference, designation, material, unit, unit_price_cents, supply_type_id,
  created_by, updated_at)
values (pg_temp.u('101'), pg_temp.fx('tenant_a'), 'MOD-EXISTANT', 'Article existant', 'Acier', 'u', 1200,
  pg_temp.u('d1'), pg_temp.fx('admin_a'), now() - interval '1 day');

-- The rows the application sends for a file of two new articles, one update and three tariffs (one skipped).
create function pg_temp.pt_import_sql(p_tenant_key text, p_new_suffix text default '201', p_with_update boolean default true)
returns text
language plpgsql
stable
as $$
declare
  existing public.products%rowtype;
  product_rows jsonb;
  price_rows jsonb;
begin
  select * into strict existing from public.products where id = pg_temp.u('101');
  product_rows := jsonb_build_array(
    jsonb_build_object('id', pg_temp.u(p_new_suffix), 'reference', 'MOD-NEW-' || p_new_suffix, 'designation', 'Article créé 1',
      'unit', 'u', 'unit_price_cents', 500, 'is_new', true, 'is_active', true),
    jsonb_build_object('id', pg_temp.u(p_new_suffix || '1'), 'reference', 'MOD-NEW-' || p_new_suffix || '1',
      'designation', 'Article créé 2', 'unit', 'u', 'unit_price_cents', null, 'is_new', true, 'is_active', true)
  ) || case when p_with_update then jsonb_build_array(
    jsonb_build_object('id', existing.id, 'reference', existing.reference, 'expected_updated_at', existing.updated_at,
      'designation', 'Désignation importée', 'material', 'Inox', 'unit', 'ml', 'supply_type_id', pg_temp.u('d2'),
      'is_new', false, 'is_active', true)
  ) else '[]'::jsonb end;
  price_rows := jsonb_build_array(
    jsonb_build_object('supplier_id', pg_temp.u('a1'), 'supplier_name', 'Modèle Comptoir Démo',
      'product_id', pg_temp.u(p_new_suffix), 'product_reference', 'MOD-NEW-' || p_new_suffix,
      'currency', 'EUR', 'unit', 'u', 'unit_price_cents', 1234, 'min_quantity', 1)
  ) || case when p_with_update then jsonb_build_array(
    jsonb_build_object('supplier_id', pg_temp.u('a1'), 'supplier_name', 'Modèle Comptoir Démo',
      'product_id', existing.id, 'product_reference', existing.reference,
      'currency', 'EUR', 'unit', 'ml', 'unit_price_cents', 700, 'min_quantity', 1)
  ) else '[]'::jsonb end;
  return format(
    'select public.import_product_price_template_batch(%L, %L, %L, %L, %L, %L, %L)',
    product_rows, price_rows, pg_temp.fx(p_tenant_key), jsonb_array_length(price_rows), '[]',
    'catalogue-bible.xlsx', jsonb_array_length(price_rows) + 1
  );
end;
$$;

create function pg_temp.pt_undo_sql(p_batch uuid)
returns text
language sql
immutable
as $$
  select format('select public.undo_product_price_template_batch(%L)', p_batch)
$$;

create temporary table pt_out (key text primary key, value jsonb) on commit drop;

-- ---------------------------------------------------------------------------
-- I. Recording.
-- ---------------------------------------------------------------------------
select is(pg_temp.pt_json('viewer', pg_temp.pt_import_sql('tenant_a'))->>'error', '42501 CATALOGUE_IMPORT_EDITORS_ONLY',
  'I: a viewer cannot import, so no batch is opened');
select is(pg_temp.pt_json('admin_b', pg_temp.pt_import_sql('tenant_a'))->>'error', '42501 CATALOGUE_IMPORT_EDITORS_ONLY',
  'I: a member of another company cannot import into this one');

insert into pt_out values ('import', pg_temp.pt_json('admin_a', pg_temp.pt_import_sql('tenant_a')));
select is((select value - 'batch_id' from pt_out where key = 'import'),
  '{"created_products": 2, "updated_products": 1, "created_prices": 2, "skipped_prices": 0}'::jsonb,
  'I: the import answers as public.apply_product_price_template does');
select ok((select (value->>'batch_id') is not null from pt_out where key = 'import'), 'I: and names its batch');

create function pg_temp.pt_batch()
returns uuid
language sql
stable
as $$
  select (value->>'batch_id')::uuid from pt_out where key = 'import'
$$;

select is(
  (select jsonb_build_object('kind', kind, 'source_name', source_name, 'created_by', created_by, 'counts', template_counts)
   from public.catalogue_import_batches where id = pg_temp.pt_batch()),
  jsonb_build_object('kind', 'product_price_template', 'source_name', 'catalogue-bible.xlsx', 'created_by', pg_temp.fx('admin_a'),
    'counts', '{"created_products": 2, "updated_products": 1, "created_prices": 2, "skipped_prices": 1}'::jsonb),
  'I: the batch records its author, its file and its counts, the skipped tariffs of the file included');
select is(
  (select entry->'before' from public.catalogue_import_batches batch,
     jsonb_array_elements(batch.template_changes->'products') entry
   where batch.id = pg_temp.pt_batch() and (entry->>'id')::uuid = pg_temp.u('101')),
  jsonb_build_object('designation', 'Article existant', 'supply_type_id', pg_temp.u('d1'), 'product_type', null,
    'material', 'Acier', 'grade', null, 'dimensions', null, 'standard', null, 'unit', 'u', 'is_active', true),
  'I: the updated article''s overwritten values are recorded');
select is(
  (select jsonb_build_object(
     'created', (select count(*) from jsonb_array_elements(template_changes->'products') e where (e->>'created')::boolean),
     'prices', jsonb_array_length(template_changes->'prices'),
     'items', jsonb_array_length(template_changes->'supplier_items'))
   from public.catalogue_import_batches where id = pg_temp.pt_batch()),
  '{"created": 2, "prices": 2, "items": 2}'::jsonb,
  'I: the created articles, tariffs and supplier references are recorded');
select is(pg_temp.pt_json('viewer', format(
    'select to_jsonb(count(*)) from public.catalogue_import_batches where id = %L', pg_temp.pt_batch())),
  '1'::jsonb, 'I: members of the company read the batch');
select is(pg_temp.pt_json('admin_b', format(
    'select to_jsonb(count(*)) from public.catalogue_import_batches where id = %L', pg_temp.pt_batch())),
  '0'::jsonb, 'I: a member of another company does not');

-- ---------------------------------------------------------------------------
-- P. The catalogue page filters on an import (20261210034243_catalogue_products_page_import_batch.sql): the articles
--    it created or updated, of the active company only; with « sans prix », those that still have no supplier price.
-- ---------------------------------------------------------------------------
create function pg_temp.pt_page_sql(p_batch uuid, p_price_statuses text[] default '{}',
  p_reference_price_states text[] default '{}')
returns text
language sql
immutable
as $$
  select format(
    'select coalesce(jsonb_agg(page.reference order by page.reference), ''[]'') from public.catalogue_products_page('
      'p_sort => ''designation'', p_page => 1, p_size => 100, p_price_statuses => %L, p_import_batch_id => %L, '
      'p_reference_price_states => %L) page',
    p_price_statuses, p_batch, p_reference_price_states)
$$;

select is(pg_temp.pt_json('viewer', pg_temp.pt_page_sql(pg_temp.pt_batch())),
  '["MOD-EXISTANT", "MOD-NEW-201", "MOD-NEW-2011"]'::jsonb,
  'P: the page lists the articles the import created and updated, to any member');
select is(pg_temp.pt_json('viewer', pg_temp.pt_page_sql(pg_temp.pt_batch(), '{none}')),
  '["MOD-NEW-2011"]'::jsonb,
  'P: with « sans prix », only the imported articles without a supplier price');
select is(pg_temp.pt_json('viewer', pg_temp.pt_page_sql(pg_temp.pt_batch(), '{}', '{missing}')),
  '["MOD-NEW-2011"]'::jsonb,
  'P: « compléter les M sans prix » lists the imported articles without a reference price');
select is(pg_temp.pt_json('viewer', pg_temp.pt_page_sql(pg_temp.pt_batch(), '{}', '{set}')),
  '["MOD-EXISTANT", "MOD-NEW-201"]'::jsonb,
  'P: the imported articles with a reference price (12,00 € kept, 5,00 € imported) are not among them');
select ok(pg_temp.pt_json('viewer', pg_temp.pt_page_sql(null)) @> '["MOD-EXISTANT", "MOD-NEW-201", "MOD-NEW-2011"]'::jsonb,
  'P: without an import, the page lists the company''s articles as before');
select is(pg_temp.pt_json('admin_b', pg_temp.pt_page_sql(pg_temp.pt_batch())),
  '[]'::jsonb, 'P: another company''s import filters nothing in');

-- ---------------------------------------------------------------------------
-- F. The record cannot be forged.
-- ---------------------------------------------------------------------------
select is(pg_temp.pt_json('admin_a', format('select public.finish_product_price_template_import(%L, 0)', pg_temp.pt_batch()))->>'error',
  '55000 TEMPLATE_IMPORT_BATCH_NOT_RECORDING', 'F: a finished batch cannot be recorded again');
insert into pt_out values ('orphan', pg_temp.pt_json('admin_a', format(
  'select to_jsonb(public.start_product_price_template_import(%L, null, %L, %L))', pg_temp.fx('tenant_a'), '[]', '[]')));
select is(pg_temp.pt_json('engineer_1', format('select public.finish_product_price_template_import(%L, 0)',
    (select value #>> '{}' from pt_out where key = 'orphan')))->>'error',
  '55000 TEMPLATE_IMPORT_BATCH_NOT_RECORDING', 'F: nobody but its author records a started batch');
select is(pg_temp.pt_json('admin_a', pg_temp.pt_undo_sql((select (value #>> '{}')::uuid from pt_out where key = 'orphan')))->>'error',
  'P0002 CATALOGUE_IMPORT_BATCH_NOT_FOUND', 'F: a batch started and never finished cannot be undone');

-- ---------------------------------------------------------------------------
-- A. Who may undo.
-- ---------------------------------------------------------------------------
select is(pg_temp.pt_json('viewer', pg_temp.pt_undo_sql(pg_temp.pt_batch()))->>'error', '42501 CATALOGUE_IMPORT_UNDO_FORBIDDEN',
  'A: a viewer cannot undo');
select is(pg_temp.pt_json('engineer_2', pg_temp.pt_undo_sql(pg_temp.pt_batch()))->>'error', '42501 CATALOGUE_IMPORT_UNDO_FORBIDDEN',
  'A: an engineer cannot undo another member''s import');
select is(pg_temp.pt_json('admin_b', pg_temp.pt_undo_sql(pg_temp.pt_batch()))->>'error', 'P0002 CATALOGUE_IMPORT_BATCH_NOT_FOUND',
  'A: a member of another company does not find it');
select is(pg_temp.pt_json('admin_a', format('select public.undo_catalogue_import_batch(%L, 500)', pg_temp.pt_batch()))->>'error',
  '22023 CATALOGUE_IMPORT_UNDO_INVALID', 'U: the workbook undo refuses a template batch');
select is((select undo_started_at from public.catalogue_import_batches where id = pg_temp.pt_batch()), null,
  'U: and leaves it open');

-- ---------------------------------------------------------------------------
-- B. Later work blocks the undo, naming the articles, and nothing changes.
-- ---------------------------------------------------------------------------
insert into public.product_aliases (tenant_id, product_id, alias, alias_key)
select pg_temp.fx('tenant_a'), pg_temp.u('201'), 'Nom usuel', 'nom usuel';
select pg_temp.pt_touch('public.products', pg_temp.u('101'), now() + interval '1 minute', 'designation = ''Retouché''');

insert into pt_out values ('blocked', pg_temp.pt_json('admin_a', pg_temp.pt_undo_sql(pg_temp.pt_batch())));
select is((select value - 'blockers' from pt_out where key = 'blocked'),
  '{"status": "blocked", "blocked_count": 2}'::jsonb, 'B: an article used and an article modified since block the undo');
select is((select value->'blockers' from pt_out where key = 'blocked'),
  jsonb_build_array(
    jsonb_build_object('product_id', pg_temp.u('101'), 'reference', 'MOD-EXISTANT', 'designation', 'Retouché', 'reasons', '["modified"]'::jsonb),
    jsonb_build_object('product_id', pg_temp.u('201'), 'reference', 'MOD-NEW-201', 'designation', 'Article créé 1', 'reasons', '["used"]'::jsonb)
  ),
  'B: each blocking article is named with its reasons');
select is((select count(*)::integer from public.products where id in (pg_temp.u('201'), pg_temp.u('2011'))), 2,
  'B: a blocked undo deletes nothing');
select is((select undo_started_at from public.catalogue_import_batches where id = pg_temp.pt_batch()), null,
  'B: and leaves the batch open');

delete from public.product_aliases where product_id = pg_temp.u('201');
select pg_temp.pt_touch('public.products', pg_temp.u('101'),
  (select (entry->>'updated_at')::timestamptz from public.catalogue_import_batches batch,
     jsonb_array_elements(batch.template_changes->'products') entry
   where batch.id = pg_temp.pt_batch() and (entry->>'id')::uuid = pg_temp.u('101')),
  'designation = ''Désignation importée''');
select pg_temp.pt_touch('public.supplier_pricebook',
  (select id from public.supplier_pricebook where product_id = pg_temp.u('201')), now() + interval '1 minute');
select is((select value->'blockers'->0->'reasons' from (
    select pg_temp.pt_json('admin_a', pg_temp.pt_undo_sql(pg_temp.pt_batch())) as value) answer),
  '["price_modified"]'::jsonb, 'B: an imported tariff modified since blocks the undo');
select pg_temp.pt_touch('public.supplier_pricebook',
  (select id from public.supplier_pricebook where product_id = pg_temp.u('201')),
  (select (entry->>'updated_at')::timestamptz from public.catalogue_import_batches batch,
     jsonb_array_elements(batch.template_changes->'prices') entry
   where batch.id = pg_temp.pt_batch() and (entry->>'id')::uuid = (select id from public.supplier_pricebook where product_id = pg_temp.u('201'))));

-- ---------------------------------------------------------------------------
-- U. A clean undo.
-- ---------------------------------------------------------------------------
select is(pg_temp.pt_json('admin_a', pg_temp.pt_undo_sql(pg_temp.pt_batch())),
  '{"status": "done", "deleted_products": 2, "restored_products": 1, "deleted_prices": 2}'::jsonb,
  'U: the undo deletes the two articles and two tariffs it created and restores the updated article');
select is((select count(*)::integer from public.products where id in (pg_temp.u('201'), pg_temp.u('2011'))), 0,
  'U: the created articles are gone');
select is((select count(*)::integer from public.supplier_pricebook where supplier_id = pg_temp.u('a1')), 0,
  'U: the created tariffs are gone');
select is((select count(*)::integer from public.supplier_catalog_items where supplier_id = pg_temp.u('a1')), 0,
  'U: the supplier references the import created are gone');
select is((select row(designation, material, unit, supply_type_id, unit_price_cents)::text from public.products where id = pg_temp.u('101')),
  row('Article existant', 'Acier', 'u', pg_temp.u('d1'), 1200)::text,
  'U: the updated article has its previous values back, in integer cents');
select is((select (undone_at is not null and undone_by = pg_temp.fx('admin_a')) from public.catalogue_import_batches where id = pg_temp.pt_batch()),
  true, 'U: the batch is stamped undone, by whom');
select is(pg_temp.pt_json('admin_a', pg_temp.pt_undo_sql(pg_temp.pt_batch())),
  '{"status": "done", "deleted_products": 0, "restored_products": 0, "deleted_prices": 0}'::jsonb,
  'U: a second undo changes nothing');

-- An engineer undoes their own import of new articles.
insert into pt_out values ('engineer', pg_temp.pt_json('engineer_1', pg_temp.pt_import_sql('tenant_a', '301', false)));
select is((select value - 'batch_id' from pt_out where key = 'engineer'),
  '{"created_products": 2, "updated_products": 0, "created_prices": 1, "skipped_prices": 0}'::jsonb,
  'I: an engineer imports new articles as a batch');
select is(pg_temp.pt_json('engineer_1', pg_temp.pt_undo_sql((select (value->>'batch_id')::uuid from pt_out where key = 'engineer'))),
  '{"status": "done", "deleted_products": 2, "restored_products": 0, "deleted_prices": 1}'::jsonb,
  'A: the engineer who imported it undoes it');

select * from finish();
rollback;
