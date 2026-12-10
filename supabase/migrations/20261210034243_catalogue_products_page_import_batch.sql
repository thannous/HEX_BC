-- The catalogue page filtered on one import of the company: « voir ces articles » and « compléter les M sans prix »
-- of the banner shown after an import of the products and prices template.
--
-- public.catalogue_products_page gains p_import_batch_id (default null: the page as before). With it, the page lists
-- the articles of the active company that the import created (a costing workbook batch: products.import_batch_id) or
-- created and updated (a template batch: the articles catalogue_import_batches.template_changes records). The batch
-- is read as the caller, under its row policy, and only in the active company. Every other filter, the price state
-- among them, applies on top. Body from 20261210034241_catalogue_page_header_sorts.sql (its header sorts on reference,
-- family and price, ties by id, are kept as they are); only the parameter, the imported_template_products CTE and the
-- filter that uses them are new. A new parameter changes the signature: the previous one is dropped and the grants
-- are given again.
-- Regression: supabase/tests/database/product-price-template-import-batches.test.sql, section P.

begin;

drop function public.catalogue_products_page(text, text[], text[], text[], text[], text[], text, text, integer, integer, text[], uuid[]);

create function public.catalogue_products_page(
  p_q text default null,
  p_materials text[] default '{}'::text[],
  p_categories text[] default '{}'::text[],
  p_units text[] default '{}'::text[],
  p_price_statuses text[] default '{}'::text[],
  p_statuses text[] default '{}'::text[],
  p_sort text default 'designation',
  p_dir text default 'asc',
  p_page integer default 1,
  p_size integer default 25,
  p_catalogue_statuses text[] default '{}'::text[],
  p_supply_type_ids uuid[] default '{}'::uuid[],
  p_import_batch_id uuid default null
)
returns table (
  id uuid,
  created_at timestamptz,
  updated_at timestamptz,
  reference text,
  designation text,
  unit_price_cents integer,
  is_active boolean,
  category text,
  product_type text,
  material text,
  grade text,
  dimensions text,
  standard text,
  unit text,
  reference_quantity numeric,
  reference_transport_mode text,
  reference_price_validation_id uuid,
  reference_price_source_order_id uuid,
  reference_price_source_order_reference text,
  reference_price_source_supplier_name text,
  reference_price_source_date date,
  supplier_price_count bigint,
  best_supplier_price_cents integer,
  best_supplier_name text,
  best_supplier_price_updated_at timestamptz,
  price_status text,
  catalogue_status text,
  supply_type_id uuid,
  supply_type_name text,
  reliability_score smallint,
  total_count bigint
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_tenant_id uuid := (select public.current_tenant_id());
  v_search text := nullif(pg_catalog.btrim(p_q), '');
  v_normalized_q text := case
    when nullif(pg_catalog.btrim(p_q), '') is not null
      then public.catalogue_normalize_search(pg_catalog.btrim(p_q))
    else null
  end;
  v_limit integer := least(greatest(p_size, 1), 100);
  v_offset integer := (greatest(p_page, 1) - 1) * least(greatest(p_size, 1), 100);
  v_needs_price_before_paging boolean := not (
    p_price_statuses is not null
    and pg_catalog.cardinality(p_price_statuses) = 0
    and p_sort is distinct from 'best_supplier_price_cents'
  );
begin
  if v_tenant_id is null then
    return;
  end if;

  if not v_needs_price_before_paging then
    return query
    with imported_template_products as (
      select (entry->>'id')::uuid as id
      from public.catalogue_import_batches as batch
      cross join lateral pg_catalog.jsonb_array_elements(batch.template_changes->'products') as entry
      where p_import_batch_id is not null and batch.id = p_import_batch_id and batch.tenant_id = v_tenant_id
    ),
    matched as (
      select
        product.id,
        product.tenant_id,
        product.created_at,
        product.updated_at,
        product.reference,
        product.designation,
        product.unit_price_cents,
        product.is_active,
        product.category,
        product.product_type,
        product.material,
        product.grade,
        product.dimensions,
        product.standard,
        product.unit,
        product.reference_quantity,
        product.reference_transport_mode,
        product.reference_price_validation_id,
        product.reference_price_source_order_id,
        product.reference_price_source_date,
        product.catalogue_status,
        product.supply_type_id,
        supply_type.name as supply_type_name,
        product.reliability_score
      from public.products as product
      left join public.supply_types as supply_type
        on supply_type.id = product.supply_type_id
        and supply_type.tenant_id = product.tenant_id
      where product.tenant_id = v_tenant_id
        and (
          v_search is null
          or public.catalogue_normalize_search(
            coalesce(product.reference, '') || ' ' ||
            coalesce(product.designation, '') || ' ' ||
            coalesce(supply_type.name, '') || ' ' ||
            coalesce(product.product_type, '') || ' ' ||
            coalesce(product.material, '') || ' ' ||
            coalesce(product.grade, '') || ' ' ||
            coalesce(product.dimensions, '') || ' ' ||
            coalesce(product.standard, '')
          ) like '%' || v_normalized_q || '%'
        )
        and (pg_catalog.cardinality(p_materials) = 0 or coalesce(product.material, '') = any(p_materials))
        and (pg_catalog.cardinality(p_categories) = 0 or coalesce(product.category, '') = any(p_categories))
        and (pg_catalog.cardinality(p_units) = 0 or coalesce(product.unit, '') = any(p_units))
        and (
          pg_catalog.cardinality(p_statuses) = 0
          or (product.is_active and 'active' = any(p_statuses))
          or (not product.is_active and 'archived' = any(p_statuses))
        )
        and (pg_catalog.cardinality(p_catalogue_statuses) = 0 or product.catalogue_status = any(p_catalogue_statuses))
        and (pg_catalog.cardinality(p_supply_type_ids) = 0 or product.supply_type_id = any(p_supply_type_ids))
        and (
          p_import_batch_id is null
          or product.import_batch_id = p_import_batch_id
          or product.id in (select imported.id from imported_template_products as imported)
        )
    ),
    paged as materialized (
      select
        matched.*,
        pg_catalog.count(*) over ()::bigint as page_total_count
      from matched
      order by
        case when p_sort = 'designation' and p_dir = 'asc' then pg_catalog.lower(matched.designation) end asc,
        case when p_sort = 'designation' and p_dir = 'desc' then pg_catalog.lower(matched.designation) end desc,
        case when p_sort = 'material' and p_dir = 'asc' then pg_catalog.lower(matched.material) end asc nulls last,
        case when p_sort = 'material' and p_dir = 'desc' then pg_catalog.lower(matched.material) end desc nulls last,
        case when p_sort = 'reference' and p_dir = 'asc' then pg_catalog.lower(matched.reference) end asc nulls last,
        case when p_sort = 'reference' and p_dir = 'desc' then pg_catalog.lower(matched.reference) end desc nulls last,
        case when p_sort = 'supply_type_name' and p_dir = 'asc' then pg_catalog.lower(matched.supply_type_name) end asc nulls last,
        case when p_sort = 'supply_type_name' and p_dir = 'desc' then pg_catalog.lower(matched.supply_type_name) end desc nulls last,
        case when p_sort = 'unit_price_cents' and p_dir = 'asc' and (matched.unit_price_cents <> 0 or matched.reference_price_validation_id is not null) then matched.unit_price_cents end asc nulls last,
        case when p_sort = 'unit_price_cents' and p_dir = 'desc' and (matched.unit_price_cents <> 0 or matched.reference_price_validation_id is not null) then matched.unit_price_cents end desc nulls last,
        case when p_sort = 'updated_at' and p_dir = 'asc' then matched.updated_at end asc,
        case when p_sort = 'updated_at' and p_dir = 'desc' then matched.updated_at end desc,
        case when p_sort = 'reliability_score' and p_dir = 'asc' then matched.reliability_score end asc nulls last,
        case when p_sort = 'reliability_score' and p_dir = 'desc' then matched.reliability_score end desc nulls last,
        matched.id asc
      offset v_offset
      limit v_limit
    )
    select
      paged.id,
      paged.created_at,
      paged.updated_at,
      paged.reference,
      paged.designation,
      paged.unit_price_cents,
      paged.is_active,
      paged.category,
      paged.product_type,
      paged.material,
      paged.grade,
      paged.dimensions,
      paged.standard,
      paged.unit,
      paged.reference_quantity,
      paged.reference_transport_mode,
      paged.reference_price_validation_id,
      paged.reference_price_source_order_id,
      reference_order.reference as reference_price_source_order_reference,
      reference_supplier.name as reference_price_source_supplier_name,
      paged.reference_price_source_date,
      coalesce(best_price.price_count, 0)::bigint as supplier_price_count,
      case when best_price.price_eligible then best_price.unit_price_cents end as best_supplier_price_cents,
      case when best_price.price_eligible then best_price.supplier_name end as best_supplier_name,
      case when best_price.price_eligible then best_price.price_updated_at end as best_supplier_price_updated_at,
      case
        when best_price.id is null or not best_price.price_eligible then 'none'
        when current_date - best_price.price_updated_at::date <= 30 then 'fresh'
        when current_date - best_price.price_updated_at::date <= 90 then 'aging'
        else 'stale'
      end as price_status,
      paged.catalogue_status,
      paged.supply_type_id,
      paged.supply_type_name,
      paged.reliability_score,
      paged.page_total_count as total_count
    from paged
    left join public.purchase_orders as reference_order
      on reference_order.id = paged.reference_price_source_order_id
      and reference_order.tenant_id = paged.tenant_id
    left join public.suppliers as reference_supplier
      on reference_supplier.id = reference_order.supplier_id
      and reference_supplier.tenant_id = paged.tenant_id
    left join lateral (
      select
        supplier_price.id,
        case when supplier_price.estimate_units_per_purchase_unit is not null
          then pg_catalog.round(supplier_price.unit_price_cents / supplier_price.estimate_units_per_purchase_unit)::integer
          else supplier_price.unit_price_cents end as unit_price_cents,
        supplier.name as supplier_name,
        coalesce(supplier_price.updated_at, supplier_price.created_at) as price_updated_at,
        public.supplier_offer_price_eligible(supplier_price.unit_price_cents, supplier_price.zero_price_kind) as price_eligible,
        pg_catalog.count(*) over ()::bigint as price_count
      from public.supplier_pricebook as supplier_price
      join public.suppliers as supplier
        on supplier.id = supplier_price.supplier_id
        and supplier.tenant_id = supplier_price.tenant_id
      where supplier_price.tenant_id = paged.tenant_id
        and supplier_price.product_id = paged.id
        and supplier_price.is_active
        and supplier_price.valid_from <= current_date
        and (supplier_price.valid_to is null or supplier_price.valid_to >= current_date)
      order by
        public.supplier_offer_price_eligible(supplier_price.unit_price_cents, supplier_price.zero_price_kind) desc,
        case when supplier_price.estimate_units_per_purchase_unit is not null
          then pg_catalog.round(supplier_price.unit_price_cents / supplier_price.estimate_units_per_purchase_unit)
          else supplier_price.unit_price_cents end asc,
        supplier_price.updated_at desc,
        supplier_price.id asc
      limit 1
    ) as best_price on true
    order by
      case when p_sort = 'designation' and p_dir = 'asc' then pg_catalog.lower(paged.designation) end asc,
      case when p_sort = 'designation' and p_dir = 'desc' then pg_catalog.lower(paged.designation) end desc,
      case when p_sort = 'material' and p_dir = 'asc' then pg_catalog.lower(paged.material) end asc nulls last,
      case when p_sort = 'material' and p_dir = 'desc' then pg_catalog.lower(paged.material) end desc nulls last,
      case when p_sort = 'reference' and p_dir = 'asc' then pg_catalog.lower(paged.reference) end asc nulls last,
      case when p_sort = 'reference' and p_dir = 'desc' then pg_catalog.lower(paged.reference) end desc nulls last,
      case when p_sort = 'supply_type_name' and p_dir = 'asc' then pg_catalog.lower(paged.supply_type_name) end asc nulls last,
      case when p_sort = 'supply_type_name' and p_dir = 'desc' then pg_catalog.lower(paged.supply_type_name) end desc nulls last,
      case when p_sort = 'unit_price_cents' and p_dir = 'asc' and (paged.unit_price_cents <> 0 or paged.reference_price_validation_id is not null) then paged.unit_price_cents end asc nulls last,
      case when p_sort = 'unit_price_cents' and p_dir = 'desc' and (paged.unit_price_cents <> 0 or paged.reference_price_validation_id is not null) then paged.unit_price_cents end desc nulls last,
      case when p_sort = 'updated_at' and p_dir = 'asc' then paged.updated_at end asc,
      case when p_sort = 'updated_at' and p_dir = 'desc' then paged.updated_at end desc,
      case when p_sort = 'reliability_score' and p_dir = 'asc' then paged.reliability_score end asc nulls last,
      case when p_sort = 'reliability_score' and p_dir = 'desc' then paged.reliability_score end desc nulls last,
      paged.id asc;
    return;
  end if;

  return query
  with imported_template_products as (
    select (entry->>'id')::uuid as id
    from public.catalogue_import_batches as batch
    cross join lateral pg_catalog.jsonb_array_elements(batch.template_changes->'products') as entry
    where p_import_batch_id is not null and batch.id = p_import_batch_id and batch.tenant_id = v_tenant_id
  ),
  matched as (
    select
      product.id,
      product.tenant_id,
      product.created_at,
      product.updated_at,
      product.reference,
      product.designation,
      product.unit_price_cents,
      product.is_active,
      product.category,
      product.product_type,
      product.material,
      product.grade,
      product.dimensions,
      product.standard,
      product.unit,
      product.reference_quantity,
      product.reference_transport_mode,
      product.reference_price_validation_id,
      product.reference_price_source_order_id,
      product.reference_price_source_date,
      product.catalogue_status,
      product.supply_type_id,
      supply_type.name as supply_type_name,
      product.reliability_score
    from public.products as product
    left join public.supply_types as supply_type
      on supply_type.id = product.supply_type_id
      and supply_type.tenant_id = product.tenant_id
    where product.tenant_id = v_tenant_id
      and (
        v_search is null
        or public.catalogue_normalize_search(
          coalesce(product.reference, '') || ' ' ||
          coalesce(product.designation, '') || ' ' ||
          coalesce(supply_type.name, '') || ' ' ||
          coalesce(product.product_type, '') || ' ' ||
          coalesce(product.material, '') || ' ' ||
          coalesce(product.grade, '') || ' ' ||
          coalesce(product.dimensions, '') || ' ' ||
          coalesce(product.standard, '')
        ) like '%' || v_normalized_q || '%'
      )
      and (pg_catalog.cardinality(p_materials) = 0 or coalesce(product.material, '') = any(p_materials))
      and (pg_catalog.cardinality(p_categories) = 0 or coalesce(product.category, '') = any(p_categories))
      and (pg_catalog.cardinality(p_units) = 0 or coalesce(product.unit, '') = any(p_units))
      and (
        pg_catalog.cardinality(p_statuses) = 0
        or (product.is_active and 'active' = any(p_statuses))
        or (not product.is_active and 'archived' = any(p_statuses))
      )
      and (pg_catalog.cardinality(p_catalogue_statuses) = 0 or product.catalogue_status = any(p_catalogue_statuses))
      and (pg_catalog.cardinality(p_supply_type_ids) = 0 or product.supply_type_id = any(p_supply_type_ids))
      and (
        p_import_batch_id is null
        or product.import_batch_id = p_import_batch_id
        or product.id in (select imported.id from imported_template_products as imported)
      )
  ),
  priced as (
    select
      matched.*,
      coalesce(best_price.price_count, 0)::bigint as computed_supplier_price_count,
      case when best_price.price_eligible then best_price.unit_price_cents end as computed_best_supplier_price_cents,
      case when best_price.price_eligible then best_price.supplier_name end as computed_best_supplier_name,
      case when best_price.price_eligible then best_price.price_updated_at end as computed_best_supplier_price_updated_at,
      case
        when best_price.id is null or not best_price.price_eligible then 'none'
        when current_date - best_price.price_updated_at::date <= 30 then 'fresh'
        when current_date - best_price.price_updated_at::date <= 90 then 'aging'
        else 'stale'
      end as computed_price_status
    from matched
    left join lateral (
      select
        supplier_price.id,
        case when supplier_price.estimate_units_per_purchase_unit is not null
          then pg_catalog.round(supplier_price.unit_price_cents / supplier_price.estimate_units_per_purchase_unit)::integer
          else supplier_price.unit_price_cents end as unit_price_cents,
        supplier.name as supplier_name,
        coalesce(supplier_price.updated_at, supplier_price.created_at) as price_updated_at,
        public.supplier_offer_price_eligible(supplier_price.unit_price_cents, supplier_price.zero_price_kind) as price_eligible,
        pg_catalog.count(*) over ()::bigint as price_count
      from public.supplier_pricebook as supplier_price
      join public.suppliers as supplier
        on supplier.id = supplier_price.supplier_id
        and supplier.tenant_id = supplier_price.tenant_id
      where supplier_price.tenant_id = matched.tenant_id
        and supplier_price.product_id = matched.id
        and supplier_price.is_active
        and supplier_price.valid_from <= current_date
        and (supplier_price.valid_to is null or supplier_price.valid_to >= current_date)
      order by
        public.supplier_offer_price_eligible(supplier_price.unit_price_cents, supplier_price.zero_price_kind) desc,
        case when supplier_price.estimate_units_per_purchase_unit is not null
          then pg_catalog.round(supplier_price.unit_price_cents / supplier_price.estimate_units_per_purchase_unit)
          else supplier_price.unit_price_cents end asc,
        supplier_price.updated_at desc,
        supplier_price.id asc
      limit 1
    ) as best_price on true
  ),
  filtered as (
    select priced.*
    from priced
    where pg_catalog.cardinality(p_price_statuses) = 0
      or priced.computed_price_status = any(p_price_statuses)
  ),
  paged as materialized (
    select
      filtered.*,
      pg_catalog.count(*) over ()::bigint as page_total_count
    from filtered
    order by
      case when p_sort = 'designation' and p_dir = 'asc' then pg_catalog.lower(filtered.designation) end asc,
      case when p_sort = 'designation' and p_dir = 'desc' then pg_catalog.lower(filtered.designation) end desc,
      case when p_sort = 'material' and p_dir = 'asc' then pg_catalog.lower(filtered.material) end asc nulls last,
      case when p_sort = 'material' and p_dir = 'desc' then pg_catalog.lower(filtered.material) end desc nulls last,
      case when p_sort = 'reference' and p_dir = 'asc' then pg_catalog.lower(filtered.reference) end asc nulls last,
      case when p_sort = 'reference' and p_dir = 'desc' then pg_catalog.lower(filtered.reference) end desc nulls last,
      case when p_sort = 'supply_type_name' and p_dir = 'asc' then pg_catalog.lower(filtered.supply_type_name) end asc nulls last,
      case when p_sort = 'supply_type_name' and p_dir = 'desc' then pg_catalog.lower(filtered.supply_type_name) end desc nulls last,
      case when p_sort = 'unit_price_cents' and p_dir = 'asc' and (filtered.unit_price_cents <> 0 or filtered.reference_price_validation_id is not null) then filtered.unit_price_cents end asc nulls last,
      case when p_sort = 'unit_price_cents' and p_dir = 'desc' and (filtered.unit_price_cents <> 0 or filtered.reference_price_validation_id is not null) then filtered.unit_price_cents end desc nulls last,
      case when p_sort = 'best_supplier_price_cents' and p_dir = 'asc' then filtered.computed_best_supplier_price_cents end asc nulls last,
      case when p_sort = 'best_supplier_price_cents' and p_dir = 'desc' then filtered.computed_best_supplier_price_cents end desc nulls last,
      case when p_sort = 'updated_at' and p_dir = 'asc' then filtered.updated_at end asc,
      case when p_sort = 'updated_at' and p_dir = 'desc' then filtered.updated_at end desc,
      case when p_sort = 'reliability_score' and p_dir = 'asc' then filtered.reliability_score end asc nulls last,
      case when p_sort = 'reliability_score' and p_dir = 'desc' then filtered.reliability_score end desc nulls last,
      filtered.id asc
    offset v_offset
    limit v_limit
  )
  select
    paged.id,
    paged.created_at,
    paged.updated_at,
    paged.reference,
    paged.designation,
    paged.unit_price_cents,
    paged.is_active,
    paged.category,
    paged.product_type,
    paged.material,
    paged.grade,
    paged.dimensions,
    paged.standard,
    paged.unit,
    paged.reference_quantity,
    paged.reference_transport_mode,
    paged.reference_price_validation_id,
    paged.reference_price_source_order_id,
    reference_order.reference as reference_price_source_order_reference,
    reference_supplier.name as reference_price_source_supplier_name,
    paged.reference_price_source_date,
    paged.computed_supplier_price_count as supplier_price_count,
    paged.computed_best_supplier_price_cents as best_supplier_price_cents,
    paged.computed_best_supplier_name as best_supplier_name,
    paged.computed_best_supplier_price_updated_at as best_supplier_price_updated_at,
    paged.computed_price_status as price_status,
    paged.catalogue_status,
    paged.supply_type_id,
    paged.supply_type_name,
    paged.reliability_score,
    paged.page_total_count as total_count
  from paged
  left join public.purchase_orders as reference_order
    on reference_order.id = paged.reference_price_source_order_id
    and reference_order.tenant_id = paged.tenant_id
  left join public.suppliers as reference_supplier
    on reference_supplier.id = reference_order.supplier_id
    and reference_supplier.tenant_id = paged.tenant_id
  order by
    case when p_sort = 'designation' and p_dir = 'asc' then pg_catalog.lower(paged.designation) end asc,
    case when p_sort = 'designation' and p_dir = 'desc' then pg_catalog.lower(paged.designation) end desc,
    case when p_sort = 'material' and p_dir = 'asc' then pg_catalog.lower(paged.material) end asc nulls last,
    case when p_sort = 'material' and p_dir = 'desc' then pg_catalog.lower(paged.material) end desc nulls last,
    case when p_sort = 'reference' and p_dir = 'asc' then pg_catalog.lower(paged.reference) end asc nulls last,
    case when p_sort = 'reference' and p_dir = 'desc' then pg_catalog.lower(paged.reference) end desc nulls last,
    case when p_sort = 'supply_type_name' and p_dir = 'asc' then pg_catalog.lower(paged.supply_type_name) end asc nulls last,
    case when p_sort = 'supply_type_name' and p_dir = 'desc' then pg_catalog.lower(paged.supply_type_name) end desc nulls last,
    case when p_sort = 'unit_price_cents' and p_dir = 'asc' and (paged.unit_price_cents <> 0 or paged.reference_price_validation_id is not null) then paged.unit_price_cents end asc nulls last,
    case when p_sort = 'unit_price_cents' and p_dir = 'desc' and (paged.unit_price_cents <> 0 or paged.reference_price_validation_id is not null) then paged.unit_price_cents end desc nulls last,
    case when p_sort = 'best_supplier_price_cents' and p_dir = 'asc' then paged.computed_best_supplier_price_cents end asc nulls last,
    case when p_sort = 'best_supplier_price_cents' and p_dir = 'desc' then paged.computed_best_supplier_price_cents end desc nulls last,
    case when p_sort = 'updated_at' and p_dir = 'asc' then paged.updated_at end asc,
    case when p_sort = 'updated_at' and p_dir = 'desc' then paged.updated_at end desc,
    case when p_sort = 'reliability_score' and p_dir = 'asc' then paged.reliability_score end asc nulls last,
    case when p_sort = 'reliability_score' and p_dir = 'desc' then paged.reliability_score end desc nulls last,
    paged.id asc;
end;
$$;

revoke execute on function public.catalogue_products_page(text, text[], text[], text[], text[], text[], text, text, integer, integer, text[], uuid[], uuid) from public, anon;
grant execute on function public.catalogue_products_page(text, text[], text[], text[], text[], text[], text, text, integer, integer, text[], uuid[], uuid) to authenticated;

comment on function public.catalogue_products_page(text, text[], text[], text[], text[], text[], text, text, integer, integer, text[], uuid[], uuid) is
  'One page of the active company''s catalogue with its filters. p_import_batch_id (optional) keeps the articles one import of the company created or, for a products and prices template import, created and updated.';

commit;
