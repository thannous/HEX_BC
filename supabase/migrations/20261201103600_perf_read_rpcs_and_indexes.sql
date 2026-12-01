-- Additive composite indexes for estimate_items reads and in-place performance
-- rewrites of public.get_affaires_counters and public.catalogue_products_page.
-- Preserves exact function signatures, security attributes (SECURITY INVOKER),
-- grants, RLS enforcement, filtering, sorting, pagination and return shapes.

begin;

-- 1. Composite indexes on public.estimate_items for ordered version reads
--    (read_estimate_version_items ORDER BY position ASC, id ASC) and
--    section/line filtering and counts.
create index if not exists estimate_items_tenant_version_position_id_idx
  on public.estimate_items (tenant_id, version_id, position asc, id asc);

create index if not exists estimate_items_tenant_version_item_type_idx
  on public.estimate_items (tenant_id, version_id, item_type);

-- Partial composite index for tenant + family filtering on catalogue products.
create index if not exists products_tenant_supply_type_id_idx
  on public.products (tenant_id, supply_type_id)
  where supply_type_id is not null;

-- 2. Optimize public.get_affaires_counters in-place:
--    - Evaluate auth.uid() once per call into v_actor_id.
--    - Compute the latest version lateral lookup at most once per project
--      (and skip it altogether for projects excluded by search/favorites).
--    - Aggregate all 7 counters in a single pass with COUNT(*) FILTER.
create or replace function public.get_affaires_counters(
  p_tenant_id uuid,
  p_owner_user_id uuid,
  p_search text default null,
  p_statuses public.estimate_status[] default null,
  p_favorites_only boolean default false
)
returns table (
  total_count integer,
  filtered_count integer,
  draft_count integer,
  sending_count integer,
  sent_count integer,
  accepted_count integer,
  archived_count integer
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_search text := nullif(pg_catalog.btrim(p_search), '');
  v_favorites_only boolean := coalesce(p_favorites_only, false);
  v_actor_id uuid := (select auth.uid());
  v_is_admin boolean;
begin
  if p_tenant_id is null then
    raise exception using message = 'AFFAIRES_TENANT_REQUIRED';
  end if;

  if p_tenant_id is distinct from (select public.current_tenant_id()) then
    raise exception using message = 'AFFAIRES_TENANT_MISMATCH';
  end if;

  v_is_admin := coalesce(
    (select public.has_tenant_role(
      p_tenant_id,
      array['admin'::public.tenant_role]
    )),
    false
  );

  if not v_is_admin
    and p_owner_user_id is not null
    and p_owner_user_id is distinct from v_actor_id
  then
    raise exception using message = 'AFFAIRES_OWNER_SCOPE_INVALID';
  end if;

  return query
  with scoped_projects as (
    select
      project.id,
      project.tenant_id,
      project.name,
      project.client_name,
      (favorite.project_id is not null) as is_favorite
    from public.estimate_projects as project
    left join public.user_favorite_projects as favorite
      on favorite.tenant_id = project.tenant_id
      and favorite.user_id = v_actor_id
      and favorite.project_id = project.id
    where project.tenant_id = p_tenant_id
      and project.is_archived = false
      and (
        v_is_admin
        or p_owner_user_id is null
        or project.user_id = p_owner_user_id
      )
  ),
  classified as (
    select
      project.matches_search,
      coalesce(
        latest_version.status,
        'draft'::public.estimate_status
      ) as effective_status
    from (
      select
        sp.id,
        sp.tenant_id,
        (
          (not v_favorites_only or sp.is_favorite)
          and (
            v_search is null
            or sp.name ilike '%' || v_search || '%'
            or coalesce(sp.client_name, '') ilike '%' || v_search || '%'
          )
        ) as matches_search
      from scoped_projects as sp
    ) as project
    left join lateral (
      select version.status
      from public.estimate_versions as version
      where project.matches_search
        and version.tenant_id = project.tenant_id
        and version.project_id = project.id
      order by
        version.version_number desc,
        version.updated_at desc,
        version.id desc
      limit 1
    ) as latest_version on true
  )
  select
    pg_catalog.count(*)::integer,
    pg_catalog.count(*) filter (
      where classified.matches_search
        and (
          p_statuses is null
          or pg_catalog.cardinality(p_statuses) = 0
          or classified.effective_status = any(p_statuses)
        )
    )::integer,
    pg_catalog.count(*) filter (
      where classified.matches_search
        and classified.effective_status = 'draft'::public.estimate_status
    )::integer,
    pg_catalog.count(*) filter (
      where classified.matches_search
        and classified.effective_status = 'sending'::public.estimate_status
    )::integer,
    pg_catalog.count(*) filter (
      where classified.matches_search
        and classified.effective_status = 'sent'::public.estimate_status
    )::integer,
    pg_catalog.count(*) filter (
      where classified.matches_search
        and classified.effective_status = 'accepted'::public.estimate_status
    )::integer,
    pg_catalog.count(*) filter (
      where classified.matches_search
        and classified.effective_status = 'archived'::public.estimate_status
    )::integer
  from classified;
end;
$$;

revoke all on function public.get_affaires_counters(
  uuid,
  uuid,
  text,
  public.estimate_status[],
  boolean
) from public, anon;
grant execute on function public.get_affaires_counters(
  uuid,
  uuid,
  text,
  public.estimate_status[],
  boolean
) to authenticated, service_role;

-- 3. Optimize public.catalogue_products_page in-place:
--    - Push explicit product.tenant_id = v_tenant_id (from current_tenant_id())
--      and supplier_price.tenant_id = product.tenant_id so Postgres uses
--      tenant-leading B-tree indexes instead of per-row correlated RLS SubPlans.
--    - Apply product-local filters BEFORE the LATERAL price lookup and reference
--      order/supplier joins.
--    - When neither p_price_statuses nor p_sort = 'best_supplier_price_cents'
--      depends on supplier prices, paginate first and run the LATERAL price and
--      reference joins only on the <= 100 returned page rows.
create or replace function public.catalogue_products_page(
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
  p_supply_type_ids uuid[] default '{}'::uuid[]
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
    with matched as (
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
        case when p_sort = 'unit_price_cents' and p_dir = 'asc' then matched.unit_price_cents end asc,
        case when p_sort = 'unit_price_cents' and p_dir = 'desc' then matched.unit_price_cents end desc,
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
      case when p_sort = 'unit_price_cents' and p_dir = 'asc' then paged.unit_price_cents end asc,
      case when p_sort = 'unit_price_cents' and p_dir = 'desc' then paged.unit_price_cents end desc,
      case when p_sort = 'updated_at' and p_dir = 'asc' then paged.updated_at end asc,
      case when p_sort = 'updated_at' and p_dir = 'desc' then paged.updated_at end desc,
      case when p_sort = 'reliability_score' and p_dir = 'asc' then paged.reliability_score end asc nulls last,
      case when p_sort = 'reliability_score' and p_dir = 'desc' then paged.reliability_score end desc nulls last,
      paged.id asc;
    return;
  end if;

  return query
  with matched as (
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
      case when p_sort = 'unit_price_cents' and p_dir = 'asc' then filtered.unit_price_cents end asc,
      case when p_sort = 'unit_price_cents' and p_dir = 'desc' then filtered.unit_price_cents end desc,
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
    case when p_sort = 'unit_price_cents' and p_dir = 'asc' then paged.unit_price_cents end asc,
    case when p_sort = 'unit_price_cents' and p_dir = 'desc' then paged.unit_price_cents end desc,
    case when p_sort = 'best_supplier_price_cents' and p_dir = 'asc' then paged.computed_best_supplier_price_cents end asc nulls last,
    case when p_sort = 'best_supplier_price_cents' and p_dir = 'desc' then paged.computed_best_supplier_price_cents end desc nulls last,
    case when p_sort = 'updated_at' and p_dir = 'asc' then paged.updated_at end asc,
    case when p_sort = 'updated_at' and p_dir = 'desc' then paged.updated_at end desc,
    case when p_sort = 'reliability_score' and p_dir = 'asc' then paged.reliability_score end asc nulls last,
    case when p_sort = 'reliability_score' and p_dir = 'desc' then paged.reliability_score end desc nulls last,
    paged.id asc;
end;
$$;

revoke execute on function public.catalogue_products_page(
  text,
  text[],
  text[],
  text[],
  text[],
  text[],
  text,
  text,
  integer,
  integer,
  text[],
  uuid[]
) from public, anon;
grant execute on function public.catalogue_products_page(
  text,
  text[],
  text[],
  text[],
  text[],
  text[],
  text,
  text,
  integer,
  integer,
  text[],
  uuid[]
) to authenticated;

commit;
