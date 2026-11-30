-- TI-713 / TI-714. A supplier checkout can group one draft purchase order per affaire.
begin;

alter table public.purchase_orders add column checkout_group_id uuid,
  add column checkout_article_total_cents bigint,
  add column checkout_pending_discount_cents integer not null default 0 check (checkout_pending_discount_cents >= 0),
  add constraint purchase_order_checkout_basis_check check (
    (checkout_group_id is null and checkout_article_total_cents is null and checkout_pending_discount_cents = 0)
    or (checkout_group_id is not null and checkout_article_total_cents is not null and checkout_article_total_cents >= 0)
  );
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
    if old.checkout_group_id is not null and
      current_setting('app.purchase_order_checkout_reset', true) is distinct from old.tenant_id::text then
      raise check_violation using message = 'PURCHASE_ORDER_CHECKOUT_GROUPED';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.checkout_group_id is not null then
      raise insufficient_privilege using message = 'PURCHASE_ORDER_CHECKOUT_WRITER_REQUIRED';
    end if;
  elsif (new.checkout_group_id, new.checkout_article_total_cents, new.checkout_pending_discount_cents)
    is distinct from (old.checkout_group_id, old.checkout_article_total_cents, old.checkout_pending_discount_cents) and
    current_setting('app.purchase_order_checkout', true) is distinct from coalesce(new.checkout_group_id, old.checkout_group_id)::text
  then
    raise insufficient_privilege using message = 'PURCHASE_ORDER_CHECKOUT_WRITER_REQUIRED';
  end if;
  if tg_op = 'UPDATE' and old.checkout_group_id is not null then
    if (new.project_id, new.supplier_id, new.currency) is distinct from (old.project_id, old.supplier_id, old.currency) then
      raise check_violation using message = 'PURCHASE_ORDER_CHECKOUT_GROUPED';
    end if;
    if new.status = 'confirmed' and old.status <> 'confirmed' and old.checkout_article_total_cents is distinct from (
      select coalesce(sum(item.line_total_ht_cents), 0) from public.purchase_order_items item
      where item.purchase_order_id = new.id and item.tenant_id = new.tenant_id and item.line_kind = 'article'
    ) then
      raise check_violation using message = 'PURCHASE_ORDER_CHECKOUT_BASIS_CHANGED';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function private.guard_purchase_order_checkout_group() from public, anon, authenticated;
create trigger guard_purchase_order_checkout_group before insert or update of checkout_group_id,
    checkout_article_total_cents, checkout_pending_discount_cents, status, project_id, supplier_id, currency or delete on public.purchase_orders
  for each row execute function private.guard_purchase_order_checkout_group();

create function private.guard_purchase_order_checkout_charge()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  group_id uuid;
  writer text := current_setting('app.purchase_order_checkout', true);
begin
  if tg_op = 'INSERT' then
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
  if tg_op = 'DELETE' and current_setting('app.purchase_order_checkout_reset', true) = old.tenant_id::text then return old; end if;
  if group_id is not null and writer is distinct from group_id::text then
    raise check_violation using message = 'PURCHASE_ORDER_CHECKOUT_GROUPED';
  end if;
  if tg_op <> 'DELETE' and group_id is null and new.line_kind in ('shipping', 'discount') then
    -- Share and manual edits serialize on this order. Read the group after waiting for the lock.
    perform 1 from public.purchase_orders parent
      where parent.id = new.purchase_order_id and parent.tenant_id = new.tenant_id for update;
    if exists (
      select 1 from public.purchase_orders parent
      join public.purchase_orders peer on peer.tenant_id = parent.tenant_id and peer.checkout_group_id = parent.checkout_group_id
      left join public.purchase_order_items share on share.tenant_id = peer.tenant_id and share.purchase_order_id = peer.id
        and share.checkout_group_id = peer.checkout_group_id and share.line_kind = new.line_kind
      where parent.id = new.purchase_order_id and parent.tenant_id = new.tenant_id
        and (share.id is not null or (new.line_kind = 'discount' and peer.checkout_pending_discount_cents > 0))
    ) then
      raise check_violation using message = 'PURCHASE_ORDER_CHECKOUT_HAS_CHARGES';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function private.guard_purchase_order_checkout_charge() from public, anon, authenticated;
create trigger guard_purchase_order_checkout_charge before insert or update or delete on public.purchase_order_items
  for each row execute function private.guard_purchase_order_checkout_charge();

-- Keep the existing reset as one admin-only transaction, including cascaded charge rows.
alter function public.reset_tenant_procurement_data(uuid) set schema private;
revoke all on function private.reset_tenant_procurement_data(uuid) from public, anon, authenticated, service_role;
create function public.reset_tenant_procurement_data(p_tenant_id uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  previous text := current_setting('app.purchase_order_checkout_reset', true);
  response jsonb;
begin
  perform set_config('app.purchase_order_checkout_reset', p_tenant_id::text, true);
  response := private.reset_tenant_procurement_data(p_tenant_id);
  perform set_config('app.purchase_order_checkout_reset', coalesce(previous, ''), true);
  return response;
end;
$$;
revoke all on function public.reset_tenant_procurement_data(uuid) from public, anon, service_role;
grant execute on function public.reset_tenant_procurement_data(uuid) to authenticated;

create function public.read_purchase_order_checkout_complete(p_order_id uuid)
returns boolean language plpgsql stable security definer set search_path = '' as $$
declare
  tenant_value uuid := private.purchase_order_access(p_order_id, true);
  group_value uuid;
begin
  select checkout_group_id into group_value from public.purchase_orders where id = p_order_id and tenant_id = tenant_value;
  return group_value is null or public.has_tenant_role(tenant_value, array['admin'::public.tenant_role]) or not exists (
    select 1 from public.purchase_orders
    where tenant_id = tenant_value and checkout_group_id = group_value and user_id <> auth.uid()
  );
end;
$$;
revoke all on function public.read_purchase_order_checkout_complete(uuid) from public, anon, service_role;
grant execute on function public.read_purchase_order_checkout_complete(uuid) to authenticated;

create function public.detach_purchase_order_checkout(p_order_id uuid, p_expected_revision bigint)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  tenant_value uuid := private.purchase_order_access(p_order_id, true);
  draft public.purchase_orders%rowtype;
  previous text := current_setting('app.purchase_order_checkout', true);
begin
  select * into draft from public.purchase_orders where id = p_order_id and tenant_id = tenant_value for update;
  perform 1 from public.tenants where id = tenant_value for share;
  perform 1 from public.tenant_memberships where tenant_id = tenant_value and user_id = auth.uid() for share;
  perform private.purchase_order_access(p_order_id, true);
  if draft.status <> 'draft' or draft.edit_revision is distinct from p_expected_revision then
    raise serialization_failure using message = 'PURCHASE_ORDER_CHECKOUT_STALE';
  end if;
  if draft.checkout_group_id is null then return false; end if;
  perform set_config('app.purchase_order_checkout', draft.checkout_group_id::text, true);
  delete from public.purchase_order_items where purchase_order_id = p_order_id and tenant_id = tenant_value
    and checkout_group_id = draft.checkout_group_id;
  update public.purchase_orders set checkout_group_id = null, checkout_article_total_cents = null, checkout_pending_discount_cents = 0
  where id = p_order_id and tenant_id = tenant_value;
  perform set_config('app.purchase_order_checkout', coalesce(previous, ''), true);
  return true;
end;
$$;
revoke all on function public.detach_purchase_order_checkout(uuid, bigint) from public, anon, service_role;
grant execute on function public.detach_purchase_order_checkout(uuid, bigint) to authenticated;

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
  pending_discounts jsonb;
  response jsonb;
  previous_writer text := current_setting('app.purchase_order_checkout', true);
begin
  if jsonb_typeof(p_orders) is distinct from 'array' or jsonb_array_length(p_orders) not between 2 and 20
    or p_shipping_cents is null or p_shipping_cents < 0 or p_discount_cents is null or p_discount_cents < 0 then
    raise invalid_parameter_value using message = 'PURCHASE_ORDER_CHECKOUT_INVALID';
  end if;
  select array_agg(selected.id order by selected.id), count(distinct selected.id)
    into selected_ids, selected_count from jsonb_to_recordset(p_orders) selected(id uuid, edit_revision bigint);
  if selected_count <> jsonb_array_length(p_orders) or exists (
    select 1 from jsonb_to_recordset(p_orders) selected(article_total_cents bigint)
    where selected.article_total_cents not between 0 and 9007199254740991
  ) then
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

  perform 1 from public.tenants where id = active_tenant_id for share;
  perform 1 from public.tenant_memberships where tenant_id = active_tenant_id and user_id = auth.uid() for share;
  perform private.purchase_order_access(id, true) from unnest(selected_ids) as orders(id);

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
    select selected.id, coalesce(selected.article_total_cents, sum(item.line_total_ht_cents), 0) as cost
    from jsonb_to_recordset(p_orders) selected(id uuid, article_total_cents bigint)
    left join public.purchase_order_items item
      on item.purchase_order_id = selected.id and item.tenant_id = active_tenant_id and item.line_kind = 'article'
    group by selected.id, selected.article_total_cents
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
  -- Future article amounts can make a discount valid even though the retained quote does not cover it yet.
  -- Keep that share on the draft until its actual prices and proof are committed.
  if exists (
    select 1
    from jsonb_to_recordset(allocations) discount(id uuid, kind text, amount integer)
    join jsonb_to_recordset(allocations) freight(id uuid, kind text, amount integer)
      on freight.id = discount.id and freight.kind = 'shipping'
    join jsonb_to_recordset(p_orders) selected(id uuid, article_total_cents bigint) on selected.id = discount.id
    join public.purchase_orders po on po.id = discount.id and po.tenant_id = active_tenant_id
    cross join lateral (select coalesce(sum(item.line_total_ht_cents), 0) as cost
      from public.purchase_order_items item where item.purchase_order_id = po.id
        and item.tenant_id = active_tenant_id and item.line_kind = 'article') articles
    where discount.kind = 'discount' and discount.amount > 0
      and po.total_ht_cents - articles.cost + coalesce(selected.article_total_cents, articles.cost)
        + freight.amount - discount.amount < 0
  ) then
    raise check_violation using message = 'PURCHASE_ORDER_CHECKOUT_NEGATIVE';
  end if;
  select jsonb_object_agg(discount.id::text, discount.amount) into pending_discounts
  from jsonb_to_recordset(allocations) discount(id uuid, kind text, amount integer)
  join jsonb_to_recordset(allocations) freight(id uuid, kind text, amount integer)
    on freight.id = discount.id and freight.kind = 'shipping'
  join jsonb_to_recordset(p_orders) selected(id uuid, article_total_cents bigint) on selected.id = discount.id
  join public.purchase_orders po on po.id = discount.id and po.tenant_id = active_tenant_id
  where discount.kind = 'discount' and discount.amount > 0 and selected.article_total_cents is not null
    and (po.total_ht_cents::bigint + freight.amount - discount.amount < 0
      or po.total_tax_cents + round(freight.amount * 0.2) - round(discount.amount * 0.2) < 0);

  insert into public.purchase_order_items (tenant_id, purchase_order_id, position, designation, quantity, unit,
    unit_price_ht_cents, tax_rate_bp, line_kind, price_per, checkout_group_id)
  select active_tenant_id, share.id, positions.last + case share.kind when 'shipping' then 1 else 2 end,
    case share.kind when 'shipping' then 'Port commun du fournisseur' else 'Remise commune du fournisseur' end,
    1, 'u', share.amount, 2000, share.kind, 1, group_id
  from jsonb_to_recordset(coalesce(allocations, '[]'::jsonb)) share(id uuid, kind text, amount integer)
  cross join lateral (select coalesce(max(item.position), 0) as last from public.purchase_order_items item
    where item.purchase_order_id = share.id and item.tenant_id = active_tenant_id) positions
  where share.amount > 0 and not (share.kind = 'discount' and coalesce(pending_discounts ? share.id::text, false))
  order by share.id, share.kind desc;

  update public.purchase_orders po set
    checkout_group_id = case when p_shipping_cents > 0 or p_discount_cents > 0 then group_id end,
    checkout_pending_discount_cents = coalesce((pending_discounts->>po.id::text)::integer, 0),
    checkout_article_total_cents = case when p_shipping_cents > 0 or p_discount_cents > 0 then
      coalesce(selected.article_total_cents, (select sum(item.line_total_ht_cents) from public.purchase_order_items item
        where item.purchase_order_id = po.id and item.tenant_id = active_tenant_id and item.line_kind = 'article'), 0) end
  from jsonb_to_recordset(p_orders) selected(id uuid, article_total_cents bigint)
  where po.id = selected.id and po.tenant_id = active_tenant_id;

  if exists (select 1 from public.purchase_orders po where po.id = any(selected_ids) and po.tenant_id = active_tenant_id
      and least(po.total_ht_cents, po.total_tax_cents, po.total_ttc_cents) < 0) then
    raise check_violation using message = 'PURCHASE_ORDER_CHECKOUT_NEGATIVE';
  end if;
  perform set_config('app.purchase_order_checkout', coalesce(previous_writer, ''), true);
  select jsonb_agg(jsonb_build_object('id', po.id, 'edit_revision', po.edit_revision, 'total_ht_cents', po.total_ht_cents,
      'shipping_cents', coalesce((select item.unit_price_ht_cents from public.purchase_order_items item
        where item.purchase_order_id = po.id and item.tenant_id = active_tenant_id and item.checkout_group_id = group_id
          and item.line_kind = 'shipping'), 0),
      'pending_discount_cents', po.checkout_pending_discount_cents,
      'discount_cents', po.checkout_pending_discount_cents + coalesce((select item.unit_price_ht_cents from public.purchase_order_items item
        where item.purchase_order_id = po.id and item.tenant_id = active_tenant_id and item.checkout_group_id = group_id
          and item.line_kind = 'discount'), 0))
    order by po.id) into response from public.purchase_orders po where po.id = any(selected_ids) and po.tenant_id = active_tenant_id;
  return jsonb_build_object('orders', response);
end;
$$;
revoke all on function public.share_purchase_order_checkout_charges(jsonb, integer, integer) from public, anon;
grant execute on function public.share_purchase_order_checkout_charges(jsonb, integer, integer) to authenticated;

create function private.apply_pending_purchase_order_checkout_discount(p_order_id uuid, p_tenant_id uuid)
returns void language plpgsql set search_path = '' as $$
declare
  draft public.purchase_orders%rowtype;
  previous text := current_setting('app.purchase_order_checkout', true);
begin
  select * into draft from public.purchase_orders where id = p_order_id and tenant_id = p_tenant_id;
  if draft.checkout_pending_discount_cents = 0 then return; end if;
  if draft.checkout_article_total_cents is distinct from (
    select coalesce(sum(item.line_total_ht_cents), 0) from public.purchase_order_items item
    where item.purchase_order_id = p_order_id and item.tenant_id = p_tenant_id and item.line_kind = 'article'
  ) then
    raise check_violation using message = 'PURCHASE_ORDER_CHECKOUT_BASIS_CHANGED';
  end if;
  perform set_config('app.purchase_order_checkout', draft.checkout_group_id::text, true);
  insert into public.purchase_order_items (tenant_id, purchase_order_id, position, designation, quantity, unit,
    unit_price_ht_cents, tax_rate_bp, line_kind, price_per, checkout_group_id)
  select p_tenant_id, p_order_id, coalesce(max(item.position), 0) + 1, 'Remise commune du fournisseur', 1, 'u',
    draft.checkout_pending_discount_cents, 2000, 'discount', 1, draft.checkout_group_id
  from public.purchase_order_items item where item.purchase_order_id = p_order_id and item.tenant_id = p_tenant_id;
  update public.purchase_orders set checkout_pending_discount_cents = 0 where id = p_order_id and tenant_id = p_tenant_id;
  perform set_config('app.purchase_order_checkout', coalesce(previous, ''), true);
end;
$$;
revoke all on function private.apply_pending_purchase_order_checkout_discount(uuid, uuid) from public, anon, authenticated, service_role;

do $patch$
declare
  definition text := pg_get_functiondef('public.confirm_material_request_purchase_order(uuid,bigint,jsonb)'::regprocedure);
  anchor constant text := 'set constraints public.purchase_orders_totals_not_negative immediate;';
begin
  if cardinality(string_to_array(definition, anchor)) <> 2 then
    raise exception 'TI714_CONFIRMATION_ANCHOR_CHANGED';
  end if;
  execute replace(definition, anchor,
    'perform private.apply_pending_purchase_order_checkout_discount(po.id, tenant_value);' || chr(10) || '  ' || anchor);
end;
$patch$;

commit;
