-- Products page refocused on the article and its one reference price (owner's request of 2026-12-09): the quick filter
-- « Sans prix de référence », its counter, the banner's « compléter les M sans prix » and the « Fournisseurs » column.
--
-- An article lacks a reference price when unit_price_cents = 0 and no reference price was validated for it
-- (reference_price_validation_id is null): what the products table shows as « Prix manquant » and what the price
-- sort already puts last. A validated 0 € is a retained price. unit_price_cents is not null.
--
-- public.catalogue_products_page gains p_reference_price_states (default '{}': the page as before; 'set', 'missing')
-- and the output column supplier_count: the suppliers the article is linked to, as its form's « Fournisseurs » list
-- and the supplier references define it (active rows of public.supplier_catalog_items, one per supplier and article,
-- under which every tariff hangs), read for the rows of the page only. The filter reads product columns, so it stays
-- on the fast path. Body from 20261210045333_catalogue_products_page_import_batch.sql (its import filter, header
-- sorts and price path are kept as they are); only the parameter, its filter in both matched CTEs, the output column
-- and its lateral count are new. A new parameter changes the signature: the previous one is dropped and the grants
-- and comment are given again.
--
-- public.catalogue_products_summary gains with_reference_price_count and without_reference_price_count, each the size
-- of the list the matching filter shows. Body from 20261210045330_catalogue_summary_quick_filter_counts.sql; the two
-- counts are appended. Same name, no argument, security invoker, search_path and grants; output columns change, so
-- the function is dropped and created again in this transaction.
--
-- Nothing else is dropped, no row changes and no access is widened: security invoker, the active company
-- (public.current_tenant_id()) bounds every row and count, and the suppliers count reads under the caller's policies.
-- Regression: supabase/tests/database/catalogue-summary-quick-filter-counts.test.sql (R1, R2),
-- product-price-template-import-batches.test.sql (P), perf-read-rpcs-and-indexes.test.sql,
-- catalogue-page-header-sorts.test.sql and catalogue-family-is-supply-type.test.sql (signature and grants).

begin;

drop function public.catalogue_products_page(text, text[], text[], text[], text[], text[], text, text, integer, integer, text[], uuid[], uuid);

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
  p_import_batch_id uuid default null,
  p_reference_price_states text[] default '{}'::text[]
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
  supplier_count bigint,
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
        and (
          pg_catalog.cardinality(p_reference_price_states) = 0
          or (
            'set' = any(p_reference_price_states)
            and (product.unit_price_cents <> 0 or product.reference_price_validation_id is not null)
          )
          or (
            'missing' = any(p_reference_price_states)
            and product.unit_price_cents = 0
            and product.reference_price_validation_id is null
          )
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
      linked_suppliers.supplier_count,
      paged.page_total_count as total_count
    from paged
    left join public.purchase_orders as reference_order
      on reference_order.id = paged.reference_price_source_order_id
      and reference_order.tenant_id = paged.tenant_id
    left join public.suppliers as reference_supplier
      on reference_supplier.id = reference_order.supplier_id
      and reference_supplier.tenant_id = paged.tenant_id
    cross join lateral (
      select pg_catalog.count(*)::bigint as supplier_count
      from public.supplier_catalog_items as supplier_item
      join public.suppliers as linked_supplier
        on linked_supplier.id = supplier_item.supplier_id
        and linked_supplier.tenant_id = supplier_item.tenant_id
      where supplier_item.tenant_id = paged.tenant_id
        and supplier_item.product_id = paged.id
        and supplier_item.is_active
    ) as linked_suppliers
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
      and (
        pg_catalog.cardinality(p_reference_price_states) = 0
        or (
          'set' = any(p_reference_price_states)
          and (product.unit_price_cents <> 0 or product.reference_price_validation_id is not null)
        )
        or (
          'missing' = any(p_reference_price_states)
          and product.unit_price_cents = 0
          and product.reference_price_validation_id is null
        )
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
    linked_suppliers.supplier_count,
    paged.page_total_count as total_count
  from paged
  left join public.purchase_orders as reference_order
    on reference_order.id = paged.reference_price_source_order_id
    and reference_order.tenant_id = paged.tenant_id
  left join public.suppliers as reference_supplier
    on reference_supplier.id = reference_order.supplier_id
    and reference_supplier.tenant_id = paged.tenant_id
  cross join lateral (
    select pg_catalog.count(*)::bigint as supplier_count
    from public.supplier_catalog_items as supplier_item
    join public.suppliers as linked_supplier
      on linked_supplier.id = supplier_item.supplier_id
      and linked_supplier.tenant_id = supplier_item.tenant_id
    where supplier_item.tenant_id = paged.tenant_id
      and supplier_item.product_id = paged.id
      and supplier_item.is_active
  ) as linked_suppliers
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

revoke execute on function public.catalogue_products_page(text, text[], text[], text[], text[], text[], text, text, integer, integer, text[], uuid[], uuid, text[]) from public, anon;
grant execute on function public.catalogue_products_page(text, text[], text[], text[], text[], text[], text, text, integer, integer, text[], uuid[], uuid, text[]) to authenticated;

comment on function public.catalogue_products_page(text, text[], text[], text[], text[], text[], text, text, integer, integer, text[], uuid[], uuid, text[]) is
  'One page of the active company''s catalogue with its filters. p_import_batch_id (optional) keeps the articles one import of the company created or, for a products and prices template import, created and updated. p_reference_price_states (optional: set, missing) keeps the articles with or without a reference price (missing: unit_price_cents = 0 and no validated reference). supplier_count: the suppliers the article is linked to (active supplier_catalog_items).';

drop function public.catalogue_products_summary();

create function public.catalogue_products_summary()
returns table (
  active_count bigint,
  covered_count bigint,
  without_supplier_price_count bigint,
  stale_count bigint,
  materials text[],
  categories text[],
  units text[],
  draft_count bigint,
  archived_count bigint,
  with_reference_price_count bigint,
  without_reference_price_count bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  with enriched as (
    select
      p.*,
      best_price.id as best_price_id,
      best_price.price_updated_at
    from public.products p
    left join lateral (
      select sp.id, coalesce(sp.updated_at, sp.created_at) as price_updated_at
      from public.supplier_pricebook sp
      join public.suppliers s
        on s.id = sp.supplier_id
        and s.tenant_id = sp.tenant_id
      where sp.tenant_id = p.tenant_id
        and sp.product_id = p.id
        and sp.is_active
        and sp.valid_from <= current_date
        and (sp.valid_to is null or sp.valid_to >= current_date)
        and public.supplier_offer_price_eligible(sp.unit_price_cents, sp.zero_price_kind)
      order by
        case when sp.estimate_units_per_purchase_unit is not null
          then pg_catalog.round(sp.unit_price_cents / sp.estimate_units_per_purchase_unit)
          else sp.unit_price_cents end asc,
        sp.updated_at desc,
        sp.id asc
      limit 1
    ) best_price on true
    where p.tenant_id = (select public.current_tenant_id())
  )
  select
    count(*) filter (where e.is_active)::bigint,
    count(*) filter (where e.best_price_id is not null)::bigint,
    count(*) filter (where e.best_price_id is null)::bigint,
    count(*) filter (
      where e.best_price_id is not null
        and current_date - e.price_updated_at::date > 90
    )::bigint,
    coalesce(array_agg(distinct e.material order by e.material) filter (where nullif(btrim(e.material), '') is not null), '{}'::text[]),
    coalesce(array_agg(distinct e.category order by e.category) filter (where nullif(btrim(e.category), '') is not null), '{}'::text[]),
    coalesce(array_agg(distinct e.unit order by e.unit) filter (where nullif(btrim(e.unit), '') is not null), '{}'::text[]),
    count(*) filter (where e.catalogue_status = 'draft')::bigint,
    count(*) filter (where not e.is_active)::bigint,
    count(*) filter (where e.unit_price_cents <> 0 or e.reference_price_validation_id is not null)::bigint,
    count(*) filter (where e.unit_price_cents = 0 and e.reference_price_validation_id is null)::bigint
  from enriched e;
$$;

revoke execute on function public.catalogue_products_summary() from public, anon;
grant execute on function public.catalogue_products_summary() to authenticated;

commit;
