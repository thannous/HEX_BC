-- An approval concerns inputs, not the cached cost and hours. Keep the existing
-- review RPC, permissions, insertion guard and frozen estimate lines unchanged.
begin;

-- Rollup writes are outputs. A change to the unit or a direct correction to the
-- stored totals still requires a full check. A no-op save of the header does not.
drop trigger invalidate_component_review on public.estimate_assemblies;
create or replace trigger reset_assembly_review
  before update of ds_cents, avg_time_hours, unit on public.estimate_assemblies
  for each row when (old.unit is distinct from new.unit or
    (pg_trigger_depth() = 0 and (old.ds_cents is distinct from new.ds_cents
      or old.avg_time_hours is distinct from new.avg_time_hours)))
  execute function private.reset_assembly_review();

-- Only explicit withdrawal of approval needs the old blanket cascade. The
-- dependency trigger below already visits every ancestor, even at equal cost.
create or replace trigger invalidate_parent_assembly_review
  after update of review_state, ds_cents, avg_time_hours, unit on public.estimate_assemblies
  for each row when (pg_trigger_depth() = 0 and
    ((old.review_state in ('validated','legacy') and new.review_state not in ('legacy','validated'))
      or old.unit is distinct from new.unit or old.ds_cents is distinct from new.ds_cents
      or old.avg_time_hours is distinct from new.avg_time_hours))
  execute function private.invalidate_parent_assembly_review();

-- Trigger-only entry point: use the existing writer's permissions and tenant.
create function private.reopen_assembly_checks() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  company uuid := coalesce(new.tenant_id, old.tenant_id);
  roots uuid[];
  affected_checks text[] := '{}';
  everything constant text[] := array['composition','prices','time'];
  before_meta jsonb;
  after_meta jsonb;
  timed_proportion boolean;
begin
  -- The existing parent checks resolve the tenant before this AFTER trigger.
  -- A writer belonging to both companies must not leave the old side approved.
  if tg_op = 'UPDATE' and tg_table_name in ('estimate_assembly_items','estimate_assembly_members')
      and old.tenant_id is distinct from new.tenant_id then
    raise exception 'A component cannot be moved between companies' using errcode='23514';
  end if;
  if tg_table_name = 'labor_roles' then
    select array_agg(distinct i.assembly_id) into roots
      from public.estimate_assembly_items i
      where i.tenant_id = company and i.labor_role_id = new.id;
    affected_checks := case when old.is_active is distinct from new.is_active
      then array['prices','time'] else array['prices'] end;
  elsif tg_table_name = 'products' then
    -- Same amount with a new validation is a new price decision. A change
    -- of identity/availability instead calls the actual composition into question.
    select array_agg(distinct i.assembly_id) into roots
      from public.estimate_assembly_items i
      where i.tenant_id = company and i.product_id = new.id;
    affected_checks := case when (old.is_active,old.catalogue_status,old.unit)
      is distinct from (new.is_active,new.catalogue_status,new.unit)
      then everything else array['prices'] end;
  elsif tg_table_name = 'estimate_assembly_members' then
    roots := array[old.parent_assembly_id,new.parent_assembly_id];
    if tg_op <> 'UPDATE' or (old.parent_assembly_id,old.child_assembly_id)
        is distinct from (new.parent_assembly_id,new.child_assembly_id) then
      affected_checks := everything;
    elsif (old.position,old.quantity) is distinct from (new.position,new.quantity) then
      affected_checks := array['composition'];
    end if;
  elsif tg_table_name = 'estimate_assembly_items' then
    roots := array[old.assembly_id,new.assembly_id];
    before_meta := coalesce(old.source_metadata,'{}');
    after_meta := coalesce(new.source_metadata,'{}');
    if tg_op <> 'UPDATE' or (old.assembly_id,old.product_id,old.cost_type,old.unit)
        is distinct from (new.assembly_id,new.product_id,new.cost_type,new.unit) then
      affected_checks := everything;
    else
      if (old.title,old.position,old.default_quantity,old.supply_type_id,
          before_meta->'supply_reason',before_meta->'support_layout',before_meta->'article_to_choose')
        is distinct from (new.title,new.position,new.default_quantity,new.supply_type_id,
          after_meta->'supply_reason',after_meta->'support_layout',after_meta->'article_to_choose') then
        affected_checks := array_append(affected_checks,'composition');
      end if;
      if (old.unit_cost_ht_cents,old.k_fo,old.loss_coeff_bp,old.supply_type_id,old.labor_role_id,
          before_meta @> '{"k_fo_manual":true}',before_meta->'supply_reason',before_meta->'article_to_choose')
        is distinct from (new.unit_cost_ht_cents,new.k_fo,new.loss_coeff_bp,new.supply_type_id,new.labor_role_id,
          after_meta @> '{"k_fo_manual":true}',after_meta->'supply_reason',after_meta->'article_to_choose') then
        affected_checks := array_append(affected_checks,'prices');
      end if;
      -- A revised count changes the extended hours. Keep the time check
      -- when the exact unit time used by the V3 materializer still applies.
      timed_proportion := case when jsonb_typeof(before_meta->'hours_per_unit')='number' then
        (before_meta->>'hours_per_unit')::numeric >= 0 and
        round((before_meta->>'hours_per_unit')::numeric,4)=(before_meta->>'hours_per_unit')::numeric and
        round((before_meta->>'hours_per_unit')::numeric * old.default_quantity,3)=old.h_mo and
        round((before_meta->>'hours_per_unit')::numeric * new.default_quantity,3)=new.h_mo
      else old.default_quantity > 0 and new.default_quantity > 0
        and old.h_mo * new.default_quantity = new.h_mo * old.default_quantity end;
      if (old.k_mo,old.labor_role_id,old.yield_value,old.yield_unit,
          before_meta->'hours_per_unit',before_meta->'labor_reason')
        is distinct from (new.k_mo,new.labor_role_id,new.yield_value,new.yield_unit,
          after_meta->'hours_per_unit',after_meta->'labor_reason')
        or ((old.h_mo,old.default_quantity) is distinct from (new.h_mo,new.default_quantity)
          and timed_proportion is not true) then
        affected_checks := array_append(affected_checks,'time');
      end if;
    end if;
  else
    raise exception 'Unexpected assembly review source';
  end if;
  if roots is null or cardinality(affected_checks) = 0 then return null; end if;

  -- Traverse legacy intermediates without upgrading them. Only a legacy
  -- ancestor of a blocked child needs to leave the historical state.
  with recursive affected(id, blocked) as (
    select a.id, a.review_state <> 'legacy' or exists (
      select from public.estimate_assembly_members m
      join public.estimate_assemblies c on c.id=m.child_assembly_id and c.tenant_id=m.tenant_id
      where m.tenant_id=company and m.parent_assembly_id=a.id and c.review_state in ('draft','review')
    ) from public.estimate_assemblies a where a.id=any(roots) and a.tenant_id=company
    union
    select m.parent_assembly_id, child.blocked or p.review_state <> 'legacy'
    from affected child join public.estimate_assembly_members m on m.child_assembly_id=child.id
    join public.estimate_assemblies p on p.id=m.parent_assembly_id and p.tenant_id=m.tenant_id
    where m.tenant_id=company
  )
  update public.estimate_assemblies a
    set review_state=case when a.review_state='draft' then 'draft' else 'review' end,
        review_data=a.review_data - affected_checks - 'by' - 'at'
    where a.tenant_id=company and a.id in (select id from affected where blocked);
  return null;
end;
$$;
revoke all on function private.reopen_assembly_checks() from public, anon, authenticated;

create trigger reopen_assembly_rate_checks after update of hourly_rate_cents,is_active on public.labor_roles
  for each row when (old.hourly_rate_cents is distinct from new.hourly_rate_cents
    or old.is_active is distinct from new.is_active)
  execute function private.reopen_assembly_checks();

create trigger reopen_assembly_product_checks
  after update of reference_price_validation_id,catalogue_status,is_active,unit on public.products
  for each row when ((old.reference_price_validation_id,old.catalogue_status,old.is_active,old.unit)
    is distinct from (new.reference_price_validation_id,new.catalogue_status,new.is_active,new.unit))
  execute function private.reopen_assembly_checks();
create trigger reopen_assembly_line_checks after insert or update or delete on public.estimate_assembly_items
  for each row execute function private.reopen_assembly_checks();
create trigger reopen_assembly_member_checks after insert or update or delete on public.estimate_assembly_members
  for each row execute function private.reopen_assembly_checks();

create or replace function public.replace_estimate_assembly_contents(
  p_assembly_id uuid,
  p_items jsonb,
  p_members jsonb
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  target_assembly public.estimate_assemblies%rowtype;
  normalized_items jsonb := coalesce(p_items, '[]'::jsonb);
  normalized_members jsonb := coalesce(p_members, '[]'::jsonb);
  inserted_count integer := 0;
begin
  if jsonb_typeof(normalized_items) <> 'array'
    or jsonb_typeof(normalized_members) <> 'array'
  then
    raise exception 'Assembly contents must be JSON arrays';
  end if;

  if jsonb_array_length(normalized_items) + jsonb_array_length(normalized_members) = 0 then
    raise exception 'Estimate assembly must contain at least one item or member';
  end if;

  if jsonb_array_length(normalized_items) > 50
    or jsonb_array_length(normalized_members) > 20
  then
    raise exception 'Estimate assembly content limit exceeded';
  end if;

  if exists (
    select position
    from (
      select item.position
      from jsonb_to_recordset(normalized_items) as item(position integer)
      union all
      select member.position
      from jsonb_to_recordset(normalized_members) as member(position integer)
    ) contents
    group by position
    having count(*) > 1
  ) then
    raise exception 'Estimate assembly content positions must be unique';
  end if;

  -- Lock articles before their kits, as does a reference-price update. The
  -- pricing trigger still verifies each product and computes its actual price.
  perform p.id from public.products p
    where p.tenant_id=(select public.current_tenant_id())
      and p.id in (select item.product_id from jsonb_to_recordset(normalized_items) item(product_id uuid))
    order by p.id for share;

  select assembly.*
    into target_assembly
  from public.estimate_assemblies assembly
  where assembly.id = p_assembly_id
    and assembly.tenant_id = (select public.current_tenant_id())
    and (select public.is_tenant_member(assembly.tenant_id))
  for update;

  if not found then
    raise exception 'Estimate assembly not found or access denied';
  end if;

  -- Retain the identity of a slot only for the same article or sub-kit.
  -- Remove moved children first so exchanging two positions cannot violate
  -- the unique parent/child constraint. A substituted article gets a new id.
  delete from public.estimate_assembly_items i
  where i.assembly_id=target_assembly.id and i.tenant_id=target_assembly.tenant_id
    and not exists (
      select from jsonb_to_recordset(normalized_items) x(position integer,product_id uuid)
      where x.position=i.position and x.product_id is not distinct from i.product_id
    );
  delete from public.estimate_assembly_members m
  where m.parent_assembly_id=target_assembly.id and m.tenant_id=target_assembly.tenant_id
    and not exists (
      select from jsonb_to_recordset(normalized_members) x(position integer,child_assembly_id uuid)
      where x.position=m.position and x.child_assembly_id=m.child_assembly_id
    );

  -- product_id: the line's article, checked and priced by zz_price_estimate_assembly_item_from_product.
  insert into public.estimate_assembly_items (
    tenant_id, assembly_id, title, unit, k_fo, k_mo, labor_role_id,
    supply_type_id, default_quantity, h_mo, position, cost_type,
    unit_cost_ht_cents, loss_coeff_bp, yield_value, yield_unit,
    source_metadata, product_id
  )
  select
    target_assembly.tenant_id,
    target_assembly.id,
    item.title,
    nullif(btrim(coalesce(item.unit, '')), ''),
    coalesce(item.k_fo, 1),
    coalesce(item.k_mo, 1),
    item.labor_role_id,
    item.supply_type_id,
    item.default_quantity,
    coalesce(item.h_mo, 0),
    item.position,
    coalesce(item.cost_type, 'material'),
    coalesce(item.unit_cost_ht_cents, 0),
    coalesce(item.loss_coeff_bp, 0),
    item.yield_value,
    nullif(btrim(coalesce(item.yield_unit, '')), ''),
    coalesce(item.source_metadata, '{}'::jsonb),
    item.product_id
  from jsonb_to_recordset(normalized_items) as item(
    title text, unit text, k_fo numeric, k_mo numeric, labor_role_id uuid,
    supply_type_id uuid, default_quantity numeric, h_mo numeric,
    position integer, cost_type text, unit_cost_ht_cents integer,
    loss_coeff_bp integer, yield_value numeric, yield_unit text,
    source_metadata jsonb, product_id uuid
  )
  on conflict (assembly_id,position) do update set
    title=excluded.title, unit=excluded.unit, k_fo=excluded.k_fo, k_mo=excluded.k_mo,
    labor_role_id=excluded.labor_role_id, supply_type_id=excluded.supply_type_id,
    default_quantity=excluded.default_quantity, h_mo=excluded.h_mo, cost_type=excluded.cost_type,
    unit_cost_ht_cents=excluded.unit_cost_ht_cents, loss_coeff_bp=excluded.loss_coeff_bp,
    yield_value=excluded.yield_value, yield_unit=excluded.yield_unit,
    source_metadata=excluded.source_metadata, product_id=excluded.product_id;

  get diagnostics inserted_count = row_count;

  insert into public.estimate_assembly_members (
    tenant_id, parent_assembly_id, child_assembly_id, quantity, position
  )
  select
    target_assembly.tenant_id,
    target_assembly.id,
    member.child_assembly_id,
    coalesce(member.quantity, 1),
    member.position
  from jsonb_to_recordset(normalized_members) as member(
    child_assembly_id uuid,
    quantity numeric,
    position integer
  )
  on conflict (parent_assembly_id,position) do update set quantity=excluded.quantity;

  inserted_count := inserted_count + jsonb_array_length(normalized_members);
  perform public.refresh_estimate_assembly_rollup(target_assembly.id);
  return inserted_count;
end;
$$;

commit;
