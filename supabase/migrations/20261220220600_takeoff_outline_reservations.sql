begin;
-- Each gesture gets an immutable address. A second operator can prepare the same plan without
-- replacing the first operator's intent between payment confirmation and the launch transaction.
create table private.takeoff_outline_reservations (
  tenant_id uuid not null,
  project_id uuid not null,
  intent_key uuid not null,
  target_id uuid not null,
  actor uuid not null,
  plan jsonb not null,
  primary key (tenant_id, project_id, intent_key),
  foreign key (tenant_id,project_id,target_id) references private.takeoff_outline_drafts on delete cascade
);
revoke all on private.takeoff_outline_reservations from public,anon,authenticated,service_role;

create function private.reserve_takeoff_outline_command() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  candidate jsonb;
  saved private.takeoff_outline_reservations%rowtype;
begin
  if tg_op='UPDATE' and old.outline->'plans' is not distinct from new.outline->'plans' then return new; end if;
  for candidate in select value from jsonb_array_elements(new.outline->'plans') where value ? 'intent' loop
    if tg_op='UPDATE' and old.outline->'plans' @> jsonb_build_array(candidate) then continue; end if;
    perform private.lock_takeoff_launch_commands(new.project_id);
    if candidate->>'actor' is distinct from new.edited_by::text or exists (
      select from private.takeoff_launch_commands c where c.tenant_id=new.tenant_id and c.project_id=new.project_id
        and c.intent_key=(candidate->>'intent')::uuid
    ) then raise check_violation using message='TAKEOFF_LAUNCH_INTENT_CONFLICT'; end if;
    insert into private.takeoff_outline_reservations values(new.tenant_id,new.project_id,(candidate->>'intent')::uuid,
      new.target_id,new.edited_by,candidate) on conflict do nothing;
    select * into strict saved from private.takeoff_outline_reservations where tenant_id=new.tenant_id
      and project_id=new.project_id and intent_key=(candidate->>'intent')::uuid;
    if saved.target_id<>new.target_id or saved.actor<>new.edited_by or saved.plan<>candidate then
      raise check_violation using message='TAKEOFF_LAUNCH_INTENT_CONFLICT';
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function private.reserve_takeoff_outline_command() from public,anon,authenticated,service_role;
create trigger reserve_takeoff_outline_command after insert or update on private.takeoff_outline_drafts
for each row execute function private.reserve_takeoff_outline_command();

create or replace function private.link_takeoff_outline_command() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  candidate private.takeoff_outline_reservations%rowtype;
begin
  select * into candidate from private.takeoff_outline_reservations
    where tenant_id=new.tenant_id and project_id=new.project_id and intent_key=new.intent_key;
  if not found then return new; end if;
  if new.created_by<>candidate.actor or not exists (
    select 1 from public.takeoff_launch_requests r join public.takeoff_jobs j on j.launch_request_id=r.id
    join private.takeoff_outline_drafts d on d.tenant_id=r.tenant_id and d.project_id=r.project_id and d.target_id=candidate.target_id
    left join public.takeoff_launch_requests parent on parent.id=d.request_id
    where r.tenant_id=new.tenant_id and r.project_id=new.project_id and r.id=new.request_id
      and r.item_list_revision_id is not distinct from parent.item_list_revision_id
      and j.id=new.job_id and j.launch_unit_key='plan:'||(candidate.plan->>'file')
      and jsonb_array_length(r.manifest->'plans')=1
      and r.manifest#>>'{plans,0,content_sha256}'=candidate.plan->>'digest'
      and r.manifest#>>'{plans,0,logical_id}'=candidate.plan->>'logical'
      and r.manifest#>>'{plans,0,plan_file_id}'=candidate.plan->>'file'
  ) then raise check_violation using message='TAKEOFF_LAUNCH_SEAL_INVALID'; end if;
  insert into private.takeoff_outline_links values(new.tenant_id,new.project_id,candidate.target_id,
    new.request_id,(candidate.plan->>'file')::uuid);
  return new;
end;
$$;

-- Include this viewer's pending questions in the tenant marker already read by the dashboard.
-- Only a digest is exposed to the member. Content is read through the authorised application.
create function public.takeoff_outline_marker(t public.tenants) returns text
language sql stable security definer set search_path = '' as $$
  select encode(sha256(convert_to(public.takeoff_outline_alerts(t.id,auth.uid())::text,'UTF8')),'hex')
$$;
revoke all on function public.takeoff_outline_marker(public.tenants) from public,anon,authenticated,service_role;
grant execute on function public.takeoff_outline_marker(public.tenants) to authenticated;
commit;
