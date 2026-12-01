-- Keep the existing aggregate RPC and its callers. Both parts of the new read
-- see the same accepted version, orders and catalogue in one statement snapshot.
create function public.affaire_supply_cost_with_forecast(p_project_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  summary jsonb := public.affaire_supply_cost(p_project_id);
  budget_id uuid := (summary #>> '{budget_version,id}')::uuid;
  tenant uuid := public.current_tenant_id();
  actor uuid := auth.uid();
  is_admin boolean := public.has_tenant_role(tenant, array['admin'::public.tenant_role]);
  today date := (statement_timestamp() at time zone 'UTC')::date;
  fresh_after timestamptz := statement_timestamp() - make_interval(days => private.estimate_purchase_stale_days(tenant));
  forecast jsonb;
begin
  if budget_id is null then
    return summary || jsonb_build_object('forecast', null);
  end if;
  -- unresolved_orders already observes order visibility. Hidden orders must
  -- affect neither the availability nor the values of the article breakdown.
  if (summary #>> '{not_counted,unresolved_orders}')::integer > 0 then
    return summary || jsonb_build_object('forecast', jsonb_build_object('available', false, 'rows', '[]'::jsonb));
  end if;

  with budget as materialized (
    select i.id, i.title, i.quantity, i.unit_price_ht_cents as base_price,
      nullif(btrim(coalesce(i.unit_code, i.description)), '') as unit,
      coalesce(i.product_id, selected.product_id) as product_id, i.supply_type_id,
      i.selected_supplier_price_id, selected.supplier_catalog_item_id as selected_ref,
      i.fo_price_origin, v.currency, nullif(lower(btrim(product.product_type)), '') as product_type
    from public.estimate_items i
    join public.estimate_versions v on v.id = i.version_id and v.tenant_id = i.tenant_id
    left join public.supplier_pricebook selected on selected.id = i.selected_supplier_price_id and selected.tenant_id = tenant
    left join public.products product on product.id = coalesce(i.product_id, selected.product_id) and product.tenant_id = tenant
    where i.version_id = budget_id and i.tenant_id = tenant and i.item_type = 'line' and i.pricing_status = 'priced'
      and (i.unit_price_ht_cents > 0 or i.product_id is not null or i.selected_supplier_price_id is not null or (i.supply_type_id is not null
        and coalesce(i.line_nature::text, '') not in ('labor_only', 'pose_only')))
  ), by_product as (
    select product_id, count(*) as lines from budget where product_id is not null group by product_id
  ), order_ids as (
    select po.id from public.purchase_orders po
    where po.tenant_id = tenant and po.project_id = p_project_id
    union
    select po.id from public.estimate_versions v
    join public.purchase_orders po on po.tenant_id = v.tenant_id and po.source_estimate_version_id = v.id
    where v.tenant_id = tenant and v.project_id = p_project_id
  ), orders as materialized (
    select oi.*, po.source_estimate_version_id
    from order_ids ids join public.purchase_orders po on po.id = ids.id
    join public.purchase_order_items oi on oi.purchase_order_id = po.id and oi.tenant_id = po.tenant_id
    where (is_admin or po.user_id = actor) and po.status in ('draft','sent','confirmed','received')
      and oi.line_kind = 'article' and oi.imputation is distinct from 'overhead'
  ), assignments as (
    select b.id, o.id as order_item_id,
      (o.product_id is not null and b.product_id is not null and o.product_id <> b.product_id) as ambiguous
    from orders o join budget b on b.id = o.source_estimate_item_id
    where o.source_estimate_version_id = budget_id
    union all
    select b.id, o.id, bp.lines <> 1
    from orders o join budget b on b.product_id = o.product_id
    join by_product bp on bp.product_id = b.product_id
    where o.source_estimate_version_id is distinct from budget_id or o.source_estimate_item_id is null
  ), assigned as (
    select b.id, o.quantity, a.ambiguous,
      case when private.purchase_unit_token(o.unit) = private.purchase_unit_token(b.unit) then 1
        when private.purchase_unit_token(snapshot.part #>> '{_snapshot,offer_unit}') = private.purchase_unit_token(o.unit)
          and private.purchase_unit_token(snapshot.part #>> '{_snapshot,offer_estimate_unit_code}') = private.purchase_unit_token(b.unit)
          then (snapshot.part #>> '{_snapshot,offer_units_per_purchase_unit}')::numeric end as factor
    from assignments a join budget b on b.id = a.id join orders o on o.id = a.order_item_id
    left join lateral (
      select item.value as part from private.estimate_purchase_receipts r
      cross join lateral jsonb_array_elements(r.review_snapshot) item
      where r.tenant_id = tenant and r.source_version_id = o.source_estimate_version_id
        and item.value ->> 'item_id' = o.source_estimate_item_id::text
        and r.result -> 'orders' @> jsonb_build_array(jsonb_build_object('purchase_order_id', o.purchase_order_id))
        and private.purchase_unit_token(o.unit) is distinct from private.purchase_unit_token(b.unit)
      limit 1
    ) snapshot on true
  ), covered as (
    select id, sum(quantity * factor) as quantity, bool_or(ambiguous or factor is null) as uncertain
    from assigned group by id
  ), unknown_orders as (
    select distinct o.supply_type_id from orders o where o.product_id is null
      and (o.source_estimate_version_id is distinct from budget_id or o.source_estimate_item_id is null)
  ), retained_quotes as (
    select distinct l.product_id, nullif(lower(btrim(l.product_type)), '') as product_type
    from public.material_request_lines l
    join public.material_requests r on r.id = l.request_id and r.tenant_id = l.tenant_id
    where r.tenant_id = tenant and r.project_id = p_project_id
      and l.imputation = 'project' and l.price_quote_id is not null
      and not exists (select 1 from orders o where o.material_request_line_id = l.id)
  ), remaining as (
    select b.*, case when c.uncertain or exists (select 1 from unknown_orders u
          where u.supply_type_id is null or b.supply_type_id is null or u.supply_type_id = b.supply_type_id)
        or b.quantity is null then null else greatest(b.quantity - coalesce(c.quantity, 0), 0) end as qty
    from budget b left join covered c on c.id = b.id
  ), compared as (
    select b.*, offer.*, case
      when b.qty is null then 'Quantité ou rattachement de commande à vérifier'
      when b.base_price is null or b.unit is null then 'Prix ou unité du devis à vérifier'
      when b.currency <> 'EUR' then 'Devise du devis à vérifier'
      when b.fo_price_origin ->> 'kind' = 'site' then 'Tarif négocié pour ce chantier à confirmer'
      when exists (select 1 from retained_quotes rq where rq.product_id = b.product_id
        or (rq.product_id is null and (rq.product_type is null or b.product_type is null or rq.product_type = b.product_type)))
        then 'Offre chantier retenue : quantités et prix à rapprocher'
      when offer.matches is null then 'Aucune offre fournisseur comparable et valable'
      when offer.matches > 1 then 'Plusieurs offres applicables à départager'
      when offer.purchase_price is null then 'Indexation du tarif à vérifier'
    end as reason
    from remaining b
    left join lateral (
      select count(*) over () as matches, latest.*
      from (
        select distinct on (ci.id, sp.unit, sp.transport_mode) s.name as supplier, ci.supplier_sku as reference,
          sp.unit as purchase_unit, q.units as purchase_qty,
          case when ix.values_count <= 1 then round(sp.unit_price_cents * coalesce(ix.multiplier, 1)) end as purchase_price
        from public.supplier_pricebook sp
        join public.supplier_catalog_items ci on ci.id = sp.supplier_catalog_item_id and ci.tenant_id = tenant
          and ci.product_id = sp.product_id and ci.supplier_id = sp.supplier_id and ci.is_active and not ci.reference_needs_review
        join public.suppliers s on s.id = sp.supplier_id and s.tenant_id = tenant and s.is_active
        join public.products p on p.id = sp.product_id and p.tenant_id = tenant and p.is_active and p.catalogue_status = 'validated'
        cross join lateral (select private.purchase_conversion_factor(b.unit, sp.unit, sp.estimate_unit_code,
          sp.estimate_units_per_purchase_unit) as factor) f
        cross join lateral (select private.purchase_quantity(b.qty, f.factor, sp.purchase_rounding) as units) q
        cross join lateral (
          select count(distinct idx.index_value) as values_count, max(idx.index_value) / 100 as multiplier
          from public.dpgf_catalogue_links l join public.material_indices idx on idx.id = l.material_index_id and idx.tenant_id = tenant
          -- Match the effective SELECT policies on links and their parent imports.
          join public.dpgf_imports di on di.id = l.import_id and di.tenant_id = tenant
          where l.tenant_id = tenant and l.supplier_price_id = sp.id and idx.index_value > 0
            and (is_admin or (di.user_id = actor and (di.project_id is null or exists (
              select 1 from public.estimate_projects ip where ip.id = di.project_id and ip.tenant_id = tenant and ip.user_id = actor
            ))))
        ) ix
        where sp.tenant_id = tenant and sp.product_id = b.product_id and sp.is_active and sp.currency = 'EUR'
          and (b.selected_supplier_price_id is null or sp.supplier_catalog_item_id = b.selected_ref)
          and today between sp.valid_from and sp.valid_to and coalesce(sp.updated_at, sp.created_at) >= fresh_after
          and public.supplier_offer_price_eligible(sp.unit_price_cents, sp.zero_price_kind)
          and private.purchase_unit_token(b.unit) = private.purchase_unit_token(case when f.factor is null then sp.unit else sp.estimate_unit_code end)
          and q.units >= sp.min_quantity
          and (b.fo_price_origin ->> 'transport_mode' is null or sp.transport_mode = b.fo_price_origin ->> 'transport_mode')
        -- First pick the highest eligible purchase tier, then its current revision.
        order by ci.id, sp.unit, sp.transport_mode, sp.min_quantity desc, sp.valid_from desc, sp.updated_at desc, sp.id desc
      ) latest
      limit 1
    ) offer on b.qty > 0
    where b.qty is null or b.qty > 0
  ), valued as (
    select *, round(purchase_qty * purchase_price) - round(qty * base_price) as delta from compared
  )
  select jsonb_build_object('available', true, 'order_scope', case when is_admin then 'all' else 'own' end, 'rows', coalesce(jsonb_agg(jsonb_build_object(
    'item_id', id, 'title', title, 'product_id', product_id, 'unit', unit, 'remaining', qty,
    'base_cents', case when currency = 'EUR' then base_price end, 'supplier', case when reason is null then supplier end,
    'reference', case when reason is null then reference end, 'purchase_unit', case when reason is null then purchase_unit end,
    'purchase_qty', case when reason is null then purchase_qty end, 'price_cents', case when reason is null then purchase_price end,
    'overrun_cents', case when reason is null then delta end, 'reason', reason
  ) order by (reason is null) desc, case when reason is null then delta end desc nulls last, title, id), '[]'::jsonb))
  into forecast from valued where reason is not null or delta > 0;
  return summary || jsonb_build_object('forecast', forecast);
end;
$$;
revoke all on function public.affaire_supply_cost_with_forecast(uuid) from public, anon;
grant execute on function public.affaire_supply_cost_with_forecast(uuid) to authenticated;
