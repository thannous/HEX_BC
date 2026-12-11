-- Kits built from articles, lot C: in the estimate, the estimator changes where the price of an inserted kit's
-- article line comes from: the article's reference price or one of its supplier tariffs valid today.
--
-- public.estimate_line_price_sources(item): for one line inserted from a kit library (source_provider
-- 'assembly_library') with an article, its reference price, the tariffs it may take today
-- (public.kit_line_valid_tariffs, lot B: one validity rule, public.supplier_offer_validity_state) and the state of the
-- tariff it holds now, even expired, so the editor can say « tarif expiré depuis le … » without changing the line.
-- The line's unit is read as the supplier comparator reads it (private.estimate_supplier_line_unit), hence security
-- definer. The caller must be a member of the active company and able to read the line's affaire as its owner,
-- a company admin or a director. Otherwise the RPC reports 'Estimate line not found or access denied'.
-- A line without an article or outside a kit is refused with ESTIMATE_LINE_PRICE_SOURCES_INVALID.
--
-- The editor applies a choice through the line patch it already uses for « Retenir cette offre » (price and
-- selected tariff; on engine 3 the price origin, which private.derive_estimate_item_fo_provision checks against the
-- line's article). The estimate never changes by itself: a tariff that expires after it was chosen keeps its price
-- on the line. This RPC only reads data.

begin;

create function public.estimate_line_price_sources(p_item_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  target_line public.estimate_items%rowtype;
  target_version public.estimate_versions%rowtype;
  line_unit text;
  article public.products%rowtype;
  current_tariff jsonb;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required';
  end if;

  select line.*
    into target_line
  from public.estimate_items line
  join public.estimate_versions version
    on version.id = line.version_id and version.tenant_id = line.tenant_id
  where line.id = p_item_id
    and version.tenant_id = (select public.current_tenant_id())
    and (select public.is_tenant_member(version.tenant_id))
    and public.can_read_affaire_intake_project(version.project_id, version.tenant_id);

  if not found then
    raise exception 'Estimate line not found or access denied';
  end if;

  select version.*
    into target_version
  from public.estimate_versions version
  where version.id = target_line.version_id;

  if target_line.item_type <> 'line' or target_line.product_id is null
    or target_line.source_provider is distinct from 'assembly_library'
  then
    raise exception using errcode = '22023', message = 'ESTIMATE_LINE_PRICE_SOURCES_INVALID';
  end if;

  select product.*
    into article
  from public.products product
  where product.id = target_line.product_id and product.tenant_id = target_line.tenant_id;

  if not found then
    raise exception using errcode = '22023', message = 'ESTIMATE_LINE_PRICE_SOURCES_INVALID';
  end if;

  line_unit := nullif(btrim(private.estimate_supplier_line_unit(target_version.calc_engine_version,
    target_line.unit_code, target_line.description)), '');

  select jsonb_build_object(
    'supplier_price_id', offer.id,
    'supplier_name', supplier.name,
    'supplier_reference', coalesce(item.supplier_sku, offer.supplier_sku),
    'valid_from', offer.valid_from,
    'valid_to', offer.valid_to,
    'validity_end', public.supplier_offer_validity_end(offer.valid_from, offer.valid_to),
    'validity_state', public.supplier_offer_validity_state(offer.valid_from, offer.valid_to, current_date)
  )
    into current_tariff
  from public.supplier_pricebook offer
  left join public.supplier_catalog_items item
    on item.id = offer.supplier_catalog_item_id and item.tenant_id = offer.tenant_id
  left join public.suppliers supplier
    on supplier.id = offer.supplier_id and supplier.tenant_id = offer.tenant_id
  where offer.id = target_line.selected_supplier_price_id
    and offer.tenant_id = target_line.tenant_id;

  return jsonb_build_object(
    'item_id', target_line.id,
    'version_id', target_line.version_id,
    'day', current_date,
    'currency', coalesce(target_version.currency, 'EUR'),
    'unit', line_unit,
    'product_id', article.id,
    'product_reference', article.reference,
    'product_designation', article.designation,
    'reference_price_cents', article.unit_price_cents,
    'current', current_tariff,
    'tariffs', coalesce((
      select jsonb_agg(jsonb_build_object(
        'supplier_price_id', tariff.supplier_price_id,
        'supplier_id', tariff.supplier_id,
        'supplier_name', tariff.supplier_name,
        'supplier_reference', tariff.supplier_reference,
        'unit', tariff.unit,
        'line_price_cents', tariff.line_price_cents,
        'valid_from', tariff.valid_from,
        'valid_to', tariff.valid_to,
        'validity_end', tariff.validity_end,
        'validity_state', tariff.validity_state,
        'transport_mode', tariff.transport_mode
      ) order by tariff.line_price_cents, tariff.updated_at desc, tariff.supplier_price_id)
      from public.kit_line_valid_tariffs(target_line.tenant_id, article.id, line_unit, target_version.currency,
        current_date) tariff
    ), '[]'::jsonb)
  );
end;
$$;

comment on function public.estimate_line_price_sources(uuid) is
  'Price sources of an estimate line inserted from a kit: reference price, tariffs valid today (kit_line_valid_tariffs) and the state of the tariff it holds; readable affaires in the active company only.';

revoke all on function public.estimate_line_price_sources(uuid) from public, anon;
grant execute on function public.estimate_line_price_sources(uuid) to authenticated;

commit;
