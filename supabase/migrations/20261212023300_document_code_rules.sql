-- No backfill. The optional rules travel with the existing admin-only settings.
create or replace function public.save_document_naming(p_tenant_id uuid, p_revision integer, p_issuer text, p_options jsonb, p_codes jsonb, p_amendments jsonb default '{}'::jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  rules jsonb := p_options->'codeRules';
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
    or p_options - array['quote','order','amendment','codeRules'] <> '{}'::jsonb
    or not (p_options ?& array['quote','order','amendment']) then
    raise exception using errcode='22023', message='DOCUMENT_NAMING_INVALID';
  end if;
  if rules is not null and (
    jsonb_typeof(rules) is distinct from 'object'
    or rules - array['automatic','target','maximum'] <> '{}'::jsonb
    or jsonb_typeof(rules->'automatic') is distinct from 'boolean'
    or jsonb_typeof(rules->'target') is distinct from 'number'
    or jsonb_typeof(rules->'maximum') is distinct from 'number'
    or rules->>'target' !~ '^([3-9]|10)$' or rules->>'maximum' !~ '^([3-9]|10)$'
    or (rules->>'target')::int > (rules->>'maximum')::int
  ) then
    raise exception using errcode='22023', message='DOCUMENT_RULE_INVALID';
  end if;
  for entry in select * from jsonb_each(p_options - 'codeRules') loop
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
    update private.document_naming set issuer=p_issuer,
      options=case when rules is null and options ? 'codeRules'
        then p_options || jsonb_build_object('codeRules',options->'codeRules') else p_options end,
      revision=revision+1,
      updated_at=clock_timestamp(),updated_by=auth.uid()
      where tenant_id=p_tenant_id and revision=p_revision returning revision into revision_number;
  end if;
  if revision_number is null then
    raise exception using errcode='40001', message='DOCUMENT_NAMING_STALE';
  end if;
  select options->'codeRules' into rules from private.document_naming where tenant_id=p_tenant_id;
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
    if length(entry.value)>coalesce((rules->>'maximum')::integer,10) then
      raise exception using errcode='22023', message='DOCUMENT_CODE_TOO_LONG';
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

-- Keep in sync with suggestCode in the nomenclature model.
create function private.assign_document_code()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  category text := tg_argv[0];
  rules jsonb;
  source_name text := new.name;
  words text[];
  stem text;
  candidate text;
  suffix text;
  attempt integer := 1;
  capacity integer;
begin
  -- Serialize allocation with other creations and admin saves. Skip unconfigured companies.
  select options->'codeRules' into rules from private.document_naming
    where tenant_id=new.tenant_id and options->'codeRules'->'automatic'='true'::jsonb
    for no key update;
  if not found then return new; end if;
  if category='project' then source_name:=coalesce(nullif(btrim(new.reference),''),new.name); end if;
  capacity:=(rules->>'maximum')::integer;
  source_name:=regexp_replace(normalize(source_name,NFD), U&'[\0300-\036F]', '', 'g');
  words:=string_to_array(trim(both '-' from regexp_replace(upper(source_name),'[^A-Z0-9]+','-','g')), '-');
  select case when count(*)>1 then string_agg(case when word ~ '^[0-9]' then word else left(word,1) end,'' order by pos)
              else min(word) end into stem
    from unnest(words) with ordinality as tokens(word,pos)
    where word not in ('DE','DES','LA','LE','ET','DU','SAS','SARL','SA');
  stem:=left(coalesce(stem,nullif(array_to_string(words,''),''),'CODE'), (rules->>'target')::integer);
  candidate:=stem;
  while candidate='FG' or exists(select from private.document_codes
    where tenant_id=new.tenant_id and kind=category and code=candidate) loop
    attempt:=attempt+1;
    suffix:=attempt::text;
    if length(suffix)>capacity then
      -- Never block a business record when the numeric alternatives are exhausted.
      return new;
    end if;
    candidate:=left(stem,capacity-length(suffix))||suffix;
  end loop;
  insert into private.document_codes(tenant_id,kind,entity_id,code)
    values(new.tenant_id,category,new.id,candidate);
  return new;
end;
$$;
revoke all on function private.assign_document_code() from public, anon, authenticated, service_role;
create trigger assign_project_code after insert on public.estimate_projects
  for each row execute function private.assign_document_code('project');
create trigger assign_customer_code after insert on public.customers
  for each row execute function private.assign_document_code('customer');
create trigger assign_supplier_code after insert on public.suppliers
  for each row execute function private.assign_document_code('supplier');
