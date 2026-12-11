-- A library belongs to one active company. No direct Data API writes to the
-- library or to a saved layout. A missing snapshot identifies the legacy renderer.
create table private.purchase_order_template_banks (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  revision bigint not null check (revision > 0),
  bank jsonb not null
);
revoke all on private.purchase_order_template_banks from public, anon, authenticated, service_role;
alter table private.purchase_order_template_banks enable row level security;

alter table public.purchase_orders
  add column document_template jsonb,
  add column template_locked boolean not null default true;

-- With no saved bank yet, the versioned factory in the renderer supplies the
-- presets. Capture the name and brand now, never look them up on reprint.
create function private.order_template_bank(tid uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('revision',coalesce(b.revision,0), 'tenantId',t.id,
    'tenantName',t.name, 'hydro',t.slug='hydro-express', 'bank',b.bank)
  from public.tenants t left join private.purchase_order_template_banks b on b.tenant_id=t.id
  where t.id=tid
$$;
revoke all on function private.order_template_bank(uuid) from public, anon, authenticated, service_role;

create function public.read_order_template_bank(p_tenant_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_tenant_id is null or p_tenant_id is distinct from public.current_tenant_id()
    or not exists(select 1 from public.tenant_memberships where user_id=auth.uid() and tenant_id=p_tenant_id) then
    raise exception using errcode='42501',message='PURCHASE_ORDER_ACCESS_DENIED';
  end if;
  return private.order_template_bank(p_tenant_id);
end $$;

create function public.save_order_template_bank(p_tenant_id uuid,p_revision bigint,p_bank jsonb)
returns bigint language plpgsql security definer set search_path = '' as $$
declare m jsonb; rev bigint; c jsonb:=p_bank->'company';
  -- Same whitespace as ECMAScript trim(), including the nonbreaking spaces in French text.
  spaces constant text:=U&'\0009\000A\000B\000C\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF';
  keys text[]:=array['name','address','phone','seat','form','capital','siren','registry','siret','vat','additional','logo'];
begin
  perform 1 from public.tenant_memberships where tenant_id=p_tenant_id and user_id=auth.uid() and role='admin' for share;
  if not found or p_tenant_id is distinct from public.current_tenant_id() then
    raise exception using errcode='42501',message='PURCHASE_ORDER_ACCESS_DENIED';
  end if;
  if p_revision is null or p_revision<0 or octet_length(p_bank::text)>350000
    or jsonb_typeof(p_bank) is distinct from 'object' or p_bank-array['company','preferred','models']<>'{}'::jsonb
    or jsonb_typeof(p_bank->'preferred') is distinct from 'string'
    or jsonb_typeof(c) is distinct from 'object' or not (c ?& keys) or c-keys<>'{}'::jsonb
    or exists(select 1 from jsonb_each(c) x where jsonb_typeof(x.value)<>'string')
    or exists(select 1 from jsonb_each_text(c) x where char_length(x.value)>
      case x.key when 'logo' then 220000 when 'name' then 200 else 100 end)
    or (c->>'logo' not in ('','hydro-v1') and c->>'logo' !~ '^data:image/jpeg;base64,/9j/[A-Za-z0-9+/]+={0,2}$')
    or nullif(btrim(p_bank#>>'{company,name}',spaces),'') is null
    or jsonb_typeof(p_bank->'models') is distinct from 'array'
    or jsonb_array_length(p_bank->'models') not between 1 and 20
    or (select count(distinct value->>'id') from jsonb_array_elements(p_bank->'models'))<>jsonb_array_length(p_bank->'models')
    or not exists(select 1 from jsonb_array_elements(p_bank->'models') where value->>'id'=p_bank->>'preferred')
    then raise exception using errcode='22023',message='INVALID_TEMPLATE_BANK'; end if;
  for m in select value from jsonb_array_elements(p_bank->'models') loop
    if jsonb_typeof(m)<>'object' or m-array['id','layout','title','message','ink','accent']<>'{}'::jsonb
      or exists(select 1 from jsonb_each(m) x where jsonb_typeof(x.value)<>'string')
      or not coalesce(m->>'layout' in ('classic','visa','compact')
      and m->>'id' ~ '^[a-z0-9-]{1,48}$'
      and m->>'ink' ~ '^#[[:xdigit:]]{6}$' and m->>'accent' ~ '^#[[:xdigit:]]{6}$'
      and char_length(btrim(m->>'title',spaces)) between 1 and 48
      and char_length(btrim(m->>'message',spaces)) between 1 and 240,false) then
      raise exception using errcode='22023',message='INVALID_TEMPLATE_BANK';
    end if;
  end loop;
  if p_revision=0 then
    insert into private.purchase_order_template_banks values (p_tenant_id,1,p_bank)
      on conflict do nothing returning revision into rev;
  else
    update private.purchase_order_template_banks set bank=p_bank,revision=revision+1
      where tenant_id=p_tenant_id and revision=p_revision returning revision into rev;
  end if;
  if rev is null then raise exception using errcode='40001',message='TEMPLATE_BANK_CHANGED'; end if;
  return rev;
end $$;

-- Runs after the header/status guard and tenant assignment. Only a choice
-- (id + expected bank revision) may be supplied. The database builds the copy.
create function private.pin_order_template() returns trigger
language plpgsql security definer set search_path = '' as $$
declare source jsonb; chosen text; choice jsonb; model jsonb; bank jsonb;
begin
  if tg_op='UPDATE' then
    if new.template_locked is distinct from old.template_locked then
      raise exception using errcode='42501',message='ORDER_TEMPLATE_LOCKED';
    end if;
    new.template_locked:=old.template_locked or old.status<>'draft' or new.status<>'draft';
    if new.document_template is not distinct from old.document_template then return new; end if;
    if new.template_locked or exists(select 1 from public.purchase_order_sends
        where purchase_order_id=old.id and status in ('sent','sending','unconfirmed')) then
      raise exception using errcode='42501',message='ORDER_TEMPLATE_LOCKED';
    end if;
    perform private.purchase_order_access(old.id,true);
    choice:=new.document_template;
    if choice->>'id' is null or choice->>'revision' is null
      or choice->>'expectedRevision' is distinct from old.edit_revision::text then
      raise exception using errcode='40001',message='PURCHASE_ORDER_REVISION_CONFLICT';
    end if;
  else
    new.template_locked:=new.status<>'draft';
  end if;
  source:=private.order_template_bank(new.tenant_id);
  bank:=source->'bank';
  if choice is not null and choice->>'revision' is distinct from source->>'revision' then
    raise exception using errcode='40001',message='TEMPLATE_BANK_CHANGED';
  end if;
  chosen:=coalesce(choice->>'id',bank->>'preferred','classic');
  if bank='null'::jsonb then
    if chosen not in ('classic','visa','compact') then raise exception using errcode='22023',message='INVALID_TEMPLATE'; end if;
    new.document_template:=jsonb_build_object('version',1,'preset',chosen,'tenantName',source->>'tenantName','hydro',source->'hydro');
  else
    select value into model from jsonb_array_elements(bank->'models') where value->>'id'=chosen;
    if model is null then raise exception using errcode='22023',message='INVALID_TEMPLATE'; end if;
    new.document_template:=jsonb_build_object('version',1,'company',bank->'company','model',model);
  end if;
  return new;
end $$;
revoke all on function private.pin_order_template() from public, anon, authenticated, service_role;
create trigger z_pin_order_template before insert or update on public.purchase_orders
  for each row execute function private.pin_order_template();

-- The existing creation routine retains validation, totals and access checks.
-- A stale selection rolls back the entire draft, including all its lines.
create function public.create_templated_purchase_order_draft(p_header jsonb,p_items jsonb,p_choice jsonb)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare receipt jsonb; rev bigint;
begin
  if p_choice->>'tenantId' is distinct from public.current_tenant_id()::text then
    raise exception using errcode='42501',message='PURCHASE_ORDER_ACCESS_DENIED';
  end if;
  receipt:=public.create_purchase_order_draft(p_header,p_items);
  update public.purchase_orders set document_template=p_choice||jsonb_build_object('expectedRevision',receipt->'edit_revision')
    where id=(receipt->>'id')::uuid and tenant_id=public.current_tenant_id() returning edit_revision into rev;
  if not found then raise exception using errcode='42501',message='PURCHASE_ORDER_ACCESS_DENIED'; end if;
  return receipt||jsonb_build_object('edit_revision',rev);
end $$;

revoke all on function public.read_order_template_bank(uuid),public.save_order_template_bank(uuid,bigint,jsonb),
  public.create_templated_purchase_order_draft(jsonb,jsonb,jsonb) from public,anon;
grant execute on function public.read_order_template_bank(uuid),public.save_order_template_bank(uuid,bigint,jsonb),
  public.create_templated_purchase_order_draft(jsonb,jsonb,jsonb) to authenticated;
