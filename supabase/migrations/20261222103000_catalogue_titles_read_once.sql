-- The validated catalogue of a company, read in one call for the exports that name each line's suppliers.
-- An export looks for the article each title names, over the whole catalogue. Through the tables, the policies ask
-- is_tenant_member again for each article, offer and supplier item read, and each page counts every row: about 2 s for
-- 5,000 articles and 8,000 offers. The four policies give the same answer for the whole company: it is asked once here.
begin;

-- What suggestEstimateCataloguePrices searches and ranks (src/lib/estimates/supplier-comparison-server.ts), without its
-- filter on the title: the validated articles by designation, the suppliers, then the active offers of the suppliers
-- still attached to a validated article, from the most recent. An offer is searched by its own reference and ranked by
-- the one of its supplier item, as there.
create function public.read_catalogue_titles(p_tenant_id uuid)
returns json
language plpgsql stable security definer
set search_path = ''
as $$
begin
  if not public.is_tenant_member(p_tenant_id) then
    raise insufficient_privilege using message = 'CATALOGUE_FORBIDDEN';
  end if;
  return json_build_object(
    'products', (
      select coalesce(json_agg(json_build_object('id', p.id, 'designation', p.designation, 'reference', p.reference,
        'family', f.name, 'product_type', p.product_type, 'material', p.material, 'grade', p.grade, 'dimensions', p.dimensions,
        'standard', p.standard, 'unit_price_cents', p.unit_price_cents, 'updated_at', p.updated_at, 'is_active', p.is_active)
        order by p.designation, p.id), '[]')
      from public.products p
      left join public.supply_types f on f.id = p.supply_type_id and f.tenant_id = p.tenant_id
      where p.tenant_id = p_tenant_id and p.catalogue_status = 'validated'
    ),
    'suppliers', (
      select coalesce(json_agg(json_build_object('id', s.id, 'name', s.name, 'is_active', s.is_active) order by s.id), '[]')
      from public.suppliers s
      where s.tenant_id = p_tenant_id
    ),
    'offers', (
      select coalesce(json_agg(json_build_object('product_id', o.product_id, 'supplier_id', o.supplier_id,
        'supplier_sku', o.supplier_sku, 'item_sku', i.supplier_sku, 'unit_price_cents', o.unit_price_cents,
        'zero_price_kind', o.zero_price_kind, 'updated_at', o.updated_at)
        order by o.updated_at desc, o.id), '[]')
      from public.supplier_pricebook o
      join public.supplier_catalog_items i on i.id = o.supplier_catalog_item_id and i.tenant_id = o.tenant_id and i.is_active
      join public.products p on p.id = o.product_id and p.tenant_id = o.tenant_id and p.catalogue_status = 'validated'
      where o.tenant_id = p_tenant_id and o.is_active
    )
  );
end;
$$;

revoke all on function public.read_catalogue_titles(uuid) from public, anon, service_role;
grant execute on function public.read_catalogue_titles(uuid) to authenticated;

commit;
