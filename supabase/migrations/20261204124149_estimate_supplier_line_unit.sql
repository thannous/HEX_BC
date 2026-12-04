-- Unité du devis pour un prix fournisseur. Le métré conserve le texte source du DPGF.
create function private.estimate_supplier_line_unit(p_engine smallint, p_unit_code text, p_description text)
returns text language sql immutable parallel safe set search_path = '' as $$
  -- Only engine 3 has unit_code. Rows of the retired engine 2 survive its not valid check and, as on
  -- engine 1, keep their unit in description.
  select case when p_engine = 3 then p_unit_code else p_description end;
$$;
revoke all on function private.estimate_supplier_line_unit(smallint, text, text) from public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.estimate_purchase_review_lines(p_tenant_id uuid, p_version_id uuid, p_item_ids uuid[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
AS $function$
  select coalesce(jsonb_agg(base.display||jsonb_build_object('_snapshot',base.snapshot,'review_fingerprint',
    encode(sha256(convert_to(base.snapshot::text,'UTF8')),'hex')) order by base.id),'[]'::jsonb)
  from (
    select i.id,
      -- The review API expects a string here. An old application comparing its description
      -- to this empty v3 unit reports a stale preparation before issuing a draft.
      jsonb_build_object('item_id',i.id,'item_title',i.title,'quantity',i.quantity,
        'unit_price_ht_cents',i.unit_price_ht_cents,'tax_rate_bp',i.tax_rate_bp,'unit',btrim(private.estimate_supplier_line_unit(v.calc_engine_version,coalesce(i.unit_code,''),i.description)),
        'selected_supplier_price_id',i.selected_supplier_price_id,'supplier_id',s.id,
        'supplier_name',s.name,'supplier_reference',case when ci.id is not null then ci.supplier_sku else sp.supplier_sku end,
        -- 2.9: what the draft orders, from the same row as the fingerprint.
        'ordered_quantity',private.purchase_quantity(i.quantity,cf.factor,sp.purchase_rounding),
        'ordered_unit',case when cf.factor is null then btrim(private.estimate_supplier_line_unit(v.calc_engine_version,i.unit_code,i.description)) else btrim(sp.unit) end,
        'ordered_unit_price_ht_cents',private.purchase_unit_price_cents(i.unit_price_ht_cents,sp.unit_price_cents,cf.factor)) display,
      jsonb_build_object('version_currency',v.currency,'stale_price_days',private.estimate_purchase_stale_days(p_tenant_id),
        'item_id',i.id,'item_type',i.item_type,'item_title',i.title,'quantity',i.quantity,'unit_price_ht_cents',i.unit_price_ht_cents,
        'tax_rate_bp',i.tax_rate_bp,'unit',btrim(private.estimate_supplier_line_unit(v.calc_engine_version,i.unit_code,i.description)),'selected_supplier_price_id',i.selected_supplier_price_id,
        'supplier_id',s.id,'supplier_name',s.name,'supplier_active',s.is_active,
        'supplier_reference',case when ci.id is not null then ci.supplier_sku else sp.supplier_sku end,'catalog_item_id',sp.supplier_catalog_item_id,
        'product_id',sp.product_id,'offer_unit',sp.unit,'offer_currency',sp.currency,'offer_min_quantity',sp.min_quantity,
        'offer_valid_from',sp.valid_from,'offer_valid_to',sp.valid_to,'offer_active',sp.is_active,
        'offer_unit_price_cents',sp.unit_price_cents,'offer_updated_at',sp.updated_at,'offer_created_at',sp.created_at,
        'offer_source_import_id',sp.source_import_id,'offer_source_mapped_row_id',sp.source_mapped_row_id,
        'offer_transport_mode',sp.transport_mode,'offer_estimate_unit_code',sp.estimate_unit_code,
        'offer_units_per_purchase_unit',sp.estimate_units_per_purchase_unit,'offer_purchase_rounding',sp.purchase_rounding) snapshot
    from public.estimate_items i join public.estimate_versions v on v.id=i.version_id and v.tenant_id=i.tenant_id
    join public.supplier_pricebook sp on sp.id=i.selected_supplier_price_id and sp.tenant_id=i.tenant_id
    join public.suppliers s on s.id=sp.supplier_id and s.tenant_id=i.tenant_id
    left join public.supplier_catalog_items ci on ci.id=sp.supplier_catalog_item_id and ci.tenant_id=i.tenant_id
    cross join lateral (select private.purchase_conversion_factor(private.estimate_supplier_line_unit(v.calc_engine_version,i.unit_code,i.description),sp.unit,sp.estimate_unit_code,
      sp.estimate_units_per_purchase_unit) factor) cf
    where i.version_id=p_version_id and i.tenant_id=p_tenant_id and i.id=any(p_item_ids) and i.item_type='line'
  ) base;
$function$;

CREATE OR REPLACE FUNCTION private.normalize_purchase_order_item()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare ht numeric; tax numeric; source_unit text; offer_unit text; estimate_unit text; conversion_factor numeric; po public.purchase_orders%rowtype;
begin
  select * into po from public.purchase_orders where id=new.purchase_order_id for update;
  if po.id is null or po.tenant_id<>new.tenant_id then
    raise exception using errcode='22023',message='PURCHASE_ORDER_ITEMS_INVALID';
  end if;
  -- The FK's genuine detach is permitted even after sending; it changes no economics.
  if tg_op='UPDATE' and (new.source_estimate_item_id is distinct from old.source_estimate_item_id
    or new.source_selected_supplier_price_id is distinct from old.source_selected_supplier_price_id) then
    if (new.source_estimate_item_id is distinct from old.source_estimate_item_id and not
      (new.source_estimate_item_id is null and old.source_estimate_item_id is not null and not exists(select 1 from public.estimate_items where id=old.source_estimate_item_id)))
      or (new.source_selected_supplier_price_id is distinct from old.source_selected_supplier_price_id and not
      (new.source_selected_supplier_price_id is null and old.source_selected_supplier_price_id is not null and not exists(select 1 from public.supplier_pricebook where id=old.source_selected_supplier_price_id))) then
      raise exception using errcode='22023',message='PURCHASE_ORDER_ITEMS_INVALID';
    end if;
  end if;
  -- 3a: the request line, affaire, imputation and kind of a line are set once; only the genuine detach of a deleted
  -- request line or supply type is accepted (the supply type otherwise follows the article, below).
  if tg_op='UPDATE' then
    if (new.material_request_line_id is distinct from old.material_request_line_id and not
        (new.material_request_line_id is null and not exists(select 1 from public.material_request_lines where id=old.material_request_line_id)))
      or (new.project_id,new.imputation,new.overhead_category,new.line_kind)
        is distinct from (old.project_id,old.imputation,old.overhead_category,old.line_kind)
      or (new.supply_type_id is distinct from old.supply_type_id and new.product_id is not distinct from old.product_id and not
        (new.supply_type_id is null and not exists(select 1 from public.supply_types where id=old.supply_type_id))) then
      raise exception using errcode='22023',message='PURCHASE_ORDER_ITEMS_INVALID';
    end if;
  end if;
  if tg_op='UPDATE' and (new.id<>old.id or new.tenant_id<>old.tenant_id or new.purchase_order_id<>old.purchase_order_id or new.is_source_linked<>old.is_source_linked) then
    raise exception using errcode='22023',message='PURCHASE_ORDER_ITEMS_INVALID';
  end if;
  -- Recheck after acquiring the parent lock. The RLS scan may have observed a
  -- draft before a concurrent status transition committed while this row waited.
  if po.status<>'draft' then
    if tg_op='UPDATE'
      and (new.source_estimate_item_id is distinct from old.source_estimate_item_id
        or new.source_selected_supplier_price_id is distinct from old.source_selected_supplier_price_id
        or new.product_id is distinct from old.product_id
        -- 3a: the detach of a deleted request line or supply type (checked above).
        or new.material_request_line_id is distinct from old.material_request_line_id
        or new.supply_type_id is distinct from old.supply_type_id)
      and (new.product_id is not distinct from old.product_id or
        (new.product_id is null and old.product_id is not null and not exists(select 1 from public.products where id=old.product_id)))
      and (to_jsonb(new)-array['source_estimate_item_id','source_selected_supplier_price_id','product_id','material_request_line_id','supply_type_id','updated_at'])=
          (to_jsonb(old)-array['source_estimate_item_id','source_selected_supplier_price_id','product_id','material_request_line_id','supply_type_id','updated_at']) then
      return new;
    end if;
    raise exception using errcode='42501',message='PURCHASE_ORDER_DRAFT_NOT_EDITABLE';
  end if;
  if new.quantity is null or new.quantity<=0 or new.quantity>2147483647 or new.quantity<>trunc(new.quantity,3) then
    raise exception using errcode='22023',message='PURCHASE_ORDER_QUANTITY_INVALID';
  end if;
  if new.unit_price_ht_cents is null or new.unit_price_ht_cents<0 or new.tax_rate_bp is null or new.tax_rate_bp not between 0 and 10000
    or nullif(btrim(new.designation),'') is null
    -- 3a: a price for 1, 10, 100 or 1 000 units.
    or new.price_per is null or new.price_per not in (1,10,100,1000) then
    raise exception using errcode='22023',message='PURCHASE_ORDER_INPUT_INVALID';
  end if;
  -- 3a: shipping and discounts are no article, and a lump sum: a quantity of 1, so that their amount is their price
  -- (also for a line kept without its kind).
  if new.line_kind<>'article' and (new.product_id is not null or new.quantity<>1) then
    raise exception using errcode='22023',message='PURCHASE_ORDER_ITEMS_INVALID';
  end if;
  new.unit:=nullif(btrim(new.unit),'');
  if tg_op='INSERT' then
    -- 3a: a request line is written by create_material_request_purchase_orders only, for the order it is creating, as an
    -- article of that order's affaire; every other line is imputed to the order's affaire, when it has one.
    if new.material_request_line_id is not null then
      if pg_catalog.current_setting('app.material_request_ordering', true) is distinct from new.purchase_order_id::text then
        raise exception using errcode='42501',message='PURCHASE_ORDER_REQUEST_LINES_THROUGH_FUNCTION';
      end if;
      if new.line_kind<>'article' or po.project_id is null or new.project_id is distinct from po.project_id
        or new.imputation is null or not exists(select 1 from public.material_request_lines l
          where l.id=new.material_request_line_id and l.tenant_id=new.tenant_id and l.project_id=po.project_id) then
        raise exception using errcode='22023',message='PURCHASE_ORDER_ITEMS_INVALID';
      end if;
    else
      new.project_id:=po.project_id;
      new.imputation:=case when po.project_id is not null then 'project' end;
      new.overhead_category:=null;
    end if;
    new.supply_type_id:=(select p.supply_type_id from public.products p where p.id=new.product_id and p.tenant_id=new.tenant_id);
    new.price_unit:=nullif(btrim(new.price_unit),'');
    new.is_source_linked:=new.source_estimate_item_id is not null or new.source_selected_supplier_price_id is not null;
    if new.is_source_linked then
      select btrim(private.estimate_supplier_line_unit(v.calc_engine_version,i.unit_code,i.description)),btrim(sp.unit),sp.estimate_unit_code,sp.estimate_units_per_purchase_unit
        into source_unit,offer_unit,estimate_unit,conversion_factor
      from public.estimate_items i join public.estimate_versions v on v.id=i.version_id and v.tenant_id=i.tenant_id
      join public.supplier_pricebook sp on sp.id=i.selected_supplier_price_id and sp.tenant_id=i.tenant_id
      where i.id=new.source_estimate_item_id and i.tenant_id=new.tenant_id and sp.id=new.source_selected_supplier_price_id
        and i.version_id=po.source_estimate_version_id for share of i,sp nowait;
      if not found or nullif(source_unit,'') is null or nullif(offer_unit,'') is null then
        raise exception using errcode='22023',message='PURCHASE_ORDER_UNIT_REQUIRED';
      end if;
      -- 2.9: a line priced from a converted offer is ordered in the purchase unit (bars, not metres);
      -- a line already written in bars keeps its own unit.
      if private.purchase_conversion_factor(source_unit,offer_unit,estimate_unit,conversion_factor) is not null then
        source_unit:=offer_unit;
      end if;
      if (new.unit is not null and new.unit<>source_unit) or (new.price_unit is not null and new.price_unit<>offer_unit) then
        raise exception using errcode='22023',message='PURCHASE_ORDER_SOURCE_UNIT_IMMUTABLE';
      end if;
      new.unit:=source_unit; new.price_unit:=offer_unit;
    else new.price_unit:=new.unit; end if;
    if new.unit is null then raise exception using errcode='22023',message='PURCHASE_ORDER_UNIT_REQUIRED'; end if;
  else
    if old.is_source_linked and old.unit is not null and new.unit is distinct from old.unit then
      raise exception using errcode='22023',message='PURCHASE_ORDER_SOURCE_UNIT_IMMUTABLE';
    end if;
    -- 3a: the unit of a request line is the one its quote priced.
    if old.material_request_line_id is not null and new.unit is distinct from old.unit then
      raise exception using errcode='22023',message='PURCHASE_ORDER_SOURCE_UNIT_IMMUTABLE';
    end if;
    if new.price_unit is distinct from old.price_unit then
      raise exception using errcode='22023',message='PURCHASE_ORDER_SOURCE_UNIT_IMMUTABLE';
    end if;
    -- 3b: the price and the lot of a request line are its retained quote's until the order is confirmed with the real
    -- ones (confirm_material_request_purchase_order names the order in its marker).
    if old.material_request_line_id is not null
      and (new.unit_price_ht_cents,new.price_per) is distinct from (old.unit_price_ht_cents,old.price_per)
      and pg_catalog.current_setting('app.purchase_order_confirming',true) is distinct from new.purchase_order_id::text then
      raise exception using errcode='22023',message='PURCHASE_ORDER_REQUEST_PRICE_AT_CONFIRMATION';
    end if;
    if new.unit is null and (old.unit is not null or new.quantity is distinct from old.quantity or new.unit_price_ht_cents is distinct from old.unit_price_ht_cents) then
      raise exception using errcode='22023',message='PURCHASE_ORDER_UNIT_REQUIRED';
    end if;
    if not old.is_source_linked or old.unit is null then new.price_unit:=new.unit; end if;
    -- 3a: the supply type follows the article.
    if new.product_id is distinct from old.product_id then
      new.supply_type_id:=(select p.supply_type_id from public.products p where p.id=new.product_id and p.tenant_id=new.tenant_id);
    end if;
  end if;
  -- 3a: quantity x price / price_per, half away from zero to the cent (numeric round), exact for every amount an order
  -- holds and the previous round(quantity x price) for price_per 1. A discount subtracts: its totals are negative.
  ht:=round(new.quantity*new.unit_price_ht_cents/new.price_per);
  if new.line_kind='discount' then ht:=-ht; end if;
  tax:=round(ht*new.tax_rate_bp/10000);
  if greatest(abs(ht),abs(tax),abs(ht+tax))>2147483647 then
    raise exception using errcode='22023',message='PURCHASE_ORDER_AMOUNT_OUT_OF_RANGE';
  end if;
  new.line_total_ht_cents:=ht::integer; new.line_tax_cents:=tax::integer; new.line_total_ttc_cents:=(ht+tax)::integer;
  return new;
exception when lock_not_available then
  raise exception using errcode='40001',message='PURCHASE_ORDER_REVISION_CONFLICT';
end;
$function$;

CREATE OR REPLACE FUNCTION public.create_estimate_purchase_order_drafts(p_version_id uuid, p_idempotency_key uuid, p_reviewed_lines jsonb, p_groups jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET "TimeZone" TO 'UTC'
AS $function$
declare
  tenant_value uuid:=private.estimate_purchase_access(p_version_id,true);
  actor uuid:=auth.uid();
  selected_ids uuid[]; review_ids uuid[]; snapshot jsonb; request_value jsonb;
  receipt private.estimate_purchase_receipts%rowtype;
  group_value jsonb; line_value jsonb; order_row public.purchase_orders%rowtype;
  orders_result jsonb:='[]'::jsonb; result_value jsonb;
  ht bigint; tax bigint; ttc bigint; position_value integer;
  line_ht bigint; line_tax bigint; count_value integer; total_lines integer:=0;
  purchase_quantity numeric; purchase_price integer; conversion_factor numeric;
  line_engine smallint;
  stale_days integer; today_value date;
begin
  if p_idempotency_key is null or jsonb_typeof(p_groups) is distinct from 'array'
    or jsonb_typeof(p_reviewed_lines) is distinct from 'array'
    or jsonb_array_length(p_groups) not between 1 and 50
    or jsonb_array_length(p_reviewed_lines) not between 1 and 10000 then
    raise exception using errcode='22023',message='ORDER_DRAFT_INPUT_INVALID';
  end if;
  if exists(select 1 from jsonb_array_elements(p_groups) g where jsonb_typeof(g) is distinct from 'object'
    or g-array['supplier_id','delivery_site_id','delivery_site_updated_at','item_ids','expected_delivery_date','notes']<>'{}'::jsonb
    or g->>'supplier_id' is null or g->>'delivery_site_id' is null or g->>'delivery_site_updated_at' is null
    or jsonb_typeof(g->'item_ids') is distinct from 'array') then
    raise exception using errcode='22023',message='ORDER_DRAFT_INPUT_INVALID';
  end if;
  for group_value in select g from jsonb_array_elements(p_groups) g loop
    if (group_value ? 'notes' and jsonb_typeof(group_value->'notes') not in ('string','null'))
      or (group_value ? 'expected_delivery_date' and jsonb_typeof(group_value->'expected_delivery_date') not in ('string','null')) then
      raise exception using errcode='22023',message='ORDER_DRAFT_INPUT_INVALID';
    end if;
    if group_value->>'expected_delivery_date' is not null and group_value->>'expected_delivery_date'<>'TBD' then
      if group_value->>'expected_delivery_date'!~'^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
        raise exception using errcode='22023',message='ORDER_DRAFT_INPUT_INVALID';
      end if;
      begin
        if to_char((group_value->>'expected_delivery_date')::date,'YYYY-MM-DD')<>group_value->>'expected_delivery_date' then
          raise exception using errcode='22023',message='ORDER_DRAFT_INPUT_INVALID';
        end if;
      exception when invalid_datetime_format or datetime_field_overflow then
        raise exception using errcode='22023',message='ORDER_DRAFT_INPUT_INVALID';
      end;
    end if;
  end loop;
  if exists(select 1 from jsonb_array_elements(p_groups) g where jsonb_array_length(g->'item_ids') not between 1 and 200)
    or exists(select 1 from jsonb_array_elements(p_reviewed_lines) l where jsonb_typeof(l) is distinct from 'object'
      or l-array['item_id','review_fingerprint']<>'{}'::jsonb or l->>'item_id' is null
      or coalesce(l->>'review_fingerprint','')!~'^[0-9a-f]{64}$') then
    raise exception using errcode='22023',message='ORDER_DRAFT_INPUT_INVALID';
  end if;
  -- PostgreSQL UUID input is case-insensitive; all subsequent JSON comparisons
  -- and the immutable idempotency payload must use that same identity contract.
  select jsonb_agg(l||jsonb_build_object('item_id',(l->>'item_id')::uuid) order by (l->>'item_id')::uuid)
    into p_reviewed_lines from jsonb_array_elements(p_reviewed_lines) l;
  select jsonb_agg(g||jsonb_build_object('supplier_id',(g->>'supplier_id')::uuid,
    'delivery_site_id',(g->>'delivery_site_id')::uuid,
    'delivery_site_updated_at',(g->>'delivery_site_updated_at')::timestamptz,
    'item_ids',(select jsonb_agg(ids.value::uuid order by ids.value::uuid)
      from jsonb_array_elements_text(g->'item_ids') ids(value))))
    into p_groups from jsonb_array_elements(p_groups) g;
  select array_agg(id order by id) into selected_ids from (
    select ids.value::uuid id from jsonb_array_elements(p_groups) g cross join lateral jsonb_array_elements_text(g->'item_ids') ids(value)
  ) ids;
  select array_agg((l->>'item_id')::uuid order by (l->>'item_id')::uuid) into review_ids from jsonb_array_elements(p_reviewed_lines) l;
  if selected_ids is distinct from review_ids or cardinality(selected_ids)<>(select count(distinct id) from unnest(selected_ids) id)
    or exists(select 1 from unnest(selected_ids) id where id is null) then
    raise exception using errcode='22023',message='ORDER_DRAFT_INPUT_INVALID';
  end if;
  select jsonb_build_object('reviewed_lines',(select jsonb_agg(l order by l->>'item_id') from jsonb_array_elements(p_reviewed_lines) l),
    'groups',(select jsonb_agg((g-'item_ids')||jsonb_build_object('item_ids',(select jsonb_agg(i order by i) from jsonb_array_elements(g->'item_ids') i))
      order by g->>'supplier_id',g->>'delivery_site_id') from jsonb_array_elements(p_groups) g)) into request_value;

  select calc_engine_version into line_engine from public.estimate_versions where id=p_version_id and tenant_id=tenant_value for update;
  -- Re-evaluate scope after waiting; membership and parent locks keep it valid.
  perform 1 from public.tenants where id=tenant_value for share;
  perform 1 from public.tenant_memberships where tenant_id=tenant_value and user_id=actor for share;
  perform 1 from public.estimate_projects p join public.estimate_versions v on v.project_id=p.id
    where v.id=p_version_id and p.tenant_id=tenant_value for share of p;
  perform private.estimate_purchase_access(p_version_id,true);
  select * into receipt from private.estimate_purchase_receipts r
    where r.tenant_id=tenant_value and r.source_version_id=p_version_id and r.idempotency_key=p_idempotency_key;
  if receipt.idempotency_key is not null then
    if receipt.created_by<>actor and not exists(select 1 from public.tenant_memberships where tenant_id=tenant_value and user_id=actor and role='admin') then
      raise exception using errcode='42501',message='ORDER_DRAFT_ACCESS_DENIED';
    end if;
    if receipt.request_payload is distinct from request_value then
      raise exception using errcode='23505',message='ORDER_DRAFT_IDEMPOTENCY_CONFLICT';
    end if;
    return private.estimate_purchase_present_receipt(receipt.result);
  end if;
  if exists(select 1 from private.estimate_purchase_transfers where tenant_id=tenant_value and source_item_id=any(selected_ids)) then
    raise exception using errcode='23505',message='ORDER_DRAFT_ALREADY_EXISTS';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('estimate-purchase-policy:'||tenant_value::text,0));
  begin
  -- Direct item writes take the item tuple before their revision-bump trigger
  -- takes the version. Do not wait in the opposite order while holding it.
  perform 1 from public.estimate_items where tenant_id=tenant_value and version_id=p_version_id and id=any(selected_ids) order by id for update nowait;
  if (select count(*) from public.estimate_items where tenant_id=tenant_value and version_id=p_version_id and id=any(selected_ids) and item_type='line')<>cardinality(selected_ids) then
    raise exception using errcode='40001',message='ORDER_DRAFT_PREPARATION_STALE';
  end if;
  -- Products are also locked by existing supplier mutation triggers. NOWAIT on
  -- the supplier tuples avoids opposite tuple/trigger lock-order deadlocks.
  perform 1 from public.products p where p.tenant_id=tenant_value and p.id in (
    select sp.product_id from public.supplier_pricebook sp join public.estimate_items i on i.selected_supplier_price_id=sp.id
    where i.id=any(selected_ids) and i.tenant_id=tenant_value and sp.tenant_id=tenant_value
  ) order by p.id for update;
    perform 1 from public.supplier_pricebook sp where sp.tenant_id=tenant_value and sp.id in (
      select selected_supplier_price_id from public.estimate_items where id=any(selected_ids) and tenant_id=tenant_value
    ) order by sp.id for share nowait;
    perform 1 from public.supplier_catalog_items ci where ci.tenant_id=tenant_value and ci.id in (
      select sp.supplier_catalog_item_id from public.supplier_pricebook sp join public.estimate_items i on i.selected_supplier_price_id=sp.id
      where i.id=any(selected_ids) and i.tenant_id=tenant_value and sp.tenant_id=tenant_value
    ) order by ci.id for share nowait;
    perform 1 from public.suppliers s where s.tenant_id=tenant_value and s.id in (
      select (g->>'supplier_id')::uuid from jsonb_array_elements(p_groups) g
    ) order by s.id for share nowait;
    perform 1 from public.delivery_sites s where s.tenant_id=tenant_value and s.id in (
      select (g->>'delivery_site_id')::uuid from jsonb_array_elements(p_groups) g
    ) order by s.id for share nowait;
    perform 1 from public.feature_flags where tenant_id=tenant_value and flag_key='STALE_PRICE_DAYS' for share nowait;
  exception when lock_not_available then
    raise exception using errcode='40001',message='ORDER_DRAFT_PREPARATION_STALE';
  end;
  snapshot:=private.estimate_purchase_review_lines(tenant_value,p_version_id,selected_ids);
  if jsonb_array_length(snapshot)<>cardinality(selected_ids) or exists(
    select 1 from jsonb_array_elements(snapshot) s join jsonb_array_elements(p_reviewed_lines) r on (r->>'item_id')::uuid=(s->>'item_id')::uuid
    where r->>'review_fingerprint' is distinct from s->>'review_fingerprint'
  ) then raise exception using errcode='40001',message='ORDER_DRAFT_PREPARATION_STALE'; end if;
  stale_days:=private.estimate_purchase_stale_days(tenant_value);
  today_value:=(clock_timestamp() at time zone 'UTC')::date;
  if exists(select 1 from public.estimate_versions where id=p_version_id and upper(btrim(currency))<>'EUR')
    or exists(select 1 from public.estimate_items i join public.supplier_pricebook sp on sp.id=i.selected_supplier_price_id
      join public.suppliers s on s.id=sp.supplier_id
      cross join lateral (select private.purchase_conversion_factor(private.estimate_supplier_line_unit(line_engine,i.unit_code,i.description),sp.unit,sp.estimate_unit_code,
        sp.estimate_units_per_purchase_unit) factor) cf
      where i.id=any(selected_ids) and (
        i.quantity is null or i.quantity<=0 or i.quantity<>trunc(i.quantity,3) or i.quantity>2147483647
        or i.unit_price_ht_cents is null or i.unit_price_ht_cents<0 or i.tax_rate_bp is null or i.tax_rate_bp not between 0 and 10000
        or nullif(btrim(private.estimate_supplier_line_unit(line_engine,i.unit_code,i.description)),'') is null or nullif(btrim(sp.unit),'') is null
        or private.purchase_unit_token(private.estimate_supplier_line_unit(line_engine,i.unit_code,i.description))<>private.purchase_unit_token(case when cf.factor is null then sp.unit else sp.estimate_unit_code end)
        or private.purchase_quantity(i.quantity,cf.factor,sp.purchase_rounding) is null
        or private.purchase_quantity(i.quantity,cf.factor,sp.purchase_rounding)>2147483647
        or not public.supplier_offer_price_eligible(sp.unit_price_cents,sp.zero_price_kind)
        or upper(btrim(sp.currency))<>'EUR' or not sp.is_active or not s.is_active
        or private.purchase_quantity(i.quantity,cf.factor,sp.purchase_rounding)<sp.min_quantity
        or sp.valid_from is null or sp.valid_to is null or sp.valid_from>today_value or sp.valid_to<today_value
        or sp.valid_to>(sp.valid_from+interval '6 months')::date
        or coalesce(sp.updated_at,sp.created_at)<clock_timestamp()-make_interval(days=>stale_days)
      )) then raise exception using errcode='40001',message='ORDER_DRAFT_PREPARATION_STALE'; end if;

  for group_value in select g from jsonb_array_elements(p_groups) g order by g->>'supplier_id',g->>'delivery_site_id' loop
    if not exists(select 1 from public.delivery_sites s where s.id=(group_value->>'delivery_site_id')::uuid
      and s.tenant_id=tenant_value and s.is_active and s.updated_at=(group_value->>'delivery_site_updated_at')::timestamptz)
      or exists(select 1 from jsonb_array_elements(snapshot) l where l->>'item_id' in(select jsonb_array_elements_text(group_value->'item_ids'))
        and l->>'supplier_id' is distinct from group_value->>'supplier_id') then
      raise exception using errcode='40001',message='ORDER_DRAFT_PREPARATION_STALE';
    end if;
    ht:=0; tax:=0; ttc:=0; count_value:=0;
    for line_value in select l from jsonb_array_elements(snapshot) l where l->>'item_id' in(select jsonb_array_elements_text(group_value->'item_ids')) loop
      conversion_factor:=private.purchase_conversion_factor(line_value->>'unit',line_value->'_snapshot'->>'offer_unit',
        line_value->'_snapshot'->>'offer_estimate_unit_code',(line_value->'_snapshot'->>'offer_units_per_purchase_unit')::numeric);
      purchase_quantity:=private.purchase_quantity((line_value->>'quantity')::numeric,conversion_factor,line_value->'_snapshot'->>'offer_purchase_rounding');
      purchase_price:=private.purchase_unit_price_cents((line_value->>'unit_price_ht_cents')::integer,
        (line_value->'_snapshot'->>'offer_unit_price_cents')::integer,conversion_factor);
      if purchase_price is null then
        raise exception using errcode='22023',message='ORDER_DRAFT_INPUT_INVALID';
      end if;
      line_ht:=round(purchase_quantity*purchase_price);
      line_tax:=round(line_ht::numeric*(line_value->>'tax_rate_bp')::integer/10000);
      if line_ht+line_tax>2147483647 then
        raise exception using errcode='22023',message='ORDER_DRAFT_INPUT_INVALID';
      end if;
      ht:=ht+line_ht; tax:=tax+line_tax; ttc:=ttc+line_ht+line_tax; count_value:=count_value+1;
    end loop;
    if count_value<>jsonb_array_length(group_value->'item_ids') or greatest(ht,tax,ttc)>2147483647 then
      raise exception using errcode='22023',message='ORDER_DRAFT_INPUT_INVALID';
    end if;
    insert into public.purchase_orders(tenant_id,user_id,reference,supplier_id,delivery_site_id,status,expected_delivery_date,notes,
      total_ht_cents,total_tax_cents,total_ttc_cents,currency,source_estimate_version_id)
      values(tenant_value,actor,'TEMP-'||gen_random_uuid()::text,(group_value->>'supplier_id')::uuid,(group_value->>'delivery_site_id')::uuid,
        'draft',nullif(group_value->>'expected_delivery_date',''),nullif(btrim(group_value->>'notes'),''),ht,tax,ttc,'EUR',p_version_id)
      returning * into order_row;
    update public.purchase_orders set reference='C-'||to_char(order_row.order_date,'YYMM')||'-'||lpad(order_row.order_number::text,greatest(3,length(order_row.order_number::text)),'0')
      where id=order_row.id returning * into order_row;
    position_value:=0;
    for line_value in select l from jsonb_array_elements(snapshot) l where l->>'item_id' in(select jsonb_array_elements_text(group_value->'item_ids')) order by l->>'item_id' loop
      position_value:=position_value+1;
      conversion_factor:=private.purchase_conversion_factor(line_value->>'unit',line_value->'_snapshot'->>'offer_unit',
        line_value->'_snapshot'->>'offer_estimate_unit_code',(line_value->'_snapshot'->>'offer_units_per_purchase_unit')::numeric);
      purchase_quantity:=private.purchase_quantity((line_value->>'quantity')::numeric,conversion_factor,line_value->'_snapshot'->>'offer_purchase_rounding');
      purchase_price:=private.purchase_unit_price_cents((line_value->>'unit_price_ht_cents')::integer,
        (line_value->'_snapshot'->>'offer_unit_price_cents')::integer,conversion_factor);
      line_ht:=round(purchase_quantity*purchase_price);
      line_tax:=round(line_ht::numeric*(line_value->>'tax_rate_bp')::integer/10000);
      insert into public.purchase_order_items(tenant_id,purchase_order_id,position,product_id,reference,designation,unit_price_ht_cents,
        tax_rate_bp,quantity,line_total_ht_cents,line_tax_cents,line_total_ttc_cents,source_estimate_item_id,source_selected_supplier_price_id,unit,price_unit)
      values(tenant_value,order_row.id,position_value,(line_value->'_snapshot'->>'product_id')::uuid,line_value->>'supplier_reference',line_value->>'item_title',
        purchase_price,(line_value->>'tax_rate_bp')::integer,purchase_quantity,
        line_ht,line_tax,line_ht+line_tax,(line_value->>'item_id')::uuid,(line_value->>'selected_supplier_price_id')::uuid,
        case when conversion_factor is null then line_value->>'unit' else btrim(line_value->'_snapshot'->>'offer_unit') end,
        line_value->'_snapshot'->>'offer_unit');
    end loop;
    orders_result:=orders_result||jsonb_build_array(jsonb_build_object('purchase_order_id',order_row.id,'reference',order_row.reference,
      'supplier_id',order_row.supplier_id,'supplier_name',(select l->>'supplier_name' from jsonb_array_elements(snapshot) l where l->>'supplier_id'=group_value->>'supplier_id' limit 1),
      'delivery_site_id',order_row.delivery_site_id,'item_count',count_value,'total_ht_cents',ht,'total_tax_cents',tax,'total_ttc_cents',ttc,
      'ordered_source_item_ids',(select jsonb_agg(i order by i) from jsonb_array_elements(group_value->'item_ids') i),'current_status','draft','can_open',true));
    total_lines:=total_lines+count_value;
  end loop;
  result_value:=jsonb_build_object('source_version_id',p_version_id,'idempotency_key',p_idempotency_key,'replayed',false,
    'summary',jsonb_build_object('draft_orders_created',jsonb_array_length(orders_result),'draft_lines_created',total_lines),'orders',orders_result);
  insert into private.estimate_purchase_receipts(tenant_id,source_version_id,idempotency_key,created_by,request_payload,review_snapshot,result)
    values(tenant_value,p_version_id,p_idempotency_key,actor,request_value,snapshot,result_value);
  return result_value;
end;
$function$;

CREATE OR REPLACE FUNCTION public.affaire_supply_cost_with_forecast(p_project_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      nullif(btrim(private.estimate_supplier_line_unit(v.calc_engine_version,i.unit_code,i.description)), '') as unit,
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
$function$;
