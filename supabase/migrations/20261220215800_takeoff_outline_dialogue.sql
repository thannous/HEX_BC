-- An extra plan is attached by the receipt of its own authorised, single-plan command.
-- The original preparation, manifest, payment mandates and job sequence stay immutable.
begin;
create table private.takeoff_outline_links (
  tenant_id uuid not null,
  project_id uuid not null,
  target_id uuid not null,
  request_id uuid primary key,
  file_id uuid not null,
  unique (tenant_id, project_id, target_id, file_id),
  foreign key (tenant_id,project_id,target_id) references private.takeoff_outline_drafts on delete cascade,
  foreign key (request_id,tenant_id,project_id) references public.takeoff_launch_requests(id,tenant_id,project_id) on delete cascade
);
create function private.link_takeoff_outline_command() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  candidate record;
begin
  select d.target_id, plan, parent.item_list_revision_id into candidate
  from private.takeoff_outline_drafts d
  left join public.takeoff_launch_requests parent on parent.id=d.request_id
  cross join lateral jsonb_array_elements(d.outline->'plans') plan
  where d.tenant_id=new.tenant_id and d.project_id=new.project_id
    and plan->>'intent'=new.intent_key::text and plan->>'actor'=new.created_by::text
  order by d.edited_at desc limit 1;
  if not found then return new; end if;
  -- Fail closed at admission, including a changed version between confirmation and dispatch.
  if not exists (
    select 1 from public.takeoff_launch_requests r join public.takeoff_jobs j on j.launch_request_id=r.id
    where r.tenant_id=new.tenant_id and r.project_id=new.project_id and r.id=new.request_id
      and r.item_list_revision_id is not distinct from candidate.item_list_revision_id
      and j.id=new.job_id and j.launch_unit_key='plan:'||(candidate.plan->>'file')
      and jsonb_array_length(r.manifest->'plans')=1
      and r.manifest#>>'{plans,0,content_sha256}'=candidate.plan->>'digest'
      and r.manifest#>>'{plans,0,logical_id}'=candidate.plan->>'logical'
  ) then raise check_violation using message='TAKEOFF_LAUNCH_SEAL_INVALID'; end if;
  insert into private.takeoff_outline_links values(new.tenant_id,new.project_id,candidate.target_id,
    new.request_id,(candidate.plan->>'file')::uuid);
  return new;
end;
$$;
create trigger link_takeoff_outline_command after insert on private.takeoff_launch_commands
for each row when (new.answer='admitted') execute function private.link_takeoff_outline_command();

-- Persist only questions and delivery receipts, never the transient measured quantities.
create table private.takeoff_outline_dialogues (
  job_id uuid primary key references public.takeoff_jobs(id) on delete cascade,
  tenant_id uuid not null,
  project_id uuid not null,
  body jsonb not null
);
create index takeoff_outline_dialogues_project on private.takeoff_outline_dialogues(tenant_id,project_id);
create function private.track_takeoff_outline_dialogue() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op='DELETE' then
    if not exists(select from public.takeoff_jobs where id=old.job_id and status in ('completed','applied')) then
      delete from private.takeoff_outline_dialogues where job_id=old.job_id;
    end if;
    return old;
  end if;
  if new.snapshot ? 'dialogue' then
    insert into private.takeoff_outline_dialogues
      select id,tenant_id,project_id,new.snapshot->'dialogue' from public.takeoff_jobs where id=new.job_id
      on conflict(job_id) do update set body=excluded.body;
  else
    delete from private.takeoff_outline_dialogues where job_id=new.job_id;
  end if;
  return new;
end;
$$;
create trigger track_takeoff_outline_dialogue after insert or update or delete on private.takeoff_outline_previews
for each row execute function private.track_takeoff_outline_dialogue();

create function public.takeoff_outline_family(p_tenant_id uuid,p_project_id uuid,p_target_id uuid,p_details boolean default false)
returns jsonb language sql stable security definer set search_path = '' as $$
  with root as (
    select coalesce((select target_id from private.takeoff_outline_links
      where tenant_id=p_tenant_id and project_id=p_project_id and request_id=p_target_id),p_target_id) id
  ), children as (
    select request_id from private.takeoff_outline_links
    where tenant_id=p_tenant_id and project_id=p_project_id and target_id=(select id from root)
  )
  select jsonb_build_object('id',root.id,'kind',case when d.job_id is not null then 'job' else 'request' end,
    'children',(select jsonb_agg(request_id) from children),
    'messages',case when p_details then (select jsonb_object_agg(m.job_id,m.body)
      from private.takeoff_outline_dialogues m join public.takeoff_jobs j on j.id=m.job_id
      where m.tenant_id=p_tenant_id and m.project_id=p_project_id and
        (coalesce(j.launch_request_id,j.id)=root.id or j.launch_request_id in (select request_id from children))
        and (j.status in ('completed','applied') or (j.status='processing' and j.processing_lease_expires_at>now()))) end)
  from root left join private.takeoff_outline_drafts d on d.target_id=root.id and d.tenant_id=p_tenant_id and d.project_id=p_project_id
$$;

-- An opaque pointer is sufficient for the navigation rail. The question itself requires a new member-scoped read.
create function public.takeoff_outline_alerts(p_tenant_id uuid,p_actor uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_agg(jsonb_build_object('projectId',project_id,'name',name,'target',jsonb_build_object('kind',kind,'id',target_id),
    'key',question_key) order by project_id,target_id,question_key)
  from (
    select distinct m.project_id, p.name, coalesce(l.target_id,j.launch_request_id,j.id) target_id,
      case when d.job_id is not null or j.launch_request_id is null then 'job' else 'request' end kind, q->>'key' question_key
    from private.takeoff_outline_dialogues m
    join public.takeoff_jobs j on j.id=m.job_id and m.tenant_id=j.tenant_id and m.project_id=j.project_id
    join public.estimate_projects p on p.tenant_id=m.tenant_id and p.id=m.project_id
    left join private.takeoff_outline_links l on l.request_id=j.launch_request_id
    left join private.takeoff_outline_drafts d on d.tenant_id=m.tenant_id and d.project_id=m.project_id
      and d.target_id=coalesce(l.target_id,j.launch_request_id,j.id)
    cross join lateral jsonb_array_elements(m.body->'questions') q
    where m.tenant_id=p_tenant_id and private.takeoff_item_list_writer(m.tenant_id,m.project_id,p_actor)
      and (j.status in ('completed','applied') or (j.status='processing' and j.processing_lease_expires_at>now()))
      and not exists(select from jsonb_array_elements(d.outline->'answers') a where a->>'key'=q->>'key')
  ) pending
$$;
revoke all on private.takeoff_outline_links, private.takeoff_outline_dialogues from public,anon,authenticated,service_role;
revoke all on function private.track_takeoff_outline_dialogue(),private.link_takeoff_outline_command(),
  public.takeoff_outline_family(uuid,uuid,uuid,boolean),public.takeoff_outline_alerts(uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.takeoff_outline_family(uuid,uuid,uuid,boolean),public.takeoff_outline_alerts(uuid,uuid) to service_role;
commit;
