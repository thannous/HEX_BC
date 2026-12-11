-- Company-owned document numbering. Saving an issuer opts the company in.
create table private.document_naming (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  issuer text not null check (issuer ~ '^[A-Z0-9]{1,5}$'),
  options jsonb not null,
  revision integer not null default 1,
  updated_by uuid not null,
  updated_at timestamptz not null default now()
);
create table private.document_codes (
  tenant_id uuid not null references private.document_naming on delete cascade,
  kind text not null check (kind in ('project','customer','supplier')),
  entity_id uuid not null,
  code text not null check (code ~ '^[A-Z0-9]+(-[A-Z0-9]+)*$' and length(code) <= 10 and code <> 'FG'),
  primary key (tenant_id, kind, entity_id),
  unique (tenant_id, kind, code) deferrable initially deferred
);
create table private.document_amendments (
  tenant_id uuid not null references private.document_naming on delete cascade,
  project_id uuid primary key references public.estimate_projects on delete cascade,
  position integer not null check (position between 1 and 9999)
);
alter table private.document_amendments enable row level security;
revoke all on private.document_amendments from public, anon, authenticated;
create table private.document_counters (
  tenant_id uuid not null references private.document_naming on delete cascade,
  nature text not null check (nature in ('DEV','COM')),
  year_number integer not null,
  last_number integer not null check (last_number between 1 and 99999),
  primary key (tenant_id, nature, year_number)
);
alter table private.document_naming enable row level security;
alter table private.document_codes enable row level security;
alter table private.document_counters enable row level security;
revoke all on private.document_naming, private.document_codes, private.document_counters from public, anon, authenticated;

-- Deleting a business record releases its short code. Published filenames stay frozen.
create function private.release_document_code()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from private.document_codes where tenant_id=old.tenant_id and kind=tg_argv[0] and entity_id=old.id;
  return old;
end;
$$;
revoke all on function private.release_document_code() from public,anon,authenticated,service_role;
create trigger release_project_code after delete on public.estimate_projects
  for each row execute function private.release_document_code('project');
create trigger release_customer_code after delete on public.customers
  for each row execute function private.release_document_code('customer');
create trigger release_supplier_code after delete on public.suppliers
  for each row execute function private.release_document_code('supplier');

create function public.document_naming_enabled()
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select from private.document_naming where tenant_id = public.current_tenant_id()
    and public.has_tenant_role(tenant_id, array['admin','engineer','director','viewer']::public.tenant_role[]));
$$;

create function public.read_document_naming(p_tenant_id uuid)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  calendar_year integer := extract(year from now() at time zone 'Europe/Paris');
  config private.document_naming;
begin
  if auth.uid() is null or p_tenant_id is distinct from public.current_tenant_id()
    or not coalesce(public.has_tenant_role(p_tenant_id, array['admin'::public.tenant_role]),false) then
    raise exception using errcode='42501', message='DOCUMENT_NAMING_FORBIDDEN';
  end if;
  select * into config from private.document_naming where tenant_id=p_tenant_id;
  return jsonb_build_object('issuer',config.issuer,'revision',coalesce(config.revision,0),'options',config.options,
    'amendments', coalesce((select jsonb_object_agg(project_id,position)
      from private.document_amendments where tenant_id=p_tenant_id),'{}'::jsonb),
    'codes', coalesce((select jsonb_object_agg(kind||':'||entity_id,code)
      from private.document_codes where tenant_id=p_tenant_id),'{}'::jsonb),
    'month', to_char(now() at time zone 'Europe/Paris','YYMM'),
    'counters',coalesce((select jsonb_object_agg(nature,last_number) from private.document_counters
      where tenant_id=p_tenant_id and year_number=calendar_year),'{}'::jsonb));
end;
$$;

create function public.save_document_naming(p_tenant_id uuid, p_revision integer, p_issuer text, p_options jsonb, p_codes jsonb, p_amendments jsonb default '{}'::jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  revision_number integer;
  entry record;
  kind_name text;
  entity uuid;
begin
  if auth.uid() is null or p_tenant_id is distinct from public.current_tenant_id()
    or not coalesce(public.has_tenant_role(p_tenant_id, array['admin'::public.tenant_role]),false) then
    raise exception using errcode='42501', message='DOCUMENT_NAMING_FORBIDDEN';
  end if;
  if jsonb_typeof(p_amendments) is distinct from 'object' or jsonb_typeof(p_codes) is distinct from 'object' or jsonb_typeof(p_options) is distinct from 'object'
    or p_options - array['quote','order','amendment'] <> '{}'::jsonb
    or not (p_options ?& array['quote','order','amendment']) then
    raise exception using errcode='22023', message='DOCUMENT_NAMING_INVALID';
  end if;
  for entry in select * from jsonb_each(p_options) loop
    if jsonb_typeof(entry.value) <> 'object' or entry.value - array['recipient','subject','version'] <> '{}'::jsonb
      or jsonb_typeof(entry.value->'recipient') is distinct from 'boolean'
      or jsonb_typeof(entry.value->'subject') is distinct from 'boolean'
      or jsonb_typeof(entry.value->'version') is distinct from 'boolean' then
      raise exception using errcode='22023', message='DOCUMENT_NAMING_INVALID';
    end if;
  end loop;
  if p_revision=0 then
    insert into private.document_naming(tenant_id,issuer,options,updated_by)
      values(p_tenant_id,p_issuer,p_options,auth.uid()) on conflict do nothing returning revision into revision_number;
  else
    update private.document_naming set issuer=p_issuer, options=p_options, revision=revision+1,
      updated_at=clock_timestamp(),updated_by=auth.uid()
      where tenant_id=p_tenant_id and revision=p_revision returning revision into revision_number;
  end if;
  if revision_number is null then
    raise exception using errcode='40001', message='DOCUMENT_NAMING_STALE';
  end if;
  -- Only changed codes cross the form boundary. A swap is checked as a whole at commit.
  for entry in select * from jsonb_each_text(p_codes) loop
    kind_name:=split_part(entry.key,':',1);
    entity:=split_part(entry.key,':',2)::uuid;
    if entry.key <> kind_name||':'||entity or not (
      (kind_name='project' and exists(select from public.estimate_projects where id=entity and tenant_id=p_tenant_id for key share))
      or (kind_name='customer' and exists(select from public.customers where id=entity and tenant_id=p_tenant_id for key share))
      or (kind_name='supplier' and exists(select from public.suppliers where id=entity and tenant_id=p_tenant_id for key share))) then
      raise exception using errcode='22023',message='DOCUMENT_CODE_UNKNOWN';
    end if;
    if entry.value='' then
      delete from private.document_codes where tenant_id=p_tenant_id and kind=kind_name and entity_id=entity;
      continue;
    end if;
    insert into private.document_codes(tenant_id,kind,entity_id,code)
      values(p_tenant_id,kind_name,entity,entry.value)
      on conflict (tenant_id,kind,entity_id) do update set code=excluded.code;
  end loop;
  for entry in select * from jsonb_each_text(p_amendments) loop
    entity:=entry.key::uuid;
    perform 1 from public.estimate_projects where id=entity and tenant_id=p_tenant_id
      and estimate_reference ~ '^[A-Z0-9]{1,5}-DEV-' for update;
    if not found or exists(select from public.estimate_versions v join public.estimate_documents d on d.version_id=v.id
      where v.project_id=entity and d.published_generation_token is not null) then
      raise exception using errcode='22023',message='DOCUMENT_AMENDMENT_UNAVAILABLE';
    end if;
    if entry.value='0' then
      delete from private.document_amendments where project_id=entity and tenant_id=p_tenant_id;
    else
      insert into private.document_amendments(tenant_id,project_id,position) values(p_tenant_id,entity,entry.value::integer)
        on conflict (project_id) do update set position=excluded.position;
    end if;
  end loop;
  return revision_number;
end;
$$;

create function private.next_document_reference(company uuid, series text)
returns text language plpgsql security definer set search_path = '' as $$
declare
  today date := (statement_timestamp() at time zone 'Europe/Paris')::date;
  next_number integer;
  prefix text;
begin
  select issuer into strict prefix from private.document_naming where tenant_id=company;
  insert into private.document_counters as c (tenant_id,nature,year_number,last_number)
    values(company,series,extract(year from today),1)
    on conflict (tenant_id,nature,year_number) do update set last_number=c.last_number+1
    returning last_number into next_number;
  return prefix||'-'||series||'-'||to_char(today,'YYMM')||'-'||next_number;
end;
$$;

create function private.document_slug(value text, max_length integer)
returns text language sql immutable set search_path = '' as $$
  select trim(both '-' from left(regexp_replace(translate(upper(value),
    'ÀÂÄÁÇÉÈÊËÎÏÍÔÖÓÙÛÜÚŸ','AAAACEEEEIIIOOOUUUUY'),'[^A-Z0-9]+','-','g'),max_length));
$$;

create function private.document_code(company uuid, category text, entity uuid, fallback_name text)
returns text language sql stable set search_path = '' as $$
  select coalesce((select code from private.document_codes
    where tenant_id=company and kind=category and entity_id=entity),
    nullif(private.document_slug(fallback_name,10),''),upper(left(entity::text,8)));
$$;

-- The existing application assigns one DEV per project. Versions keep their project number.
alter table public.estimate_projects drop constraint estimate_projects_estimate_reference_format_check;
alter table public.estimate_projects add constraint estimate_projects_estimate_reference_format_check
  check (estimate_reference is null or estimate_reference ~ '^HEX_D[0-9]{5}[A-Z]{2}$'
    or estimate_reference ~ '^[A-Z0-9]{1,5}-DEV-[0-9]{4}-[1-9][0-9]{0,4}$');

create or replace function private.assign_estimate_project_reference()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := (select auth.uid());
  full_name_value text;
  normalized_name text;
  name_parts text[];
  author_initials text;
  current_reference_year integer := extract(year from current_date)::integer;
  sequence_value integer;
begin
  if new.tenant_id is null or new.user_id is null then
    raise exception 'Estimate reference requires tenant_id and user_id'
      using errcode = '23502';
  end if;

  if current_user_id is not null and current_user_id <> new.user_id then
    raise exception 'Estimate reference user mismatch'
      using errcode = '42501';
  end if;

  if current_user_id is not null and not exists (
    select 1
    from public.tenant_memberships membership
    where membership.tenant_id = new.tenant_id
      and membership.user_id = current_user_id
  ) then
    raise exception 'Estimate reference tenant access denied'
      using errcode = '42501';
  end if;

  if exists (select from private.document_naming where tenant_id=new.tenant_id) then
    new.estimate_reference:=private.next_document_reference(new.tenant_id,'DEV');
    return new;
  end if;

  select profile.full_name
    into full_name_value
  from public.profiles profile
  where profile.id = new.user_id;

  normalized_name := btrim(
    regexp_replace(coalesce(full_name_value, 'Utilisateur'), '[[:space:]]+', ' ', 'g')
  );

  if normalized_name = '' then
    normalized_name := 'Utilisateur';
  end if;

  if position('@' in normalized_name) > 0 then
    normalized_name := split_part(normalized_name, '@', 1);
  end if;

  name_parts := regexp_split_to_array(normalized_name, '[[:space:]._-]+');
  author_initials := upper(
    left(name_parts[1], 1)
    || left(name_parts[array_length(name_parts, 1)], 1)
  );
  author_initials := translate(
    author_initials,
    'ÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÑÒÓÔÕÖÙÚÛÜÝŸ',
    'AAAAAACEEEEIIIINOOOOOUUUUYY'
  );
  author_initials := regexp_replace(author_initials, '[^A-Z]', '', 'g');

  if char_length(author_initials) = 1 then
    author_initials := author_initials || author_initials;
  elsif char_length(author_initials) <> 2 then
    author_initials := 'XX';
  end if;

  insert into private.estimate_reference_counters as counter (
    tenant_id,
    reference_year,
    last_value
  )
  values (
    new.tenant_id,
    current_reference_year,
    1
  )
  on conflict on constraint estimate_reference_counters_pkey
  do update set last_value = counter.last_value + 1
  where counter.last_value < 999
  returning counter.last_value into sequence_value;

  if sequence_value is null then
    raise exception
      'Estimate reference sequence exhausted for year %',
      current_reference_year
      using errcode = 'P0001';
  end if;

  new.estimate_reference := concat(
    'HEX_D',
    lpad(mod(current_reference_year, 100)::text, 2, '0'),
    lpad(sequence_value::text, 3, '0'),
    author_initials
  );

  return new;
end;
$$;

revoke execute on function private.assign_estimate_project_reference()
  from public, anon, authenticated;

create function private.keep_estimate_number()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.estimate_reference is distinct from old.estimate_reference then
    raise exception using errcode='42501',message='ESTIMATE_NUMBER_PROTECTED';
  end if;
  return new;
end;
$$;
create trigger keep_estimate_number before update of estimate_reference on public.estimate_projects
  for each row execute function private.keep_estimate_number();

alter table public.estimate_documents add column document_filename text;
create function private.name_estimate_document()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  project public.estimate_projects;
  version public.estimate_versions;
  opts jsonb;
  recipient text;
  suffix text;
  base text;
  amendment text;
  captured jsonb := new.client_contract_snapshot->'project';
begin
  if new.published_generation_token is null or new.published_generation_token is not distinct from old.published_generation_token then
    new.document_filename:=old.document_filename;
    return new;
  end if;
  select * into strict version from public.estimate_versions where tenant_id=new.tenant_id and id=new.version_id;
  select * into strict project from public.estimate_projects where tenant_id=new.tenant_id and id=version.project_id for share;
  base:=project.estimate_reference;
  if base is null or base !~ '^[A-Z0-9]{1,5}-DEV-' then return new; end if;
  select 'AVT_'||position into amendment from private.document_amendments
    where tenant_id=new.tenant_id and project_id=project.id;
  select options->(case when amendment is null then 'quote' else 'amendment' end) into opts from private.document_naming where tenant_id=new.tenant_id;
  if opts is null then return new; end if;
  if (opts->>'recipient')::boolean then
    -- Client identity was captured when the offer was reserved. Never substitute a later customer.
    recipient:=private.document_code(new.tenant_id,'customer',
      case when nullif(btrim(project.client_name),'')=captured->>'clientName' then project.customer_id end,
      captured->>'clientName');
  end if;
  if version.version_number>1 and (opts->>'version')::boolean then
    suffix:='V'||version.version_number;
  end if;
  new.document_filename:=concat_ws('_',base,
    private.document_code(new.tenant_id,'project',project.id,coalesce(nullif(btrim(captured->>'reference'),''),captured->>'name')),
    recipient,amendment,case when (opts->>'subject')::boolean then nullif(private.document_slug(version.title,35),'') end,
    suffix)||'.pdf';
  return new;
end;
$$;
create trigger name_estimate_document before update on public.estimate_documents
  for each row execute function private.name_estimate_document();

alter table public.purchase_orders add column internal_validation_revision bigint,
  add column document_filename text;

create function public.validate_purchase_order_internally(p_order_id uuid, p_expected_revision bigint)
returns text language plpgsql security definer set search_path = '' as $$
declare
  company uuid:=private.purchase_order_access(p_order_id,true);
  po public.purchase_orders;
  opts jsonb;
  project_code text;
  recipient text;
  subject text;
  official text;
begin
  select * into po from public.purchase_orders where id=p_order_id and tenant_id=company for update;
  if not found or po.status<>'draft' or po.edit_revision is distinct from p_expected_revision then
    raise exception using errcode='40001', message='PURCHASE_ORDER_REVISION_CONFLICT';
  end if;
  if po.internal_validation_revision=po.edit_revision then return po.reference; end if;
  select options->'order' into strict opts from private.document_naming where tenant_id=company;
  if not exists(select from public.purchase_order_items where tenant_id=company and purchase_order_id=po.id and line_kind='article') then
    raise exception using errcode='22023', message='PURCHASE_ORDER_SEND_EMPTY';
  end if;
  if po.project_id is not null then
    select private.document_code(company,'project',id,coalesce(nullif(btrim(reference),''),name))
      into strict project_code from public.estimate_projects where tenant_id=company and id=po.project_id;
  else
    select private.document_slug(coalesce(nullif(btrim(s.project_code),''),s.name),10)
      into project_code from public.delivery_sites s where tenant_id=company and s.id=po.delivery_site_id;
  end if;
  if (opts->>'recipient')::boolean then
    select private.document_code(company,'supplier',id,name) into strict recipient
      from public.suppliers where tenant_id=company and id=po.supplier_id;
  end if;
  if (opts->>'subject')::boolean then
    select private.document_slug(designation,35) into subject from public.purchase_order_items
      where tenant_id=company and purchase_order_id=po.id and line_kind='article' order by position,id limit 1;
  end if;
  -- When a correction needs approval again, retain its assigned number.
  official:=case when po.document_filename is null then private.next_document_reference(company,'COM') else po.reference end;
  perform set_config('app.validating_purchase_order',po.id::text,true);
  update public.purchase_orders set reference=official,internal_validation_revision=po.edit_revision+1,
    document_filename=concat_ws('_',official,nullif(project_code,''),recipient,nullif(subject,''))||'.pdf'
    where id=po.id and tenant_id=company;
  perform set_config('app.validating_purchase_order','',true);
  return official;
end;
$$;

-- Runs after zz_revise_purchase_order_header. An edit, reopen or cancellation invalidates approval.
create function private.guard_document_number()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op='INSERT' then
    if new.reference ~ '^[A-Z0-9]{1,5}-COM-[0-9]{4}-[0-9]+$' then
      raise exception using errcode='42501',message='PURCHASE_ORDER_NUMBER_PROTECTED';
    end if;
    new.internal_validation_revision:=null;
    new.document_filename:=null;
    if new.status<>'draft' and exists(select from private.document_naming where tenant_id=new.tenant_id) then
      raise exception using errcode='55000', message='PURCHASE_ORDER_VALIDATION_REQUIRED';
    end if;
    return new;
  end if;
  if current_setting('app.validating_purchase_order',true)=new.id::text then return new; end if;
  if new.document_filename is distinct from old.document_filename
    or new.internal_validation_revision is distinct from old.internal_validation_revision
    or (new.reference is distinct from old.reference and
      (old.document_filename is not null or new.reference ~ '^[A-Z0-9]{1,5}-COM-[0-9]{4}-[0-9]+$')) then
    raise exception using errcode='42501',message='PURCHASE_ORDER_NUMBER_PROTECTED';
  end if;
  if new.status is distinct from old.status and new.status in ('sent','confirmed','received')
    and old.status not in ('sent','confirmed','received')
    and old.internal_validation_revision is distinct from old.edit_revision
    -- A provider may accept a send claimed just before the administrator enabled the new series.
    and current_setting('app.purchase_order_sending',true) is distinct from new.id::text
    and current_setting('app.purchase_order_confirming',true) is distinct from new.id::text
    and exists(select from private.document_naming where tenant_id=old.tenant_id) then
    raise exception using errcode='55000',message='PURCHASE_ORDER_VALIDATION_REQUIRED';
  end if;
  if new.status in ('draft','canceled') then new.internal_validation_revision:=null; end if;
  return new;
end;
$$;
create trigger zzz_guard_document_number before insert or update on public.purchase_orders
  for each row execute function private.guard_document_number();

-- begin_purchase_order_send locks the order before inserting the claim. Replays never insert.
create function private.check_order_send_validation()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists(select from private.document_naming where tenant_id=new.tenant_id)
    and not exists(select from public.purchase_orders where id=new.purchase_order_id and tenant_id=new.tenant_id
      and internal_validation_revision=new.order_revision and edit_revision=new.order_revision) then
    raise exception using errcode='55000',message='PURCHASE_ORDER_VALIDATION_REQUIRED';
  end if;
  return new;
end;
$$;
create trigger check_order_send_validation before insert on public.purchase_order_sends
  for each row execute function private.check_order_send_validation();

-- The former confirmation implementation revises prices before changing status.
-- Check the approved input revision under its row lock, before any such revision.
alter function public.confirm_material_request_purchase_order(uuid,bigint,jsonb) set schema private;
revoke all on function private.confirm_material_request_purchase_order(uuid,bigint,jsonb) from public,anon,authenticated,service_role;
create function public.confirm_material_request_purchase_order(p_order_id uuid,p_expected_revision bigint,p_confirmation jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  company uuid:=private.purchase_order_access(p_order_id,true);
  po public.purchase_orders;
begin
  select * into strict po from public.purchase_orders where id=p_order_id and tenant_id=company for update;
  if po.status='draft' and po.internal_validation_revision is distinct from po.edit_revision
    and exists(select from private.document_naming where tenant_id=company) then
    raise exception using errcode='55000',message='PURCHASE_ORDER_VALIDATION_REQUIRED';
  end if;
  return private.confirm_material_request_purchase_order(p_order_id,p_expected_revision,p_confirmation);
end;
$$;

revoke all on function private.document_slug(text,integer),private.document_code(uuid,text,uuid,text),
  private.next_document_reference(uuid,text),private.guard_document_number(),private.check_order_send_validation(),
  private.keep_estimate_number(),private.name_estimate_document() from public,anon,authenticated,service_role;
revoke all on function public.document_naming_enabled(),public.read_document_naming(uuid),
  public.save_document_naming(uuid,integer,text,jsonb,jsonb,jsonb),public.validate_purchase_order_internally(uuid,bigint),
  public.confirm_material_request_purchase_order(uuid,bigint,jsonb) from public,anon,service_role;
grant execute on function public.document_naming_enabled(),public.read_document_naming(uuid),
  public.save_document_naming(uuid,integer,text,jsonb,jsonb,jsonb),public.validate_purchase_order_internally(uuid,bigint),
  public.confirm_material_request_purchase_order(uuid,bigint,jsonb) to authenticated;
