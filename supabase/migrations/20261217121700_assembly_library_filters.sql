-- A library search is evaluated before pagination. Quote pickers keep their eligibility rules.
create function public.browse_estimate_assemblies(
  p_search text, p_filters jsonb, p_offset integer, p_limit integer
) returns setof public.estimate_assemblies
language sql stable security invoker set search_path = '' as $$
  with recursive query as (
    select public.current_tenant_id() as tenant, lower(trim(coalesce(p_search,''))) as term,
      coalesce(p_filters->>'mode','name') as mode
  ), component_hits(id) as (
    select i.assembly_id from public.estimate_assembly_items i cross join query q
      where q.mode='all' and q.term<>'' and i.tenant_id=q.tenant
        and strpos(lower(i.title),q.term)>0
    union
    select m.parent_assembly_id from public.estimate_assembly_members m
      join public.estimate_assemblies child on child.id=m.child_assembly_id and child.tenant_id=m.tenant_id
      cross join query q
      where q.mode='all' and q.term<>'' and m.tenant_id=q.tenant
        and (strpos(lower(child.name),q.term)>0 or strpos(lower(child.reference_code),q.term)>0)
    union
    select m.parent_assembly_id from component_hits h
      join public.estimate_assembly_members m on m.child_assembly_id=h.id
      where m.tenant_id=(select tenant from query)
  )
  select a.* from public.estimate_assemblies a cross join query q
  cross join lateral (select case
    when q.term='' or lower(a.name)=q.term then 0
    when starts_with(lower(a.name),q.term) then 1
    when strpos(lower(a.name),q.term)>0 then 2
    when q.mode in ('code','all') and strpos(lower(a.reference_code),q.term)>0 then 3
    when q.mode='all' and strpos(lower(a.description),q.term)>0 then 4
    when q.mode='all' and a.id in (select id from component_hits) then 5
    end as priority) ranked
  where a.tenant_id=q.tenant and ranked.priority is not null
    and (not (p_filters ? 'states') or (p_filters->'states') ? a.review_state)
    and (not (p_filters ? 'name') or strpos(lower(a.name),lower(p_filters->>'name'))>0)
    and (not (p_filters ? 'code') or strpos(lower(a.reference_code),lower(p_filters->>'code'))>0)
    and (not (p_filters ? 'unit') or lower(a.unit)=lower(p_filters->>'unit'))
    and (not (p_filters ? 'description') or strpos(lower(a.description),lower(p_filters->>'description'))>0)
    and (not (p_filters ? 'score') or coalesce(a.review_data->>'score','none')=p_filters->>'score')
    and (not (p_filters ? 'note') or strpos(lower(a.review_data->>'note'),lower(p_filters->>'note'))>0)
    and (not (p_filters ? 'checks') or
      ((a.review_data @> '{"composition":true}')::int + (a.review_data @> '{"prices":true}')::int +
        (a.review_data @> '{"time":true}')::int)::text=p_filters->>'checks')
    and (not (p_filters ? 'min') or a.ds_cents >= (p_filters->>'min')::numeric*100)
    and (not (p_filters ? 'max') or a.ds_cents <= (p_filters->>'max')::numeric*100)
    and (not (p_filters ? 'from') or a.created_at >= (p_filters->>'from')::timestamptz)
    and (not (p_filters ? 'until') or a.created_at < (p_filters->>'until')::timestamptz)
    and (not (p_filters ? 'content') or case p_filters->>'content'
      when 'articles' then exists (select from public.estimate_assembly_items i where i.assembly_id=a.id)
      when 'kits' then exists (select from public.estimate_assembly_members m where m.parent_assembly_id=a.id)
      when 'empty' then not exists (select from public.estimate_assembly_items i where i.assembly_id=a.id)
        and not exists (select from public.estimate_assembly_members m where m.parent_assembly_id=a.id)
      else false end)
  order by ranked.priority, a.updated_at desc, a.id
  limit least(greatest(p_limit,1),100)+1 offset greatest(p_offset,0)
$$;
revoke all on function public.browse_estimate_assemblies(text,jsonb,integer,integer) from public, anon;
grant execute on function public.browse_estimate_assemblies(text,jsonb,integer,integer) to authenticated;

-- Reopen historical kits. The existing triggers invalidate dependent parents and update
-- revision timestamps. Independent approvals, notes and estimate snapshots are untouched.
update public.estimate_assemblies set review_state='review' where review_state='legacy';
