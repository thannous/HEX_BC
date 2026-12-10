-- History and undo of the « modèle produits et tarifs » (v3) import.
--
-- A confirmed template import becomes a row of public.catalogue_import_batches (kind 'product_price_template'), the
-- table the costing workbook imports already use: the same list, the same undo route, the same read policy. No new
-- table. What differs from a workbook batch:
-- - A template import also updates existing articles, and its articles are not drafts, so products.import_batch_id
--   ("created by this batch", set at insert by the workbook only) cannot describe it. The batch row itself records
--   what the import changed, in two new columns:
--     template_counts  {created_products, updated_products, created_prices, skipped_prices}: what the history shows;
--     template_changes {products: [{id, created, updated_at, before}], prices: [{id, updated_at}],
--                       supplier_items: [{id, created, updated_at, before}]}: what the undo removes or restores.
--   updated_at is each row's value right after the import: a different value means somebody changed it since.
--   before holds the fields the import overwrote (an article's designation, family, type, material, grade,
--   dimensions, standard, unit and state; a supplier reference's state, code and address).
-- - public.apply_product_price_template is not redefined here: public.import_product_price_template_batch calls it,
--   unchanged, between public.start_product_price_template_import (reads the rows the import will overwrite) and
--   public.finish_product_price_template_import (records what changed), in one transaction. Both are security
--   definer because members only read the batch table. They cannot be used to forge a record: start reads the
--   values from the database, and finish only accepts the batch started by the same transaction (its xact).
--   A batch started and never finished keeps template_counts null: the history hides it and nothing undoes it.
-- - public.undo_product_price_template_batch undoes the whole import or nothing. It refuses, naming the articles,
--   when the undo would destroy later work: an article modified since, used since (estimate, material request,
--   purchase order, DPGF link, usual name, packaging, validated reference price), given a supplier reference or a
--   tariff the import did not create, an imported tariff modified or chosen since, or an article the caller may
--   not edit. Otherwise it deletes the tariffs, supplier references and articles the import created and restores
--   the articles and references it updated. Integer cents only; estimate snapshots are not read or written.
-- - public.undo_catalogue_import_batch refuses a template batch (CATALOGUE_IMPORT_UNDO_INVALID): its pages walk
--   products.import_batch_id, which a template batch never stamps, and would mark it undone having done nothing.
--
-- Locks: start, apply and undo take the template advisory lock of the company (one template write at a time, as
-- apply already does). The undo then holds the batch row, the imported tariffs, the supplier references, then the
-- articles (by id), the order of the tariff and reference writers, before it reads anything it decides on.
-- Regression: supabase/tests/database/product-price-template-import-batches.test.sql.

begin;

do $preflight$
begin
  if to_regclass('public.catalogue_import_batches') is null
    or to_regprocedure('public.apply_product_price_template(jsonb, jsonb, uuid, integer, jsonb)') is null
    or to_regprocedure('public.undo_catalogue_import_batch(uuid, integer)') is null
    or to_regprocedure('public.can_edit_catalogue_record(uuid, uuid)') is null
  then
    raise exception 'TEMPLATE_IMPORT_BATCHES_PREREQUISITE_MISSING';
  end if;
end;
$preflight$;

-- ---------------------------------------------------------------------------
-- 1. A template import is a batch; its row records what it changed.
-- ---------------------------------------------------------------------------
alter table public.catalogue_import_batches
  drop constraint catalogue_import_batches_kind_check,
  add constraint catalogue_import_batches_kind_check
    check (kind in ('workbook_articles', 'workbook_supplier_references', 'product_price_template')),
  add column template_counts jsonb,
  add column template_changes jsonb,
  add constraint catalogue_import_batches_template_check check (
    (kind = 'product_price_template') = (template_changes is not null)
    and (template_counts is null or kind = 'product_price_template')
  );

comment on column public.catalogue_import_batches.template_counts is
  'Template imports only: {created_products, updated_products, created_prices, skipped_prices}. Null while public.import_product_price_template_batch has not finished the batch: such a batch is hidden and cannot be undone.';
comment on column public.catalogue_import_batches.template_changes is
  'Template imports only: {products: [{id, created, updated_at, before}], prices: [{id, updated_at}], supplier_items: [{id, created, updated_at, before}]}. updated_at is the row''s value right after the import; before holds the fields the import overwrote. Read by public.undo_product_price_template_batch and the catalogue filter by batch.';

-- The template's own lock key: one template write per company at a time (public.apply_product_price_template).
create function private.try_lock_product_price_template(p_tenant_id uuid)
returns boolean
language sql
volatile
set search_path = ''
as $$
  select pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('product_price_template'), pg_catalog.hashtext(p_tenant_id::text))
$$;

revoke all on function private.try_lock_product_price_template(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 2. Recording an import.
-- ---------------------------------------------------------------------------
create function public.start_product_price_template_import(
  p_tenant_id uuid,
  p_source_name text,
  p_product_rows jsonb,
  p_price_rows jsonb
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := (select auth.uid());
  active_tenant_id uuid := public.current_tenant_id();
  recording jsonb;
  created_batch_id uuid;
begin
  if actor_id is null or active_tenant_id is null or p_tenant_id is distinct from active_tenant_id
    or not public.has_tenant_role(active_tenant_id, array['admin'::public.tenant_role, 'engineer'::public.tenant_role])
  then
    raise exception using errcode = '42501', message = 'CATALOGUE_IMPORT_EDITORS_ONLY';
  end if;
  if pg_catalog.jsonb_typeof(p_product_rows) is distinct from 'array'
    or pg_catalog.jsonb_typeof(p_price_rows) is distinct from 'array'
    or pg_catalog.jsonb_array_length(p_product_rows) > 5000 or pg_catalog.jsonb_array_length(p_price_rows) > 5000
  then
    raise exception using errcode = '22023', message = 'Invalid catalogue template rows.';
  end if;
  -- Taken here so that no other template write lands between the read below and the import.
  if not private.try_lock_product_price_template(active_tenant_id) then
    raise exception 'TEMPLATE_IMPORT_BUSY';
  end if;

  -- The template lock does not stop a colleague's supplier-reference edit. Lock each reference before recording its
  -- values, and its article first so that a reference created meanwhile cannot pass for one the import created:
  -- an undo then never restores a value the colleague replaced.
  perform 1 from public.products as product
  where product.tenant_id = active_tenant_id and product.id in (
    select (price.value->>'product_id')::uuid
    from pg_catalog.jsonb_array_elements(p_price_rows) as price(value)
    where price.value->>'product_id' is not null and price.value->>'supplier_id' is not null
  ) order by product.id for update;

  with product_rows as (
    select (source.value->>'id')::uuid as id,
      coalesce((source.value->>'is_new')::boolean, false) as is_new,
      (source.value->>'expected_updated_at')::timestamptz as expected_updated_at
    from pg_catalog.jsonb_array_elements(p_product_rows) as source(value)
    where source.value->>'id' is not null
  ), overwritten as (
    select product.id, product.updated_at, row.expected_updated_at,
      pg_catalog.jsonb_build_object(
        'designation', product.designation, 'supply_type_id', product.supply_type_id,
        'product_type', product.product_type, 'material', product.material, 'grade', product.grade,
        'dimensions', product.dimensions, 'standard', product.standard, 'unit', product.unit,
        'is_active', product.is_active
      ) as before
    from product_rows as row
    join public.products as product on product.id = row.id and product.tenant_id = active_tenant_id
    where not row.is_new
  ), price_keys as (
    select distinct (price.value->>'product_id')::uuid as product_id, (price.value->>'supplier_id')::uuid as supplier_id,
      pg_catalog.upper(coalesce(nullif(price.value->>'currency', ''), 'EUR')) as currency,
      coalesce(nullif(price.value->>'valid_from', '')::date, current_date) as valid_from,
      coalesce(nullif(price.value->>'min_quantity', '')::numeric(12,3), 1) as min_quantity
    from pg_catalog.jsonb_array_elements(p_price_rows) as price(value)
    where price.value->>'product_id' is not null and price.value->>'supplier_id' is not null
  ), existing_items as materialized (
    select item.id, item.updated_at,
      pg_catalog.jsonb_build_object(
        'is_active', item.is_active, 'supplier_sku', item.supplier_sku, 'product_url', item.product_url
      ) as before
    from public.supplier_catalog_items as item
    where item.tenant_id = active_tenant_id
      and (item.product_id, item.supplier_id) in (select key.product_id, key.supplier_id from price_keys as key)
    order by item.product_id, item.supplier_id for update of item
  ), existing_prices as (
    select price.id
    from price_keys as key
    join public.supplier_catalog_items as item on item.tenant_id = active_tenant_id
      and item.product_id = key.product_id and item.supplier_id = key.supplier_id
    join public.supplier_pricebook as price on price.tenant_id = active_tenant_id
      and price.supplier_catalog_item_id = item.id and price.currency = key.currency
      and price.valid_from = key.valid_from and price.min_quantity = key.min_quantity
  )
  select pg_catalog.jsonb_build_object(
    'state', 'recording',
    'xact', pg_catalog.pg_current_xact_id()::text,
    'new_product_ids', coalesce((
      select pg_catalog.jsonb_agg(distinct row.id) from product_rows as row where row.is_new
    ), '[]'::jsonb),
    'updated_products', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', o.id, 'updated_at', o.updated_at, 'before', o.before))
      from overwritten as o
    ), '[]'::jsonb),
    'stale_products', (select pg_catalog.count(*) from overwritten as o where o.updated_at is distinct from o.expected_updated_at),
    'price_keys', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(key)) from price_keys as key), '[]'::jsonb),
    'existing_items', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', i.id, 'updated_at', i.updated_at, 'before', i.before))
      from existing_items as i
    ), '[]'::jsonb),
    'existing_price_ids', coalesce((select pg_catalog.jsonb_agg(p.id) from existing_prices as p), '[]'::jsonb)
  ) into recording;

  -- The preview read another version of an article: the import itself would refuse it.
  if (recording->>'stale_products')::integer > 0 then
    raise exception 'TEMPLATE_REFERENCE_LOST';
  end if;

  insert into public.catalogue_import_batches as batch (tenant_id, kind, source_name, created_by, template_changes)
  values (
    active_tenant_id, 'product_price_template',
    nullif(pg_catalog.btrim(pg_catalog.left(pg_catalog.btrim(p_source_name), 255)), ''), actor_id,
    recording - 'stale_products'
  )
  returning batch.id into created_batch_id;
  return created_batch_id;
end;
$$;

revoke all on function public.start_product_price_template_import(uuid, text, jsonb, jsonb) from public, anon;
grant execute on function public.start_product_price_template_import(uuid, text, jsonb, jsonb) to authenticated;

comment on function public.start_product_price_template_import(uuid, text, jsonb, jsonb) is
  'Called by public.import_product_price_template_batch before public.apply_product_price_template: an admin or an engineer of the active company (CATALOGUE_IMPORT_EDITORS_ONLY) opens a template batch, holding the template lock (TEMPLATE_IMPORT_BUSY), and records the current values of the articles and supplier references the import will overwrite. Refuses an article whose version is not the previewed one (TEMPLATE_REFERENCE_LOST).';

create function public.finish_product_price_template_import(p_batch_id uuid, p_skipped_prices integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  batch public.catalogue_import_batches%rowtype;
  changes jsonb;
  counts jsonb;
begin
  -- Only the batch this transaction started: a record is never written from values a caller supplies.
  select found.* into batch
  from public.catalogue_import_batches as found
  where found.id = p_batch_id
    and found.tenant_id = public.current_tenant_id()
    and found.kind = 'product_price_template'
    and found.created_by = (select auth.uid())
    and found.template_counts is null
    and found.template_changes->>'state' = 'recording'
    and found.template_changes->>'xact' = pg_catalog.pg_current_xact_id()::text
  for update;
  if not found then
    raise exception using errcode = '55000', message = 'TEMPLATE_IMPORT_BATCH_NOT_RECORDING';
  end if;

  with created_products as (
    select product.id, product.updated_at
    from public.products as product
    where product.tenant_id = batch.tenant_id
      and product.id in (select value::uuid from pg_catalog.jsonb_array_elements_text(batch.template_changes->'new_product_ids'))
  ), updated_products as (
    select product.id, product.updated_at, prior.before
    from pg_catalog.jsonb_to_recordset(batch.template_changes->'updated_products')
      as prior(id uuid, updated_at timestamptz, before jsonb)
    join public.products as product on product.id = prior.id and product.tenant_id = batch.tenant_id
    where product.updated_at is distinct from prior.updated_at
  ), price_keys as (
    select *
    from pg_catalog.jsonb_to_recordset(batch.template_changes->'price_keys')
      as key(product_id uuid, supplier_id uuid, currency text, valid_from date, min_quantity numeric)
  ), created_prices as (
    select distinct price.id, price.updated_at
    from price_keys as key
    join public.supplier_catalog_items as item on item.tenant_id = batch.tenant_id
      and item.product_id = key.product_id and item.supplier_id = key.supplier_id
    join public.supplier_pricebook as price on price.tenant_id = batch.tenant_id
      and price.supplier_catalog_item_id = item.id and price.currency = key.currency
      and price.valid_from = key.valid_from and price.min_quantity = key.min_quantity
    where price.id not in (
      select value::uuid from pg_catalog.jsonb_array_elements_text(batch.template_changes->'existing_price_ids')
    )
  ), items as (
    select item.id, item.updated_at, prior.id is null as created, prior.before
    from public.supplier_catalog_items as item
    left join pg_catalog.jsonb_to_recordset(batch.template_changes->'existing_items')
      as prior(id uuid, updated_at timestamptz, before jsonb) on prior.id = item.id
    where item.tenant_id = batch.tenant_id
      and (item.product_id, item.supplier_id) in (select key.product_id, key.supplier_id from price_keys as key)
      and (prior.id is null or item.updated_at is distinct from prior.updated_at)
  )
  select pg_catalog.jsonb_build_object(
    'products',
      coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', p.id, 'created', true, 'updated_at', p.updated_at, 'before', null) order by p.id) from created_products as p), '[]'::jsonb)
      || coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', p.id, 'created', false, 'updated_at', p.updated_at, 'before', p.before) order by p.id) from updated_products as p), '[]'::jsonb),
    'prices', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', p.id, 'updated_at', p.updated_at) order by p.id) from created_prices as p), '[]'::jsonb),
    'supplier_items', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', i.id, 'created', i.created, 'updated_at', i.updated_at, 'before', case when i.created then null else i.before end)
        order by i.id) from items as i), '[]'::jsonb)
  ) into changes;

  counts := pg_catalog.jsonb_build_object(
    'created_products', (select pg_catalog.count(*) from pg_catalog.jsonb_array_elements(changes->'products') as p where (p->>'created')::boolean),
    'updated_products', (select pg_catalog.count(*) from pg_catalog.jsonb_array_elements(changes->'products') as p where not (p->>'created')::boolean),
    'created_prices', pg_catalog.jsonb_array_length(changes->'prices'),
    'skipped_prices', greatest(coalesce(p_skipped_prices, 0), 0)
  );

  update public.catalogue_import_batches as found
  set template_changes = changes, template_counts = counts
  where found.id = batch.id;

  return counts || pg_catalog.jsonb_build_object('batch_id', batch.id);
end;
$$;

revoke all on function public.finish_product_price_template_import(uuid, integer) from public, anon;
grant execute on function public.finish_product_price_template_import(uuid, integer) to authenticated;

comment on function public.finish_product_price_template_import(uuid, integer) is
  'Called by public.import_product_price_template_batch after public.apply_product_price_template: records, on the batch the same transaction started (TEMPLATE_IMPORT_BATCH_NOT_RECORDING otherwise), the articles, supplier references and tariffs the import created or changed, and its counts. Returns the counts and batch_id.';

-- Security invoker: the import itself keeps running as the member, under the row policies.
create function public.import_product_price_template_batch(
  product_rows jsonb,
  price_rows jsonb,
  target_tenant_id uuid,
  expected_created_prices integer default null,
  expected_retained_prices jsonb default '[]'::jsonb,
  source_name text default null,
  file_price_count integer default null
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  batch_id uuid;
  applied jsonb;
  recorded jsonb;
begin
  batch_id := public.start_product_price_template_import(target_tenant_id, source_name, product_rows, price_rows);
  applied := public.apply_product_price_template(
    product_rows, price_rows, target_tenant_id, expected_created_prices, expected_retained_prices
  );
  recorded := public.finish_product_price_template_import(
    batch_id,
    coalesce(file_price_count, pg_catalog.jsonb_array_length(price_rows)) - coalesce((applied->>'created_prices')::integer, 0)
  );
  return applied || pg_catalog.jsonb_build_object('batch_id', recorded->'batch_id');
end;
$$;

revoke all on function public.import_product_price_template_batch(jsonb, jsonb, uuid, integer, jsonb, text, integer) from public, anon;
grant execute on function public.import_product_price_template_batch(jsonb, jsonb, uuid, integer, jsonb, text, integer) to authenticated;

comment on function public.import_product_price_template_batch(jsonb, jsonb, uuid, integer, jsonb, text, integer) is
  'public.apply_product_price_template (unchanged, same arguments) recorded as a catalogue import batch that public.undo_product_price_template_batch can undo. source_name is the file name; file_price_count the tariff rows of the file, for the skipped count. Returns the result of the import and batch_id.';

-- ---------------------------------------------------------------------------
-- 3. Undoing it, all or nothing.
-- ---------------------------------------------------------------------------
create function public.undo_product_price_template_batch(p_batch_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := (select auth.uid());
  active_tenant_id uuid := public.current_tenant_id();
  batch public.catalogue_import_batches%rowtype;
  blockers jsonb;
  deleted_products integer := 0;
  restored_products integer := 0;
  deleted_prices integer := 0;
begin
  if actor_id is null or active_tenant_id is null then
    raise exception using errcode = '42501', message = 'CATALOGUE_IMPORT_UNDO_FORBIDDEN';
  end if;

  -- Refuse unauthorized or invalid calls before they can wait on a writer.
  select found.created_by into batch.created_by
  from public.catalogue_import_batches as found
  where found.id = p_batch_id and found.tenant_id = active_tenant_id
    and found.kind = 'product_price_template' and found.template_counts is not null;
  if not found then
    raise exception using errcode = 'P0002', message = 'CATALOGUE_IMPORT_BATCH_NOT_FOUND';
  end if;
  if (
    public.has_tenant_role(active_tenant_id, array['admin'::public.tenant_role])
    or (batch.created_by = actor_id and public.has_tenant_role(active_tenant_id, array['engineer'::public.tenant_role]))
  ) is not true then
    raise exception using errcode = '42501', message = 'CATALOGUE_IMPORT_UNDO_FORBIDDEN';
  end if;

  if not private.try_lock_product_price_template(active_tenant_id) then
    raise exception 'TEMPLATE_IMPORT_BUSY';
  end if;

  select found.* into batch
  from public.catalogue_import_batches as found
  where found.id = p_batch_id and found.tenant_id = active_tenant_id
  for update;
  if batch.undone_at is not null then
    return pg_catalog.jsonb_build_object('status', 'done', 'deleted_products', 0, 'restored_products', 0, 'deleted_prices', 0);
  end if;

  -- Hold everything the undo writes before reading what it decides on: tariffs, references, then articles.
  perform 1 from public.supplier_pricebook as price
  where price.tenant_id = active_tenant_id
    and price.id in (select (entry->>'id')::uuid from pg_catalog.jsonb_array_elements(batch.template_changes->'prices') as entry)
  order by price.id
  for update of price;
  perform 1 from public.supplier_catalog_items as item
  where item.tenant_id = active_tenant_id
    and item.id in (select (entry->>'id')::uuid from pg_catalog.jsonb_array_elements(batch.template_changes->'supplier_items') as entry)
  order by item.product_id, item.id
  for update of item;
  perform 1 from public.products as product
  where product.tenant_id = active_tenant_id
    and product.id in (select (entry->>'id')::uuid from pg_catalog.jsonb_array_elements(batch.template_changes->'products') as entry)
  order by product.id
  for update of product;

  with recorded_products as (
    select entry.id, entry.created, entry.updated_at, entry.before
    from pg_catalog.jsonb_to_recordset(batch.template_changes->'products')
      as entry(id uuid, created boolean, updated_at timestamptz, before jsonb)
  ), recorded_prices as (
    select entry.id, entry.updated_at
    from pg_catalog.jsonb_to_recordset(batch.template_changes->'prices') as entry(id uuid, updated_at timestamptz)
  ), recorded_items as (
    select entry.id, entry.created, entry.updated_at
    from pg_catalog.jsonb_to_recordset(batch.template_changes->'supplier_items')
      as entry(id uuid, created boolean, updated_at timestamptz)
  ), product_reasons as (
    select product.id, product.reference, product.designation, reason.code
    from recorded_products as recorded
    join public.products as product on product.id = recorded.id and product.tenant_id = active_tenant_id
    cross join lateral (
      select 'forbidden' as code
      where not public.can_edit_catalogue_record(product.tenant_id, product.created_by)
      union all
      select 'modified' where product.updated_at is distinct from recorded.updated_at
      union all
      -- Used since the import: by anything, for an article it created; by a new line, for one it updated.
      select 'used' where exists (
        select 1 from public.estimate_items as line
        where line.product_id = product.id and (recorded.created or line.created_at >= batch.created_at)
      ) or exists (
        select 1 from public.material_request_lines as line
        where line.product_id = product.id and (recorded.created or line.created_at >= batch.created_at)
      ) or exists (
        select 1 from public.purchase_order_items as line
        where line.product_id = product.id and (recorded.created or line.created_at >= batch.created_at)
      ) or exists (
        select 1 from public.dpgf_catalogue_links as link
        where link.product_id = product.id and (recorded.created or link.created_at >= batch.created_at)
      ) or (recorded.created and (
        exists (select 1 from public.product_aliases as alias where alias.product_id = product.id)
        or exists (select 1 from public.product_packagings as packaging where packaging.product_id = product.id)
        or exists (select 1 from public.product_reference_price_validations as validation where validation.product_id = product.id)
        or exists (select 1 from public.product_reference_price_withdrawals as withdrawal where withdrawal.product_id = product.id)
      ))
      union all
      select 'supplier_data_added' where recorded.created and (
        exists (
          select 1 from public.supplier_catalog_items as item
          where item.product_id = product.id and item.id not in (select recorded_items.id from recorded_items)
        ) or exists (
          select 1 from public.supplier_pricebook as price
          where price.product_id = product.id and price.id not in (select recorded_prices.id from recorded_prices)
        )
      )
      union all
      -- Its unit comes back: sale packagings are expressed in the current one.
      select 'packagings' where not recorded.created
        and recorded.before->>'unit' is distinct from product.unit
        and exists (select 1 from public.product_packagings as packaging where packaging.product_id = product.id)
    ) as reason
  ), price_reasons as (
    select product.id, product.reference, product.designation, reason.code
    from recorded_prices as recorded
    join public.supplier_pricebook as price on price.id = recorded.id and price.tenant_id = active_tenant_id
    join public.products as product on product.id = price.product_id
    cross join lateral (
      select 'price_modified' as code where price.updated_at is distinct from recorded.updated_at
      union all
      select 'price_used' where exists (
        select 1 from public.estimate_items as line where line.selected_supplier_price_id = price.id
      ) or exists (
        select 1 from public.purchase_order_items as line where line.source_selected_supplier_price_id = price.id
      ) or exists (
        select 1 from public.dpgf_catalogue_links as link where link.supplier_price_id = price.id
      )
    ) as reason
  ), item_reasons as (
    select product.id, product.reference, product.designation, reason.code
    from recorded_items as recorded
    join public.supplier_catalog_items as item on item.id = recorded.id and item.tenant_id = active_tenant_id
    join public.products as product on product.id = item.product_id
    cross join lateral (
      select 'modified' as code where item.updated_at is distinct from recorded.updated_at
      union all
      select 'supplier_data_added' where recorded.created and exists (
        select 1 from public.supplier_pricebook as price
        where price.supplier_catalog_item_id = item.id and price.id not in (select recorded_prices.id from recorded_prices)
      )
    ) as reason
  ), reasons as (
    select * from product_reasons union select * from price_reasons union select * from item_reasons
  ), by_article as (
    select reasons.id, reasons.reference, reasons.designation,
      pg_catalog.array_agg(distinct reasons.code order by reasons.code) as codes
    from reasons
    group by reasons.id, reasons.reference, reasons.designation
  )
  select pg_catalog.jsonb_build_object(
    'count', (select pg_catalog.count(*) from by_article),
    'items', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'product_id', listed.id, 'reference', listed.reference, 'designation', listed.designation, 'reasons', listed.codes
      ) order by listed.reference nulls last, listed.id)
      from (select * from by_article order by by_article.reference nulls last, by_article.id limit 20) as listed
    ), '[]'::jsonb)
  ) into blockers;

  if (blockers->>'count')::integer > 0 then
    return pg_catalog.jsonb_build_object(
      'status', 'blocked', 'blocked_count', (blockers->>'count')::integer, 'blockers', blockers->'items'
    );
  end if;

  begin
    delete from public.supplier_pricebook as price
    where price.tenant_id = active_tenant_id
      and price.id in (select (entry->>'id')::uuid from pg_catalog.jsonb_array_elements(batch.template_changes->'prices') as entry);
    get diagnostics deleted_prices = row_count;

    delete from public.supplier_catalog_items as item
    where item.tenant_id = active_tenant_id
      and item.id in (
        select (entry->>'id')::uuid from pg_catalog.jsonb_array_elements(batch.template_changes->'supplier_items') as entry
        where (entry->>'created')::boolean
      );

    update public.supplier_catalog_items as item
    set is_active = (prior.before->>'is_active')::boolean,
      supplier_sku = prior.before->>'supplier_sku',
      product_url = prior.before->>'product_url'
    from pg_catalog.jsonb_to_recordset(batch.template_changes->'supplier_items')
      as prior(id uuid, created boolean, before jsonb)
    where item.id = prior.id and item.tenant_id = active_tenant_id and not prior.created
      and (item.is_active, item.supplier_sku, item.product_url) is distinct from
        ((prior.before->>'is_active')::boolean, prior.before->>'supplier_sku', prior.before->>'product_url');

    delete from public.products as product
    where product.tenant_id = active_tenant_id
      and product.id in (
        select (entry->>'id')::uuid from pg_catalog.jsonb_array_elements(batch.template_changes->'products') as entry
        where (entry->>'created')::boolean
      );
    get diagnostics deleted_products = row_count;

    update public.products as product
    set designation = prior.before->>'designation',
      supply_type_id = (prior.before->>'supply_type_id')::uuid,
      product_type = prior.before->>'product_type',
      material = prior.before->>'material',
      grade = prior.before->>'grade',
      dimensions = prior.before->>'dimensions',
      standard = prior.before->>'standard',
      unit = prior.before->>'unit',
      is_active = (prior.before->>'is_active')::boolean
    from pg_catalog.jsonb_to_recordset(batch.template_changes->'products')
      as prior(id uuid, created boolean, before jsonb)
    where product.id = prior.id and product.tenant_id = active_tenant_id and not prior.created;
    get diagnostics restored_products = row_count;
  exception
    -- A link the checks above do not name still protects a row: nothing is undone.
    when foreign_key_violation or restrict_violation then
      return pg_catalog.jsonb_build_object('status', 'blocked', 'blocked_count', 0, 'blockers', '[]'::jsonb);
  end;

  update public.catalogue_import_batches as found
  set undo_started_at = pg_catalog.now(), undone_at = pg_catalog.now(), undone_by = actor_id
  where found.id = batch.id;

  return pg_catalog.jsonb_build_object(
    'status', 'done',
    'deleted_products', deleted_products,
    'restored_products', restored_products,
    'deleted_prices', deleted_prices
  );
end;
$$;

revoke all on function public.undo_product_price_template_batch(uuid) from public, anon;
grant execute on function public.undo_product_price_template_batch(uuid) to authenticated;

comment on function public.undo_product_price_template_batch(uuid) is
  'An admin of the active company, or the engineer who imported it (CATALOGUE_IMPORT_UNDO_FORBIDDEN), undoes a template import as a whole, holding the template lock (TEMPLATE_IMPORT_BUSY). Returns {status: done, deleted_products, restored_products, deleted_prices}, or {status: blocked, blocked_count, blockers: up to 20 [{product_id, reference, designation, reasons}]} and changes nothing. Reasons: forbidden, modified, used, supplier_data_added, packagings, price_modified, price_used.';

-- ---------------------------------------------------------------------------
-- 4. The workbook undo does not walk a template batch. Body from 20261126100842; the kind check is new.
-- ---------------------------------------------------------------------------
create or replace function public.undo_catalogue_import_batch(
  p_batch_id uuid,
  p_limit integer default 500
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := (select auth.uid());
  active_tenant_id uuid := public.current_tenant_id();
  batch public.catalogue_import_batches%rowtype;
  candidate_id uuid;
  page_ids uuid[];
  removable_ids uuid[];
  last_id uuid;
  has_more boolean := false;
  deleted_count integer := 0;
  kept_count integer := 0;
begin
  if actor_id is null or active_tenant_id is null then
    raise exception using errcode = '42501', message = 'CATALOGUE_IMPORT_UNDO_FORBIDDEN';
  end if;

  -- Refuse unauthorized or invalid calls before they can wait on a writer.
  select found_batch.created_by, found_batch.kind into batch.created_by, batch.kind
  from public.catalogue_import_batches found_batch
  where found_batch.id = p_batch_id and found_batch.tenant_id = active_tenant_id;
  if not found then
    raise exception using errcode = 'P0002', message = 'CATALOGUE_IMPORT_BATCH_NOT_FOUND';
  end if;
  -- A template batch stamps no article: public.undo_product_price_template_batch undoes it.
  if batch.kind = 'product_price_template' then
    raise exception using errcode = '22023', message = 'CATALOGUE_IMPORT_UNDO_INVALID',
      hint = 'public.undo_product_price_template_batch undoes a template import.';
  end if;
  if (
    public.has_tenant_role(active_tenant_id, array['admin'::public.tenant_role])
    or (
      batch.created_by = actor_id
      and public.has_tenant_role(active_tenant_id, array['engineer'::public.tenant_role])
    )
  ) is not true then
    raise exception using errcode = '42501', message = 'CATALOGUE_IMPORT_UNDO_FORBIDDEN';
  end if;
  if p_limit is null or p_limit not between 1 and 500 then
    raise exception using errcode = '22023', message = 'CATALOGUE_IMPORT_UNDO_INVALID';
  end if;

  -- Serialize undo pages and wait for in-flight article chunks. The locked row may have lost its author.
  select found_batch.* into batch
  from public.catalogue_import_batches found_batch
  where found_batch.id = p_batch_id and found_batch.tenant_id = active_tenant_id
  for update;
  if not found then
    raise exception using errcode = 'P0002', message = 'CATALOGUE_IMPORT_BATCH_NOT_FOUND';
  end if;
  if (
    public.has_tenant_role(active_tenant_id, array['admin'::public.tenant_role])
    or (
      batch.created_by = actor_id
      and public.has_tenant_role(active_tenant_id, array['engineer'::public.tenant_role])
    )
  ) is not true then
    raise exception using errcode = '42501', message = 'CATALOGUE_IMPORT_UNDO_FORBIDDEN';
  end if;

  if batch.undone_at is not null then
    return pg_catalog.jsonb_build_object('deleted', 0, 'kept', 0, 'done', true);
  end if;
  if batch.undo_started_at is null then
    update public.catalogue_import_batches found_batch
    set undo_started_at = pg_catalog.now()
    where found_batch.id = batch.id;
  end if;

  if batch.kind = 'workbook_supplier_references' then
    select coalesce(pg_catalog.array_agg(page.id order by page.id), '{}'::uuid[]) into page_ids
    from (
      select item.id
      from public.supplier_catalog_items item
      where item.tenant_id = batch.tenant_id and item.import_batch_id = batch.id
        and (batch.undo_cursor is null or item.id > batch.undo_cursor)
      order by item.id
      limit p_limit
    ) page;

    if pg_catalog.cardinality(page_ids) > 0 then
      last_id := page_ids[pg_catalog.cardinality(page_ids)];

      -- Still pending and never priced: nobody used them. Held in the order of every writer of references.
      select coalesce(pg_catalog.array_agg(locked.id), '{}'::uuid[]) into removable_ids
      from (
        select item.id
        from public.supplier_catalog_items item
        where item.id = any(page_ids)
          and item.reference_needs_review
          and not exists (
            select 1 from public.supplier_pricebook price where price.supplier_catalog_item_id = item.id
          )
        order by item.product_id, item.id
        for update of item
      ) locked;

      if pg_catalog.cardinality(removable_ids) > 0 then
        perform 1
        from public.products product
        where product.id in (
          select item.product_id from public.supplier_catalog_items item where item.id = any(removable_ids)
        )
        order by product.id
        for update of product;

        -- Read the locked articles' authors and ask the permission helper once per distinct author.
        with candidates as materialized (
          select item.id, product.created_by
          from public.supplier_catalog_items item
          join public.products product on product.id = item.product_id and product.tenant_id = item.tenant_id
          where item.id = any(removable_ids)
            and not exists (
              select 1 from public.supplier_pricebook price where price.supplier_catalog_item_id = item.id
            )
        ), authors as materialized (
          select distinct candidates.created_by from candidates
        ), editable_authors as materialized (
          select authors.created_by
          from authors
          where public.can_edit_catalogue_record(active_tenant_id, authors.created_by)
        )
        delete from public.supplier_catalog_items item
        using candidates
        where item.id = candidates.id
          and exists (
            select 1 from editable_authors
            where editable_authors.created_by is not distinct from candidates.created_by
          );
        get diagnostics deleted_count = row_count;
      end if;
      kept_count := pg_catalog.cardinality(page_ids) - deleted_count;

      has_more := exists (
        select 1 from public.supplier_catalog_items item
        where item.tenant_id = batch.tenant_id and item.import_batch_id = batch.id and item.id > last_id
      );
    end if;
  else
    for candidate_id in
      select product.id
      from public.products product
      where product.tenant_id = batch.tenant_id and product.import_batch_id = batch.id
        and (batch.undo_cursor is null or product.id > batch.undo_cursor)
      order by product.id
      limit p_limit
    loop
      last_id := candidate_id;

      -- One article at a time: what protects one must not keep the others. Its pending references are held
      -- before the article itself (the order of every writer of references), and go with it or stay with it.
      begin
        removable_ids := array(
          select item.id
          from public.supplier_catalog_items item
          where item.product_id = candidate_id
            and item.reference_needs_review
            and not exists (
              select 1 from public.supplier_pricebook price where price.supplier_catalog_item_id = item.id
            )
          order by item.id
          for update of item
        );

        perform 1
        from public.products product
        where product.id = candidate_id
        for update of product;

        -- A fresh snapshot after locking the article sees every link committed while we waited for it.
        -- New links must now wait for the article lock before their foreign keys can be checked.
        perform 1
        from public.products product
        where product.id = candidate_id
          and product.tenant_id = active_tenant_id
          and product.import_batch_id = batch.id
          and product.catalogue_status = 'draft'
          and not product.created_from_material_request
          and public.can_edit_catalogue_record(product.tenant_id, product.created_by)
          and not exists (select 1 from public.estimate_items line where line.product_id = product.id)
          and not exists (select 1 from public.material_request_lines line where line.product_id = product.id)
          and not exists (select 1 from public.purchase_order_items line where line.product_id = product.id)
          and not exists (select 1 from public.dpgf_catalogue_links link where link.product_id = product.id)
          and not exists (select 1 from public.product_aliases usual_name where usual_name.product_id = product.id)
          and not exists (select 1 from public.product_packagings packaging where packaging.product_id = product.id);

        -- A fresh read without row locks sees references that were outside the capture. Deleting the article
        -- would let its foreign key seek a reference lock in the reverse order of a concurrent review.
        if not found or exists (
          select 1 from public.supplier_catalog_items item
          where item.product_id = candidate_id and not (item.id = any(removable_ids))
        ) then
          -- Roll back this article's subtransaction to release its locks before waiting on another article.
          raise sqlstate 'P0711' using message = 'CATALOGUE_IMPORT_UNDO_KEEP_ARTICLE';
        end if;

        delete from public.supplier_catalog_items item where item.id = any(removable_ids);
        delete from public.products product where product.id = candidate_id;
        deleted_count := deleted_count + 1;
      exception
        -- Keep the draft if a constraint still protects it (for example, a validated reference price).
        -- PostgreSQL 18 reports ON DELETE RESTRICT with its own code.
        when sqlstate 'P0711' or foreign_key_violation or restrict_violation then
          kept_count := kept_count + 1;
      end;
    end loop;

    if last_id is not null then
      has_more := exists (
        select 1 from public.products product
        where product.tenant_id = batch.tenant_id and product.import_batch_id = batch.id and product.id > last_id
      );
    end if;
  end if;

  update public.catalogue_import_batches found_batch
  set undo_cursor = coalesce(last_id, batch.undo_cursor),
      undone_at = case when not has_more then pg_catalog.now() end,
      undone_by = case when not has_more then actor_id end
  where found_batch.id = batch.id;

  return pg_catalog.jsonb_build_object(
    'deleted', deleted_count,
    'kept', kept_count,
    'done', not has_more
  );
end;
$$;

commit;
