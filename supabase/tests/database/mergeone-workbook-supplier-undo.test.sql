-- One committed supplier reference for the two connections. Everything imported by the member rolls back.
-- Skip only tenant bootstrap here so this fixture owns no unrelated defaults.
begin;
set local session_replication_role = replica;
insert into public.tenants (id, name, slug) values ('c4b90000-0000-4000-8000-000000000010', 'Catalogue fictif', 'workbook-supplier-race');
set local session_replication_role = origin;
insert into public.suppliers (id, tenant_id, name) values ('c4b90000-0000-4000-8000-000000000020', 'c4b90000-0000-4000-8000-000000000010', 'Comptoir fictif');
insert into public.products (id, tenant_id, reference, designation, unit, unit_price_cents) values ('c4b90000-0000-4000-8000-000000000030', 'c4b90000-0000-4000-8000-000000000010', 'DEMO-30', 'Tube fictif', 'ml', 0);
insert into public.supplier_catalog_items (id, tenant_id, supplier_id, product_id, is_active) values
  ('c4b90000-0000-4000-8000-000000000040', 'c4b90000-0000-4000-8000-000000000010', 'c4b90000-0000-4000-8000-000000000020', 'c4b90000-0000-4000-8000-000000000030', false);
commit;

begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();
insert into auth.users (id, email, raw_user_meta_data) values
  ('c4b90000-0000-4000-8000-000000000001', 'workbook-undo@example.test', '{}'),
  ('c4b90000-0000-4000-8000-000000000002', 'workbook-collegue@example.test', '{}');
update public.tenant_memberships set is_default = false where user_id in
  ('c4b90000-0000-4000-8000-000000000001', 'c4b90000-0000-4000-8000-000000000002');
insert into public.tenant_memberships (user_id, tenant_id, role, is_default) values
  ('c4b90000-0000-4000-8000-000000000001', 'c4b90000-0000-4000-8000-000000000010', 'admin', true),
  ('c4b90000-0000-4000-8000-000000000002', 'c4b90000-0000-4000-8000-000000000010', 'engineer', true);
select dblink_connect('editor', format('host=%s port=%s dbname=%s user=postgres password=postgres',
  trim(split_part(current_setting('unix_socket_directories'), ',', 1)), current_setting('port'), current_database()));
select dblink_exec('editor', $$begin; update public.supplier_catalog_items set product_url = 'https://example.test/collegue'
  where id = 'c4b90000-0000-4000-8000-000000000040'$$);
create function pg_temp.workbook() returns jsonb language sql immutable as $$
  select '{"price_creates":[{"product_id":"c4b90000-0000-4000-8000-000000000030", "supplier_id":"c4b90000-0000-4000-8000-000000000020",
    "supplier_sku":"CT-30", "unit_price_cents":1000, "unit":"ml", "valid_from":"2026-12-01", "valid_to":"2027-05-01"}]}'::jsonb
$$;
set local role authenticated;
set local request.jwt.claim.sub = 'c4b90000-0000-4000-8000-000000000001';
set local lock_timeout = '200ms';
select throws_ok($$select public.start_mergeone_workbook_import(public.current_tenant_id(), 'test.xlsx', pg_temp.workbook())$$,
  '55P03', null, 'reading the before-image waits for the colleague editing the supplier reference');
reset role;
select dblink_exec('editor', 'commit');
select dblink_disconnect('editor');
-- A tariff already on the inactive reference is allowed to remain when undo restores that state.
insert into public.supplier_pricebook (tenant_id, supplier_catalog_item_id, supplier_id, product_id, unit_price_cents, valid_from, valid_to)
values ('c4b90000-0000-4000-8000-000000000010', 'c4b90000-0000-4000-8000-000000000040',
  'c4b90000-0000-4000-8000-000000000020', 'c4b90000-0000-4000-8000-000000000030', 800, '2026-10-01', '2027-03-01');
set local role authenticated;
create temporary table imported as select (public.import_mergeone_workbook_batch(public.current_tenant_id(), pg_temp.workbook())->>'batch_id')::uuid as id;
reset role;
select is((select template_changes#>'{supplier_items,0,before}' from public.catalogue_import_batches join imported using (id)),
  '{"is_active":false,"supplier_sku":null}'::jsonb, 'only the reactivation and previously empty supplier code belong to the import');
-- An old journal could have read an empty URL before the colleague's edit and has no after-image to verify it.
create temporary table current_journal as select id, template_changes from public.catalogue_import_batches join imported using (id);
update public.catalogue_import_batches as batch set template_changes = jsonb_set(batch.template_changes #- '{supplier_items,0,after}',
  '{supplier_items,0,before,product_url}', 'null') from imported where batch.id = imported.id;
set local role authenticated;
select is((select public.undo_mergeone_workbook_batch(id)->>'status' from imported), 'blocked', 'a legacy journal cannot erase an unattributed URL');
reset role;
select is((select product_url from public.supplier_catalog_items where id = 'c4b90000-0000-4000-8000-000000000040'),
  'https://example.test/collegue', 'the colleague retains the URL committed during import');
update public.catalogue_import_batches as batch set template_changes = journal.template_changes from current_journal as journal where batch.id = journal.id;
update public.supplier_catalog_items set is_active = false where id = 'c4b90000-0000-4000-8000-000000000040';
set local role authenticated;
select is((select public.undo_mergeone_workbook_batch(id)->>'status' from imported), 'blocked',
  'undo refuses a later edit to an imported field even when updated_at coincides');
reset role;
-- The test shares a transaction timestamp. Give this later edit a distinct version, as in a new transaction.
set local session_replication_role = replica;
update public.supplier_catalog_items set is_active = true, product_url = 'https://example.test/nouvelle', updated_at = now() + interval '1 minute'
where id = 'c4b90000-0000-4000-8000-000000000040';
set local session_replication_role = origin;
set local role authenticated;
set local request.jwt.claim.sub = 'c4b90000-0000-4000-8000-000000000002';
select is(public.bulk_create_supplier_prices(jsonb_set(pg_temp.workbook()->'price_creates', '{0,min_quantity}', '0.5'), public.current_tenant_id()),
  1, 'a colleague adds a second offer on the reactivated reference');
set local request.jwt.claim.sub = 'c4b90000-0000-4000-8000-000000000001';
create temporary table undo_with_later_price as select public.undo_mergeone_workbook_batch(id) as result from imported;
select is((select result->>'status' from undo_with_later_price), 'blocked', 'undo cannot hide a tariff added since reactivation');
select is((select result#>'{blockers,0,reasons}' from undo_with_later_price), '["supplier_data_added"]'::jsonb, 'undo identifies the later tariff');
select is((select count(*)::integer from public.kit_line_valid_tariffs(public.current_tenant_id(),
  'c4b90000-0000-4000-8000-000000000030', 'ml', 'EUR', '2026-12-10')), 2,
  'the imported offer and the colleague''s offer remain eligible for a kit line');
reset role;
delete from public.supplier_pricebook where supplier_catalog_item_id = 'c4b90000-0000-4000-8000-000000000040' and min_quantity = 0.5;
set local role authenticated;
select is((select public.undo_mergeone_workbook_batch(id)->>'status' from imported), 'done', 'a later URL edit allows undoing the reactivation');
reset role;
select results_eq($$select is_active, supplier_sku, product_url from public.supplier_catalog_items where id = 'c4b90000-0000-4000-8000-000000000040'$$,
  $$values (false, null::text, 'https://example.test/nouvelle'::text)$$, 'undo preserves the latest URL');
select results_eq($$select unit_price_cents from public.supplier_pricebook where supplier_catalog_item_id = 'c4b90000-0000-4000-8000-000000000040'$$,
  $$values (800)$$, 'only the tariff present before reactivation remains after undo');
select * from finish();
rollback;

begin;
delete from public.supplier_catalog_items where id = 'c4b90000-0000-4000-8000-000000000040';
delete from public.products where id = 'c4b90000-0000-4000-8000-000000000030';
delete from public.suppliers where id = 'c4b90000-0000-4000-8000-000000000020';
delete from public.audit_logs where tenant_id = 'c4b90000-0000-4000-8000-000000000010';
delete from public.tenants where id = 'c4b90000-0000-4000-8000-000000000010';
commit;
