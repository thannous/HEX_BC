-- TI-737. Product writes and supplier prices commit in the same transaction.
begin;

create function public.apply_product_price_template(
  product_rows jsonb,
  price_rows jsonb,
  target_tenant_id uuid,
  expected_created_prices integer default null,
  expected_retained_prices jsonb default '[]'::jsonb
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
  retained_prices integer;
begin
  if auth.uid() is null or target_tenant_id is null
    or target_tenant_id is distinct from public.current_tenant_id()
    or not public.has_tenant_role(target_tenant_id, array['admin', 'engineer']::public.tenant_role[])
  then
    raise insufficient_privilege using message = 'Catalogue write access in the active company is required.';
  end if;

  if jsonb_typeof(product_rows) is distinct from 'array' or jsonb_typeof(price_rows) is distinct from 'array'
    or jsonb_array_length(product_rows) > 5000 or jsonb_array_length(price_rows) > 5000
    or jsonb_typeof(expected_retained_prices) is distinct from 'array' or jsonb_array_length(expected_retained_prices) > 5000
  then
    raise invalid_parameter_value using message = 'Invalid catalogue template rows.';
  end if;

  -- Price triggers also lock articles. Allow a single template write per company so product-only and price-only
  -- rows cannot lock the same articles in different orders across imports. Other supplier actions keep their order.
  if not pg_try_advisory_xact_lock(hashtext('product_price_template'), hashtext(target_tenant_id::text)) then
    raise exception 'TEMPLATE_IMPORT_BUSY';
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

  if exists (
    select 1 from jsonb_to_recordset(product_rows) as row(id uuid, is_new boolean)
    join public.products as product on product.id = row.id and product.tenant_id = target_tenant_id
    where not row.is_new and not public.can_edit_catalogue_record(product.tenant_id, product.created_by)
  ) then
    raise insufficient_privilege using message = 'TEMPLATE_PRODUCT_EDIT_FORBIDDEN';
  end if;

  insert into public.products (
    id, tenant_id, reference, designation, supply_type_id, product_type,
    material, grade, dimensions, standard, unit, unit_price_cents, is_active
  )
  select product.id, target_tenant_id, product.reference, product.designation, product.supply_type_id,
    product.product_type, product.material, product.grade, product.dimensions, product.standard,
    coalesce(product.unit, 'u'), coalesce(product.unit_price_cents, 0), true
  from jsonb_array_elements(product_rows) as source(value)
  cross join lateral jsonb_populate_record(null::public.products, source.value) as product
  where (source.value->>'is_new')::boolean;
  get diagnostics created_products = row_count;

  if jsonb_array_length(price_rows) > 0 then
    if exists (
      select 1 from jsonb_to_recordset(price_rows) as price(
        product_id uuid, product_reference text, supplier_id uuid, supplier_name text
      )
      left join public.products as product on product.id = price.product_id
        and product.tenant_id = target_tenant_id and product.reference = price.product_reference
      left join public.suppliers as supplier on supplier.id = price.supplier_id
        and supplier.tenant_id = target_tenant_id and supplier.is_active and supplier.name = price.supplier_name
      where product.id is null or supplier.id is null
    ) then
      raise exception 'TEMPLATE_REFERENCE_LOST';
    end if;

    -- The supplier edit path locks the supplier item before the article. Follow the same order and process
    -- pairs consistently between imports, preserving the priority of price lines for each pair.
    created_prices := public.bulk_create_supplier_prices((
      select jsonb_agg(price.value order by price.value->>'product_id', price.value->>'supplier_id', price.position)
      from jsonb_array_elements(price_rows) with ordinality as price(value, position)
    ), target_tenant_id);
  end if;

  if expected_created_prices is not null and created_prices <> expected_created_prices then
    raise exception 'TEMPLATE_REFERENCE_LOST';
  end if;

  if jsonb_array_length(expected_retained_prices) > 0 then
    perform price.id from jsonb_to_recordset(expected_retained_prices) as expected(
      id uuid, supplier_catalog_item_id uuid, currency text, valid_from date,
      min_quantity numeric, unit_price_cents integer, unit text
    )
    join public.supplier_pricebook as price on price.id = expected.id and price.tenant_id = target_tenant_id
    where (price.supplier_catalog_item_id, price.currency, price.valid_from,
      price.min_quantity, price.unit_price_cents, price.unit) is not distinct from
      (expected.supplier_catalog_item_id, expected.currency, expected.valid_from,
      expected.min_quantity, expected.unit_price_cents, expected.unit)
    order by price.id for share of price;
    get diagnostics retained_prices = row_count;
    if retained_prices <> jsonb_array_length(expected_retained_prices) then
      raise exception 'TEMPLATE_REFERENCE_LOST';
    end if;
  end if;

  with rows as materialized (
    select product.*, (source.value->>'expected_updated_at')::timestamptz as expected_updated_at
    from jsonb_array_elements(product_rows) as source(value)
    cross join lateral jsonb_populate_record(null::public.products, source.value) as product
    where not (source.value->>'is_new')::boolean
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
    where product.id = row.id and product.tenant_id = target_tenant_id
      and product.reference = row.reference and product.updated_at = row.expected_updated_at
    returning product.id
  )
  select (select count(*) from updated), (select count(*) from rows)
  into updated_products, expected_updates;

  if updated_products <> expected_updates then
    raise exception 'TEMPLATE_REFERENCE_LOST';
  end if;

  return jsonb_build_object(
    'created_products', created_products,
    'updated_products', updated_products,
    'created_prices', created_prices,
    'skipped_prices', jsonb_array_length(price_rows) - created_prices
  );
end;
$$;

revoke all on function public.apply_product_price_template(jsonb, jsonb, uuid, integer, jsonb) from public, anon;
grant execute on function public.apply_product_price_template(jsonb, jsonb, uuid, integer, jsonb) to authenticated;

commit;
