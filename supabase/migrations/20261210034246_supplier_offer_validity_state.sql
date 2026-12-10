-- Prix fournisseurs, same table as Produits: the page states each tariff by its validity instead of its age.
--
-- 1. public.supplier_offer_validity_end(valid_from, valid_to): the last day a supplier tariff counts, the earlier of
--    its end of validity and six months after its start. It is the `expired` rule of
--    public.product_reference_price_proposal (20261117195542): a tariff is expired when
--    `valid_to < current_date or current_date > (valid_from + interval '6 months')::date`, i.e. when the day is after
--    this last day. That RPC is left as it is.
-- 2. public.supplier_offer_validity_state(valid_from, valid_to, on_day): « upcoming » (À venir) before valid_from,
--    « expired » (Expiré) after the last day, « watch » (À surveiller) when it expires within the next 30 days (its
--    last day is less than 30 days away), « current » (À jour) otherwise. The page, its counters and later readers of
--    valid tariffs (kits) use this one rule; src/lib/catalogue/supplier-offer-validity.ts holds the same thresholds.
-- 3. public.supplier_prices_page gains the state, the last day and the supplier reference the RPC reads (the offer's,
--    else its supplier catalog item's), filters on state, on a missing supplier reference (the RPC's
--    `missing_supplier_reference`: such tariffs never count in the reference price) and on unit, and a `validity`
--    sort. Its earlier parameters, columns and `freshness` filter are kept for older callers.
-- 4. public.supplier_prices_summary gains the counts per state and without supplier reference, and the suppliers and
--    units of the tariffs (filter choices). Its earlier columns are kept.
--
-- Both list functions change their signature or columns, so they are dropped and created again with the same
-- security invoker, search_path, active-company condition (20261130111522) and grants. No table, column or row
-- changes; no access is widened.

begin;

create or replace function public.supplier_offer_validity_end(p_valid_from date, p_valid_to date)
returns date
language sql
immutable
parallel safe
set search_path = ''
as $$
  select least(p_valid_to, (p_valid_from + interval '6 months')::date);
$$;

comment on function public.supplier_offer_validity_end(date, date) is
  'Last day a supplier tariff counts: the earlier of valid_to and valid_from + 6 months (the expired rule of product_reference_price_proposal).';

create or replace function public.supplier_offer_validity_state(p_valid_from date, p_valid_to date, p_on date)
returns text
language sql
immutable
parallel safe
set search_path = ''
as $$
  select case
    when p_valid_from > p_on then 'upcoming'
    when p_on > public.supplier_offer_validity_end(p_valid_from, p_valid_to) then 'expired'
    when public.supplier_offer_validity_end(p_valid_from, p_valid_to) - p_on < 30 then 'watch'
    else 'current'
  end;
$$;

comment on function public.supplier_offer_validity_state(date, date, date) is
  'État du tarif on a day: upcoming (before valid_from), expired (after supplier_offer_validity_end), watch (expires within 30 days), current.';

revoke all on function public.supplier_offer_validity_end(date, date) from public, anon;
grant execute on function public.supplier_offer_validity_end(date, date) to authenticated, service_role;
revoke all on function public.supplier_offer_validity_state(date, date, date) from public, anon;
grant execute on function public.supplier_offer_validity_state(date, date, date) to authenticated, service_role;

drop function if exists public.supplier_prices_page(text, text[], uuid, uuid, text, text, integer, integer);

create function public.supplier_prices_page(
  p_q text default null,
  p_freshness text[] default '{}'::text[],
  p_product_id uuid default null,
  p_supplier_id uuid default null,
  p_sort text default 'updated_at',
  p_dir text default 'desc',
  p_page integer default 1,
  p_size integer default 25,
  p_states text[] default '{}'::text[],
  p_missing_supplier_reference boolean default false,
  p_units text[] default '{}'::text[]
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
  validity_state text,
  validity_end date,
  supplier_reference text,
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
      end as freshness,
      public.supplier_offer_validity_state(sp.valid_from, sp.valid_to, current_date) as validity_state,
      public.supplier_offer_validity_end(sp.valid_from, sp.valid_to) as validity_end,
      coalesce(nullif(btrim(sp.supplier_sku), ''), nullif(btrim(item.supplier_sku), '')) as supplier_reference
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
      and (cardinality(p_states) = 0 or e.validity_state = any(p_states))
      and (not coalesce(p_missing_supplier_reference, false) or e.supplier_reference is null)
      and (cardinality(p_units) = 0 or e.unit = any(p_units))
      and (
        nullif(btrim(p_q), '') is null
        or public.catalogue_normalize_search(coalesce(e.supplier_name, ''))
          like '%' || public.catalogue_normalize_search(btrim(p_q)) || '%'
        or public.catalogue_normalize_search(
          coalesce(e.product_reference, '') || ' ' || coalesce(e.product_name, '')
        ) like '%' || public.catalogue_normalize_search(btrim(p_q)) || '%'
        or public.catalogue_normalize_search(coalesce(e.supplier_sku, '') || ' ' || coalesce(e.supplier_reference, ''))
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
    f.validity_state,
    f.validity_end,
    f.supplier_reference,
    count(*) over ()::bigint as total_count
  from filtered f
  order by
    case when p_sort = 'supplier' and p_dir = 'asc' then lower(f.supplier_name) end asc,
    case when p_sort = 'supplier' and p_dir = 'desc' then lower(f.supplier_name) end desc,
    case when p_sort = 'product' and p_dir = 'asc' then lower(f.product_name) end asc,
    case when p_sort = 'product' and p_dir = 'desc' then lower(f.product_name) end desc,
    case when p_sort = 'unit_price_cents' and p_dir = 'asc' then f.unit_price_cents end asc,
    case when p_sort = 'unit_price_cents' and p_dir = 'desc' then f.unit_price_cents end desc,
    case when p_sort = 'validity' and p_dir = 'asc' then f.validity_end end asc,
    case when p_sort = 'validity' and p_dir = 'desc' then f.validity_end end desc,
    case when p_sort = 'validity' and p_dir = 'asc' then f.valid_from end asc,
    case when p_sort = 'validity' and p_dir = 'desc' then f.valid_from end desc,
    case when p_sort = 'updated_at' and p_dir = 'asc' then f.updated_at end asc,
    case when p_sort = 'updated_at' and p_dir = 'desc' then f.updated_at end desc,
    f.id asc
  offset (greatest(p_page, 1) - 1) * least(greatest(p_size, 1), 100)
  limit least(greatest(p_size, 1), 100);
$$;

drop function if exists public.supplier_prices_summary(uuid, uuid);

create function public.supplier_prices_summary(
  p_product_id uuid default null,
  p_supplier_id uuid default null
)
returns table (
  total_count bigint,
  fresh_count bigint,
  aging_count bigint,
  stale_count bigint,
  unique_suppliers_count bigint,
  current_count bigint,
  watch_count bigint,
  expired_count bigint,
  upcoming_count bigint,
  missing_supplier_reference_count bigint,
  suppliers jsonb,
  units text[]
)
language sql
stable
security invoker
set search_path = ''
as $$
  with offers as (
    select
      sp.supplier_id,
      sp.product_id,
      sp.unit,
      coalesce(sp.updated_at, sp.created_at)::date as touched_on,
      public.supplier_offer_validity_state(sp.valid_from, sp.valid_to, current_date) as validity_state,
      coalesce(nullif(btrim(sp.supplier_sku), ''), nullif(btrim(item.supplier_sku), '')) as supplier_reference
    from public.supplier_pricebook sp
    join public.supplier_catalog_items item on item.id = sp.supplier_catalog_item_id
    where sp.tenant_id = (select public.current_tenant_id())
      and (p_product_id is null or sp.product_id = p_product_id)
  ),
  counted as (
    select * from offers o where p_supplier_id is null or o.supplier_id = p_supplier_id
  )
  select
    (select count(*) from counted)::bigint,
    (select count(*) from counted where current_date - touched_on <= 30)::bigint,
    (select count(*) from counted where current_date - touched_on between 31 and 90)::bigint,
    (select count(*) from counted where current_date - touched_on > 90)::bigint,
    (select count(distinct supplier_id) from counted)::bigint,
    (select count(*) from counted where validity_state = 'current')::bigint,
    (select count(*) from counted where validity_state = 'watch')::bigint,
    (select count(*) from counted where validity_state = 'expired')::bigint,
    (select count(*) from counted where validity_state = 'upcoming')::bigint,
    (select count(*) from counted where supplier_reference is null)::bigint,
    -- The filter choices ignore the supplier filter, so the chosen supplier can be changed.
    coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'name', s.name) order by lower(s.name), s.id)
      from public.suppliers s
      where s.id in (select o.supplier_id from offers o)
    ), '[]'::jsonb),
    coalesce((select array_agg(distinct o.unit order by o.unit) from offers o where nullif(btrim(o.unit), '') is not null),
      '{}'::text[]);
$$;

revoke execute on function public.supplier_prices_page(text, text[], uuid, uuid, text, text, integer, integer, text[], boolean, text[]) from public, anon;
grant execute on function public.supplier_prices_page(text, text[], uuid, uuid, text, text, integer, integer, text[], boolean, text[]) to authenticated;
revoke execute on function public.supplier_prices_summary(uuid, uuid) from public, anon;
grant execute on function public.supplier_prices_summary(uuid, uuid) to authenticated;

commit;
