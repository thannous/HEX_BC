-- Kits built from articles, lot B: when a kit is inserted into an estimate, the estimator chooses where the prices of
-- its article lines come from. The default stays the article's reference price (lot A, 20261209220109); a line may
-- instead take one of its article's supplier tariffs that is valid on the insertion day.
--
-- 1. public.kit_line_valid_tariffs(tenant, article, line unit, currency, day): the tariffs of an article a kit line
--    may take, with the price they give the line. One rule for « valid »: public.supplier_offer_validity_state
--    (20261209220552) is « current » or « watch » on the day; « upcoming » and « expired » are never offered. The
--    offer must also be active, its supplier item and supplier active, in the estimate's currency, priced or marked
--    « Inclus »/« Gratuit » (public.supplier_offer_price_eligible), and in the line's unit, directly or through its
--    purchase unit conversion (private.purchase_conversion_factor, the SQL twin of conversionForLineUnit, lot 2.9):
--    the line is then priced per estimate unit, round(purchase price / factor) half up, as offerEstimateUnitPriceCents.
--    Security definer (it uses the private unit helpers, closed to authenticated): it reads only the caller's active
--    company (public.current_tenant_id()), so a member of several companies never reads another one's tariffs.
-- 2. public.estimate_assembly_price_options(version, kits): for the insertion form, the article lines of the kits
--    (with their nested kits) with their reference price and their valid tariffs.
-- 3. public.materialize_estimate_assembly_tree gains p_price_choices, an object { assembly item id: tariff id }. A
--    chosen line is inserted at the tariff's line price with selected_supplier_price_id set; each choice is checked
--    where it is used: a linked material line, a tariff in kit_line_valid_tariffs on current_date, else
--    KIT_PRICE_CHOICE_INVALID and nothing is inserted. On engine 3, private.derive_estimate_item_fo_provision records
--    the tariff as the line's « supplier » price origin (it already checks the tariff's article is the line's).
-- 4. public.insert_estimate_assembly_into_version and its receipt wrapper gain p_price_choices, a JSON array of
--    { assembly_item_id, supplier_price_id }: well formed, at most 200, one per line, every line in the inserted kit,
--    and the version in the caller's active company, else KIT_PRICE_CHOICE_INVALID.
-- 5. Into an engine 3 version, a line whose hours divided by its quantity do not fit four decimals takes the hours
--    per unit it keeps in source_metadata.hours_per_unit (a costing workbook kit: 0,13 h × 0,15 u is kept as 0,020 h),
--    as long as they have four decimals and give its hours (round(hours per unit × quantity, 3) = h_mo); otherwise
--    ESTIMATE_V3_ASSEMBLY_HOURS_PER_UNIT_INEXACT as before.
--
-- The three functions change signature: they are dropped and created again from their latest bodies
-- (materialize_estimate_assembly_tree as patched by 20261209220109, the two others from 20261018170351 and
-- 20261017225906) with the same security, search_path and grants (20261025112109: no service_role on the two
-- insertion functions). Callers with the former arguments keep working through the defaults. No table, column or
-- row changes; no access is widened.

begin;

create function public.kit_line_valid_tariffs(
  p_tenant_id uuid,
  p_product_id uuid,
  p_line_unit text,
  p_currency text,
  p_on date
)
returns table (
  supplier_price_id uuid,
  supplier_id uuid,
  supplier_name text,
  supplier_reference text,
  unit text,
  line_price_cents integer,
  valid_from date,
  valid_to date,
  validity_end date,
  validity_state text,
  transport_mode text,
  updated_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select
    offer.id,
    offer.supplier_id,
    supplier.name,
    coalesce(item.supplier_sku, offer.supplier_sku),
    served.unit,
    served.price_cents::integer,
    offer.valid_from,
    offer.valid_to,
    public.supplier_offer_validity_end(offer.valid_from, offer.valid_to),
    public.supplier_offer_validity_state(offer.valid_from, offer.valid_to, p_on),
    offer.transport_mode,
    offer.updated_at
  from public.supplier_pricebook offer
  join public.supplier_catalog_items item
    on item.id = offer.supplier_catalog_item_id and item.tenant_id = offer.tenant_id
  join public.suppliers supplier
    on supplier.id = offer.supplier_id and supplier.tenant_id = offer.tenant_id
  cross join lateral (
    select case
      when nullif(btrim(offer.estimate_unit_code), '') is not null and offer.estimate_units_per_purchase_unit > 0
        then private.purchase_conversion_factor(p_line_unit, offer.unit, offer.estimate_unit_code,
          offer.estimate_units_per_purchase_unit)
    end as factor
  ) conversion
  cross join lateral (
    select
      case when conversion.factor is null then offer.unit else offer.estimate_unit_code end as unit,
      case when conversion.factor is null then offer.unit_price_cents::numeric
        else pg_catalog.round(offer.unit_price_cents / conversion.factor) end as price_cents
  ) served
  where p_tenant_id = (select public.current_tenant_id())
    and offer.tenant_id = p_tenant_id
    and offer.product_id = p_product_id
    and offer.is_active
    and item.is_active
    and supplier.is_active
    and upper(btrim(offer.currency)) = upper(btrim(coalesce(p_currency, 'EUR')))
    and public.supplier_offer_price_eligible(offer.unit_price_cents, offer.zero_price_kind)
    and public.supplier_offer_validity_state(offer.valid_from, offer.valid_to, p_on) in ('current', 'watch')
    and served.price_cents <= 2147483647
    and (nullif(btrim(p_line_unit), '') is null or nullif(btrim(served.unit), '') is null
      or private.purchase_unit_token(p_line_unit) = private.purchase_unit_token(served.unit));
$$;

comment on function public.kit_line_valid_tariffs(uuid, uuid, text, text, date) is
  'Tariffs of an article a kit line may take on a day (valid by supplier_offer_validity_state, line unit, currency), with the line price; active company only.';

revoke all on function public.kit_line_valid_tariffs(uuid, uuid, text, text, date) from public, anon;
grant execute on function public.kit_line_valid_tariffs(uuid, uuid, text, text, date) to authenticated;

create function public.estimate_assembly_price_options(p_version_id uuid, p_assembly_ids uuid[])
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  target_version public.estimate_versions%rowtype;
  requested_count integer := coalesce(cardinality(p_assembly_ids), 0);
  result jsonb;
begin
  if (select auth.uid()) is null then
    raise exception 'Authentication required';
  end if;

  if requested_count = 0 or requested_count > 20 then
    raise exception using errcode = '22023', message = 'KIT_PRICE_OPTIONS_INVALID';
  end if;

  select version.*
    into target_version
  from public.estimate_versions version
  where version.id = p_version_id
    and (select public.is_tenant_member(version.tenant_id))
    and version.tenant_id = (select public.current_tenant_id());

  if not found then
    raise exception 'Estimate version not found or access denied';
  end if;

  if (select count(distinct assembly.id) from public.estimate_assemblies assembly
      where assembly.id = any(p_assembly_ids) and assembly.tenant_id = target_version.tenant_id)
    <> (select count(distinct requested.id) from unnest(p_assembly_ids) requested(id))
  then
    raise exception 'Estimate assembly not found or access denied';
  end if;

  with recursive tree(root_id, assembly_id, depth, path) as (
    select assembly.id, assembly.id, 0, array[0]
    from public.estimate_assemblies assembly
    where assembly.id = any(p_assembly_ids)
      and assembly.tenant_id = target_version.tenant_id
    union all
    select tree.root_id, member.child_assembly_id, tree.depth + 1, tree.path || member.position
    from tree
    join public.estimate_assembly_members member
      on member.parent_assembly_id = tree.assembly_id and member.tenant_id = target_version.tenant_id
    where tree.depth < 2
  ),
  lines as (
    select distinct on (tree.root_id, line.id)
      tree.root_id, tree.path, line.id, line.assembly_id, line.title, line.unit, line.position,
      product.id as product_id, product.reference, product.designation, product.unit_price_cents
    from tree
    join public.estimate_assembly_items line
      on line.assembly_id = tree.assembly_id and line.tenant_id = target_version.tenant_id
    join public.products product
      on product.id = line.product_id and product.tenant_id = line.tenant_id
    where line.cost_type <> 'labor'
    order by tree.root_id, line.id, tree.path
  )
  select jsonb_build_object(
    'day', current_date,
    'currency', coalesce(target_version.currency, 'EUR'),
    'kits', coalesce(jsonb_agg(kit.body order by kit.ordinality), '[]'::jsonb)
  )
    into result
  from (
    select requested.ordinality, jsonb_build_object(
      'assembly_id', assembly.id,
      'name', assembly.name,
      'lines', coalesce((
        select jsonb_agg(jsonb_build_object(
          'assembly_item_id', lines.id,
          'assembly_id', lines.assembly_id,
          'title', lines.title,
          'unit', lines.unit,
          'product_id', lines.product_id,
          'product_reference', lines.reference,
          'product_designation', lines.designation,
          'reference_price_cents', lines.unit_price_cents,
          'tariffs', coalesce((
            select jsonb_agg(jsonb_build_object(
              'supplier_price_id', tariff.supplier_price_id,
              'supplier_id', tariff.supplier_id,
              'supplier_name', tariff.supplier_name,
              'supplier_reference', tariff.supplier_reference,
              'unit', tariff.unit,
              'line_price_cents', tariff.line_price_cents,
              'valid_from', tariff.valid_from,
              'valid_to', tariff.valid_to,
              'validity_end', tariff.validity_end,
              'validity_state', tariff.validity_state
            ) order by tariff.line_price_cents, tariff.updated_at desc, tariff.supplier_price_id)
            from public.kit_line_valid_tariffs(target_version.tenant_id, lines.product_id, lines.unit,
              target_version.currency, current_date) tariff
          ), '[]'::jsonb)
        ) order by lines.path, lines.position, lines.id)
        from lines
        where lines.root_id = assembly.id
      ), '[]'::jsonb)
    ) as body
    from unnest(p_assembly_ids) with ordinality requested(id, ordinality)
    join public.estimate_assemblies assembly
      on assembly.id = requested.id and assembly.tenant_id = target_version.tenant_id
  ) kit;

  return result;
end;
$$;

comment on function public.estimate_assembly_price_options(uuid, uuid[]) is
  'Insertion form of kits: their article lines with the reference price and the valid tariffs (kit_line_valid_tariffs) on the day.';

revoke all on function public.estimate_assembly_price_options(uuid, uuid[]) from public, anon;
grant execute on function public.estimate_assembly_price_options(uuid, uuid[]) to authenticated;

drop function public.insert_estimate_assembly_with_receipt(uuid, uuid, uuid);
drop function public.insert_estimate_assembly_into_version(uuid, uuid, uuid);
drop function public.materialize_estimate_assembly_tree(uuid, uuid, uuid, integer, numeric, integer);

create function public.materialize_estimate_assembly_tree(
  p_version_id uuid,
  p_assembly_id uuid,
  p_parent_item_id uuid,
  p_section_position integer,
  p_quantity_multiplier numeric,
  p_depth integer,
  p_price_choices jsonb default '{}'::jsonb
)
returns setof public.estimate_items
language plpgsql
set search_path = ''
as $function$
declare
  current_user_id uuid := (select auth.uid());
  target_version public.estimate_versions%rowtype;
  source_assembly public.estimate_assemblies%rowtype;
  inserted_section public.estimate_items%rowtype;
  inserted_line public.estimate_items%rowtype;
  content record;
  assembly_item public.estimate_assembly_items%rowtype;
  assembly_member public.estimate_assembly_members%rowtype;
  -- 2.8 (M6): hours per unit of a component inserted into a v3.
  item_quantity numeric;
  hours_per_unit numeric;
  kept_hours_per_unit numeric;
  -- Kits lot B: the tariff chosen for a line, and the price it gives the line.
  choices jsonb := coalesce(p_price_choices, '{}'::jsonb);
  chosen_text text;
  chosen_tariff uuid;
  chosen_price integer;
begin
  if current_user_id is null then
    raise exception 'Authentication required';
  end if;

  if p_depth < 0 or p_depth > 2 then
    raise exception 'Estimate assembly composition is limited to two nested levels';
  end if;

  if p_quantity_multiplier < 0 then
    raise exception 'Estimate assembly quantity must be positive';
  end if;

  if jsonb_typeof(choices) <> 'object' then
    raise exception using errcode = '22023', message = 'KIT_PRICE_CHOICE_INVALID';
  end if;

  select version.*
    into target_version
  from public.estimate_versions version
  where version.id = p_version_id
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
    and assembly.tenant_id = target_version.tenant_id
    and (select public.is_tenant_member(assembly.tenant_id));

  if not found then
    raise exception 'Estimate assembly not found or access denied';
  end if;

  if p_parent_item_id is not null and not exists (
    select 1
    from public.estimate_items parent_item
    where parent_item.id = p_parent_item_id
      and parent_item.version_id = target_version.id
      and parent_item.tenant_id = target_version.tenant_id
      and parent_item.item_type = 'section'
  ) then
    raise exception 'Estimate assembly parent section is invalid';
  end if;

  insert into public.estimate_items (
    tenant_id, version_id, parent_id, item_type, position, title, source_metadata
  )
  values (
    target_version.tenant_id,
    target_version.id,
    p_parent_item_id,
    'section',
    p_section_position,
    source_assembly.name,
    jsonb_build_object('kit_metier',true,'assembly_id',source_assembly.id,'ouvrage_unit',coalesce(nullif(btrim(source_assembly.unit),''),'u'),'ouvrage_quantity',case when p_depth=0 then 1 else coalesce((select m.quantity from public.estimate_assembly_members m where m.parent_assembly_id=(select (i.source_metadata->>'assembly_id')::uuid from public.estimate_items i where i.id=p_parent_item_id) and m.child_assembly_id=source_assembly.id and m.position=p_section_position),1) end)
  )
  returning * into inserted_section;

  return next inserted_section;

  for content in
    select 'item'::text as content_type, item.id as content_id,
      item.position, item.created_at
    from public.estimate_assembly_items item
    where item.assembly_id = source_assembly.id
      and item.tenant_id = source_assembly.tenant_id
    union all
    select 'member'::text, member.id, member.position, member.created_at
    from public.estimate_assembly_members member
    where member.parent_assembly_id = source_assembly.id
      and member.tenant_id = source_assembly.tenant_id
    order by position, created_at
  loop
    if content.content_type = 'item' then
      select item.*
        into assembly_item
      from public.estimate_assembly_items item
      where item.id = content.content_id;

      -- 2.8 (M6, D16): into a v3, hours per unit = h_mo / default quantity, exact to 4 decimals.
      hours_per_unit := null;
      if target_version.calc_engine_version = 3 then
        item_quantity := coalesce(assembly_item.default_quantity, 1);
        if item_quantity = 0 and coalesce(assembly_item.h_mo, 0) > 0 then
          raise exception using errcode = '22023', message = 'ESTIMATE_V3_ASSEMBLY_HOURS_WITHOUT_QUANTITY',
            detail = assembly_item.title;
        end if;
        hours_per_unit := case when item_quantity = 0 then 0 else coalesce(assembly_item.h_mo, 0) / item_quantity end;
        if hours_per_unit <> round(hours_per_unit, 4) then
          -- Kits: hours per unit finer than h_mo's three decimals let fall (0,13 h × 0,15 = 0,0195 h, kept as
          -- 0,020 h) are those the line keeps in source_metadata.hours_per_unit, while they still give its hours.
          kept_hours_per_unit := case when jsonb_typeof(assembly_item.source_metadata -> 'hours_per_unit') = 'number'
            then (assembly_item.source_metadata ->> 'hours_per_unit')::numeric end;
          if kept_hours_per_unit is null or kept_hours_per_unit < 0 or kept_hours_per_unit <> round(kept_hours_per_unit, 4)
            or round(kept_hours_per_unit * item_quantity, 3) <> coalesce(assembly_item.h_mo, 0)
          then
            raise exception using errcode = '22023', message = 'ESTIMATE_V3_ASSEMBLY_HOURS_PER_UNIT_INEXACT',
              detail = assembly_item.title;
          end if;
          hours_per_unit := kept_hours_per_unit;
        end if;
        hours_per_unit := round(hours_per_unit, 4);
      end if;

      -- Kits lot B: a chosen tariff must be one this line may take today; otherwise nothing is inserted.
      chosen_tariff := null;
      chosen_price := null;
      chosen_text := choices ->> assembly_item.id::text;
      if chosen_text is not null then
        if chosen_text !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          or assembly_item.product_id is null or assembly_item.cost_type = 'labor'
        then
          raise exception using errcode = '22023', message = 'KIT_PRICE_CHOICE_INVALID',
            detail = assembly_item.id::text;
        end if;
        select tariff.supplier_price_id, tariff.line_price_cents
          into chosen_tariff, chosen_price
        from public.kit_line_valid_tariffs(target_version.tenant_id, assembly_item.product_id, assembly_item.unit,
          target_version.currency, current_date) tariff
        where tariff.supplier_price_id = chosen_text::uuid;
        if chosen_tariff is null then
          raise exception using errcode = '22023', message = 'KIT_PRICE_CHOICE_INVALID',
            detail = assembly_item.id::text;
        end if;
      end if;

      insert into public.estimate_items (
        tenant_id, version_id, parent_id, item_type, position, title,
        description, quantity, unit_price_ht_cents, tax_rate_bp, k_fo, k_fo_manual,
        supply_type_id, h_mo, h_mo_majoration, k_mo, pu_ht_cents,
        labor_role_id, line_total_ht_cents, line_tax_cents,
        line_total_ttc_cents, source_provider, source_metadata, h_mo_per_unit, product_id,
        selected_supplier_price_id
      )
      values (
        target_version.tenant_id,
        target_version.id,
        inserted_section.id,
        'line',
        assembly_item.position,
        assembly_item.title,
        nullif(btrim(coalesce(assembly_item.unit, '')), ''),
        coalesce(assembly_item.default_quantity, 1) * p_quantity_multiplier,
        case
          when assembly_item.cost_type = 'labor' then 0
          when chosen_tariff is not null then chosen_price
          else coalesce(assembly_item.unit_cost_ht_cents, 0)
        end,
        coalesce(target_version.tax_rate_bp, 2000),
        coalesce(assembly_item.k_fo, 1),
        case when target_version.calc_engine_version=3 and assembly_item.source_metadata @> '{"k_fo_manual":true}'::jsonb then true end,
        assembly_item.supply_type_id,
        coalesce(assembly_item.h_mo, 0) * p_quantity_multiplier,
        1,
        coalesce(assembly_item.k_mo, 1),
        0,
        assembly_item.labor_role_id,
        0,
        0,
        0,
        'assembly_library',
        jsonb_build_object(
          'kind', 'assembly_library',
          'library_origin', jsonb_build_object(
            'assembly_id', source_assembly.id,
            'assembly_item_id', assembly_item.id,
            'source_metadata', assembly_item.source_metadata
          )
        ),
        hours_per_unit,
        assembly_item.product_id,
        chosen_tariff
      )
      returning * into inserted_line;

      return next inserted_line;
    else
      select member.*
        into assembly_member
      from public.estimate_assembly_members member
      where member.id = content.content_id;

      return query
      select *
      from public.materialize_estimate_assembly_tree(
        target_version.id,
        assembly_member.child_assembly_id,
        inserted_section.id,
        assembly_member.position,
        p_quantity_multiplier * assembly_member.quantity,
        p_depth + 1,
        choices
      );
    end if;
  end loop;

  return;
end;
$function$;

revoke all on function public.materialize_estimate_assembly_tree(uuid, uuid, uuid, integer, numeric, integer, jsonb)
  from public, anon;
grant execute on function public.materialize_estimate_assembly_tree(uuid, uuid, uuid, integer, numeric, integer, jsonb)
  to authenticated, service_role;

create function public.insert_estimate_assembly_into_version(
  p_version_id uuid,
  p_assembly_id uuid,
  p_after_item_id uuid default null,
  p_price_choices jsonb default '[]'::jsonb
)
returns setof public.estimate_items
language plpgsql
set search_path = ''
as $function$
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
    -- A tariff is chosen in the active company only, and only for a line of the kit being inserted.
    if target_version.tenant_id is distinct from (select public.current_tenant_id()) then
      raise exception using errcode = '22023', message = 'KIT_PRICE_CHOICE_INVALID';
    end if;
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

  update public.estimate_items
  set position = position + 1
  where version_id = target_version.id
    and tenant_id = target_version.tenant_id
    and parent_id is not distinct from target_parent_id
    and position >= target_position;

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

revoke all on function public.insert_estimate_assembly_into_version(uuid, uuid, uuid, jsonb)
  from public, anon, service_role;
grant execute on function public.insert_estimate_assembly_into_version(uuid, uuid, uuid, jsonb) to authenticated;

create function public.insert_estimate_assembly_with_receipt(
  p_version_id uuid,
  p_assembly_id uuid,
  p_after_item_id uuid default null,
  p_price_choices jsonb default '[]'::jsonb
)
returns jsonb
language sql
set search_path = ''
as $function$
  select jsonb_build_object(
    'count', count(*),
    'items', coalesce(jsonb_agg(to_jsonb(item) - 'ordinality' order by item.ordinality), '[]'::jsonb)
  )
  from public.insert_estimate_assembly_into_version(p_version_id, p_assembly_id, p_after_item_id, p_price_choices)
    with ordinality item;
$function$;

revoke all on function public.insert_estimate_assembly_with_receipt(uuid, uuid, uuid, jsonb)
  from public, anon, service_role;
grant execute on function public.insert_estimate_assembly_with_receipt(uuid, uuid, uuid, jsonb) to authenticated;

commit;
