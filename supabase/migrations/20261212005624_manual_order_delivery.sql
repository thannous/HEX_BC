-- A manual order has one immutable assignment. A null project with manual_delivery
-- is an explicit overhead purchase. Existing orders keep their source and rendering.
set lock_timeout = '5s';

alter table public.purchase_orders
  add column manual_delivery jsonb,
  drop constraint purchase_orders_delivery_site_or_project_check,
  add constraint purchase_orders_destination_check check (
    case when manual_delivery is null then delivery_site_id is not null or project_id is not null
    else delivery_site_id is null and delivery_mode is null and source_estimate_version_id is null
      and jsonb_typeof(manual_delivery) = 'object'
      and manual_delivery ?& array['address','contactName','contactPhone']
      and manual_delivery - array['address','contactName','contactPhone'] = '{}'::jsonb
      and jsonb_typeof(manual_delivery->'address') = 'string'
      and manual_delivery->>'address' ~ '[^[:space:]]'
      and length(manual_delivery->>'address') <= 1000
      and jsonb_typeof(manual_delivery->'contactName') = 'string'
      and length(manual_delivery->>'contactName') <= 120
      and jsonb_typeof(manual_delivery->'contactPhone') = 'string'
      and length(manual_delivery->>'contactPhone') <= 40
    end
  );
comment on column public.purchase_orders.project_id is
  'Immutable affaire of a material request or manual purchase. Null for manual overhead and legacy unassigned orders.';
comment on column public.purchase_orders.manual_delivery is
  'Order-local address or pickup instructions and contact. Independent of changes to the site directory and affaire.';

alter table public.purchase_order_items drop constraint purchase_order_items_imputation_scope_check,
  add constraint purchase_order_items_imputation_scope_check check (
    (imputation is null or project_id is not null or (imputation='overhead' and material_request_line_id is null))
    and (overhead_category is null or imputation='overhead')
    and (material_request_line_id is null or (line_kind='article' and imputation is not null))
    and (line_kind='article' or (product_id is null and material_request_line_id is null
      and (imputation is null or imputation='project' or (imputation='overhead' and project_id is null))))
  );

create or replace function private.guard_purchase_order_affaire()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.manual_delivery is not null then
      if current_setting('app.manual_order',true) is distinct from new.id::text then
        raise exception using errcode='42501',message='PURCHASE_ORDER_ACCESS_DENIED';
      end if;
      if new.project_id is not null then
        perform 1 from public.estimate_projects
          where id=new.project_id and tenant_id=new.tenant_id and not is_archived
          and public.can_access_affaire_intake_project(id,tenant_id) for share nowait;
        if not found then raise exception using errcode='42501',message='PURCHASE_ORDER_PROJECT_DENIED'; end if;
      end if;
    elsif new.project_id is not null then
      if current_setting('app.material_request_ordering',true) is distinct from new.id::text then
        raise exception using errcode='42501',message='PURCHASE_ORDER_AFFAIRE_THROUGH_REQUEST';
      end if;
      if not exists (select 1 from public.estimate_projects where id=new.project_id and tenant_id=new.tenant_id) then
        raise exception using errcode='22023',message='PURCHASE_ORDER_INPUT_INVALID';
      end if;
    end if;
    return new;
  end if;
  if old.manual_delivery is not null and new.delivery_site_id is not null then
    raise exception using errcode='22023',message='PURCHASE_ORDER_HEADER_INVALID';
  end if;
  if new.project_id is distinct from old.project_id or new.delivery_mode is distinct from old.delivery_mode
     or (new.manual_delivery is null) <> (old.manual_delivery is null)
     or (new.manual_delivery is distinct from old.manual_delivery and (old.status<>'draft' or new.status<>'draft')) then
    raise exception using errcode='22023',message='PURCHASE_ORDER_INPUT_INVALID';
  end if;
  if new.supplier_id is distinct from old.supplier_id and exists (
    select 1 from public.purchase_order_items oi where oi.purchase_order_id=old.id and oi.material_request_line_id is not null
  ) then
    raise exception using errcode='22023',message='PURCHASE_ORDER_REQUEST_SUPPLIER_IMMUTABLE';
  end if;
  return new;
end;
$$;

-- Preserve the existing locking, revision, line and pricing checks. Fail closed if a
-- routine has drifted instead of silently publishing a partially updated write path.
do $migration$
declare
  change record;
  definition text;
begin
  for change in select * from (values
    ('private.validate_purchase_order_header(jsonb,uuid,boolean)',
      $old$array['supplier_id','delivery_site_id','notes','expected_delivery_date']$old$,
      $new$array['supplier_id','delivery_site_id','notes','expected_delivery_date','manual_delivery','project_id']$new$),
    ('private.validate_purchase_order_header(jsonb,uuid,boolean)',
      $old$or (p_create and (not p_header ? 'supplier_id' or not p_header ? 'delivery_site_id'))$old$,
      $new$or (p_create and (not p_header ? 'supplier_id' or not (p_header ? 'delivery_site_id' or p_header ? 'manual_delivery')))
    or (p_create and (p_header ? 'manual_delivery') <> (p_header ? 'project_id'))
    or (not p_create and p_header ? 'project_id')
    or (p_header ? 'project_id' and jsonb_typeof(p_header->'project_id') not in ('string','null'))
    or (p_header ? 'manual_delivery' and (p_header ? 'delivery_site_id' or jsonb_typeof(p_header->'manual_delivery') <> 'object'))$new$),
    ('public.create_purchase_order_draft(jsonb,jsonb)',
      $old$declare tenant_value uuid:=$old$,
      $new$declare draft_id uuid:=gen_random_uuid(); tenant_value uuid:=$new$),
    ('public.create_purchase_order_draft(jsonb,jsonb)',
      $old$insert into public.purchase_orders(tenant_id,user_id,reference,supplier_id,delivery_site_id,status,expected_delivery_date,notes,currency)
    values(tenant_value,$old$,
      $new$if p_header ? 'manual_delivery' then perform set_config('app.manual_order',draft_id::text,true); end if;
  insert into public.purchase_orders(id,project_id,manual_delivery,tenant_id,user_id,reference,supplier_id,delivery_site_id,status,expected_delivery_date,notes,currency)
    values(draft_id,(p_header->>'project_id')::uuid,p_header->'manual_delivery',tenant_value,$new$),
    ('public.create_purchase_order_draft(jsonb,jsonb)',
      $old$returning * into po;$old$,
      $new$returning * into po;
  perform set_config('app.manual_order','',true);$new$),
    ('public.replace_purchase_order_draft(uuid,jsonb,jsonb,bigint)',
      $old$delivery_site_id=case when p_header_patch ? 'delivery_site_id'$old$,
      $new$manual_delivery=coalesce(p_header_patch->'manual_delivery',manual_delivery),
    delivery_site_id=case when p_header_patch ? 'delivery_site_id'$new$),
    ('private.normalize_purchase_order_item()',
      $old$new.imputation:=case when po.project_id is not null then 'project' end;$old$,
      $new$new.imputation:=case when po.project_id is not null then 'project' when po.manual_delivery is not null then 'overhead' end;$new$),
    ('public.get_purchase_order_documents(uuid[])',
      $old$) order by array_position(p_order_ids,po.id)$old$,
      $new$) || case when po.manual_delivery is null then '{}'::jsonb
      else jsonb_build_object('manual_delivery',po.manual_delivery) end order by array_position(p_order_ids,po.id)$new$)
  ) as patches(signature,needle,replacement)
  loop
    definition:=replace(pg_get_functiondef(change.signature::regprocedure),chr(13),'');
    if array_length(string_to_array(definition,change.needle),1) is distinct from 2 then
      raise exception 'Unexpected definition of %',change.signature;
    end if;
    execute replace(definition,change.needle,change.replacement);
  end loop;
end
$migration$;
