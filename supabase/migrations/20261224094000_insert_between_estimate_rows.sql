-- An ouvrage or a template can be inserted anywhere in an estimate, whatever follows it.
--
-- Both functions made room with one update that moved the following rows. The places are unique and Postgres checks them
-- row by row, so the insertion was refused (23505) when a row reached a place still held by the next one. It went through
-- with nothing after it, with a free place after each row, or when Postgres happened to read the last rows first.
--
-- The roots of a template now take consecutive places: with a gap between two of them, the last could land on a following
-- row, or after it.
--
-- Signatures, rights and stored rows stay as they are. Everything else is the current text of the functions.
begin;

CREATE OR REPLACE FUNCTION public.insert_estimate_assembly_into_version(p_version_id uuid, p_assembly_id uuid, p_after_item_id uuid DEFAULT NULL::uuid, p_price_choices jsonb DEFAULT '[]'::jsonb)
 RETURNS SETOF public.estimate_items
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  current_user_id uuid := (select auth.uid());
  target_version public.estimate_versions%rowtype;
  source_assembly public.estimate_assemblies%rowtype;
  anchor_item record;
  target_parent_id uuid;
  target_position integer;
  -- 2.8 (M6): engine 3 target.
  previous_v3_writer text := '';
  inserted_ids uuid[];
  -- Kits lot B: { assembly item id: tariff id }, checked again line by line by materialize_estimate_assembly_tree.
  normalized_choices jsonb := coalesce(p_price_choices, '[]'::jsonb);
  choice_map jsonb := '{}'::jsonb;
begin
  if current_user_id is null then
    raise exception 'Authentication required';
  end if;

  if jsonb_typeof(normalized_choices) <> 'array' or jsonb_array_length(normalized_choices) > 200
    or exists (
      select 1 from jsonb_array_elements(normalized_choices) choice
      where jsonb_typeof(choice) <> 'object'
        or coalesce(choice ->> 'assembly_item_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        or coalesce(choice ->> 'supplier_price_id', '') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    )
    or (select count(distinct lower(choice ->> 'assembly_item_id')) from jsonb_array_elements(normalized_choices) choice)
      <> jsonb_array_length(normalized_choices)
  then
    raise exception using errcode = '22023', message = 'KIT_PRICE_CHOICE_INVALID';
  end if;

  select version.*
    into target_version
  from public.estimate_versions version
  where version.id = p_version_id
    and version.tenant_id = (select public.current_tenant_id())
    and (select public.is_tenant_member(version.tenant_id));

  if not found then
    raise exception 'Estimate version not found or access denied';
  end if;

  if target_version.status <> 'draft' then
    raise exception 'Estimate version is read only';
  end if;

  select assembly.*
    into source_assembly
  from public.estimate_assemblies assembly
  where assembly.id = p_assembly_id
    and (select public.is_tenant_member(assembly.tenant_id));

  if not found then
    raise exception 'Estimate assembly not found or access denied';
  end if;

  -- The version is in the active company. Keep the existing mismatch error for a visible kit elsewhere.
  if source_assembly.tenant_id <> target_version.tenant_id then
    raise exception 'Estimate assembly and version tenant mismatch';
  end if;

  if not exists (
    select 1 from public.estimate_assembly_items item
    where item.assembly_id = source_assembly.id
      and item.tenant_id = source_assembly.tenant_id
  ) and not exists (
    select 1 from public.estimate_assembly_members member
    where member.parent_assembly_id = source_assembly.id
      and member.tenant_id = source_assembly.tenant_id
  ) then
    raise exception 'Estimate assembly has no contents';
  end if;

  if jsonb_array_length(normalized_choices) > 0 then
    -- A tariff may be chosen only for a line of the kit being inserted.
    if exists (
      with recursive tree(assembly_id, depth) as (
        select source_assembly.id, 0
        union all
        select member.child_assembly_id, tree.depth + 1
        from tree
        join public.estimate_assembly_members member
          on member.parent_assembly_id = tree.assembly_id and member.tenant_id = source_assembly.tenant_id
        where tree.depth < 2
      )
      select 1 from jsonb_array_elements(normalized_choices) choice
      where not exists (
        select 1 from tree
        join public.estimate_assembly_items item
          on item.assembly_id = tree.assembly_id and item.tenant_id = source_assembly.tenant_id
        where item.id = (choice ->> 'assembly_item_id')::uuid
      )
    ) then
      raise exception using errcode = '22023', message = 'KIT_PRICE_CHOICE_INVALID';
    end if;
    select jsonb_object_agg(lower(choice ->> 'assembly_item_id'), lower(choice ->> 'supplier_price_id'))
      into choice_map
    from jsonb_array_elements(normalized_choices) choice;
  end if;

  if p_after_item_id is not null then
    select item.id, item.parent_id, item.position
      into anchor_item
    from public.estimate_items item
    where item.id = p_after_item_id
      and item.version_id = target_version.id
      and item.tenant_id = target_version.tenant_id;

    if not found then
      raise exception 'after_item_id invalide';
    end if;

    target_parent_id := anchor_item.parent_id;
    target_position := anchor_item.position + 1;
  else
    target_parent_id := null;
    select coalesce(max(item.position), 0) + 1
      into target_position
    from public.estimate_items item
    where item.version_id = target_version.id
      and item.tenant_id = target_version.tenant_id
      and item.parent_id is null;
  end if;

  perform 1
  from public.estimate_items item
  where item.version_id = target_version.id
    and item.tenant_id = target_version.tenant_id
    and item.parent_id is not distinct from target_parent_id
  for update;

  -- A place is unique, and checked row by row: moved by a single update, a row can reach a place its neighbour has not
  -- left yet. reorder_estimate_items gives each row the place of its rank in the list, whatever holds it; the ranks up
  -- to the end of the insertion are empty, so the rows before it stay as they are.
  perform public.reorder_estimate_items(target_version.id, target_parent_id,
    array_fill(null::uuid, array[target_position]) || (
      select array_agg(item.id order by item.position)
      from public.estimate_items item
      where item.version_id = target_version.id
        and item.tenant_id = target_version.tenant_id
        and item.parent_id is not distinct from target_parent_id
        and item.position >= target_position
      having count(*) > 0
    ));

  if target_version.calc_engine_version = 3 then
    -- 2.8 (M6): a v3 is written under its writer contract; its amounts come from the v3 engine.
    previous_v3_writer := coalesce(pg_catalog.current_setting('miaouffrage.estimate_v3_writer', true), '');
    perform pg_catalog.set_config('miaouffrage.estimate_v3_writer', target_version.id::text, true);
    select coalesce(array_agg(materialized.id order by materialized.ordinality), '{}') into inserted_ids
    from public.materialize_estimate_assembly_tree(
      target_version.id, source_assembly.id, target_parent_id, target_position, 1, 0, choice_map
    ) with ordinality as materialized;
    update public.estimate_versions
    set updated_at = now()
    where id = target_version.id
      and tenant_id = target_version.tenant_id;
    perform public.estimate_v3_complete_entry_for_writer(target_version.id, inserted_ids);
    perform pg_catalog.set_config('miaouffrage.estimate_v3_writer', previous_v3_writer, true);
    return query
    select item.* from public.estimate_items item
    where item.id = any(inserted_ids)
    order by array_position(inserted_ids, item.id);
    return;
  end if;

  return query
  select *
  from public.materialize_estimate_assembly_tree(
    target_version.id,
    source_assembly.id,
    target_parent_id,
    target_position,
    1,
    0,
    choice_map
  );

  update public.estimate_versions
  set updated_at = now()
  where id = target_version.id
    and tenant_id = target_version.tenant_id;

  return;
end;
$function$;

CREATE OR REPLACE FUNCTION public.insert_estimate_template_into_version(p_version_id uuid, p_template_id uuid, p_after_item_id uuid DEFAULT NULL::uuid)
 RETURNS SETOF public.estimate_items
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
declare
  current_user_id uuid := (select auth.uid());
  target_version public.estimate_versions%rowtype;
  source_template public.estimate_templates%rowtype;
  anchor_item record;
  target_parent_id uuid;
  target_position integer;
  tpl_item record;
  inserted_item public.estimate_items%rowtype;
  -- Mapping from template_item_id -> new estimate_item_id (for parent references)
  id_map jsonb := '{}'::jsonb;
  new_parent_id uuid;
  root_count integer := 0;
  section_offset integer := 0;
  -- 2.8 (M6): engine 3 target.
  is_v3 boolean := false;
  previous_v3_writer text := '';
  inserted_ids uuid[] := '{}';
  line_quantity numeric;
  hours_per_unit numeric;
  atelier_per_unit numeric;
  chantier_per_unit numeric;
begin
  if current_user_id is null then
    raise exception 'Authentication required';
  end if;

  -- Load target version
  select v.*
    into target_version
  from public.estimate_versions v
  where v.id = p_version_id
    and (select public.is_tenant_member(v.tenant_id));

  if not found then
    raise exception 'Estimate version not found or access denied';
  end if;

  if target_version.status <> 'draft' then
    raise exception 'Estimate version is read only';
  end if;

  -- 2.8 (M6): a v3 is written under its writer contract; its amounts come from the v3 engine.
  is_v3 := target_version.calc_engine_version = 3;
  if is_v3 then
    previous_v3_writer := coalesce(pg_catalog.current_setting('miaouffrage.estimate_v3_writer', true), '');
    perform pg_catalog.set_config('miaouffrage.estimate_v3_writer', target_version.id::text, true);
  end if;

  -- Load source template
  select t.*
    into source_template
  from public.estimate_templates t
  where t.id = p_template_id
    and (select public.is_tenant_member(t.tenant_id));

  if not found then
    raise exception 'Estimate template not found or access denied';
  end if;

  if source_template.tenant_id <> target_version.tenant_id then
    raise exception 'Estimate template and version tenant mismatch';
  end if;

  -- Ensure template has items
  if not exists (
    select 1
    from public.estimate_template_items ti
    where ti.template_id = source_template.id
      and ti.tenant_id = source_template.tenant_id
  ) then
    raise exception 'Estimate template has no items';
  end if;

  -- Determine insertion point
  if p_after_item_id is not null then
    select id, parent_id, position
      into anchor_item
    from public.estimate_items
    where id = p_after_item_id
      and version_id = target_version.id
      and tenant_id = target_version.tenant_id;

    if not found then
      raise exception 'after_item_id invalide';
    end if;

    target_parent_id := anchor_item.parent_id;
    target_position := anchor_item.position + 1;
  else
    target_parent_id := null;
    select coalesce(max(i.position), 0) + 1
      into target_position
    from public.estimate_items i
    where i.version_id = target_version.id
      and i.tenant_id = target_version.tenant_id
      and i.parent_id is null;
  end if;

  -- Count root-level template items to know how many positions to shift.
  select count(*)::integer
    into section_offset
  from public.estimate_template_items ti
  where ti.template_id = source_template.id
    and ti.tenant_id = source_template.tenant_id
    and ti.parent_id is null;

  perform 1
  from public.estimate_items i
  where i.version_id = target_version.id
    and i.tenant_id = target_version.tenant_id
    and i.parent_id is not distinct from target_parent_id
  for update;

  -- A place is unique, and checked row by row: moved by a single update, a row can reach a place its neighbour has not
  -- left yet. reorder_estimate_items gives each row the place of its rank in the list, whatever holds it; the ranks up
  -- to the end of the insertion are empty, so the rows before it stay as they are.
  perform public.reorder_estimate_items(target_version.id, target_parent_id,
    array_fill(null::uuid, array[target_position + section_offset - 1]) || (
      select array_agg(item.id order by item.position)
      from public.estimate_items item
      where item.version_id = target_version.id
        and item.tenant_id = target_version.tenant_id
        and item.parent_id is not distinct from target_parent_id
        and item.position >= target_position
      having count(*) > 0
    ));

  -- Insert all template items in parent-first order so nested descendants
  -- keep their full hierarchy in the target version.
  for tpl_item in
    with recursive template_tree as (
      select
        ti.*,
        lpad(greatest(ti.position, 1)::text, 10, '0') || '_' || ti.id::text as sort_path
      from public.estimate_template_items ti
      where ti.template_id = source_template.id
        and ti.tenant_id = source_template.tenant_id
        and ti.parent_id is null

      union all

      select
        child.*,
        template_tree.sort_path || '.' || lpad(greatest(child.position, 1)::text, 10, '0') || '_' || child.id::text as sort_path
      from public.estimate_template_items child
      inner join template_tree on template_tree.id = child.parent_id
      where child.template_id = source_template.id
        and child.tenant_id = source_template.tenant_id
    )
    select *
    from template_tree
    order by sort_path asc
  loop
    if tpl_item.parent_id is null then
      new_parent_id := target_parent_id;
      root_count := root_count + 1;
    else
      new_parent_id := nullif(id_map ->> tpl_item.parent_id::text, '')::uuid;
      if new_parent_id is null then
        raise exception 'Estimate template hierarchy is invalid';
      end if;
    end if;

    -- 2.8 (M6, P-12): hours per unit for a v3, from a template saved from a v3 (any of its hours per unit
    -- columns set: copied as they are) or converted h / Q (half up, 4 decimals).
    hours_per_unit := null; atelier_per_unit := null; chantier_per_unit := null;
    if is_v3 and tpl_item.item_type = 'line' then
      line_quantity := coalesce(tpl_item.quantity, 1);
      if tpl_item.h_mo_per_unit is not null or tpl_item.h_mo_atelier_per_unit is not null
        or tpl_item.h_mo_chantier_per_unit is not null then
        hours_per_unit := tpl_item.h_mo_per_unit;
        atelier_per_unit := tpl_item.h_mo_atelier_per_unit;
        chantier_per_unit := tpl_item.h_mo_chantier_per_unit;
      else
        if line_quantity = 0 and (coalesce(tpl_item.h_mo, 0) > 0 or coalesce(tpl_item.h_mo_atelier, 0) > 0
          or coalesce(tpl_item.h_mo_chantier, 0) > 0) then
          raise exception using errcode = '22023', message = 'ESTIMATE_V3_TEMPLATE_HOURS_WITHOUT_QUANTITY',
            detail = tpl_item.title;
        end if;
        hours_per_unit := case when line_quantity = 0 then 0 else round(coalesce(tpl_item.h_mo, 0) / line_quantity, 4) end;
        atelier_per_unit := case when tpl_item.h_mo_atelier is null then null when line_quantity = 0 then 0
          else round(tpl_item.h_mo_atelier / line_quantity, 4) end;
        chantier_per_unit := case when tpl_item.h_mo_chantier is null then null when line_quantity = 0 then 0
          else round(tpl_item.h_mo_chantier / line_quantity, 4) end;
      end if;
    end if;

    insert into public.estimate_items (
      tenant_id, version_id, parent_id, item_type, position, title, description,
      quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, h_mo_majoration, k_mo,
      h_mo_atelier, k_mo_atelier, labor_role_atelier_id,
      h_mo_chantier, k_mo_chantier, labor_role_chantier_id,
      pu_ht_cents, labor_role_id, category_id, supply_type_id,
      line_total_ht_cents, line_tax_cents, line_total_ttc_cents,
      unit_code, pricing_status, h_mo_per_unit, h_mo_atelier_per_unit, h_mo_chantier_per_unit, k_fo_manual, source_metadata, line_nature, fo_price_origin
    )
    values (
      target_version.tenant_id,
      target_version.id,
      new_parent_id,
      tpl_item.item_type,
      case
        when tpl_item.parent_id is null
          -- One place after the other: a gap between two roots of the template would reach the following rows.
          then target_position + root_count - 1
        else greatest(tpl_item.position, 1)
      end,
      tpl_item.title,
      tpl_item.description,
      -- Sections have null numeric fields
      case when tpl_item.item_type = 'section' then null else coalesce(tpl_item.quantity, 1) end,
      case when tpl_item.item_type = 'section' then null else coalesce(tpl_item.unit_price_ht_cents, 0) end,
      case when tpl_item.item_type = 'section' then null else coalesce(tpl_item.tax_rate_bp, target_version.tax_rate_bp, 2000) end,
      case when tpl_item.item_type = 'section' then null else coalesce(tpl_item.k_fo, 1) end,
      case when tpl_item.item_type = 'section' then null else coalesce(tpl_item.h_mo, 0) end,
      case when tpl_item.item_type = 'section' then 1.0 else coalesce(tpl_item.h_mo_majoration, 1.0) end,
      case when tpl_item.item_type = 'section' then null else coalesce(tpl_item.k_mo, 1) end,
      case when tpl_item.item_type = 'section' then null else tpl_item.h_mo_atelier end,
      case when tpl_item.item_type = 'section' then 1.0 else coalesce(tpl_item.k_mo_atelier, 1.0) end,
      case when tpl_item.item_type = 'section' then null else tpl_item.labor_role_atelier_id end,
      case when tpl_item.item_type = 'section' then null else tpl_item.h_mo_chantier end,
      case when tpl_item.item_type = 'section' then 1.0 else coalesce(tpl_item.k_mo_chantier, 1.0) end,
      case when tpl_item.item_type = 'section' then null else tpl_item.labor_role_chantier_id end,
      case when tpl_item.item_type = 'section' then null else coalesce(tpl_item.pu_ht_cents, 0) end,
      case when tpl_item.item_type = 'section' then null else tpl_item.labor_role_id end,
      case when tpl_item.item_type = 'section' then null else tpl_item.category_id end,
      case when tpl_item.item_type = 'section' then null else tpl_item.supply_type_id end,
      case when tpl_item.item_type = 'section' then null else coalesce(tpl_item.line_total_ht_cents, 0) end,
      case when tpl_item.item_type = 'section' then null else coalesce(tpl_item.line_tax_cents, 0) end,
      case when tpl_item.item_type = 'section' then null else coalesce(tpl_item.line_total_ttc_cents, 0) end,
      case when is_v3 and tpl_item.item_type = 'line' then tpl_item.unit_code end,
      case when is_v3 and tpl_item.item_type = 'line' then coalesce(tpl_item.pricing_status, 'priced')
        else 'priced' end::public.estimate_line_pricing_status,
      hours_per_unit,
      atelier_per_unit,
      chantier_per_unit,
      case when is_v3 then tpl_item.k_fo_manual end,
      case when tpl_item.kit_metier then '{"kit_metier":true}'::jsonb else '{}'::jsonb end,
      tpl_item.line_nature,
      case when is_v3 then tpl_item.fo_price_origin end
    )
    returning *
    into inserted_item;

    -- Store mapping: template_item_id -> new_item_id
    id_map := id_map || jsonb_build_object(tpl_item.id::text, inserted_item.id::text);

    if is_v3 then
      inserted_ids := inserted_ids || inserted_item.id;
    else
      return next inserted_item;
    end if;
  end loop;

  -- Update version timestamp
  update public.estimate_versions
  set updated_at = now()
  where id = target_version.id
    and tenant_id = target_version.tenant_id;

  if is_v3 then
    perform public.estimate_v3_complete_entry_for_writer(target_version.id, inserted_ids);
    perform pg_catalog.set_config('miaouffrage.estimate_v3_writer', previous_v3_writer, true);
    return query
    select item.* from public.estimate_items item
    where item.id = any(inserted_ids)
    order by array_position(inserted_ids, item.id);
  end if;

  return;
end;
$function$;

commit;
