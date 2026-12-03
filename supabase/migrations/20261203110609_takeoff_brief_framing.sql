-- The confirmation reserves an asynchronous request. Keep the approved settings
-- on that request so a later edit to the affaire's draft cannot change them.
begin;

alter table public.takeoff_launch_requests add column brief_framing jsonb
  check (brief_framing is null or jsonb_typeof(brief_framing) = 'object');

create function public.confirm_affaire_brief_framing(
  p_tenant_id uuid, p_project_id uuid, p_actor uuid, p_expected_updated_at timestamptz,
  p_plans jsonb, p_framing jsonb, p_notice text,
  p_host text default null, p_selection jsonb default null, p_blocked_reason text default null,
  p_module_default boolean default false, p_actor_claims jsonb default null
) returns table (outcome text, brief_updated_at timestamptz, request_id uuid, state text, reason_code text, payer_id uuid)
language plpgsql security invoker set search_path = '' as $$
declare
  confirmed record;
begin
  if jsonb_typeof(p_plans) is distinct from 'object'
    or (p_plans = '{}'::jsonb) <> (p_framing is null)
    or (p_framing is not null and (jsonb_typeof(p_framing) <> 'object'
      or jsonb_typeof(p_framing->'objective') is null or jsonb_typeof(p_framing->'objective') = 'null'
      or jsonb_typeof(p_framing->'conventions') is distinct from 'object')) then
    raise exception 'TAKEOFF_BRIEF_FRAMING_REQUIRED' using errcode = '22023';
  end if;

  select * into confirmed
  from public.confirm_affaire_brief_plan_choice(p_tenant_id, p_project_id, p_actor,
    p_expected_updated_at, p_plans, p_notice, p_host, p_selection, p_blocked_reason, p_module_default, p_actor_claims);

  if p_framing is not null and confirmed.request_id is not null then
    if confirmed.outcome = 'confirmed' then
      update public.takeoff_launch_requests r set brief_framing = p_framing
      where r.id = confirmed.request_id and r.tenant_id = p_tenant_id and r.project_id = p_project_id
        and r.origin = 'automatic' and r.admitted_at is null and r.selected_plans <> '{}'::jsonb;
    elsif confirmed.outcome = 'replayed' and exists (
      select 1 from public.takeoff_launch_requests r where r.id = confirmed.request_id
        and r.tenant_id = p_tenant_id and r.project_id = p_project_id
        and r.brief_framing is distinct from p_framing
    ) then
      raise exception 'TAKEOFF_BRIEF_FRAMING_CHANGED' using errcode = '22023';
    end if;
  end if;

  return query select confirmed.outcome, confirmed.brief_updated_at, confirmed.request_id,
    confirmed.state, confirmed.reason_code, confirmed.payer_id;
end;
$$;

revoke all on function public.confirm_affaire_brief_framing(uuid,uuid,uuid,timestamptz,jsonb,jsonb,text,text,jsonb,text,boolean,jsonb)
  from public,anon,authenticated;
grant execute on function public.confirm_affaire_brief_framing(uuid,uuid,uuid,timestamptz,jsonb,jsonb,text,text,jsonb,text,boolean,jsonb)
  to service_role;

commit;
