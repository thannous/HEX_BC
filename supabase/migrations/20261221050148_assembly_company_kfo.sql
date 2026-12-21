-- The kit stores the company's reference cost. The quote resolves the same
-- rule again with its owner's preferences and the tariff actually chosen.
begin;

-- Keep the existing guarded trigger and product price lock. Never persist a
-- personal coefficient in a shared model. An old non-neutral value without
-- provenance stays fixed. An unclassified historical line keeps its basis.
create or replace function private.price_estimate_assembly_item_from_product()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  transport text;
begin
  if new.product_id is not null then
    select p.unit_price_cents,p.reference_transport_mode into new.unit_cost_ht_cents,transport
    from public.products p where p.id=new.product_id and p.tenant_id=new.tenant_id for share nowait;
    if not found then
      raise exception using errcode='23514', message='ESTIMATE_ASSEMBLY_ITEM_PRODUCT_TENANT_MISMATCH';
    end if;
  end if;
  if new.cost_type <> 'labor' and (
      new.source_metadata @> '{"k_fo_manual":false}' or
      (new.supply_type_id is not null and new.k_fo=1 and not (new.source_metadata @> '{"k_fo_manual":true}'))
    ) then
    perform 1 from public.supply_types s
      where s.tenant_id=new.tenant_id and s.id=new.supply_type_id for share nowait;
    new.k_fo := private.estimate_kfo_base(new.tenant_id,null,new.supply_type_id,
      jsonb_build_object('transport_mode',transport));
    new.source_metadata := new.source_metadata || '{"k_fo_manual":false}'::jsonb;
  end if;
  return new;
exception when lock_not_available then
  -- A family or article edit may hold the opposite side of this dependency.
  raise exception using errcode='40001', message='ESTIMATE_ASSEMBLY_PRICE_CONTEXT_CHANGED';
end;
$$;

-- Lock this node BEFORE reading the costs. Two family changes affecting
-- different lines (or two children) must not overwrite one another's totals.
-- The same function is called recursively for every affected parent.
do $rollup$
declare
  definition text := pg_get_functiondef('public.refresh_estimate_assembly_rollup(uuid)'::regprocedure);
  marker constant text := $old$begin
  select
    coalesce(sum(round($old$;
begin
  if cardinality(string_to_array(definition,marker)) <> 2 then
    raise exception 'Unexpected assembly rollup';
  end if;
  execute replace(definition,marker,$new$begin
  perform 1 from public.estimate_assemblies where id=p_assembly_id for no key update;
  select
    coalesce(sum(round($new$);
end;
$rollup$;

-- Unmarked legacy fixed and explicit automatic can have the same K FO.
-- Reopen Prices for that switch even if the numeric value is unchanged.
do $review$
declare
  definition text := pg_get_functiondef('private.reopen_assembly_checks()'::regprocedure);
  fixed constant text := $old$_meta @> '{"k_fo_manual":true}'$old$;
  automatic constant text := $new$_meta @> '{"k_fo_manual":false}'$new$;
begin
  if cardinality(string_to_array(definition,fixed)) <> 3 then
    raise exception 'Unexpected assembly coefficient review';
  end if;
  execute replace(definition,fixed,automatic);
end;
$review$;
-- Run the normal item writer for automatic lines whose inputs changed.
-- Its existing rollup and review triggers include the ancestors.
create or replace function private.sync_estimate_assembly_items_reference_price()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  update public.estimate_assembly_items i
     set unit_cost_ht_cents=new.unit_price_cents
   where i.product_id=new.id and i.tenant_id=new.tenant_id
     and (i.unit_cost_ht_cents is distinct from new.unit_price_cents
       or (old.reference_transport_mode is distinct from new.reference_transport_mode
           and i.source_metadata @> '{"k_fo_manual":false}'));
  return null;
end;
$$;
create or replace trigger sync_estimate_assembly_items_reference_price
  after update of unit_price_cents,reference_transport_mode on public.products
  for each row when ((old.unit_price_cents,old.reference_transport_mode)
    is distinct from (new.unit_price_cents,new.reference_transport_mode))
  execute function private.sync_estimate_assembly_items_reference_price();

create function private.sync_assembly_family_kfo()
returns trigger language plpgsql security invoker set search_path = '' as $$
declare
  kits uuid[];
begin
  -- replace_estimate_assembly_contents locks the kit before deleting slots.
  -- Take locks in the same order and fail fast if an edit is in progress.
  select array_agg(locked.id) into kits from (
    select a.id from public.estimate_assemblies a
    where a.tenant_id=new.tenant_id and exists (
      select 1 from public.estimate_assembly_items i
      where i.tenant_id=a.tenant_id and i.assembly_id=a.id and i.supply_type_id=new.id
        and i.cost_type <> 'labor' and i.source_metadata @> '{"k_fo_manual":false}'
    ) order by a.id for no key update nowait
  ) locked;
  update public.estimate_assembly_items i set k_fo=i.k_fo
  where i.tenant_id=new.tenant_id and i.assembly_id=any(kits)
    and i.supply_type_id=new.id and i.cost_type <> 'labor'
    and i.source_metadata @> '{"k_fo_manual":false}';
  return null;
exception when lock_not_available then
  raise exception using errcode='40001', message='ESTIMATE_ASSEMBLY_PRICE_CONTEXT_CHANGED';
end;
$$;
revoke all on function private.sync_assembly_family_kfo() from public,anon,authenticated;
create trigger sync_assembly_family_kfo
  after update of default_fo_provision,transport_fo_coefficient on public.supply_types
  for each row when ((old.default_fo_provision,old.transport_fo_coefficient)
    is distinct from (new.default_fo_provision,new.transport_fo_coefficient))
  execute function private.sync_assembly_family_kfo();

-- A materialized non-neutral automatic value is still automatic. Pass false,
-- rather than asking the quote writer to infer provenance from the number.
do $materializer$
declare
  definition text := pg_get_functiondef(
    'public.materialize_estimate_assembly_tree(uuid,uuid,uuid,integer,numeric,integer,jsonb)'::regprocedure);
  marker constant text := $old$case when target_version.calc_engine_version=3 and assembly_item.source_metadata @> '{"k_fo_manual":true}'::jsonb then true end$old$;
begin
  if cardinality(string_to_array(definition,marker)) <> 2 then
    raise exception 'Unexpected assembly K FO writer';
  end if;
  execute replace(definition,marker,$new$case when target_version.calc_engine_version=3
          and assembly_item.cost_type <> 'labor'
          then not (assembly_item.source_metadata @> '{"k_fo_manual":false}') end$new$);
end;
$materializer$;

-- Unclassified in the kit is an explicit choice of basis at insertion.
-- Do not infer a different family from free-text product_type in that case.
-- Later choices of an article on a quote retain the existing selection rules.
do $family$
declare
  definition text := pg_get_functiondef('private.derive_estimate_item_fo_provision()'::regprocedure);
  marker constant text := $old$if new.supply_type_id is null or tg_op='UPDATE' and new.supply_type_id is not distinct from old.supply_type_id then$old$;
begin
  if cardinality(string_to_array(definition,marker)) <> 2 then
    raise exception 'Unexpected K FO family inference';
  end if;
  execute replace(definition,marker,$new$if (new.supply_type_id is null and not (
        tg_op='INSERT' and new.source_provider is not distinct from 'assembly_library'
        and coalesce(new.source_metadata @> '{"kind":"assembly_library"}'::jsonb,false)))
      or (tg_op='UPDATE' and new.supply_type_id is not distinct from old.supply_type_id) then$new$);
end;
$family$;

-- The existing, invoker-only pre-insertion query already walks the kit tree
-- and verifies access. Add the owner's pricing inputs and each offer's freight
-- basis to the same snapshot. No new callable endpoint or grants.
do $options$
declare
  definition text := pg_get_functiondef('public.estimate_assembly_price_options(uuid,uuid[])'::regprocedure);
  kit_marker constant text := $old$'name', assembly.name,
      'lines', coalesce(($old$;
  tariff_marker constant text := $old$'line_price_cents', tariff.line_price_cents,$old$;
begin
  if cardinality(string_to_array(definition,kit_marker)) <> 2
    or cardinality(string_to_array(definition,tariff_marker)) <> 2
    or position('kfo_lines' in definition) > 0 then
    raise exception 'Unexpected assembly pricing options';
  end if;
  definition := replace(definition,tariff_marker,tariff_marker || $field$
              'transport_mode', tariff.transport_mode,$field$);
  execute replace(definition,kit_marker,$extra$'kfo_lines', coalesce((
        select jsonb_agg(jsonb_build_object(
          'assembly_item_id', i.id, 'title', i.title, 'k_fo', i.k_fo,
          'supply_type_id', i.supply_type_id, 'transport_mode', p.reference_transport_mode,
          'base', f.default_fo_provision, 'included', f.transport_fo_coefficient, 'preference', pref.coefficient
        ) order by i.assembly_id, i.position)
        from public.estimate_assembly_items i
        left join public.products p on p.tenant_id=i.tenant_id and p.id=i.product_id
        left join public.supply_types f on f.tenant_id=i.tenant_id and f.id=i.supply_type_id
        left join public.estimate_projects project on project.tenant_id=i.tenant_id and project.id=target_version.project_id
        left join public.estimate_fo_preferences pref on pref.tenant_id=i.tenant_id
          and pref.user_id=project.user_id and pref.supply_type_id=f.id
        where target_version.calc_engine_version=3 and i.tenant_id=target_version.tenant_id
          and i.assembly_id in (select t.assembly_id from tree t where t.root_id=assembly.id)
          and i.cost_type <> 'labor' and (i.product_id is not null or i.unit_cost_ht_cents > 0)
          and i.source_metadata @> '{"k_fo_manual":false}'
      ), '[]'::jsonb),
      $extra$ || kit_marker);
end;
$options$;

-- Adopt existing company-classified automatic lines. Leave fixed coefficients,
-- unclassified imports, historical quotes and unpriced inclusions untouched.
update public.estimate_assembly_items i set k_fo=i.k_fo
where i.cost_type <> 'labor' and (
  i.source_metadata @> '{"k_fo_manual":false}'
  or (i.supply_type_id is not null and i.k_fo=1 and not (i.source_metadata @> '{"k_fo_manual":true}'))
) and (i.product_id is not null or i.unit_cost_ht_cents > 0);

commit;
