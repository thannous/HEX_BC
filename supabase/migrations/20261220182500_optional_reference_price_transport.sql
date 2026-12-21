-- Freight is an optional comparison filter, not an extra cost or an offer edit.
-- Keep earlier validation snapshots and the existing function grants intact.
begin;

alter table public.product_reference_price_validations
  alter column transport_mode drop not null;

create or replace function public.product_reference_price_proposal(
  p_product_id uuid,
  p_quantity numeric default null,
  p_transport_mode text default null
)
returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  product public.products%rowtype;
  quantity_value numeric;
  transport_value text;
  offers jsonb;
  result jsonb;
  offer_count integer;
  average_cents integer;
  minimum_cents integer;
  maximum_cents integer;
  zero_price_requires_review boolean;
begin
  if auth.uid() is null then raise insufficient_privilege using message = 'Authentication required.'; end if;
  select * into product from public.products p
  where p.id = p_product_id and p.tenant_id = public.current_tenant_id();
  if not found then raise no_data_found using message = 'PRODUCT_NOT_FOUND'; end if;
  -- PostgreSQL JSON preserves numeric scale, which would change the fingerprint
  -- between the stored default (100.000) and the same quantity sent back (100).
  quantity_value := trim_scale(coalesce(p_quantity, product.reference_quantity));
  -- Omitted: restore the previous filter. 'any': explicitly clear it, without
  -- writing a made-up freight condition on the product or its supplier offers.
  transport_value := case when p_transport_mode = 'any' then null
    else coalesce(p_transport_mode, product.reference_transport_mode) end;
  if quantity_value is not null and (quantity_value <= 0 or quantity_value > 999999999.999 or quantity_value <> round(quantity_value, 3)) then
    raise invalid_parameter_value using message = 'Invalid reference quantity.';
  end if;
  if transport_value is not null and transport_value not in ('included', 'excluded') then
    raise invalid_parameter_value using message = 'Invalid freight basis.';
  end if;

  with classified as (
    select sp.id, sp.supplier_id, s.name as supplier_name,
      coalesce(nullif(btrim(sp.supplier_sku), ''), nullif(btrim(sci.supplier_sku), '')) as supplier_sku,
      sp.unit_price_cents, sp.unit, sp.currency, sp.min_quantity,
      sp.valid_from, sp.valid_to, sp.updated_at, sp.transport_mode,
      sp.source_import_id, sp.source_mapped_row_id, sp.notes,
      case
        when not sp.is_active or not s.is_active or sci.is_active = false then 'inactive'
        when coalesce(nullif(btrim(sp.supplier_sku), ''), nullif(btrim(sci.supplier_sku), '')) is null then 'missing_supplier_reference'
        when sp.valid_from > current_date then 'future'
        when sp.valid_to < current_date or current_date > (sp.valid_from + interval '6 months')::date then 'expired'
        when quantity_value is null then 'missing_quantity'
        when sp.min_quantity > quantity_value then 'quantity'
        when lower(btrim(sp.unit)) <> lower(btrim(product.unit)) then 'unit'
        when upper(sp.currency) <> 'EUR' then 'currency'
        when transport_value is not null and sp.transport_mode is null then 'missing_transport'
        when sp.transport_mode <> transport_value then 'transport'
        when sp.unit_price_cents = 0 then 'zero_price'
        else null
      end as exclusion
    from public.supplier_pricebook sp
    join public.suppliers s on s.id = sp.supplier_id and s.tenant_id = sp.tenant_id
    left join public.supplier_catalog_items sci on sci.id = sp.supplier_catalog_item_id
      and sci.tenant_id = sp.tenant_id and sci.product_id = sp.product_id and sci.supplier_id = sp.supplier_id
    where sp.product_id = product.id and sp.tenant_id = product.tenant_id
  ), ranked as (
    select c.*, row_number() over (
      partition by supplier_id, (exclusion is null)
      order by valid_from desc, updated_at desc, min_quantity desc, id desc
    ) as rank
    from classified c
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'supplier_id', supplier_id, 'supplier_name', supplier_name,
    'supplier_sku', supplier_sku, 'unit_price_cents', unit_price_cents,
    'unit', unit, 'currency', currency, 'min_quantity', min_quantity,
    'valid_from', valid_from, 'valid_to', valid_to, 'updated_at', updated_at,
    'transport_mode', transport_mode, 'source_import_id', source_import_id,
    'source_mapped_row_id', source_mapped_row_id, 'notes', notes,
    'exclusion', coalesce(exclusion, case when rank > 1 then 'older_supplier_offer' end)
  ) order by supplier_name, valid_from desc, id), '[]'::jsonb) into offers from ranked;

  select count(*)::integer, round(avg((o->>'unit_price_cents')::numeric))::integer,
    min((o->>'unit_price_cents')::integer), max((o->>'unit_price_cents')::integer)
  into offer_count, average_cents, minimum_cents, maximum_cents
  from jsonb_array_elements(offers) o where o->>'exclusion' is null;
  -- A zero quote is excluded above and remains visible for clarification.
  -- It does not cancel the mean of comparable positive offers.
  select exists(select 1 from jsonb_array_elements(offers) o where o->>'exclusion' = 'zero_price')
    into zero_price_requires_review;

  result := jsonb_build_object(
    'product_id', product.id, 'designation', product.designation,
    'quantity', quantity_value, 'unit', product.unit, 'currency', 'EUR',
    'transport_mode', transport_value, 'as_of', current_date,
    'current_price_cents', case when product.reference_price_validation_id is not null then product.unit_price_cents else nullif(product.unit_price_cents, 0) end,
    'validation_id', product.reference_price_validation_id,
    'product_updated_at', product.updated_at,
    'offer_count', offer_count, 'proposed_price_cents', average_cents,
    'zero_price_requires_review', zero_price_requires_review,
    'minimum_cents', minimum_cents, 'maximum_cents', maximum_cents,
    'dispersion_percent', case when minimum_cents > 0 then
      (maximum_cents::numeric - minimum_cents) * 100 / minimum_cents end,
    'dispersion_alert', coalesce((maximum_cents::numeric - minimum_cents) * 100 > minimum_cents::numeric * 15, false),
    'offers', offers
  );
  return result || jsonb_build_object('fingerprint', md5(result::text));
end;
$$;

create or replace function public.protect_product_reference_price() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.reference_price_validation_id is not null then
      raise exception 'REFERENCE_PRICE_VALIDATION_REQUIRED' using errcode = 'P0001';
    end if;
    return new;
  end if;
  if new.unit_price_cents is not distinct from old.unit_price_cents
    and new.reference_price_validation_id is not distinct from old.reference_price_validation_id
    and new.reference_quantity is not distinct from old.reference_quantity
    and new.reference_transport_mode is not distinct from old.reference_transport_mode
    and (old.reference_price_validation_id is null or new.unit is not distinct from old.unit) then return new; end if;

  -- Only the withdrawal RPC can create matching evidence within this transaction.
  if new.reference_price_validation_id is null and new.unit_price_cents = 0
    and (old.reference_price_validation_id is not null or old.unit_price_cents > 0)
    and new.reference_quantity is not distinct from old.reference_quantity
    and new.reference_transport_mode is not distinct from old.reference_transport_mode
    and new.unit is not distinct from old.unit
    and new.reference_price_source_order_id is null
    and new.reference_price_source_item_id is null
    and new.reference_price_source_date is null
    and exists (
      select 1 from public.product_reference_price_withdrawals w
      where w.tenant_id = old.tenant_id and w.product_id = old.id
        and w.previous_validation_id is not distinct from old.reference_price_validation_id
        and w.product_updated_at = old.updated_at and w.unit_price_cents = old.unit_price_cents
        and w.withdrawn_by = auth.uid() and w.withdrawn_at = transaction_timestamp()
    ) then return new; end if;

  if new.reference_price_validation_id is null
    or new.reference_price_validation_id is not distinct from old.reference_price_validation_id
    or not exists (
      select 1 from public.product_reference_price_validations v
      where v.id = new.reference_price_validation_id and v.product_id = new.id and v.tenant_id = new.tenant_id
        and v.unit_price_cents = new.unit_price_cents and v.quantity = new.reference_quantity
        and v.unit = new.unit
        and v.transport_mode is not distinct from new.reference_transport_mode
        and v.previous_validation_id is not distinct from old.reference_price_validation_id
        and v.validated_by = auth.uid() and v.validated_at = transaction_timestamp()
    ) then raise exception 'REFERENCE_PRICE_VALIDATION_REQUIRED' using errcode = 'P0001'; end if;
  return new;
end;
$$;

create or replace function public.validate_product_reference_price(
  p_product_id uuid, p_quantity numeric, p_transport_mode text,
  p_fingerprint text, p_manual_price_cents integer default null,
  p_justification text default null
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  tenant_id_value uuid := public.current_tenant_id();
  actor_id uuid := auth.uid();
  product public.products%rowtype;
  proposal_value jsonb;
  validation_id_value uuid;
  price_value integer;
begin
  if actor_id is null or tenant_id_value is null or not public.has_tenant_role(
    tenant_id_value, array['admin'::public.tenant_role]
  ) then raise insufficient_privilege using message = 'Admin role required.'; end if;
  select * into product from public.products p
    where p.id = p_product_id and p.tenant_id = tenant_id_value for update;
  if not found then raise no_data_found using message = 'PRODUCT_NOT_FOUND'; end if;
  proposal_value := public.product_reference_price_proposal(p_product_id, p_quantity, p_transport_mode);
  if p_fingerprint is distinct from proposal_value->>'fingerprint' then
    raise exception 'REFERENCE_PRICE_PROPOSAL_CHANGED' using errcode = 'P0001';
  end if;
  if proposal_value->>'quantity' is null then
    raise invalid_parameter_value using message = 'Reference quantity is required.';
  end if;
  if p_manual_price_cents is not null and (p_manual_price_cents < 0 or nullif(btrim(p_justification), '') is null) then
    raise invalid_parameter_value using message = 'A manual price requires a justification.';
  end if;
  price_value := coalesce(p_manual_price_cents, (proposal_value->>'proposed_price_cents')::integer);
  if price_value is null then raise invalid_parameter_value using message = 'No comparable offer.'; end if;
  insert into public.product_reference_price_validations (
    tenant_id, product_id, previous_validation_id, validated_by, mode,
    unit_price_cents, quantity, unit, currency, transport_mode, justification, proposal
  ) values (
    tenant_id_value, product.id, product.reference_price_validation_id, actor_id,
    case when p_manual_price_cents is null then 'average' else 'manual' end,
    price_value, (proposal_value->>'quantity')::numeric, product.unit, 'EUR',
    proposal_value->>'transport_mode', nullif(btrim(p_justification), ''), proposal_value
  ) returning id into validation_id_value;
  update public.products set unit_price_cents = price_value,
    reference_quantity = (proposal_value->>'quantity')::numeric,
    reference_transport_mode = proposal_value->>'transport_mode',
    reference_price_validation_id = validation_id_value,
    reference_price_source_order_id = null, reference_price_source_item_id = null,
    reference_price_source_date = null
  where id = product.id and tenant_id = tenant_id_value;
  return jsonb_build_object('validation_id', validation_id_value, 'unit_price_cents', price_value);
end;
$$;

commit;
