-- A planning worksheet. Orders, accepted estimates and accounting documents remain independent.
create table public.finance_plans (
  tenant_id uuid primary key references public.tenants(id) on delete cascade,
  revision uuid not null default gen_random_uuid(),
  updated_at timestamptz not null default now(),
  updated_by uuid not null,
  plan jsonb not null check (
    jsonb_typeof(plan) = 'object'
    and plan @> '{"version": 1}'
    and plan ?& array['company','jobs','flows','invoices','guarantees']
    and jsonb_typeof(plan->'company') = 'object'
    and jsonb_typeof(plan->'jobs') = 'array'
    and jsonb_typeof(plan->'flows') = 'array'
    and jsonb_typeof(plan->'invoices') = 'array'
    and jsonb_typeof(plan->'guarantees') = 'array'
    and octet_length(plan::text) <= 750000
  )
);

alter table public.finance_plans enable row level security;
revoke all on public.finance_plans from public, anon, authenticated, service_role;
grant select on public.finance_plans to authenticated;

-- An administrator outside the current company has no implicit financial access.
create policy finance_plan_read on public.finance_plans for select to authenticated
  using (
    tenant_id = (select public.current_tenant_id())
    and exists (
      select 1 from public.tenant_memberships m
      where m.tenant_id = finance_plans.tenant_id and m.user_id = (select auth.uid())
        and m.role in ('director','admin')
    )
  );

-- Only the server action may submit its validated worksheet. Check membership again
-- at the write boundary, including the active company, then compare and swap.
create function public.save_finance_plan(
  p_tenant uuid, p_actor uuid, p_plan jsonb, p_expected uuid default null
) returns table(saved_revision uuid, saved_at timestamptz)
language plpgsql security definer set search_path = '' as $$
declare
  member record;
begin
  select m.tenant_id, m.role into member
  from public.tenant_memberships m join public.tenants t on t.id = m.tenant_id
  where m.user_id = p_actor and t.is_active
  order by m.is_default desc, m.created_at asc
  limit 1 for share of m, t;
  if not found or p_tenant is distinct from member.tenant_id or member.role not in ('director','admin') then
    raise exception 'FINANCE_ACCESS_DENIED' using errcode = '42501';
  end if;
  if p_expected is null then
    return query insert into public.finance_plans (tenant_id, plan, updated_by)
      values (p_tenant, p_plan, p_actor)
      on conflict (tenant_id) do nothing returning revision, updated_at;
  else
    return query update public.finance_plans set plan = p_plan, updated_by = p_actor,
        updated_at = clock_timestamp(), revision = gen_random_uuid()
      where tenant_id = p_tenant and revision = p_expected returning revision, updated_at;
  end if;
end;
$$;
revoke all on function public.save_finance_plan(uuid,uuid,jsonb,uuid) from public, anon, authenticated;
grant execute on function public.save_finance_plan(uuid,uuid,jsonb,uuid) to service_role;
