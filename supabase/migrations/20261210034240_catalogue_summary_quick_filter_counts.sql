-- Products table quick filters: the catalogue summary (catalogue_products_summary, behind GET /api/catalogue?view=page)
-- also counts the drafts and the archived articles of the active company, so the counters above the list (« Brouillons »,
-- « Archivés », beside « Sans tarif fournisseur » and « Tarif à revalider ») come from this one aggregate.
--
-- Each counter equals the list the matching filter shows (catalogue_status = draft, status = archived,
-- price_status = none, price_status = stale). The best offer an article's staleness is read from is now chosen as
-- catalogue_products_page chooses it: an eligible, active and current offer of a supplier of the same company, the
-- cheapest per estimate unit (purchase-unit conversion), the latest, then the lowest id. The former summary took the
-- cheapest raw purchase price and no supplier, so its « stale » count could differ from the stale filter's list.
--
-- Same name, no argument, security invoker, search_path and grants as 20261130111522; two output columns are added,
-- which needs the function dropped and created again inside this transaction. Nothing else is dropped, no row
-- changes and no access is widened: the active company (public.current_tenant_id()) still bounds every count.

begin;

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
  archived_count bigint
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
    count(*) filter (where not e.is_active)::bigint
  from enriched e;
$$;

revoke execute on function public.catalogue_products_summary() from public, anon;
grant execute on function public.catalogue_products_summary() to authenticated;

commit;
