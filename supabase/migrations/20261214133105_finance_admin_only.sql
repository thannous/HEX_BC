-- Finance is under review. Restrict reads and submissions to the active tenant admin.
alter policy finance_plan_read on public.finance_plans
  using (
    tenant_id = (select public.current_tenant_id())
    and exists (
      select 1 from public.tenant_memberships m
      where m.tenant_id = finance_plans.tenant_id and m.user_id = (select auth.uid())
        and m.role = 'admin'
    )
  );

-- Only the server action may submit its validated worksheet. Check membership again
-- at the write boundary, including the active company, then compare and swap.
create or replace function public.save_finance_plan(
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
  if not found or p_tenant is distinct from member.tenant_id or member.role is distinct from 'admin' then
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

-- Global administration alone does not grant access to financial counters.
create or replace function public.read_document_naming(p_tenant_id uuid)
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
      where tenant_id=p_tenant_id and year_number=calendar_year
        and (nature not in ('SIT','FAC','AVO') or exists (
          select 1 from public.tenant_memberships m
          where m.user_id=auth.uid() and m.tenant_id=p_tenant_id and m.role='admin'
        ))),'{}'::jsonb));
end;
$$;
