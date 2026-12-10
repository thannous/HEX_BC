begin;

-- Extend the recorded, applied and restored article fields. On replay each completed replacement is already present.
do $migration$
declare
  definition text;
  anchor text;
  replacement text;
  write_changed boolean := false;
begin
  select pg_catalog.pg_get_functiondef('public.start_mergeone_workbook_import(uuid, text, jsonb)'::regprocedure) into definition;
  anchor := $old$          'is_active', product.is_active)))$old$;
  replacement := $new$          'is_active', product.is_active,
          'labor_hours_per_unit', product.labor_hours_per_unit, 'labor_role_id', product.labor_role_id,
          'default_k_fo', product.default_k_fo, 'default_k_mo', product.default_k_mo)))$new$;
  if pg_catalog.strpos(definition, replacement) = 0 then
    if pg_catalog.strpos(definition, anchor) = 0 then
      raise exception 'MERGEONE_WORKBOOK_LAYING_RECORD_ANCHOR';
    end if;
    execute pg_catalog.replace(definition, anchor, replacement);
  end if;

  select pg_catalog.pg_get_functiondef('public.apply_mergeone_workbook(uuid, jsonb)'::regprocedure) into definition;
  for anchor, replacement in values
    ($old$  insert into public.products ($old$,
     $new$  -- Only a role visible and active in the target company can be assigned. The composite FK also protects the write.
  if exists (
    select 1
    from pg_catalog.jsonb_to_recordset(coalesce(p_payload->'products', '[]')) as row(labor_role_id uuid)
    where row.labor_role_id is not null and not exists (
      select 1 from public.labor_roles as role
      where role.id = row.labor_role_id and role.tenant_id = p_tenant_id and role.is_active
    )
  ) then
    raise exception using errcode = '22023', message = 'MERGEONE_WORKBOOK_LABOR_ROLE_INVALID';
  end if;
  if exists (
    select 1
    from pg_catalog.jsonb_to_recordset(coalesce(p_payload->'products', '[]'))
      as row(labor_hours_per_unit numeric, default_k_fo numeric, default_k_mo numeric)
    where row.labor_hours_per_unit < 0 or row.labor_hours_per_unit >= 100000000
      or row.labor_hours_per_unit <> pg_catalog.trunc(row.labor_hours_per_unit, 4)
      or row.default_k_fo < 0 or row.default_k_fo >= 1000000000
      or row.default_k_fo <> pg_catalog.trunc(row.default_k_fo, 6)
      or row.default_k_mo < 0 or row.default_k_mo >= 1000000000
      or row.default_k_mo <> pg_catalog.trunc(row.default_k_mo, 3)
  ) then
    raise exception using errcode = '22023', message = 'MERGEONE_WORKBOOK_LAYING_NUMBER_INVALID';
  end if;

  insert into public.products ($new$),
    ($old$    material, grade, dimensions, standard, unit, unit_price_cents, is_active
  )$old$,
     $new$    material, grade, dimensions, standard, unit, unit_price_cents, is_active,
    labor_hours_per_unit, labor_role_id, default_k_fo, default_k_mo
  )$new$),
    ($old$    coalesce(row.is_active, true)
  from pg_catalog.jsonb_to_recordset(coalesce(p_payload->'products', '[]')) as row($old$,
     $new$    coalesce(row.is_active, true), row.labor_hours_per_unit, row.labor_role_id, row.default_k_fo, row.default_k_mo
  from pg_catalog.jsonb_to_recordset(coalesce(p_payload->'products', '[]')) as row($new$),
    ($old$    grade text, dimensions text, standard text, unit text, unit_price_cents integer, is_active boolean
  )$old$,
     $new$    grade text, dimensions text, standard text, unit text, unit_price_cents integer, is_active boolean,
    labor_hours_per_unit numeric, labor_role_id uuid, default_k_fo numeric, default_k_mo numeric
  )$new$),
    ($old$    select *
    from pg_catalog.jsonb_to_recordset(coalesce(p_payload->'products', '[]')) as row(
      id uuid, is_new boolean, expected_updated_at timestamptz, designation text, supply_type_id uuid,
      product_type text, material text, grade text, dimensions text, standard text, unit text, is_active boolean
    )$old$,
     $new$    select row.*, entry.value
    from pg_catalog.jsonb_array_elements(coalesce(p_payload->'products', '[]')) as entry(value)
    cross join lateral pg_catalog.jsonb_to_record(entry.value) as row(
      id uuid, is_new boolean, expected_updated_at timestamptz, designation text, supply_type_id uuid,
      product_type text, material text, grade text, dimensions text, standard text, unit text, is_active boolean,
      labor_hours_per_unit numeric, labor_role_id uuid, default_k_fo numeric, default_k_mo numeric
    )$new$),
    ($old$      is_active = coalesce(row.is_active, product.is_active)$old$,
     $new$      is_active = coalesce(row.is_active, product.is_active),
      labor_hours_per_unit = case when row.value ? 'labor_hours_per_unit' then row.labor_hours_per_unit else product.labor_hours_per_unit end,
      labor_role_id = case when row.value ? 'labor_role_id' then row.labor_role_id else product.labor_role_id end,
      default_k_fo = case when row.value ? 'default_k_fo' then row.default_k_fo else product.default_k_fo end,
      default_k_mo = case when row.value ? 'default_k_mo' then row.default_k_mo else product.default_k_mo end$new$)
  loop
    continue when pg_catalog.strpos(definition, replacement) > 0;
    if pg_catalog.strpos(definition, anchor) = 0 then
      raise exception 'MERGEONE_WORKBOOK_LAYING_WRITE_ANCHOR: %', anchor;
    end if;
    definition := pg_catalog.replace(definition, anchor, replacement);
    write_changed := true;
  end loop;
  if write_changed then
    execute definition;
  end if;

  select pg_catalog.pg_get_functiondef('public.undo_mergeone_workbook_batch(uuid)'::regprocedure) into definition;
  anchor := $old$      is_active = (prior.before->>'is_active')::boolean
    from pg_catalog.jsonb_to_recordset(batch.template_changes->'products')$old$;
  replacement := $new$      is_active = (prior.before->>'is_active')::boolean,
      -- Batches recorded before the laying columns existed have no keys to restore.
      labor_hours_per_unit = case when prior.before ? 'labor_hours_per_unit' then (prior.before->>'labor_hours_per_unit')::numeric else product.labor_hours_per_unit end,
      labor_role_id = case when prior.before ? 'labor_role_id' then (prior.before->>'labor_role_id')::uuid else product.labor_role_id end,
      default_k_fo = case when prior.before ? 'default_k_fo' then (prior.before->>'default_k_fo')::numeric else product.default_k_fo end,
      default_k_mo = case when prior.before ? 'default_k_mo' then (prior.before->>'default_k_mo')::numeric else product.default_k_mo end
    from pg_catalog.jsonb_to_recordset(batch.template_changes->'products')$new$;
  if pg_catalog.strpos(definition, replacement) = 0 then
    if pg_catalog.strpos(definition, anchor) = 0 then
      raise exception 'MERGEONE_WORKBOOK_LAYING_UNDO_ANCHOR';
    end if;
    execute pg_catalog.replace(definition, anchor, replacement);
  end if;
end;
$migration$;

commit;
