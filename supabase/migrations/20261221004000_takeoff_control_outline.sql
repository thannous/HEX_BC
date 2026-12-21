-- A rejected control leaves a private, read-only outline. Never persist its rows as result items.
begin;
create table private.takeoff_outline_stops (
  job_id uuid primary key references public.takeoff_jobs(id) on delete cascade,
  snapshot jsonb not null
);
alter table private.takeoff_outline_stops enable row level security;
revoke all on private.takeoff_outline_stops from public,anon,authenticated,service_role;

-- Capture the projection under the same row lock as retirement of the worker lease.
create function private.save_takeoff_control_outline() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op='INSERT' then
    -- Same sealed predecessor as inherit_takeoff_reading_checkpoints. Keep the last projection
    -- available while waiting for the worker, even if it is interrupted before replay.
    insert into private.takeoff_outline_stops(job_id,snapshot)
      select new.id,s.snapshot from private.takeoff_outline_stops s join public.takeoff_jobs j on j.id=s.job_id
      where j.id=(new.preparation_snapshot#>>'{plan_reading_choices,resumeFrom,jobId}')::uuid
        and j.tenant_id=new.tenant_id and j.project_id=new.project_id and j.created_by=new.created_by
        and j.plan_set_id=new.plan_set_id and j.launch_unit_key=new.launch_unit_key and j.status='failed'
        and j.preparation_snapshot->'preparation_revision'=new.preparation_snapshot->'preparation_revision';
  elsif old.status='processing' and new.status='failed' and new.launch_unit_key like 'plan:%'
     and new.preparation_snapshot#>>'{preparation,measurement_method,kind}'='automatic' then
    insert into private.takeoff_outline_stops(job_id,snapshot)
      select job_id,snapshot from private.takeoff_outline_previews
      where job_id=new.id and (old.reading_progress->>'stage'='checking'
        or snapshot->'rows' @> '[{"stage":"first"}]'::jsonb
        or (new.error_code='TAKEOFF_LEVEL_C_INVALID_SCHEMA' and snapshot ? 'dialogue'))
      on conflict (job_id) do update set snapshot=excluded.snapshot;
  elsif new.status in ('completed','applied') then
    delete from private.takeoff_outline_stops where job_id=new.id;
  end if;
  return new;
end;
$$;
revoke all on function private.save_takeoff_control_outline() from public,anon,authenticated,service_role;
create trigger inherit_takeoff_control_outline after insert on public.takeoff_jobs
for each row when (new.launch_request_id is not null and new.launch_unit_key like 'plan:%'
  and new.preparation_snapshot#>'{plan_reading_choices,resumeFrom}' is not null)
execute function private.save_takeoff_control_outline();
-- BEFORE the AFTER trigger which clears the preview and retires the transient conversation.
create trigger save_takeoff_control_outline before update of status on public.takeoff_jobs
for each row when (old.status is distinct from new.status and new.status in ('failed','completed','applied'))
execute function private.save_takeoff_control_outline();

-- Only retry a failed unit in place, never mix different orders, revisions, actors or plan versions.
-- Existing independent drafts remain addressable. Explicit attachments take priority over retries.
create view private.takeoff_outline_edges as
  select tenant_id,project_id,request_id,target_id,null::uuid as replaced_job from private.takeoff_outline_links
  union all
  select r.tenant_id,r.project_id,r.id,p.id,prev.id
    from public.takeoff_launch_requests r
    join public.takeoff_jobs j on j.launch_request_id=r.id and j.project_id=r.project_id and j.tenant_id=r.tenant_id
    join public.takeoff_jobs prev on prev.id=coalesce((j.preparation_snapshot#>>'{plan_reading_choices,resumeFrom,jobId}')::uuid,r.predecessor_job_id)
      and prev.launch_unit_key=j.launch_unit_key
      and prev.tenant_id=r.tenant_id and prev.project_id=r.project_id and prev.plan_set_id=j.plan_set_id
      and prev.created_by=j.created_by and prev.status='failed' and prev.analysis_outcome='failure'
      and prev.preparation_snapshot->'preparation_revision'=j.preparation_snapshot->'preparation_revision'
    join public.takeoff_launch_requests p on p.id=prev.launch_request_id
      and p.tenant_id=r.tenant_id and p.project_id=r.project_id
      and p.item_list_revision_id is not distinct from r.item_list_revision_id
    where r.intent='reread_plans' and j.launch_unit_key like 'plan:%' and p.id<>r.id
      and jsonb_array_length(r.manifest->'plans')=1
      and (j.preparation_snapshot#>'{plan_reading_choices,resumeFrom}' is not null or (
        -- Historical failed controls with no recoverable preview. Same sealed PDF, pages and objective.
        prev.error_code='TAKEOFF_LEVEL_C_INVALID_SCHEMA' and not exists(select from private.takeoff_outline_stops s where s.job_id=prev.id)
        and r.item_list_revision_id is null and j.preparation_snapshot#>>'{preparation,measurement_method,kind}'='automatic'
        and (coalesce(prev.preparation_snapshot#>>'{plan_reading_choices,instruction}','')=
          coalesce(j.preparation_snapshot#>>'{plan_reading_choices,instruction}','')
          -- Legacy first attempts predate recovery. They have no reading or decisions to overwrite.
          or (prev.preparation_snapshot->'plan_reading_choices' is null
            and not exists(select from private.takeoff_reading_checkpoints c where c.job_id=prev.id)
            and not exists(select from private.takeoff_outline_dialogues d where d.job_id=prev.id)))
        and prev.preparation_snapshot#>'{preparation,objective}'=j.preparation_snapshot#>'{preparation,objective}'
        and prev.preparation_snapshot#>'{preparation,measurement_method}'=j.preparation_snapshot#>'{preparation,measurement_method}'
        and exists(select from jsonb_array_elements(p.manifest->'plans') plan
          where plan->>'plan_file_id'=r.manifest#>>'{plans,0,plan_file_id}'
            and plan->>'logical_id'=r.manifest#>>'{plans,0,logical_id}'
            and plan->>'content_sha256'=r.manifest#>>'{plans,0,content_sha256}'
            and plan->'pages' is not distinct from r.manifest#>'{plans,0,pages}')))
      and not exists(select from private.takeoff_outline_links l where l.request_id=r.id)
      and not exists(select from private.takeoff_outline_drafts d where d.target_id=r.id and d.tenant_id=r.tenant_id and d.project_id=r.project_id);
revoke all on private.takeoff_outline_edges from public,anon,authenticated,service_role;

create function private.takeoff_outline_root(t uuid, p uuid, member uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  with recursive parents(id) as (
    select member union
    select e.target_id from private.takeoff_outline_edges e join parents on parents.id=e.request_id
    where e.tenant_id=t and e.project_id=p
  )
  select id from parents where not exists(select from private.takeoff_outline_edges e
    where e.tenant_id=t and e.project_id=p and e.request_id=parents.id)
$$;
revoke all on function private.takeoff_outline_root(uuid,uuid,uuid) from public,anon,authenticated,service_role;

create view private.takeoff_pending_control_outlines as
  select j.id,j.tenant_id,j.project_id,j.launch_request_id,s.snapshot
    from private.takeoff_outline_stops s join public.takeoff_jobs j on j.id=s.job_id
    where j.status not in ('completed','applied')
      and not exists(select from private.takeoff_outline_previews v where v.job_id=j.id
        and j.status='processing' and j.processing_lease_expires_at>now())
      and not exists(select from private.takeoff_outline_edges e where e.replaced_job=j.id);
revoke all on private.takeoff_pending_control_outlines from public,anon,authenticated,service_role;

create view private.takeoff_outline_messages as
  select m.job_id,m.tenant_id,m.project_id,j.launch_request_id,m.body from private.takeoff_outline_dialogues m
    join public.takeoff_jobs j on j.id=m.job_id and j.tenant_id=m.tenant_id and j.project_id=m.project_id
    where j.status in ('completed','applied') or (j.status='processing' and j.processing_lease_expires_at>now())
  union all
  select id,tenant_id,project_id,launch_request_id,snapshot->'dialogue'
    from private.takeoff_pending_control_outlines where snapshot ? 'dialogue';
revoke all on private.takeoff_outline_messages from public,anon,authenticated,service_role;

create or replace function public.takeoff_outline_family(p_tenant_id uuid,p_project_id uuid,p_target_id uuid,p_details boolean default false)
returns jsonb language sql stable security definer set search_path = '' as $$
  with recursive root as (
    select private.takeoff_outline_root(p_tenant_id,p_project_id,p_target_id) id
  ), members(id,replaced) as (
    select root.id,null::uuid from root union
    select e.request_id,e.replaced_job from private.takeoff_outline_edges e join members on e.target_id=members.id
      where e.tenant_id=p_tenant_id and e.project_id=p_project_id
  )
  select jsonb_build_object('id',root.id,'kind',case when d.job_id is not null then 'job' else 'request' end,
    'children',(select jsonb_agg(id) from members where id<>root.id),
    'replaced',(select jsonb_agg(replaced) from members where replaced is not null),
    'stops',case when p_details then (select jsonb_object_agg(s.id,s.snapshot-'dialogue')
      from private.takeoff_pending_control_outlines s
      where s.tenant_id=p_tenant_id and s.project_id=p_project_id and s.launch_request_id in (select id from members)) end,
    'messages',case when p_details then (select jsonb_object_agg(m.job_id,m.body)
      from private.takeoff_outline_messages m where m.tenant_id=p_tenant_id and m.project_id=p_project_id
        and coalesce(m.launch_request_id,m.job_id) in (select id from members)) end)
    from root left join private.takeoff_outline_drafts d on d.target_id=root.id and d.tenant_id=p_tenant_id and d.project_id=p_project_id
$$;

create or replace function public.takeoff_outline_alerts(p_tenant_id uuid,p_actor uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  with source as materialized (
    select m.*,private.takeoff_outline_root(m.tenant_id,m.project_id,coalesce(m.launch_request_id,m.job_id)) as root
    from private.takeoff_outline_messages m where m.tenant_id=p_tenant_id
      and private.takeoff_item_list_writer(m.tenant_id,m.project_id,p_actor)
      and jsonb_array_length(m.body->'questions')>0
  )
  select jsonb_agg(jsonb_build_object('projectId',project_id,'name',name,'target',jsonb_build_object('kind',kind,'id',target_id),
    'key',question_key) order by project_id,target_id,question_key)
  from (
    select distinct m.project_id, p.name, m.root target_id,
      case when d.job_id is not null or m.launch_request_id is null then 'job' else 'request' end kind, q->>'key' question_key
    from source m join public.estimate_projects p on p.tenant_id=m.tenant_id and p.id=m.project_id
    left join private.takeoff_outline_drafts d on d.tenant_id=m.tenant_id and d.project_id=m.project_id and d.target_id=m.root
    cross join lateral jsonb_array_elements(m.body->'questions') q
    where not exists(select from jsonb_array_elements(d.outline->'answers') a where a->>'key'=q->>'key')
  ) pending
$$;
revoke all on function public.takeoff_outline_family(uuid,uuid,uuid,boolean),public.takeoff_outline_alerts(uuid,uuid) from public,anon,authenticated;
grant execute on function public.takeoff_outline_family(uuid,uuid,uuid,boolean),public.takeoff_outline_alerts(uuid,uuid) to service_role;
commit;
