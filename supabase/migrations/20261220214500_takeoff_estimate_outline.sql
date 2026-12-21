-- A collaborative classification, independent from the sealed order, the measurements and the quote.
begin;

create table private.takeoff_outline_drafts (
  tenant_id uuid not null,
  project_id uuid not null,
  request_id uuid,
  job_id uuid,
  target_id uuid generated always as (coalesce(request_id, job_id)) stored,
  revision integer not null check (revision > 0),
  outline jsonb not null check (jsonb_typeof(outline) = 'object' and octet_length(outline::text) <= 1048576),
  edited_by uuid not null,
  edited_at timestamptz not null default now(),
  primary key (tenant_id, project_id, target_id),
  check (num_nonnulls(request_id, job_id) = 1),
  foreign key (request_id, tenant_id, project_id) references public.takeoff_launch_requests(id, tenant_id, project_id) on delete cascade,
  foreign key (job_id, tenant_id) references public.takeoff_jobs(id, tenant_id) on delete cascade
);
create unlogged table private.takeoff_outline_previews (
  job_id uuid primary key references public.takeoff_jobs(id) on delete cascade,
  snapshot jsonb not null check (jsonb_typeof(snapshot) = 'object' and octet_length(snapshot::text) <= 5242880)
);
revoke all on private.takeoff_outline_drafts, private.takeoff_outline_previews from public, anon, authenticated, service_role;

-- A change of lease or a publication retires the intermediate observations in that very transaction.
create function private.clear_takeoff_outline_preview() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from private.takeoff_outline_previews where job_id = old.id;
  return new;
end;
$$;
revoke all on function private.clear_takeoff_outline_preview() from public, anon, authenticated, service_role;
create trigger clear_takeoff_outline_preview after update of status, processing_lease_token on public.takeoff_jobs
for each row when (old.status = 'processing' and (new.status <> 'processing'
  or old.processing_lease_token is distinct from new.processing_lease_token))
execute function private.clear_takeoff_outline_preview();

-- Server only. Reads follow a member-scoped analysis lookup or a worker's own job.
-- The same lock as lease retirement excludes delayed writes by a replaced worker.
create function public.takeoff_outline_preview(p_tenant_id uuid, p_project_id uuid, p_job_id uuid,
  p_lease uuid default null, p_snapshot jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if p_snapshot is null then
    return (select p.snapshot from private.takeoff_outline_previews p join public.takeoff_jobs j on j.id = p.job_id
      where j.id = p_job_id and j.tenant_id = p_tenant_id and j.project_id = p_project_id and j.status = 'processing'
        and j.processing_lease_token is not null and j.processing_lease_expires_at > clock_timestamp());
  end if;
  perform 1 from public.takeoff_jobs where id = p_job_id and tenant_id = p_tenant_id and project_id = p_project_id
    and status = 'processing' and processing_lease_token = p_lease and processing_lease_expires_at > clock_timestamp()
    for share;
  if not found then return null; end if;
  insert into private.takeoff_outline_previews(job_id, snapshot) values (p_job_id, p_snapshot)
    on conflict (job_id) do update set snapshot = excluded.snapshot;
  return 'true'::jsonb;
end;
$$;

create function public.takeoff_outline_draft(p_tenant_id uuid, p_project_id uuid, p_target_id uuid, p_kind text,
  p_editor uuid default null, p_expected integer default null, p_outline jsonb default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  saved private.takeoff_outline_drafts%rowtype;
begin
  if p_outline is null then
    select * into saved from private.takeoff_outline_drafts
      where tenant_id = p_tenant_id and project_id = p_project_id and target_id = p_target_id
        and ((p_kind = 'request' and request_id is not null) or (p_kind = 'job' and job_id is not null));
    if not found then return null; end if;
    return jsonb_build_object('revision', saved.revision, 'outline', saved.outline);
  end if;
  if p_editor is null or private.takeoff_item_list_writer(p_tenant_id, p_project_id, p_editor) is not true then
    raise insufficient_privilege using message = 'Outline editor required';
  end if;
  if p_kind = 'request' then
    perform 1 from public.takeoff_launch_requests where id = p_target_id and tenant_id = p_tenant_id and project_id = p_project_id;
  elsif p_kind = 'job' then
    perform 1 from public.takeoff_jobs where id = p_target_id and tenant_id = p_tenant_id and project_id = p_project_id
      and launch_request_id is null and execution_provider <> 'hand';
  else
    raise check_violation using message = 'Unknown outline target';
  end if;
  if not found then return null; end if;
  if p_expected = 0 then
    insert into private.takeoff_outline_drafts(tenant_id, project_id, request_id, job_id, revision, outline, edited_by)
      values (p_tenant_id, p_project_id, case when p_kind = 'request' then p_target_id end,
        case when p_kind = 'job' then p_target_id end, 1, p_outline, p_editor)
      on conflict do nothing returning * into saved;
  else
    update private.takeoff_outline_drafts set revision = revision + 1, outline = p_outline, edited_by = p_editor, edited_at = now()
      where tenant_id = p_tenant_id and project_id = p_project_id and target_id = p_target_id and revision = p_expected
        and ((p_kind = 'request' and request_id is not null) or (p_kind = 'job' and job_id is not null))
      returning * into saved;
  end if;
  return to_jsonb(saved.revision);
end;
$$;
revoke all on function public.takeoff_outline_preview(uuid,uuid,uuid,uuid,jsonb),
  public.takeoff_outline_draft(uuid,uuid,uuid,text,uuid,integer,jsonb) from public, anon, authenticated;
grant execute on function public.takeoff_outline_preview(uuid,uuid,uuid,uuid,jsonb),
  public.takeoff_outline_draft(uuid,uuid,uuid,text,uuid,integer,jsonb) to service_role;
commit;
