-- Historical and generated assemblies retain their previous availability, without a fictitious sign-off.
alter table public.estimate_assemblies
  add column review_state text not null default 'legacy'
    check (review_state in ('legacy','draft','review','validated')),
  add column review_data jsonb not null default '{}'::jsonb
    check (jsonb_typeof(review_data) = 'object'
      and coalesce(length(review_data->>'note'),0) <= 1000
      and (review_data->>'score' is null or review_data->>'score' ~ '^([0-9]|10)$'));

create index estimate_assemblies_review_idx on public.estimate_assemblies(tenant_id, review_state, updated_at desc);

-- The same checks feed the list and guard sign-off. All reads and writes use the existing tenant RLS.
create function public.estimate_assembly_review_issues(p_ids uuid[])
returns table (assembly_id uuid, issues text[], parents text[])
language sql stable security invoker set search_path = '' as $$
  with recursive tree(root, id) as (
    select id, id from public.estimate_assemblies where id=any(p_ids)
    union
    select t.root, m.child_assembly_id from tree t
      join public.estimate_assembly_members m on m.parent_assembly_id=t.id
  )
  select a.id, array(
    select issue from (
      select 'Composition vide' as issue from tree t
      where t.root=a.id and not exists (select 1 from public.estimate_assembly_items i where i.assembly_id=t.id)
        and not exists (select 1 from public.estimate_assembly_members m where m.parent_assembly_id=t.id)
      union all
      select case when m.quantity<=0 then 'Quantité du sous-kit manquante · ' else 'Sous-kit à valider · ' end || c.name
      from public.estimate_assembly_members m
      join public.estimate_assemblies c on c.id=m.child_assembly_id and c.tenant_id=a.tenant_id
      where m.parent_assembly_id in (select t.id from tree t where t.root=a.id)
        and (m.quantity<=0 or c.review_state not in ('legacy','validated'))
      union all
      select i.title || ' · ' || problem.reason
      from public.estimate_assembly_items i
      left join public.labor_roles r on r.id=i.labor_role_id and r.tenant_id=i.tenant_id
      left join public.products p on p.id=i.product_id and p.tenant_id=i.tenant_id
      -- Match the estimate engine: an exact unit time can round to 0 h on a small quantity.
      cross join lateral (select case when jsonb_typeof(i.source_metadata->'hours_per_unit')='number'
        then (i.source_metadata->>'hours_per_unit')::numeric end as per_unit) kept
      cross join lateral (select coalesce(i.h_mo,0)>0 or coalesce(
        kept.per_unit>0 and kept.per_unit=round(kept.per_unit,4)
        and i.default_quantity>0 and round(kept.per_unit*i.default_quantity,3)=coalesce(i.h_mo,0),false
      ) as has_time) labor
      cross join lateral (values
        ('quantité manquante', coalesce(i.default_quantity,0)<=0),
        ('article à vérifier', i.product_id is not null and (p.is_active is not true or p.catalogue_status is distinct from 'validated')),
        ('prix manquant', i.cost_type <> 'labor' and coalesce(i.unit_cost_ht_cents,0)<=0 and
          case when i.product_id is not null then p.reference_price_validation_id is null
          else i.source_metadata @> '{"article_to_choose":true}' or
            coalesce(i.source_metadata->>'supply_reason','') not in ('third','included','zero') end),
        ('temps manquant', not labor.has_time and (i.cost_type='labor' or
          coalesce(i.source_metadata->>'labor_reason','') not in ('included','zero'))),
        ('métier ou taux manquant', labor.has_time and (r.is_active is not true or coalesce(r.hourly_rate_cents,0)<=0))
      ) as problem(reason,blocked)
      where i.assembly_id in (select t.id from tree t where t.root=a.id) and i.tenant_id=a.tenant_id and problem.blocked
    ) problems order by issue
  ), array(
    select parent.name from public.estimate_assembly_members m
    join public.estimate_assemblies parent on parent.id=m.parent_assembly_id and parent.tenant_id=a.tenant_id
    where m.child_assembly_id=a.id order by parent.name
  )
  from public.estimate_assemblies a where a.id=any(p_ids)
$$;
revoke all on function public.estimate_assembly_review_issues(uuid[]) from public, anon;
grant execute on function public.estimate_assembly_review_issues(uuid[]) to authenticated;

create function private.guard_assembly_review() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op='INSERT' then
    if new.review_state not in ('draft','legacy') then raise exception 'ASSEMBLY_REVIEW_INVALID'; end if;
    new.review_data := '{}';
    return new;
  end if;
  if old.review_state <> 'legacy' and new.review_state='legacy' then
    raise exception 'ASSEMBLY_REVIEW_INVALID';
  end if;
  if new.review_state='validated' then
    if auth.uid() is null or not (new.review_data @> '{"composition":true,"prices":true,"time":true}')
      or exists (select from public.estimate_assembly_review_issues(array[new.id]) where cardinality(issues)>0)
    then raise exception 'ASSEMBLY_REVIEW_INCOMPLETE'; end if;
    new.review_data := new.review_data || jsonb_build_object('by', auth.uid(), 'at', clock_timestamp());
  else
    new.review_data := new.review_data - 'by' - 'at';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_assembly_review() from public, anon, authenticated;
create trigger guard_assembly_review before insert or update of review_state,review_data
  on public.estimate_assemblies for each row execute function private.guard_assembly_review();

-- The existing rollup touches ds_cents after every line/member mutation, even for equal totals.
-- Keep the comment and score, never the old controls. A live parent also needs another review.
create function private.reset_assembly_review() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if new.review_state='legacy' and not exists (
    select from public.estimate_assembly_members m
    join public.estimate_assemblies c on c.id=m.child_assembly_id
    where m.parent_assembly_id=new.id and c.review_state not in ('legacy','validated')
  ) then return new; end if;
  if new.review_state <> 'draft' then new.review_state := 'review'; end if;
  new.review_data := new.review_data - array['composition','prices','time','by','at'];
  return new;
end;
$$;
revoke all on function private.reset_assembly_review() from public, anon, authenticated;
create trigger reset_assembly_review before update of ds_cents,avg_time_hours,unit
  on public.estimate_assemblies for each row execute function private.reset_assembly_review();

create function private.invalidate_parent_assembly_review() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  with recursive ancestors(id) as (
    select m.parent_assembly_id from public.estimate_assembly_members m
    where m.tenant_id=new.tenant_id and m.child_assembly_id=new.id
    union
    select m.parent_assembly_id from public.estimate_assembly_members m
    join ancestors child on child.id=m.child_assembly_id where m.tenant_id=new.tenant_id
  )
  update public.estimate_assemblies a
     set review_state = case when a.review_state='draft' then 'draft' else 'review' end,
         review_data = a.review_data - array['composition','prices','time','by','at']
   where a.tenant_id=new.tenant_id and a.id in (select id from ancestors)
     and (a.review_state <> 'legacy' or new.review_state in ('draft','review'));
  return null;
end;
$$;
revoke all on function private.invalidate_parent_assembly_review() from public, anon, authenticated;
create trigger invalidate_parent_assembly_review after update on public.estimate_assemblies
  for each row when (old.review_state in ('validated','legacy') and new.review_state not in ('legacy','validated'))
  execute function private.invalidate_parent_assembly_review();

-- Subsequent edits to a component under review also clear partial checks up the tree, even at equal cost.
create trigger invalidate_component_review after update of ds_cents,avg_time_hours,unit on public.estimate_assemblies
  for each row when (old.review_state=new.review_state)
  execute function private.invalidate_parent_assembly_review();

create function private.refresh_reviewed_assembly_rates() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare
  target uuid;
begin
  for target in
    with recursive affected(leaf, id) as (
      select i.assembly_id, i.assembly_id from public.estimate_assembly_items i
      where i.tenant_id=new.tenant_id and (
        (tg_table_name='labor_roles' and i.labor_role_id=new.id)
        or (tg_table_name='products' and i.product_id=new.id)
      )
      union
      select child.leaf, m.parent_assembly_id from affected child
      join public.estimate_assembly_members m on m.child_assembly_id=child.id and m.tenant_id=new.tenant_id
    )
    select distinct affected.leaf from affected
    join public.estimate_assemblies a on a.id=affected.id and a.tenant_id=new.tenant_id
    where a.review_state<>'legacy' order by affected.leaf
  loop
    perform public.refresh_estimate_assembly_rollup(target);
  end loop;
  return null;
end;
$$;
revoke all on function private.refresh_reviewed_assembly_rates() from public, anon, authenticated;
create trigger assembly_review_rate_change after update of hourly_rate_cents,is_active on public.labor_roles
  for each row when (old.hourly_rate_cents is distinct from new.hourly_rate_cents or old.is_active is distinct from new.is_active)
  execute function private.refresh_reviewed_assembly_rates();
create trigger assembly_review_product_change after update of reference_price_validation_id,is_active,catalogue_status on public.products
  for each row when (old.reference_price_validation_id is distinct from new.reference_price_validation_id
    or old.is_active is distinct from new.is_active or old.catalogue_status is distinct from new.catalogue_status)
  execute function private.refresh_reviewed_assembly_rates();

-- One transaction for a series. Never sign off a different revision or silently skip an inaccessible row.
create function public.review_estimate_assemblies(p_tenant_id uuid, p_entries jsonb, p_validate boolean)
returns integer language plpgsql security invoker set search_path = '' as $$
declare
  entry record;
  processed integer := 0;
begin
  if auth.uid() is null or p_tenant_id is distinct from public.current_tenant_id()
    or p_entries is null or jsonb_array_length(p_entries) not between 1 and 100 or p_validate is null
    or (not p_validate and jsonb_array_length(p_entries)<>1)
  then raise exception 'ASSEMBLY_REVIEW_INVALID'; end if;
  for entry in select * from jsonb_to_recordset(p_entries)
    as x(id uuid, updated_at timestamptz, checks jsonb, note text, score integer) order by id
  loop
    update public.estimate_assemblies a set
      review_state = case when p_validate then 'validated'
        when a.review_state='draft' and not (entry.checks @> '{"composition":true}' or entry.checks @> '{"prices":true}'
          or entry.checks @> '{"time":true}') then 'draft' else 'review' end,
      review_data = case when jsonb_array_length(p_entries)>1 or not ((p_entries->0) ?| array['note','score']) then a.review_data
        else jsonb_strip_nulls(jsonb_build_object('note',entry.note,'score',entry.score)) end
        || jsonb_build_object('composition',entry.checks @> '{"composition":true}',
                              'prices',entry.checks @> '{"prices":true}', 'time',entry.checks @> '{"time":true}')
    where a.tenant_id=p_tenant_id and a.id=entry.id and a.updated_at=entry.updated_at
      and a.review_state in ('draft','review');
    if not found then raise exception 'ASSEMBLY_REVIEW_STALE'; end if;
    processed := processed+1;
  end loop;
  return processed;
end;
$$;
revoke all on function public.review_estimate_assemblies(uuid,jsonb,boolean) from public, anon;
grant execute on function public.review_estimate_assemblies(uuid,jsonb,boolean) to authenticated;

-- Guard the shared recursive path (editor and takeoff) without copying its price and quantity algorithms.
do $migration$
declare
  definition text := pg_get_functiondef('public.materialize_estimate_assembly_tree(uuid,uuid,uuid,integer,numeric,integer,jsonb)'::regprocedure);
  marker text := 'and (select public.is_tenant_member(assembly.tenant_id));';
begin
  if array_length(string_to_array(definition,marker),1) <> 2 then raise exception 'Unexpected assembly materializer'; end if;
  execute replace(definition,marker,$guard$and (select public.is_tenant_member(assembly.tenant_id)) for share;
  if found and (source_assembly.review_state not in ('legacy','validated') or
    (source_assembly.review_state='validated' and exists (
      select from public.estimate_assembly_review_issues(array[source_assembly.id]) where cardinality(issues)>0
    ))) then
    raise exception 'ASSEMBLY_NOT_VALIDATED' using errcode='22023';
  end if;$guard$);
end;
$migration$;
