-- TI-713 / TI-714. A supplier checkout can group one draft purchase order per affaire.
begin;

alter table public.purchase_orders add column checkout_group_id uuid;
create index purchase_orders_checkout_group_idx on public.purchase_orders (tenant_id, checkout_group_id)
  where checkout_group_id is not null;
alter table public.purchase_order_items add column checkout_group_id uuid,
  add constraint purchase_order_checkout_charge_kind_check check (
    checkout_group_id is null or (line_kind in ('shipping', 'discount') and material_request_quote_id is null)
  );
create unique index purchase_order_checkout_charge_once_idx on public.purchase_order_items (purchase_order_id, line_kind)
  where checkout_group_id is not null;

create function private.guard_purchase_order_checkout_group()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'DELETE' then
    if old.checkout_group_id is not null then
      raise check_violation using message = 'PURCHASE_ORDER_CHECKOUT_GROUPED';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.checkout_group_id is not null then
      raise insufficient_privilege using message = 'PURCHASE_ORDER_CHECKOUT_WRITER_REQUIRED';
    end if;
  elsif new.checkout_group_id is distinct from old.checkout_group_id and
    current_setting('app.purchase_order_checkout', true) is distinct from coalesce(new.checkout_group_id, old.checkout_group_id)::text
  then
    raise insufficient_privilege using message = 'PURCHASE_ORDER_CHECKOUT_WRITER_REQUIRED';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_purchase_order_checkout_group() from public, anon, authenticated;
create trigger guard_purchase_order_checkout_group before insert or update of checkout_group_id or delete on public.purchase_orders
  for each row execute function private.guard_purchase_order_checkout_group();

create function private.guard_purchase_order_checkout_charge()
returns trigger language plpgsql set search_path = '' as $$
declare
  group_id uuid;
  writer text := current_setting('app.purchase_order_checkout', true);
begin
  if tg_op = 'INSERT' then
    if new.checkout_group_id is null then return new; end if;
    group_id := new.checkout_group_id;
  else
    group_id := old.checkout_group_id;
    if tg_op = 'UPDATE' then
      if group_id is not distinct from new.checkout_group_id and (
        new.purchase_order_id, new.tenant_id, new.line_kind, new.quantity, new.unit_price_ht_cents, new.tax_rate_bp,
        new.price_per, new.designation, new.reference, new.unit, new.product_id
      ) is not distinct from (
        old.purchase_order_id, old.tenant_id, old.line_kind, old.quantity, old.unit_price_ht_cents, old.tax_rate_bp,
        old.price_per, old.designation, old.reference, old.unit, old.product_id
      ) then return new; end if;
      group_id := coalesce(group_id, new.checkout_group_id);
    end if;
  end if;
  if group_id is not null and writer is distinct from group_id::text then
    raise check_violation using message = 'PURCHASE_ORDER_CHECKOUT_GROUPED';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function private.guard_purchase_order_checkout_charge() from public, anon, authenticated;
create trigger guard_purchase_order_checkout_charge before insert or update or delete on public.purchase_order_items
  for each row execute function private.guard_purchase_order_checkout_charge();

create function public.share_purchase_order_checkout_charges(
  p_orders jsonb,
  p_shipping_cents integer,
  p_discount_cents integer
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  active_tenant_id uuid := private.purchase_order_access(null, true);
  selected_ids uuid[];
  selected_count integer;
  group_id uuid;
  supplier_id uuid;
  order_currency text;
  draft record;
  allocations jsonb;
  response jsonb;
  previous_writer text := current_setting('app.purchase_order_checkout', true);
begin
  if jsonb_typeof(p_orders) is distinct from 'array' or jsonb_array_length(p_orders) not between 2 and 20
    or p_shipping_cents is null or p_shipping_cents < 0 or p_discount_cents is null or p_discount_cents < 0 then
    raise invalid_parameter_value using message = 'PURCHASE_ORDER_CHECKOUT_INVALID';
  end if;
  select array_agg(selected.id order by selected.id), count(distinct selected.id)
    into selected_ids, selected_count from jsonb_to_recordset(p_orders) selected(id uuid, edit_revision bigint);
  if selected_count <> jsonb_array_length(p_orders) then
    raise invalid_parameter_value using message = 'PURCHASE_ORDER_CHECKOUT_INVALID';
  end if;
  perform private.purchase_order_access(id, true) from unnest(selected_ids) as orders(id);

  for draft in
    select po.*, selected.edit_revision as expected_revision
    from public.purchase_orders po
    join jsonb_to_recordset(p_orders) selected(id uuid, edit_revision bigint) using (id)
    where po.tenant_id = active_tenant_id order by po.id for update of po
  loop
    if draft.status <> 'draft' or draft.edit_revision is distinct from draft.expected_revision then
      raise serialization_failure using message = 'PURCHASE_ORDER_CHECKOUT_STALE';
    end if;
    if draft.project_id is null then raise invalid_parameter_value using message = 'PURCHASE_ORDER_CHECKOUT_INVALID'; end if;
    supplier_id := coalesce(supplier_id, draft.supplier_id);
    order_currency := coalesce(order_currency, draft.currency);
    if draft.supplier_id is distinct from supplier_id or draft.currency is distinct from order_currency then
      raise invalid_parameter_value using message = 'PURCHASE_ORDER_CHECKOUT_INVALID';
    end if;
    if draft.checkout_group_id is not null then
      group_id := coalesce(group_id, draft.checkout_group_id);
      if draft.checkout_group_id <> group_id then raise check_violation using message = 'PURCHASE_ORDER_CHECKOUT_GROUPED'; end if;
    end if;
  end loop;

  if (select count(distinct po.project_id) from public.purchase_orders po
      where po.id = any(selected_ids) and po.tenant_id = active_tenant_id) <> selected_count then
    raise invalid_parameter_value using message = 'PURCHASE_ORDER_CHECKOUT_INVALID';
  end if;
  if group_id is not null and (
    (select count(*) from public.purchase_orders po where po.tenant_id = active_tenant_id and po.checkout_group_id = group_id) <> selected_count
    or exists (select 1 from public.purchase_orders po where po.id = any(selected_ids) and po.checkout_group_id is distinct from group_id)
  ) then
    raise check_violation using message = 'PURCHASE_ORDER_CHECKOUT_GROUPED';
  end if;
  if exists (
    select 1 from public.purchase_order_items item where item.purchase_order_id = any(selected_ids)
      and item.tenant_id = active_tenant_id and item.checkout_group_id is null
      and ((p_shipping_cents > 0 and item.line_kind = 'shipping') or (p_discount_cents > 0 and item.line_kind = 'discount'))
  ) then
    raise check_violation using message = 'PURCHASE_ORDER_CHECKOUT_HAS_CHARGES';
  end if;

  with articles as (
    select po.id, coalesce(sum(item.line_total_ht_cents) filter (where item.line_kind = 'article'), 0) as cost
    from public.purchase_orders po left join public.purchase_order_items item
      on item.purchase_order_id = po.id and item.tenant_id = active_tenant_id
    where po.id = any(selected_ids) group by po.id
  ), costs as (
    select id, cost, sum(cost) over () as total_cost from articles
  ), quotas as (
    select id, expense.kind, expense.cents,
      div(expense.cents::numeric * cost, total_cost) as whole_cents,
      mod(expense.cents::numeric * cost, total_cost) as remainder
    from costs cross join lateral (values ('shipping', p_shipping_cents), ('discount', p_discount_cents)) expense(kind, cents)
    where total_cost > 0
  ), shares as (
    select id, kind, (whole_cents + case when row_number() over (partition by kind order by remainder desc, id)
        <= cents - sum(whole_cents) over (partition by kind) then 1 else 0 end)::integer as amount
    from quotas
  )
  select jsonb_agg(jsonb_build_object('id', id, 'kind', kind, 'amount', amount)) into allocations from shares;
  if allocations is null and (p_shipping_cents > 0 or p_discount_cents > 0) then
    raise invalid_parameter_value using message = 'PURCHASE_ORDER_CHECKOUT_NO_COST';
  end if;

  if group_id is null and p_shipping_cents = 0 and p_discount_cents = 0 then
    raise invalid_parameter_value using message = 'PURCHASE_ORDER_CHECKOUT_INVALID';
  end if;
  group_id := coalesce(group_id, gen_random_uuid());
  perform set_config('app.purchase_order_checkout', group_id::text, true);
  delete from public.purchase_order_items item
  where item.purchase_order_id = any(selected_ids) and item.tenant_id = active_tenant_id and item.checkout_group_id = group_id;
  insert into public.purchase_order_items (tenant_id, purchase_order_id, position, designation, quantity, unit,
    unit_price_ht_cents, tax_rate_bp, line_kind, price_per, checkout_group_id)
  select active_tenant_id, share.id, positions.last + case share.kind when 'shipping' then 1 else 2 end,
    case share.kind when 'shipping' then 'Port commun du fournisseur' else 'Remise commune du fournisseur' end,
    1, 'u', share.amount, 2000, share.kind, 1, group_id
  from jsonb_to_recordset(coalesce(allocations, '[]'::jsonb)) share(id uuid, kind text, amount integer)
  cross join lateral (select coalesce(max(item.position), 0) as last from public.purchase_order_items item
    where item.purchase_order_id = share.id and item.tenant_id = active_tenant_id) positions
  where share.amount > 0 order by share.id, share.kind desc;

  update public.purchase_orders po set checkout_group_id = case
    when p_shipping_cents > 0 or p_discount_cents > 0 then group_id end
  where po.id = any(selected_ids) and po.tenant_id = active_tenant_id;

  if exists (select 1 from public.purchase_orders po where po.id = any(selected_ids) and po.tenant_id = active_tenant_id
      and least(po.total_ht_cents, po.total_tax_cents, po.total_ttc_cents) < 0) then
    raise check_violation using message = 'PURCHASE_ORDER_CHECKOUT_NEGATIVE';
  end if;
  perform set_config('app.purchase_order_checkout', coalesce(previous_writer, ''), true);
  select jsonb_agg(jsonb_build_object('id', po.id, 'edit_revision', po.edit_revision, 'total_ht_cents', po.total_ht_cents,
      'shipping_cents', coalesce((select item.unit_price_ht_cents from public.purchase_order_items item
        where item.purchase_order_id = po.id and item.tenant_id = active_tenant_id and item.checkout_group_id = group_id
          and item.line_kind = 'shipping'), 0),
      'discount_cents', coalesce((select item.unit_price_ht_cents from public.purchase_order_items item
        where item.purchase_order_id = po.id and item.tenant_id = active_tenant_id and item.checkout_group_id = group_id
          and item.line_kind = 'discount'), 0))
    order by po.id) into response from public.purchase_orders po where po.id = any(selected_ids) and po.tenant_id = active_tenant_id;
  return jsonb_build_object('orders', response);
end;
$$;
revoke all on function public.share_purchase_order_checkout_charges(jsonb, integer, integer) from public, anon;
grant execute on function public.share_purchase_order_checkout_charges(jsonb, integer, integer) to authenticated;

commit;
