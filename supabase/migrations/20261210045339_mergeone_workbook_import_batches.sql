-- Re-import of the MergeOne workbook (« classeur MergeOne », template 4.0): articles, supplier tariffs and kits
-- (ouvrages of the library), applied as a whole and undone as a whole.
--
-- A confirmed import becomes a row of public.catalogue_import_batches of the new kind 'mergeone_workbook', in the
-- history that already lists the costing workbook and the products and prices template imports: same read policy,
-- same undo route. Like a template batch, the row records what the import changed in template_counts and
-- template_changes (no new table, no new column):
--   template_counts  {created_products, updated_products, created_prices, updated_prices, created_kits, updated_kits};
--   template_changes {products: [{id, created, updated_at, before}], prices: [{id, created, updated_at, before}],
--                     supplier_items: [{id, created, updated_at, before, after, prior_price_ids?}], kits: [{id, created, updated_at, before}]}.
--   updated_at is the row's value right after the import; before is what the import overwrote: an article's
--   designation, family, type, material, grade, dimensions, standard, unit and state; a tariff's price, unit,
--   currency, minimum quantity, validity, comment and state; a kit's name, code, unit, description and, when its
--   composition was rewritten, its lines and sub-ouvrages. On an existing supplier reference the journal holds
--   before and after values for each changed field among is_active, supplier_sku and product_url. For a reactivation
--   it also records the IDs of tariffs that were already attached while the reference was inactive.
--   An article's reference price is never written on an existing article (see apply below): it has no before.
--
-- Write path. public.import_mergeone_workbook_batch (security invoker) runs, in one transaction:
-- 1. public.start_mergeone_workbook_import (definer): an admin or an engineer of the active company opens the batch,
--    holding the company's template lock (one catalogue template write at a time, shared with the v3 template), and
--    reads from the database the current values of every row the payload will overwrite. A row of another company,
--    unknown, or no longer at the previewed version refuses the import (MERGEONE_WORKBOOK_CHANGED); an id the payload
--    calls new that already exists too. Supplier references are locked from their before-image through the write.
--    A caller never supplies a before-image.
-- 2. public.apply_mergeone_workbook (invoker, under the member's row policies): creates and updates the articles
--    (an existing article keeps its reference price: the price is validated on the article, never by an import),
--    creates tariffs through public.bulk_create_supplier_prices (as the v3 template), updates tariffs (a converted
--    tariff keeps its purchase unit), creates and updates kits and rewrites a kit's composition through
--    public.replace_estimate_assembly_contents (the ouvrage
--    editor's write path, so a linked line keeps following its article's reference price). Every count is checked:
--    a mismatch is MERGEONE_WORKBOOK_CHANGED and nothing is written.
-- 3. public.finish_mergeone_workbook_import (definer): only for the batch the same transaction started (its xact),
--    records the rows created and changed as the database holds them, and the counts.
-- public.undo_mergeone_workbook_batch (definer) restores the whole batch atomically. It checks row versions,
-- later usage and article edit rights. For an existing supplier reference it compares the changed fields under a
-- row lock and restores only those fields. An older journal without after-values can pass only if nothing needs restoring on that reference.
-- Integer cents only; estimate snapshots are neither read nor written.
--
-- Tenant scope: every function compares the target company with public.current_tenant_id() and filters every row on
-- it; ids of another company are never matched (they count as unknown).
-- Regressions: supabase/tests/database/mergeone-workbook-{import-batches,supplier-undo}.test.sql.

begin;

do $preflight$
begin
  if to_regclass('public.catalogue_import_batches') is null
    or to_regprocedure('private.try_lock_product_price_template(uuid)') is null
    or to_regprocedure('public.bulk_create_supplier_prices(jsonb, uuid)') is null
    or to_regprocedure('public.replace_estimate_assembly_contents(uuid, jsonb, jsonb)') is null
    or to_regprocedure('public.can_edit_catalogue_record(uuid, uuid)') is null
    or not exists (
      select 1 from pg_catalog.pg_attribute
      where attrelid = 'public.estimate_assembly_items'::regclass and attname = 'product_id' and not attisdropped
    )
  then
    raise exception 'MERGEONE_WORKBOOK_PREREQUISITE_MISSING';
  end if;
end;
$preflight$;

-- ---------------------------------------------------------------------------
-- 1. The new kind of batch.
-- ---------------------------------------------------------------------------
alter table public.catalogue_import_batches
  drop constraint catalogue_import_batches_kind_check,
  add constraint catalogue_import_batches_kind_check
    check (kind in ('workbook_articles', 'workbook_supplier_references', 'product_price_template', 'mergeone_workbook')),
  drop constraint catalogue_import_batches_template_check,
  add constraint catalogue_import_batches_template_check check (
    (kind in ('product_price_template', 'mergeone_workbook')) = (template_changes is not null)
    and (template_counts is null or kind in ('product_price_template', 'mergeone_workbook'))
  );

comment on column public.catalogue_import_batches.template_counts is
  'Template and MergeOne workbook imports only. Template: {created_products, updated_products, created_prices, skipped_prices}. MergeOne workbook: {created_products, updated_products, created_prices, updated_prices, created_kits, updated_kits}. Null while the import has not finished the batch: such a batch is hidden and cannot be undone.';
comment on column public.catalogue_import_batches.template_changes is
  'Template and MergeOne workbook imports only: the rows the import created or changed, each with its updated_at right after the import and, for a change, the values it overwrote (before). Read by public.undo_product_price_template_batch and public.undo_mergeone_workbook_batch.';

-- ---------------------------------------------------------------------------
-- 2. Recording an import.
-- ---------------------------------------------------------------------------
create or replace function public.start_mergeone_workbook_import(p_tenant_id uuid, p_source_name text, p_payload jsonb)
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
  problems integer;
begin
  if actor_id is null or active_tenant_id is null or p_tenant_id is distinct from active_tenant_id
    or not public.has_tenant_role(active_tenant_id, array['admin'::public.tenant_role, 'engineer'::public.tenant_role])
  then
    raise exception using errcode = '42501', message = 'CATALOGUE_IMPORT_EDITORS_ONLY';
  end if;
  if pg_catalog.jsonb_typeof(p_payload) is distinct from 'object'
    or pg_catalog.jsonb_typeof(coalesce(p_payload->'products', '[]')) is distinct from 'array'
    or pg_catalog.jsonb_typeof(coalesce(p_payload->'price_creates', '[]')) is distinct from 'array'
    or pg_catalog.jsonb_typeof(coalesce(p_payload->'price_updates', '[]')) is distinct from 'array'
    or pg_catalog.jsonb_typeof(coalesce(p_payload->'kits', '[]')) is distinct from 'array'
    or pg_catalog.jsonb_array_length(coalesce(p_payload->'products', '[]')) > 5000
    or pg_catalog.jsonb_array_length(coalesce(p_payload->'price_creates', '[]'))
      + pg_catalog.jsonb_array_length(coalesce(p_payload->'price_updates', '[]')) > 5000
    or pg_catalog.jsonb_array_length(coalesce(p_payload->'kits', '[]')) > 5000
  then
    raise exception using errcode = '22023', message = 'Invalid MergeOne workbook payload.';
  end if;
  if not private.try_lock_product_price_template(active_tenant_id) then
    raise exception 'TEMPLATE_IMPORT_BUSY';
  end if;

  -- Every row the payload overwrites is this company's, at the previewed version; every new id is free.
  with product_rows as (
    select row.id, coalesce(row.is_new, false) as is_new, row.expected_updated_at
    from pg_catalog.jsonb_to_recordset(coalesce(p_payload->'products', '[]'))
      as row(id uuid, is_new boolean, expected_updated_at timestamptz)
  ), price_rows as (
    select row.id, row.expected_updated_at
    from pg_catalog.jsonb_to_recordset(coalesce(p_payload->'price_updates', '[]'))
      as row(id uuid, expected_updated_at timestamptz)
  ), kit_rows as (
    select row.id, coalesce(row.is_new, false) as is_new, row.expected_updated_at
    from pg_catalog.jsonb_to_recordset(coalesce(p_payload->'kits', '[]'))
      as row(id uuid, is_new boolean, expected_updated_at timestamptz)
  )
  select
    (select pg_catalog.count(*) from product_rows as row
      left join public.products as product on product.id = row.id and product.tenant_id = active_tenant_id
      where row.id is null
        or (row.is_new and exists (select 1 from public.products as taken where taken.id = row.id))
        or (not row.is_new and (product.id is null or product.updated_at is distinct from row.expected_updated_at)))
    + (select pg_catalog.count(*) from price_rows as row
      left join public.supplier_pricebook as price on price.id = row.id and price.tenant_id = active_tenant_id
      where price.id is null or price.updated_at is distinct from row.expected_updated_at)
    + (select pg_catalog.count(*) from kit_rows as row
      left join public.estimate_assemblies as kit on kit.id = row.id and kit.tenant_id = active_tenant_id
      where row.id is null
        or (row.is_new and exists (select 1 from public.estimate_assemblies as taken where taken.id = row.id))
        or (not row.is_new and (kit.id is null or kit.updated_at is distinct from row.expected_updated_at)))
  into problems;
  if problems > 0 then
    raise exception 'MERGEONE_WORKBOOK_CHANGED';
  end if;

  -- A new reference needs a foreign-key lock on its product. Lock the parents first so a reference
  -- inserted concurrently cannot appear between the before-image and the tariff upsert as our own creation.
  perform 1 from public.products as product
  where product.tenant_id = active_tenant_id and product.id in (
    select row.product_id from pg_catalog.jsonb_to_recordset(coalesce(p_payload->'price_creates', '[]')) as row(product_id uuid)
  ) order by product.id for update;

  with product_rows as (
    select row.id, coalesce(row.is_new, false) as is_new
    from pg_catalog.jsonb_to_recordset(coalesce(p_payload->'products', '[]')) as row(id uuid, is_new boolean)
  ), price_keys as (
    select distinct (price.value->>'product_id')::uuid as product_id, (price.value->>'supplier_id')::uuid as supplier_id,
      pg_catalog.upper(coalesce(nullif(price.value->>'currency', ''), 'EUR')) as currency,
      coalesce(nullif(price.value->>'valid_from', '')::date, current_date) as valid_from,
      coalesce(nullif(price.value->>'min_quantity', '')::numeric(12,3), 1) as min_quantity
    from pg_catalog.jsonb_array_elements(coalesce(p_payload->'price_creates', '[]')) as price(value)
  ), locked_items as materialized (
    select item.id, item.is_active, item.supplier_sku, item.product_url
    from public.supplier_catalog_items as item
    where item.tenant_id = active_tenant_id
      and (item.product_id, item.supplier_id) in (select key.product_id, key.supplier_id from price_keys as key)
    order by item.product_id, item.supplier_id for update of item
  ), kit_rows as (
    select row.id, coalesce(row.is_new, false) as is_new, coalesce(row.replace_contents, false) as replace_contents
    from pg_catalog.jsonb_to_recordset(coalesce(p_payload->'kits', '[]')) as row(id uuid, is_new boolean, replace_contents boolean)
  )
  select pg_catalog.jsonb_build_object(
    'state', 'recording',
    'xact', pg_catalog.pg_current_xact_id()::text,
    'new_product_ids', coalesce((select pg_catalog.jsonb_agg(distinct row.id) from product_rows as row where row.is_new), '[]'),
    'updated_products', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', product.id, 'updated_at', product.updated_at,
        'before', pg_catalog.jsonb_build_object(
          'designation', product.designation, 'supply_type_id', product.supply_type_id,
          'product_type', product.product_type, 'material', product.material, 'grade', product.grade,
          'dimensions', product.dimensions, 'standard', product.standard, 'unit', product.unit,
          'is_active', product.is_active)))
      from product_rows as row
      join public.products as product on product.id = row.id and product.tenant_id = active_tenant_id
      where not row.is_new
    ), '[]'),
    'updated_prices', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', price.id, 'updated_at', price.updated_at,
        'before', pg_catalog.jsonb_build_object(
          'unit_price_cents', price.unit_price_cents, 'unit', price.unit, 'currency', price.currency,
          'min_quantity', price.min_quantity, 'valid_from', price.valid_from, 'valid_to', price.valid_to,
          'notes', price.notes, 'is_active', price.is_active)))
      from pg_catalog.jsonb_to_recordset(coalesce(p_payload->'price_updates', '[]')) as row(id uuid)
      join public.supplier_pricebook as price on price.id = row.id and price.tenant_id = active_tenant_id
    ), '[]'),
    'price_keys', coalesce((select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(key)) from price_keys as key), '[]'),
    'existing_items', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', item.id, 'before', pg_catalog.to_jsonb(item) - 'id'))
      from locked_items as item
    ), '[]'),
    'existing_price_ids', coalesce((
      select pg_catalog.jsonb_agg(price.id)
      from price_keys as key
      join public.supplier_catalog_items as item on item.tenant_id = active_tenant_id
        and item.product_id = key.product_id and item.supplier_id = key.supplier_id
      join public.supplier_pricebook as price on price.tenant_id = active_tenant_id
        and price.supplier_catalog_item_id = item.id and price.currency = key.currency
        and price.valid_from = key.valid_from and price.min_quantity = key.min_quantity
    ), '[]'),
    'new_kit_ids', coalesce((select pg_catalog.jsonb_agg(distinct row.id) from kit_rows as row where row.is_new), '[]'),
    'updated_kits', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', kit.id, 'updated_at', kit.updated_at,
        'before', pg_catalog.jsonb_build_object(
          'name', kit.name, 'reference_code', kit.reference_code, 'unit', kit.unit, 'description', kit.description,
          'contents_replaced', row.replace_contents,
          'items', case when row.replace_contents then coalesce((
            select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
              'title', item.title, 'unit', item.unit, 'k_fo', item.k_fo, 'k_mo', item.k_mo,
              'labor_role_id', item.labor_role_id, 'supply_type_id', item.supply_type_id,
              'default_quantity', item.default_quantity, 'h_mo', item.h_mo, 'position', item.position,
              'cost_type', item.cost_type, 'unit_cost_ht_cents', item.unit_cost_ht_cents,
              'loss_coeff_bp', item.loss_coeff_bp, 'yield_value', item.yield_value, 'yield_unit', item.yield_unit,
              'source_metadata', item.source_metadata, 'product_id', item.product_id) order by item.position)
            from public.estimate_assembly_items as item
            where item.assembly_id = kit.id and item.tenant_id = active_tenant_id
          ), '[]') end,
          'members', case when row.replace_contents then coalesce((
            select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
              'child_assembly_id', member.child_assembly_id, 'quantity', member.quantity, 'position', member.position)
              order by member.position)
            from public.estimate_assembly_members as member
            where member.parent_assembly_id = kit.id and member.tenant_id = active_tenant_id
          ), '[]') end)))
      from kit_rows as row
      join public.estimate_assemblies as kit on kit.id = row.id and kit.tenant_id = active_tenant_id
      where not row.is_new
    ), '[]')
  ) into recording;

  insert into public.catalogue_import_batches as batch (tenant_id, kind, source_name, created_by, template_changes)
  values (
    active_tenant_id, 'mergeone_workbook',
    nullif(pg_catalog.btrim(pg_catalog.left(pg_catalog.btrim(p_source_name), 255)), ''), actor_id, recording
  )
  returning batch.id into created_batch_id;
  return created_batch_id;
end;
$$;

revoke all on function public.start_mergeone_workbook_import(uuid, text, jsonb) from public, anon;
grant execute on function public.start_mergeone_workbook_import(uuid, text, jsonb) to authenticated;

comment on function public.start_mergeone_workbook_import(uuid, text, jsonb) is
  'Called by public.import_mergeone_workbook_batch before public.apply_mergeone_workbook: an admin or an engineer of the active company (CATALOGUE_IMPORT_EDITORS_ONLY) opens a MergeOne workbook batch, holding the template lock (TEMPLATE_IMPORT_BUSY), and records the current values of the rows the import will overwrite. Refuses a row of another company, unknown or not at the previewed version, or a new id already taken (MERGEONE_WORKBOOK_CHANGED).';

create or replace function public.apply_mergeone_workbook(p_tenant_id uuid, p_payload jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  created_products integer := 0;
  updated_products integer := 0;
  expected_count integer;
  created_prices integer := 0;
  expected_created_prices integer;
  updated_prices integer := 0;
  created_kits integer := 0;
  updated_kits integer := 0;
  kit jsonb;
begin
  if auth.uid() is null or p_tenant_id is null or p_tenant_id is distinct from public.current_tenant_id()
    or not public.has_tenant_role(p_tenant_id, array['admin', 'engineer']::public.tenant_role[])
  then
    raise insufficient_privilege using message = 'Catalogue write access in the active company is required.';
  end if;
  -- The template lock of the company (private.try_lock_product_price_template, not executable by members): already
  -- held when public.start_mergeone_workbook_import ran in this transaction, as advisory locks are re-entrant.
  if not pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtext('product_price_template'), pg_catalog.hashtext(p_tenant_id::text)) then
    raise exception 'TEMPLATE_IMPORT_BUSY';
  end if;

  -- Articles. A family is one of this company's; an existing article is one the member may edit.
  if exists (
    select 1 from pg_catalog.jsonb_array_elements(coalesce(p_payload->'products', '[]')) as row(value)
    where row.value->>'supply_type_id' is not null and not exists (
      select 1 from public.supply_types as family
      where family.id = (row.value->>'supply_type_id')::uuid and family.tenant_id = p_tenant_id
    )
  ) then
    raise exception 'MERGEONE_WORKBOOK_CHANGED';
  end if;
  if exists (
    select 1 from pg_catalog.jsonb_to_recordset(coalesce(p_payload->'products', '[]')) as row(id uuid, is_new boolean)
    join public.products as product on product.id = row.id and product.tenant_id = p_tenant_id
    where not coalesce(row.is_new, false) and not public.can_edit_catalogue_record(product.tenant_id, product.created_by)
  ) then
    raise insufficient_privilege using message = 'MERGEONE_WORKBOOK_PRODUCT_EDIT_FORBIDDEN';
  end if;

  insert into public.products (
    id, tenant_id, reference, designation, supply_type_id, product_type,
    material, grade, dimensions, standard, unit, unit_price_cents, is_active
  )
  select row.id, p_tenant_id, row.reference, row.designation, row.supply_type_id, row.product_type, row.material,
    row.grade, row.dimensions, row.standard, coalesce(row.unit, 'u'), coalesce(row.unit_price_cents, 0),
    coalesce(row.is_active, true)
  from pg_catalog.jsonb_to_recordset(coalesce(p_payload->'products', '[]')) as row(
    id uuid, is_new boolean, reference text, designation text, supply_type_id uuid, product_type text, material text,
    grade text, dimensions text, standard text, unit text, unit_price_cents integer, is_active boolean
  )
  where coalesce(row.is_new, false);
  get diagnostics created_products = row_count;

  -- Tariffs created as the v3 template creates them (supplier reference created or reactivated with them).
  expected_created_prices := pg_catalog.jsonb_array_length(coalesce(p_payload->'price_creates', '[]'));
  if expected_created_prices > 0 then
    if exists (
      select 1 from pg_catalog.jsonb_to_recordset(p_payload->'price_creates') as price(product_id uuid, supplier_id uuid)
      left join public.products as product on product.id = price.product_id and product.tenant_id = p_tenant_id
      left join public.suppliers as supplier on supplier.id = price.supplier_id
        and supplier.tenant_id = p_tenant_id and supplier.is_active
      where product.id is null or supplier.id is null
    ) then
      raise exception 'MERGEONE_WORKBOOK_CHANGED';
    end if;
    created_prices := public.bulk_create_supplier_prices((
      select pg_catalog.jsonb_agg(price.value order by price.value->>'product_id', price.value->>'supplier_id', price.position)
      from pg_catalog.jsonb_array_elements(p_payload->'price_creates') with ordinality as price(value, position)
    ), p_tenant_id);
    if created_prices <> expected_created_prices then
      raise exception 'MERGEONE_WORKBOOK_CHANGED';
    end if;
  end if;

  -- Tariffs updated at their previewed version.
  with rows as materialized (
    select *
    from pg_catalog.jsonb_to_recordset(coalesce(p_payload->'price_updates', '[]')) as row(
      id uuid, expected_updated_at timestamptz, unit_price_cents integer, unit text, currency text,
      min_quantity numeric, valid_from date, valid_to date, notes text, is_active boolean
    )
  ), updated as (
    update public.supplier_pricebook as price
    set unit_price_cents = row.unit_price_cents,
      unit = row.unit,
      currency = pg_catalog.upper(row.currency),
      min_quantity = row.min_quantity,
      valid_from = row.valid_from,
      valid_to = row.valid_to,
      notes = row.notes,
      is_active = row.is_active
    from rows as row
    where price.id = row.id and price.tenant_id = p_tenant_id and price.updated_at = row.expected_updated_at
      and (price.estimate_units_per_purchase_unit is null or price.unit = row.unit)
    returning price.id
  )
  select (select pg_catalog.count(*) from updated), (select pg_catalog.count(*) from rows)
  into updated_prices, expected_count;
  if updated_prices <> expected_count then
    raise exception 'MERGEONE_WORKBOOK_CHANGED';
  end if;

  -- Articles updated at their previewed version. The file is the source of every written column: an empty optional
  -- cell clears it. The reference price is not a written column: it is validated on the article.
  with rows as materialized (
    select *
    from pg_catalog.jsonb_to_recordset(coalesce(p_payload->'products', '[]')) as row(
      id uuid, is_new boolean, expected_updated_at timestamptz, designation text, supply_type_id uuid,
      product_type text, material text, grade text, dimensions text, standard text, unit text, is_active boolean
    )
    where not coalesce(row.is_new, false)
  ), updated as (
    update public.products as product
    set designation = row.designation,
      supply_type_id = row.supply_type_id,
      product_type = row.product_type,
      material = row.material,
      grade = row.grade,
      dimensions = row.dimensions,
      standard = row.standard,
      unit = coalesce(row.unit, product.unit),
      is_active = coalesce(row.is_active, product.is_active)
    from rows as row
    where product.id = row.id and product.tenant_id = p_tenant_id and product.updated_at = row.expected_updated_at
    returning product.id
  )
  select (select pg_catalog.count(*) from updated), (select pg_catalog.count(*) from rows)
  into updated_products, expected_count;
  if updated_products <> expected_count then
    raise exception 'MERGEONE_WORKBOOK_CHANGED';
  end if;

  -- Kits: header, then the composition through the ouvrage editor's write path.
  -- created_by is the importer, as the kit insert policy requires.
  insert into public.estimate_assemblies (id, tenant_id, name, reference_code, unit, description, created_by)
  select row.id, p_tenant_id, row.name, row.reference_code, row.unit, row.description, auth.uid()
  from pg_catalog.jsonb_to_recordset(coalesce(p_payload->'kits', '[]')) as row(
    id uuid, is_new boolean, name text, reference_code text, unit text, description text
  )
  where coalesce(row.is_new, false);
  get diagnostics created_kits = row_count;

  with rows as materialized (
    select *
    from pg_catalog.jsonb_to_recordset(coalesce(p_payload->'kits', '[]')) as row(
      id uuid, is_new boolean, expected_updated_at timestamptz, name text, reference_code text, unit text,
      description text
    )
    where not coalesce(row.is_new, false)
  ), updated as (
    update public.estimate_assemblies as assembly
    set name = row.name, reference_code = row.reference_code, unit = row.unit, description = row.description
    from rows as row
    where assembly.id = row.id and assembly.tenant_id = p_tenant_id and assembly.updated_at = row.expected_updated_at
    returning assembly.id
  )
  select (select pg_catalog.count(*) from updated), (select pg_catalog.count(*) from rows)
  into updated_kits, expected_count;
  if updated_kits <> expected_count then
    raise exception 'MERGEONE_WORKBOOK_CHANGED';
  end if;

  for kit in
    select value from pg_catalog.jsonb_array_elements(coalesce(p_payload->'kits', '[]')) as row(value)
    where coalesce((row.value->>'replace_contents')::boolean, false)
    order by row.value->>'id'
  loop
    perform public.replace_estimate_assembly_contents(
      (kit->>'id')::uuid, coalesce(kit->'items', '[]'), coalesce(kit->'members', '[]')
    );
  end loop;

  return pg_catalog.jsonb_build_object(
    'created_products', created_products, 'updated_products', updated_products,
    'created_prices', created_prices, 'updated_prices', updated_prices,
    'created_kits', created_kits, 'updated_kits', updated_kits
  );
end;
$$;

revoke all on function public.apply_mergeone_workbook(uuid, jsonb) from public, anon;
grant execute on function public.apply_mergeone_workbook(uuid, jsonb) to authenticated;

comment on function public.apply_mergeone_workbook(uuid, jsonb) is
  'Writes a MergeOne workbook payload {products, price_creates, price_updates, kits} in the active company, as the member (row policies apply). An existing article keeps its reference price. Refuses any count mismatch (MERGEONE_WORKBOOK_CHANGED). Called by public.import_mergeone_workbook_batch.';

create or replace function public.finish_mergeone_workbook_import(p_batch_id uuid)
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
  select found.* into batch
  from public.catalogue_import_batches as found
  where found.id = p_batch_id
    and found.tenant_id = public.current_tenant_id()
    and found.kind = 'mergeone_workbook'
    and found.created_by = (select auth.uid())
    and found.template_counts is null
    and found.template_changes->>'state' = 'recording'
    and found.template_changes->>'xact' = pg_catalog.pg_current_xact_id()::text
  for update;
  if not found then
    raise exception using errcode = '55000', message = 'MERGEONE_WORKBOOK_BATCH_NOT_RECORDING';
  end if;

  with created_products as (
    select product.id, product.updated_at from public.products as product
    where product.tenant_id = batch.tenant_id
      and product.id in (select value::uuid from pg_catalog.jsonb_array_elements_text(batch.template_changes->'new_product_ids'))
  ), updated_products as (
    select product.id, product.updated_at, prior.before
    from pg_catalog.jsonb_to_recordset(batch.template_changes->'updated_products') as prior(id uuid, updated_at timestamptz, before jsonb)
    join public.products as product on product.id = prior.id and product.tenant_id = batch.tenant_id
    where product.updated_at is distinct from prior.updated_at
  ), price_keys as (
    select * from pg_catalog.jsonb_to_recordset(batch.template_changes->'price_keys')
      as key(product_id uuid, supplier_id uuid, currency text, valid_from date, min_quantity numeric)
  ), created_prices as (
    select distinct price.id, price.updated_at
    from price_keys as key
    join public.supplier_catalog_items as item on item.tenant_id = batch.tenant_id
      and item.product_id = key.product_id and item.supplier_id = key.supplier_id
    join public.supplier_pricebook as price on price.tenant_id = batch.tenant_id
      and price.supplier_catalog_item_id = item.id and price.currency = key.currency
      and price.valid_from = key.valid_from and price.min_quantity = key.min_quantity
    where price.id not in (select value::uuid from pg_catalog.jsonb_array_elements_text(batch.template_changes->'existing_price_ids'))
  ), updated_prices as (
    select price.id, price.updated_at, prior.before
    from pg_catalog.jsonb_to_recordset(batch.template_changes->'updated_prices') as prior(id uuid, updated_at timestamptz, before jsonb)
    join public.supplier_pricebook as price on price.id = prior.id and price.tenant_id = batch.tenant_id
    where price.updated_at is distinct from prior.updated_at
  ), items as (
    select item.id, item.updated_at, prior.id is null as created, delta.before, delta.after
    from public.supplier_catalog_items as item
    left join pg_catalog.jsonb_to_recordset(batch.template_changes->'existing_items')
      as prior(id uuid, before jsonb) on prior.id = item.id
    cross join lateral (
      select pg_catalog.jsonb_object_agg(field.key, field.value) as before,
        pg_catalog.jsonb_object_agg(field.key, pg_catalog.to_jsonb(item)->field.key) as after
      from pg_catalog.jsonb_each(prior.before) as field
      where field.value is distinct from pg_catalog.to_jsonb(item)->field.key
    ) as delta
    where item.tenant_id = batch.tenant_id
      and (item.product_id, item.supplier_id) in (select key.product_id, key.supplier_id from price_keys as key)
      and (prior.id is null or delta.before is not null)
  ), created_kits as (
    select kit.id, kit.updated_at from public.estimate_assemblies as kit
    where kit.tenant_id = batch.tenant_id
      and kit.id in (select value::uuid from pg_catalog.jsonb_array_elements_text(batch.template_changes->'new_kit_ids'))
  ), updated_kits as (
    select kit.id, kit.updated_at, prior.before
    from pg_catalog.jsonb_to_recordset(batch.template_changes->'updated_kits') as prior(id uuid, updated_at timestamptz, before jsonb)
    join public.estimate_assemblies as kit on kit.id = prior.id and kit.tenant_id = batch.tenant_id
  )
  select pg_catalog.jsonb_build_object(
    'products',
      coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', p.id, 'created', true, 'updated_at', p.updated_at, 'before', null) order by p.id) from created_products as p), '[]')
      || coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', p.id, 'created', false, 'updated_at', p.updated_at, 'before', p.before) order by p.id) from updated_products as p), '[]'),
    'prices',
      coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', p.id, 'created', true, 'updated_at', p.updated_at, 'before', null) order by p.id) from created_prices as p), '[]')
      || coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', p.id, 'created', false, 'updated_at', p.updated_at, 'before', p.before) order by p.id) from updated_prices as p), '[]'),
    'supplier_items', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', i.id, 'created', i.created, 'updated_at', i.updated_at, 'before', i.before, 'after', i.after)
        -- The reference has been locked since its before-image. All tariffs except our creations predate this import.
        || case when i.before @> '{"is_active":false}' then pg_catalog.jsonb_build_object('prior_price_ids', array(
          select price.id from public.supplier_pricebook as price
          where price.tenant_id = batch.tenant_id and price.supplier_catalog_item_id = i.id
            and price.id not in (select created.id from created_prices as created)
          order by price.id
        )) else '{}'::jsonb end order by i.id)
      from items as i), '[]'),
    'kits',
      coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', k.id, 'created', true, 'updated_at', k.updated_at, 'before', null) order by k.id) from created_kits as k), '[]')
      || coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('id', k.id, 'created', false, 'updated_at', k.updated_at, 'before', k.before) order by k.id) from updated_kits as k), '[]')
  ) into changes;

  counts := pg_catalog.jsonb_build_object(
    'created_products', (select pg_catalog.count(*) from pg_catalog.jsonb_array_elements(changes->'products') as e where (e->>'created')::boolean),
    'updated_products', (select pg_catalog.count(*) from pg_catalog.jsonb_array_elements(changes->'products') as e where not (e->>'created')::boolean),
    'created_prices', (select pg_catalog.count(*) from pg_catalog.jsonb_array_elements(changes->'prices') as e where (e->>'created')::boolean),
    'updated_prices', (select pg_catalog.count(*) from pg_catalog.jsonb_array_elements(changes->'prices') as e where not (e->>'created')::boolean),
    'created_kits', (select pg_catalog.count(*) from pg_catalog.jsonb_array_elements(changes->'kits') as e where (e->>'created')::boolean),
    'updated_kits', (select pg_catalog.count(*) from pg_catalog.jsonb_array_elements(changes->'kits') as e where not (e->>'created')::boolean)
  );

  update public.catalogue_import_batches as found
  set template_changes = changes, template_counts = counts
  where found.id = batch.id;

  return counts || pg_catalog.jsonb_build_object('batch_id', batch.id);
end;
$$;

revoke all on function public.finish_mergeone_workbook_import(uuid) from public, anon;
grant execute on function public.finish_mergeone_workbook_import(uuid) to authenticated;

comment on function public.finish_mergeone_workbook_import(uuid) is
  'Called by public.import_mergeone_workbook_batch after public.apply_mergeone_workbook: records, on the batch the same transaction started (MERGEONE_WORKBOOK_BATCH_NOT_RECORDING otherwise), the rows the import created or changed, as the database holds them, and the counts. Returns the counts and batch_id.';

create or replace function public.import_mergeone_workbook_batch(p_tenant_id uuid, p_payload jsonb, p_source_name text default null)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  batch_id uuid;
begin
  batch_id := public.start_mergeone_workbook_import(p_tenant_id, p_source_name, p_payload);
  perform public.apply_mergeone_workbook(p_tenant_id, p_payload);
  return public.finish_mergeone_workbook_import(batch_id);
end;
$$;

revoke all on function public.import_mergeone_workbook_batch(uuid, jsonb, text) from public, anon;
grant execute on function public.import_mergeone_workbook_batch(uuid, jsonb, text) to authenticated;

comment on function public.import_mergeone_workbook_batch(uuid, jsonb, text) is
  'Imports a MergeOne workbook as a whole (start, apply, finish in one transaction) and records it as a catalogue import batch that public.undo_mergeone_workbook_batch can undo. Returns the counts and batch_id.';

-- ---------------------------------------------------------------------------
-- 3. Undoing it, all or nothing.
-- ---------------------------------------------------------------------------
create or replace function public.undo_mergeone_workbook_batch(p_batch_id uuid)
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
  restored_kit record;
  deleted_products integer := 0;
  restored_products integer := 0;
  deleted_prices integer := 0;
  restored_prices integer := 0;
  deleted_kits integer := 0;
  restored_kits integer := 0;
begin
  if actor_id is null or active_tenant_id is null then
    raise exception using errcode = '42501', message = 'CATALOGUE_IMPORT_UNDO_FORBIDDEN';
  end if;

  select found.created_by into batch.created_by
  from public.catalogue_import_batches as found
  where found.id = p_batch_id and found.tenant_id = active_tenant_id
    and found.kind = 'mergeone_workbook' and found.template_counts is not null;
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
    return pg_catalog.jsonb_build_object('status', 'done', 'deleted_products', 0, 'restored_products', 0,
      'deleted_prices', 0, 'restored_prices', 0, 'deleted_kits', 0, 'restored_kits', 0);
  end if;

  -- Hold what the undo writes before reading what it decides on: tariffs, references, articles, then kits.
  perform 1 from public.supplier_pricebook as price
  where price.tenant_id = active_tenant_id
    and price.id in (select (e->>'id')::uuid from pg_catalog.jsonb_array_elements(batch.template_changes->'prices') as e)
  order by price.id for update of price;
  perform 1 from public.supplier_catalog_items as item
  where item.tenant_id = active_tenant_id
    and item.id in (select (e->>'id')::uuid from pg_catalog.jsonb_array_elements(batch.template_changes->'supplier_items') as e)
  order by item.product_id, item.id for update of item;
  perform 1 from public.products as product
  where product.tenant_id = active_tenant_id
    and product.id in (select (e->>'id')::uuid from pg_catalog.jsonb_array_elements(batch.template_changes->'products') as e)
  order by product.id for update of product;
  perform 1 from public.estimate_assemblies as kit
  where kit.tenant_id = active_tenant_id
    and kit.id in (select (e->>'id')::uuid from pg_catalog.jsonb_array_elements(batch.template_changes->'kits') as e)
  order by kit.id for update of kit;

  with recorded_products as (
    select * from pg_catalog.jsonb_to_recordset(batch.template_changes->'products')
      as e(id uuid, created boolean, updated_at timestamptz, before jsonb)
  ), recorded_prices as (
    select * from pg_catalog.jsonb_to_recordset(batch.template_changes->'prices')
      as e(id uuid, created boolean, updated_at timestamptz, before jsonb)
  ), recorded_items as (
    select * from pg_catalog.jsonb_to_recordset(batch.template_changes->'supplier_items')
      as e(id uuid, created boolean, updated_at timestamptz, before jsonb, after jsonb, prior_price_ids uuid[])
  ), recorded_kits as (
    select * from pg_catalog.jsonb_to_recordset(batch.template_changes->'kits')
      as e(id uuid, created boolean, updated_at timestamptz, before jsonb)
  ), product_reasons as (
    select 'article' as kind, product.id, coalesce(product.reference, product.designation) as label, reason.code
    from recorded_products as recorded
    join public.products as product on product.id = recorded.id and product.tenant_id = active_tenant_id
    cross join lateral (
      select 'forbidden' as code where not public.can_edit_catalogue_record(product.tenant_id, product.created_by)
      union all
      select 'modified' where product.updated_at is distinct from recorded.updated_at
      union all
      select 'used' where recorded.created and (
        exists (select 1 from public.estimate_items as line where line.product_id = product.id)
        or exists (select 1 from public.material_request_lines as line where line.product_id = product.id)
        or exists (select 1 from public.purchase_order_items as line where line.product_id = product.id)
        or exists (select 1 from public.dpgf_catalogue_links as link where link.product_id = product.id)
        or exists (select 1 from public.product_aliases as alias where alias.product_id = product.id)
        or exists (select 1 from public.product_packagings as packaging where packaging.product_id = product.id)
        or exists (select 1 from public.product_reference_price_validations as validation where validation.product_id = product.id)
        or exists (select 1 from public.product_reference_price_withdrawals as withdrawal where withdrawal.product_id = product.id)
        -- A kit line keeps it, unless that kit is itself given back its previous lines or removed by this undo.
        or exists (
          select 1 from public.estimate_assembly_items as line
          where line.product_id = product.id
            and line.assembly_id not in (
              select kit.id from recorded_kits as kit
              where kit.created or coalesce((kit.before->>'contents_replaced')::boolean, false)
            )
        )
      )
      union all
      select 'supplier_data_added' where recorded.created and (
        exists (select 1 from public.supplier_catalog_items as item
          where item.product_id = product.id and item.id not in (select recorded_items.id from recorded_items))
        or exists (select 1 from public.supplier_pricebook as price
          where price.product_id = product.id and price.id not in (select recorded_prices.id from recorded_prices))
      )
      union all
      select 'packagings' where not recorded.created
        and recorded.before->>'unit' is distinct from product.unit
        and exists (select 1 from public.product_packagings as packaging where packaging.product_id = product.id)
      union all
      -- Its unit comes back: a validated reference price is expressed in the current one.
      select 'reference_price' where not recorded.created
        and recorded.before->>'unit' is distinct from product.unit
        and product.reference_price_validation_id is not null
    ) as reason
  ), price_reasons as (
    select 'tariff' as kind, price.id, coalesce(product.reference, product.designation) as label, reason.code
    from recorded_prices as recorded
    join public.supplier_pricebook as price on price.id = recorded.id and price.tenant_id = active_tenant_id
    join public.products as product on product.id = price.product_id
    cross join lateral (
      select 'modified' as code where price.updated_at is distinct from recorded.updated_at
      union all
      select 'used' where recorded.created and (
        exists (select 1 from public.estimate_items as line where line.selected_supplier_price_id = price.id)
        or exists (select 1 from public.purchase_order_items as line where line.source_selected_supplier_price_id = price.id)
        or exists (select 1 from public.dpgf_catalogue_links as link where link.supplier_price_id = price.id)
      )
    ) as reason
  ), item_reasons as (
    select 'tariff' as kind, item.id, coalesce(product.reference, product.designation) as label, reason.code
    from recorded_items as recorded
    join public.supplier_catalog_items as item on item.id = recorded.id and item.tenant_id = active_tenant_id
    join public.products as product on product.id = item.product_id
    cross join lateral (
      select 'modified' as code where case when recorded.created then item.updated_at is distinct from recorded.updated_at
        -- Earlier journals have no after-image to distinguish the import's fields from a colleague's edits.
        else not (pg_catalog.to_jsonb(item) @> coalesce(recorded.after, recorded.before)) end
      union all
      select 'supplier_data_added' where (recorded.created or (item.is_active and recorded.before @> '{"is_active":false}')) and exists (
        select 1 from public.supplier_pricebook as price
        where price.tenant_id = active_tenant_id and price.supplier_catalog_item_id = item.id
          and price.id not in (select recorded_prices.id from recorded_prices where recorded_prices.created)
          and price.id <> all(coalesce(recorded.prior_price_ids, '{}'::uuid[]))
      )
    ) as reason
  ), kit_reasons as (
    select 'kit' as kind, kit.id, coalesce(kit.reference_code, kit.name) as label, reason.code
    from recorded_kits as recorded
    join public.estimate_assemblies as kit on kit.id = recorded.id and kit.tenant_id = active_tenant_id
    cross join lateral (
      select 'modified' as code where kit.updated_at is distinct from recorded.updated_at
      union all
      select 'used' where recorded.created and (
        exists (select 1 from public.estimate_assembly_members as member where member.child_assembly_id = kit.id)
        or exists (select 1 from public.estimate_generated_ouvrage_work_snapshots as work where work.assembly_id = kit.id)
      )
    ) as reason
  ), reasons as (
    select * from product_reasons union select * from price_reasons union select * from item_reasons
    union select * from kit_reasons
  ), by_row as (
    select reasons.kind, reasons.id, reasons.label, pg_catalog.array_agg(distinct reasons.code order by reasons.code) as codes
    from reasons group by reasons.kind, reasons.id, reasons.label
  )
  select pg_catalog.jsonb_build_object(
    'count', (select pg_catalog.count(*) from by_row),
    'items', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'kind', listed.kind, 'id', listed.id, 'label', listed.label, 'reasons', listed.codes
      ) order by listed.kind, listed.label, listed.id)
      from (select * from by_row order by by_row.kind, by_row.label, by_row.id limit 20) as listed
    ), '[]')
  ) into blockers;

  if (blockers->>'count')::integer > 0 then
    return pg_catalog.jsonb_build_object('status', 'blocked', 'blocked_count', (blockers->>'count')::integer,
      'blockers', blockers->'items');
  end if;

  begin
    -- Kits first: their lines may name an article this undo removes.
    for restored_kit in
      select e.id, e.before
      from pg_catalog.jsonb_to_recordset(batch.template_changes->'kits') as e(id uuid, created boolean, before jsonb)
      where not e.created
      order by e.id
    loop
      update public.estimate_assemblies as kit
      set name = restored_kit.before->>'name', reference_code = restored_kit.before->>'reference_code',
        unit = restored_kit.before->>'unit', description = restored_kit.before->>'description'
      where kit.id = restored_kit.id and kit.tenant_id = active_tenant_id;
      if coalesce((restored_kit.before->>'contents_replaced')::boolean, false) then
        if pg_catalog.jsonb_array_length(coalesce(restored_kit.before->'items', '[]'))
          + pg_catalog.jsonb_array_length(coalesce(restored_kit.before->'members', '[]')) = 0
        then
          -- It had no line (replace_estimate_assembly_contents refuses an empty ouvrage): it gets none back.
          delete from public.estimate_assembly_items as item
          where item.assembly_id = restored_kit.id and item.tenant_id = active_tenant_id;
          delete from public.estimate_assembly_members as member
          where member.parent_assembly_id = restored_kit.id and member.tenant_id = active_tenant_id;
          perform public.refresh_estimate_assembly_rollup(restored_kit.id);
        else
          perform public.replace_estimate_assembly_contents(
            restored_kit.id, coalesce(restored_kit.before->'items', '[]'), coalesce(restored_kit.before->'members', '[]')
          );
        end if;
      end if;
      restored_kits := restored_kits + 1;
    end loop;

    delete from public.estimate_assemblies as kit
    where kit.tenant_id = active_tenant_id
      and kit.id in (select (e->>'id')::uuid from pg_catalog.jsonb_array_elements(batch.template_changes->'kits') as e
        where (e->>'created')::boolean);
    get diagnostics deleted_kits = row_count;

    delete from public.supplier_pricebook as price
    where price.tenant_id = active_tenant_id
      and price.id in (select (e->>'id')::uuid from pg_catalog.jsonb_array_elements(batch.template_changes->'prices') as e
        where (e->>'created')::boolean);
    get diagnostics deleted_prices = row_count;

    update public.supplier_pricebook as price
    set unit_price_cents = (prior.before->>'unit_price_cents')::integer,
      unit = prior.before->>'unit',
      currency = prior.before->>'currency',
      min_quantity = (prior.before->>'min_quantity')::numeric,
      valid_from = (prior.before->>'valid_from')::date,
      valid_to = (prior.before->>'valid_to')::date,
      notes = prior.before->>'notes',
      is_active = (prior.before->>'is_active')::boolean
    from pg_catalog.jsonb_to_recordset(batch.template_changes->'prices') as prior(id uuid, created boolean, before jsonb)
    where price.id = prior.id and price.tenant_id = active_tenant_id and not prior.created;
    get diagnostics restored_prices = row_count;

    delete from public.supplier_catalog_items as item
    where item.tenant_id = active_tenant_id
      and item.id in (select (e->>'id')::uuid from pg_catalog.jsonb_array_elements(batch.template_changes->'supplier_items') as e
        where (e->>'created')::boolean);

    update public.supplier_catalog_items as item
    set is_active = case when prior.before ? 'is_active' then (prior.before->>'is_active')::boolean else item.is_active end,
      supplier_sku = case when prior.before ? 'supplier_sku' then prior.before->>'supplier_sku' else item.supplier_sku end,
      product_url = case when prior.before ? 'product_url' then prior.before->>'product_url' else item.product_url end
    from pg_catalog.jsonb_to_recordset(batch.template_changes->'supplier_items') as prior(id uuid, created boolean, before jsonb, after jsonb)
    where item.id = prior.id and item.tenant_id = active_tenant_id and not prior.created and prior.after is not null;

    delete from public.products as product
    where product.tenant_id = active_tenant_id
      and product.id in (select (e->>'id')::uuid from pg_catalog.jsonb_array_elements(batch.template_changes->'products') as e
        where (e->>'created')::boolean);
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
    from pg_catalog.jsonb_to_recordset(batch.template_changes->'products') as prior(id uuid, created boolean, before jsonb)
    where product.id = prior.id and product.tenant_id = active_tenant_id and not prior.created;
    get diagnostics restored_products = row_count;
  exception
    -- A link or a name the checks above do not cover still protects a row: nothing is undone.
    when foreign_key_violation or restrict_violation or unique_violation or check_violation then
      return pg_catalog.jsonb_build_object('status', 'blocked', 'blocked_count', 0, 'blockers', '[]'::jsonb);
  end;

  update public.catalogue_import_batches as found
  set undo_started_at = pg_catalog.now(), undone_at = pg_catalog.now(), undone_by = actor_id
  where found.id = batch.id;

  return pg_catalog.jsonb_build_object(
    'status', 'done',
    'deleted_products', deleted_products, 'restored_products', restored_products,
    'deleted_prices', deleted_prices, 'restored_prices', restored_prices,
    'deleted_kits', deleted_kits, 'restored_kits', restored_kits
  );
end;
$$;

revoke all on function public.undo_mergeone_workbook_batch(uuid) from public, anon;
grant execute on function public.undo_mergeone_workbook_batch(uuid) to authenticated;

comment on function public.undo_mergeone_workbook_batch(uuid) is
  'An admin of the active company, or the engineer who imported it (CATALOGUE_IMPORT_UNDO_FORBIDDEN), undoes a MergeOne workbook import as a whole, holding the template lock (TEMPLATE_IMPORT_BUSY). Returns {status: done, deleted_*/restored_* for products, prices, kits}, or {status: blocked, blocked_count, blockers: up to 20 [{kind: article|tariff|kit, id, label, reasons}]} and changes nothing. Reasons: forbidden, modified, used, supplier_data_added, packagings, reference_price.';

-- ---------------------------------------------------------------------------
-- 4. The workbook undo does not walk a MergeOne batch either. Body from 20261210045332; the kind check widens.
-- ---------------------------------------------------------------------------
do $workbook_undo$
declare
  definition text;
  anchor constant text := 'if batch.kind = ''product_price_template'' then';
  replacement constant text := 'if batch.kind in (''product_price_template'', ''mergeone_workbook'') then';
begin
  select pg_catalog.pg_get_functiondef('public.undo_catalogue_import_batch(uuid, integer)'::regprocedure) into definition;
  if pg_catalog.strpos(definition, replacement) = 0 then
    if pg_catalog.strpos(definition, anchor) = 0 then
      raise exception 'MERGEONE_WORKBOOK_UNDO_ANCHOR';
    end if;
    execute pg_catalog.replace(definition, anchor, replacement);
  end if;
end;
$workbook_undo$;

commit;
