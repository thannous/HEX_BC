-- TI-620 follow-up of #750: the price manager's table (supplier_prices_page/_summary, behind GET /api/prices),
-- the catalogue list (catalogue_products_page/_summary, behind GET /api/catalogue?view=page) and the price form's
-- search boxes (price_lookup_options, behind GET /api/prices/lookups) relied on row policies alone, which show a
-- member of several companies the rows of all of them. Each base read now keeps the active company
-- (public.current_tenant_id()), so counts, pages, cursors and the 50-row lookup limit apply within it.
--
-- Same signatures, return types, security invoker, search_path and grants as the latest definitions
-- (20260714181718, 20260712201900, 20261127120151, 20261017093407); only the tenant condition is added. Nothing is
-- dropped, no row changes, no access is widened: a member of a single company reads exactly what they read before,
-- and a caller without an active company reads nothing. Offers keep their article's company (their catalogue item
-- sets tenant_id and requires the supplier and the article in the same company), so the per-article offer reads
-- inside the catalogue functions need no condition of their own.

begin;

create or replace function public.supplier_prices_page(
  p_q text default null,
  p_freshness text[] default '{}'::text[],
  p_product_id uuid default null,
  p_supplier_id uuid default null,
  p_sort text default 'updated_at',
  p_dir text default 'desc',
  p_page integer default 1,
  p_size integer default 25
)
returns table (
  id uuid,
  created_at timestamptz,
  updated_at timestamptz,
  supplier_id uuid,
  product_id uuid,
  supplier_catalog_item_id uuid,
  supplier_sku text,
  product_url text,
  unit text,
  min_quantity numeric,
  unit_price_cents integer,
  currency text,
  valid_from date,
  valid_to date,
  is_active boolean,
  source_import_id uuid,
  source_mapped_row_id uuid,
  notes text,
  supplier_name text,
  product_name text,
  product_reference text,
  freshness text,
  age_days integer,
  total_count bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  with enriched as (
    select
      sp.id,
      sp.created_at,
      sp.updated_at,
      sp.supplier_id,
      sp.product_id,
      sp.supplier_catalog_item_id,
      item.supplier_sku,
      item.product_url,
      sp.unit,
      sp.min_quantity,
      sp.unit_price_cents,
      sp.currency,
      sp.valid_from,
      sp.valid_to,
      sp.is_active,
      sp.source_import_id,
      sp.source_mapped_row_id,
      sp.notes,
      s.name as supplier_name,
      p.designation as product_name,
      p.reference as product_reference,
      greatest(current_date - coalesce(sp.updated_at, sp.created_at)::date, 0)::integer as age_days,
      case
        when current_date - coalesce(sp.updated_at, sp.created_at)::date <= 30 then 'fresh'
        when current_date - coalesce(sp.updated_at, sp.created_at)::date <= 90 then 'aging'
        else 'stale'
      end as freshness
    from public.supplier_pricebook sp
    join public.supplier_catalog_items item on item.id = sp.supplier_catalog_item_id
    join public.suppliers s on s.id = sp.supplier_id
    join public.products p on p.id = sp.product_id
    where sp.tenant_id = (select public.current_tenant_id())
  ),
  filtered as (
    select e.*
    from enriched e
    where (p_product_id is null or e.product_id = p_product_id)
      and (p_supplier_id is null or e.supplier_id = p_supplier_id)
      and (cardinality(p_freshness) = 0 or e.freshness = any(p_freshness))
      and (
        nullif(btrim(p_q), '') is null
        or public.catalogue_normalize_search(coalesce(e.supplier_name, ''))
          like '%' || public.catalogue_normalize_search(btrim(p_q)) || '%'
        or public.catalogue_normalize_search(
          coalesce(e.product_reference, '') || ' ' || coalesce(e.product_name, '')
        ) like '%' || public.catalogue_normalize_search(btrim(p_q)) || '%'
        or public.catalogue_normalize_search(coalesce(e.supplier_sku, ''))
          like '%' || public.catalogue_normalize_search(btrim(p_q)) || '%'
      )
  )
  select
    f.id,
    f.created_at,
    f.updated_at,
    f.supplier_id,
    f.product_id,
    f.supplier_catalog_item_id,
    f.supplier_sku,
    f.product_url,
    f.unit,
    f.min_quantity,
    f.unit_price_cents,
    f.currency,
    f.valid_from,
    f.valid_to,
    f.is_active,
    f.source_import_id,
    f.source_mapped_row_id,
    f.notes,
    f.supplier_name,
    f.product_name,
    f.product_reference,
    f.freshness,
    f.age_days,
    count(*) over ()::bigint as total_count
  from filtered f
  order by
    case when p_sort = 'supplier' and p_dir = 'asc' then lower(f.supplier_name) end asc,
    case when p_sort = 'supplier' and p_dir = 'desc' then lower(f.supplier_name) end desc,
    case when p_sort = 'product' and p_dir = 'asc' then lower(f.product_name) end asc,
    case when p_sort = 'product' and p_dir = 'desc' then lower(f.product_name) end desc,
    case when p_sort = 'unit_price_cents' and p_dir = 'asc' then f.unit_price_cents end asc,
    case when p_sort = 'unit_price_cents' and p_dir = 'desc' then f.unit_price_cents end desc,
    case when p_sort = 'updated_at' and p_dir = 'asc' then f.updated_at end asc,
    case when p_sort = 'updated_at' and p_dir = 'desc' then f.updated_at end desc,
    f.id asc
  offset (greatest(p_page, 1) - 1) * least(greatest(p_size, 1), 100)
  limit least(greatest(p_size, 1), 100);
$$;

create or replace function public.supplier_prices_summary(
  p_product_id uuid default null,
  p_supplier_id uuid default null
)
returns table (
  total_count bigint,
  fresh_count bigint,
  aging_count bigint,
  stale_count bigint,
  unique_suppliers_count bigint
)
language sql
stable
security invoker
set search_path = ''
as $$
  select
    count(*)::bigint,
    count(*) filter (where current_date - coalesce(sp.updated_at, sp.created_at)::date <= 30)::bigint,
    count(*) filter (
      where current_date - coalesce(sp.updated_at, sp.created_at)::date between 31 and 90
    )::bigint,
    count(*) filter (where current_date - coalesce(sp.updated_at, sp.created_at)::date > 90)::bigint,
    count(distinct sp.supplier_id)::bigint
  from public.supplier_pricebook sp
  where sp.tenant_id = (select public.current_tenant_id())
    and (p_product_id is null or sp.product_id = p_product_id)
    and (p_supplier_id is null or sp.supplier_id = p_supplier_id);
$$;

create or replace function public.price_lookup_options(
  p_kind text,
  p_q text default null,
  p_selected_id uuid default null,
  p_limit integer default 50
)
returns table (
  kind text,
  id uuid,
  label text,
  reference text
)
language sql
stable
security invoker
set search_path = ''
as $$
  (
    select
      'supplier'::text,
      s.id,
      s.name,
      null::text
    from public.suppliers s
    where p_kind = 'supplier'
      and s.tenant_id = (select public.current_tenant_id())
      and (s.is_active or s.id = p_selected_id)
      and (
        s.id = p_selected_id
        or nullif(btrim(p_q), '') is null
        or public.catalogue_normalize_search(s.name) like '%' || public.catalogue_normalize_search(btrim(p_q)) || '%'
      )
    order by (s.id = p_selected_id) desc, lower(s.name), s.id
    limit least(greatest(p_limit, 1), 50)
  )
  union all
  (
    select
      'product'::text,
      p.id,
      p.designation,
      p.reference
    from public.products p
    where p_kind = 'product'
      and p.tenant_id = (select public.current_tenant_id())
      and (p.is_active or p.id = p_selected_id)
      and (
        p.id = p_selected_id
        or nullif(btrim(p_q), '') is null
        or public.catalogue_normalize_search(coalesce(p.reference, '') || ' ' || p.designation)
          like '%' || public.catalogue_normalize_search(btrim(p_q)) || '%'
      )
    order by (p.id = p_selected_id) desc, lower(p.designation), p.id
    limit least(greatest(p_limit, 1), 50)
  );
$$;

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
language sql
stable
security invoker
set search_path = ''
as $$
  with enriched as (
    select
      product.id,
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
      reference_order.reference as reference_price_source_order_reference,
      reference_supplier.name as reference_price_source_supplier_name,
      product.reference_price_source_date,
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
      product.catalogue_status,
      product.supply_type_id,
      supply_type.name as supply_type_name,
      product.reliability_score
    from public.products product
    left join public.supply_types supply_type
      on supply_type.id = product.supply_type_id
      and supply_type.tenant_id = product.tenant_id
    left join public.purchase_orders reference_order
      on reference_order.id = product.reference_price_source_order_id
      and reference_order.tenant_id = product.tenant_id
    left join public.suppliers reference_supplier
      on reference_supplier.id = reference_order.supplier_id
      and reference_supplier.tenant_id = product.tenant_id
    left join lateral (
      select
        supplier_price.id,
        -- 2.9: compared and shown per estimate unit (a bar of 3 m at 262,45 € is 87,48 € per metre).
        case when supplier_price.estimate_units_per_purchase_unit is not null
          then pg_catalog.round(supplier_price.unit_price_cents / supplier_price.estimate_units_per_purchase_unit)::integer
          else supplier_price.unit_price_cents end as unit_price_cents,
        supplier.name as supplier_name,
        coalesce(supplier_price.updated_at, supplier_price.created_at) as price_updated_at,
        public.supplier_offer_price_eligible(supplier_price.unit_price_cents, supplier_price.zero_price_kind) as price_eligible,
        count(*) over ()::bigint as price_count
      from public.supplier_pricebook supplier_price
      join public.suppliers supplier on supplier.id = supplier_price.supplier_id
      where supplier_price.product_id = product.id
        and supplier_price.is_active
        and supplier_price.valid_from <= current_date
        and (supplier_price.valid_to is null or supplier_price.valid_to >= current_date)
      order by public.supplier_offer_price_eligible(supplier_price.unit_price_cents, supplier_price.zero_price_kind) desc,
        case when supplier_price.estimate_units_per_purchase_unit is not null
          then pg_catalog.round(supplier_price.unit_price_cents / supplier_price.estimate_units_per_purchase_unit)
          else supplier_price.unit_price_cents end asc, supplier_price.updated_at desc, supplier_price.id asc
      limit 1
    ) best_price on true
    where product.tenant_id = (select public.current_tenant_id())
  ),
  filtered as (
    select enriched.*
    from enriched
    where (
      nullif(btrim(p_q), '') is null
      or public.catalogue_normalize_search(
        coalesce(enriched.reference, '') || ' ' ||
        coalesce(enriched.designation, '') || ' ' ||
        coalesce(enriched.supply_type_name, '') || ' ' ||
        coalesce(enriched.product_type, '') || ' ' ||
        coalesce(enriched.material, '') || ' ' ||
        coalesce(enriched.grade, '') || ' ' ||
        coalesce(enriched.dimensions, '') || ' ' ||
        coalesce(enriched.standard, '')
      ) like '%' || public.catalogue_normalize_search(btrim(p_q)) || '%'
    )
      and (cardinality(p_materials) = 0 or coalesce(enriched.material, '') = any(p_materials))
      and (cardinality(p_categories) = 0 or coalesce(enriched.category, '') = any(p_categories))
      and (cardinality(p_units) = 0 or coalesce(enriched.unit, '') = any(p_units))
      and (cardinality(p_price_statuses) = 0 or enriched.price_status = any(p_price_statuses))
      and (
        cardinality(p_statuses) = 0
        or (enriched.is_active and 'active' = any(p_statuses))
        or (not enriched.is_active and 'archived' = any(p_statuses))
      )
      and (cardinality(p_catalogue_statuses) = 0 or enriched.catalogue_status = any(p_catalogue_statuses))
      and (cardinality(p_supply_type_ids) = 0 or enriched.supply_type_id = any(p_supply_type_ids))
  )
  select
    filtered.id,
    filtered.created_at,
    filtered.updated_at,
    filtered.reference,
    filtered.designation,
    filtered.unit_price_cents,
    filtered.is_active,
    filtered.category,
    filtered.product_type,
    filtered.material,
    filtered.grade,
    filtered.dimensions,
    filtered.standard,
    filtered.unit,
    filtered.reference_quantity,
    filtered.reference_transport_mode,
    filtered.reference_price_validation_id,
    filtered.reference_price_source_order_id,
    filtered.reference_price_source_order_reference,
    filtered.reference_price_source_supplier_name,
    filtered.reference_price_source_date,
    filtered.supplier_price_count,
    filtered.best_supplier_price_cents,
    filtered.best_supplier_name,
    filtered.best_supplier_price_updated_at,
    filtered.price_status,
    filtered.catalogue_status,
    filtered.supply_type_id,
    filtered.supply_type_name,
    filtered.reliability_score,
    count(*) over ()::bigint as total_count
  from filtered
  order by
    case when p_sort = 'designation' and p_dir = 'asc' then lower(filtered.designation) end asc,
    case when p_sort = 'designation' and p_dir = 'desc' then lower(filtered.designation) end desc,
    case when p_sort = 'material' and p_dir = 'asc' then lower(filtered.material) end asc nulls last,
    case when p_sort = 'material' and p_dir = 'desc' then lower(filtered.material) end desc nulls last,
    case when p_sort = 'unit_price_cents' and p_dir = 'asc' then filtered.unit_price_cents end asc,
    case when p_sort = 'unit_price_cents' and p_dir = 'desc' then filtered.unit_price_cents end desc,
    case when p_sort = 'best_supplier_price_cents' and p_dir = 'asc' then filtered.best_supplier_price_cents end asc nulls last,
    case when p_sort = 'best_supplier_price_cents' and p_dir = 'desc' then filtered.best_supplier_price_cents end desc nulls last,
    case when p_sort = 'updated_at' and p_dir = 'asc' then filtered.updated_at end asc,
    case when p_sort = 'updated_at' and p_dir = 'desc' then filtered.updated_at end desc,
    -- Review queue: an unrated article never outranks a rated one, whatever the direction.
    case when p_sort = 'reliability_score' and p_dir = 'asc' then filtered.reliability_score end asc nulls last,
    case when p_sort = 'reliability_score' and p_dir = 'desc' then filtered.reliability_score end desc nulls last,
    filtered.id asc
  offset (greatest(p_page, 1) - 1) * least(greatest(p_size, 1), 100)
  limit least(greatest(p_size, 1), 100);
$$;

create or replace function public.catalogue_products_summary()
returns table (
  active_count bigint,
  covered_count bigint,
  without_supplier_price_count bigint,
  stale_count bigint,
  materials text[],
  categories text[],
  units text[]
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
      where sp.product_id = p.id
        and sp.is_active
        and sp.valid_from <= current_date
        and (sp.valid_to is null or sp.valid_to >= current_date)
        and public.supplier_offer_price_eligible(sp.unit_price_cents, sp.zero_price_kind)
      order by sp.unit_price_cents asc, sp.updated_at desc, sp.id asc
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
    coalesce(array_agg(distinct e.unit order by e.unit) filter (where nullif(btrim(e.unit), '') is not null), '{}'::text[])
  from enriched e;
$$;

revoke execute on function public.supplier_prices_page(text, text[], uuid, uuid, text, text, integer, integer) from public, anon;
grant execute on function public.supplier_prices_page(text, text[], uuid, uuid, text, text, integer, integer) to authenticated;
revoke execute on function public.supplier_prices_summary(uuid, uuid) from public, anon;
grant execute on function public.supplier_prices_summary(uuid, uuid) to authenticated;
revoke execute on function public.price_lookup_options(text, text, uuid, integer) from public, anon;
grant execute on function public.price_lookup_options(text, text, uuid, integer) to authenticated;
revoke execute on function public.catalogue_products_page(text, text[], text[], text[], text[], text[], text, text, integer, integer, text[], uuid[]) from public, anon;
grant execute on function public.catalogue_products_page(text, text[], text[], text[], text[], text[], text, text, integer, integer, text[], uuid[]) to authenticated;
revoke execute on function public.catalogue_products_summary() from public, anon;
grant execute on function public.catalogue_products_summary() to authenticated;

commit;
