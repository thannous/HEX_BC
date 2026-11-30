-- TI-737. Product writes and supplier prices commit in the same transaction.
begin;

create function public.apply_product_price_template(
  product_rows jsonb,
  price_rows jsonb,
  target_tenant_id uuid
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  created_products integer;
  updated_products integer;
  expected_updates integer;
  created_prices integer := 0;
begin
  if auth.uid() is null or target_tenant_id is null
    or target_tenant_id is distinct from public.current_tenant_id()
    or not public.has_tenant_role(target_tenant_id, array['admin', 'engineer']::public.tenant_role[])
  then
    raise insufficient_privilege using message = 'Catalogue write access in the active company is required.';
  end if;

  if jsonb_typeof(product_rows) is distinct from 'array' or jsonb_typeof(price_rows) is distinct from 'array'
    or jsonb_array_length(product_rows) > 5000 or jsonb_array_length(price_rows) > 5000
  then
    raise invalid_parameter_value using message = 'Invalid catalogue template rows.';
  end if;

  if exists (
    select 1 from jsonb_array_elements(product_rows) as row(value)
    where row.value->>'supply_type_id' is not null and not exists (
      select 1 from public.supply_types as family
      where family.id = (row.value->>'supply_type_id')::uuid and family.tenant_id = target_tenant_id
    )
  ) then
    raise exception 'TEMPLATE_REFERENCE_LOST';
  end if;

  with rows as (
    select product.*, (source.value->>'is_new')::boolean as is_new,
      (source.value->>'expected_updated_at')::timestamptz as expected_updated_at
    from jsonb_array_elements(product_rows) as source(value)
    cross join lateral jsonb_populate_record(null::public.products, source.value) as product
  ), updated as (
    update public.products as product
    set designation = row.designation,
      supply_type_id = coalesce(row.supply_type_id, product.supply_type_id),
      product_type = coalesce(row.product_type, product.product_type),
      material = coalesce(row.material, product.material),
      grade = coalesce(row.grade, product.grade),
      dimensions = coalesce(row.dimensions, product.dimensions),
      standard = coalesce(row.standard, product.standard),
      unit = coalesce(row.unit, product.unit),
      is_active = coalesce(row.is_active, product.is_active)
    from rows as row
    where not row.is_new and product.id = row.id and product.tenant_id = target_tenant_id
      and product.reference = row.reference and product.updated_at = row.expected_updated_at
    returning product.id
  ), created as (
    insert into public.products (
      id, tenant_id, reference, designation, supply_type_id, product_type,
      material, grade, dimensions, standard, unit, unit_price_cents, is_active
    )
    select id, target_tenant_id, reference, designation, supply_type_id, product_type,
      material, grade, dimensions, standard, coalesce(unit, 'u'), coalesce(unit_price_cents, 0), true
    from rows where is_new
    returning id
  )
  select (select count(*) from created), (select count(*) from updated),
    (select count(*) from rows where not is_new)
  into created_products, updated_products, expected_updates;

  if updated_products <> expected_updates then
    raise exception 'TEMPLATE_REFERENCE_LOST';
  end if;

  if jsonb_array_length(price_rows) > 0 then
    if exists (
      select 1 from jsonb_to_recordset(price_rows) as price(
        product_id uuid, product_reference text, supplier_id uuid, supplier_name text
      )
      where not exists (
        select 1 from public.products as product where product.id = price.product_id
          and product.tenant_id = target_tenant_id and product.reference = price.product_reference
      ) or not exists (
        select 1 from public.suppliers as supplier where supplier.id = price.supplier_id
          and supplier.tenant_id = target_tenant_id and supplier.is_active and supplier.name = price.supplier_name
      )
    ) then
      raise exception 'TEMPLATE_REFERENCE_LOST';
    end if;

    created_prices := public.bulk_create_supplier_prices(price_rows, target_tenant_id);
  end if;

  return jsonb_build_object(
    'created_products', created_products,
    'updated_products', updated_products,
    'created_prices', created_prices,
    'skipped_prices', jsonb_array_length(price_rows) - created_prices
  );
end;
$$;

revoke all on function public.apply_product_price_template(jsonb, jsonb, uuid) from public, anon;
grant execute on function public.apply_product_price_template(jsonb, jsonb, uuid) to authenticated;

commit;
