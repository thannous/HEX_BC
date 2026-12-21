-- Intermediate readings are private. Only the worker with the current lease can read their contents.
begin;
create table private.takeoff_reading_checkpoints (
  job_id uuid not null references public.takeoff_jobs(id) on delete cascade,
  position integer not null check (position >= 0),
  total integer not null check (total between 1 and 4000 and position < total),
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  answer jsonb not null check (jsonb_typeof(answer) = 'object' and octet_length(answer::text) <= 8388608),
  primary key (job_id, position)
);
alter table private.takeoff_reading_checkpoints enable row level security;
revoke all on private.takeoff_reading_checkpoints from public, anon, authenticated, service_role;

-- Copy the prefix atomically with admission. If the new host stops before its first read,
-- the new job still owns the prefix. Every answer is checked against the new inputs on read.
create function private.inherit_takeoff_reading_checkpoints() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  resume jsonb := new.preparation_snapshot#>'{plan_reading_choices,resumeFrom}';
  inherited integer;
begin
  insert into private.takeoff_reading_checkpoints(job_id,position,total,fingerprint,answer)
    select new.id,c.position,c.total,c.fingerprint,c.answer
    from private.takeoff_reading_checkpoints c join public.takeoff_jobs prior on prior.id=c.job_id
    where c.job_id=(resume->>'jobId')::uuid and prior.tenant_id=new.tenant_id
      and prior.project_id=new.project_id and prior.created_by=new.created_by
      and prior.plan_set_id=new.plan_set_id and prior.launch_unit_key=new.launch_unit_key
      and prior.status='failed' and prior.analysis_outcome='failure'
      and prior.preparation_snapshot->'preparation_revision'=new.preparation_snapshot->'preparation_revision'
      and c.total=(resume->>'total')::int and c.position < (resume->>'calls')::int;
  get diagnostics inherited = row_count;
  if inherited=0 or inherited is distinct from (resume->>'calls')::int then
    raise exception 'TAKEOFF_READING_UNAVAILABLE';
  end if;
  return new;
end;
$$;
revoke all on function private.inherit_takeoff_reading_checkpoints() from public,anon,authenticated,service_role;
create trigger inherit_takeoff_reading_checkpoints after insert on public.takeoff_jobs
  for each row when (new.launch_request_id is not null and new.launch_unit_key like 'plan:%'
    and new.preparation_snapshot#>'{plan_reading_choices,resumeFrom}' is not null)
  execute function private.inherit_takeoff_reading_checkpoints();

-- Store one validated call at a time. Never replace a measurement underneath an existing control.
create function public.takeoff_reading_checkpoint(p_tenant_id uuid, p_job_id uuid, p_lease uuid,
  p_position int, p_total int, p_fingerprint text, p_answer jsonb default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  j public.takeoff_jobs%rowtype;
  saved private.takeoff_reading_checkpoints%rowtype;
begin
  select * into j from public.takeoff_jobs
    where tenant_id=p_tenant_id and id=p_job_id and status='processing'
      and processing_lease_token=p_lease and launch_unit_key like 'plan:%'
      and created_by is not null and launch_request_id is not null
    for update;
  if not found or j.processing_lease_expires_at is null or j.processing_lease_expires_at <= clock_timestamp()
    then raise exception 'TAKEOFF_READING_LEASE_REQUIRED'; end if;
  select * into saved from private.takeoff_reading_checkpoints
    where job_id=j.id and position=p_position;
  if saved.job_id is not null then
    if saved.fingerprint is distinct from p_fingerprint or saved.total is distinct from p_total
      then raise exception 'TAKEOFF_READING_CHANGED'; end if;
    if p_answer is null then return saved.answer; end if;
    if saved.answer is distinct from p_answer then raise exception 'TAKEOFF_READING_CHANGED'; end if;
    return 'true'::jsonb;
  end if;
  if p_answer is null then return null; end if;
  if p_position > 0 and not exists (select from private.takeoff_reading_checkpoints
    where job_id=j.id and position=p_position-1 and total=p_total)
    then raise exception 'TAKEOFF_READING_GAP'; end if;
  insert into private.takeoff_reading_checkpoints values(j.id,p_position,p_total,p_fingerprint,p_answer);
  return 'true'::jsonb;
end;
$$;
revoke all on function public.takeoff_reading_checkpoint(uuid,uuid,uuid,int,int,text,jsonb) from public, anon, authenticated;
grant execute on function public.takeoff_reading_checkpoint(uuid,uuid,uuid,int,int,text,jsonb) to service_role;

-- Technical retries keep the same job. Count only its contiguous saved PDF calls
-- before estimating the remaining token budget. The worker must still restore each one.
create function public.takeoff_reading_prefix(p_tenant_id uuid, p_job_id uuid, p_lease uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('calls',count(c.position),'total',max(c.total))
  from public.takeoff_jobs j left join private.takeoff_reading_checkpoints c on c.job_id=j.id
  where j.tenant_id=p_tenant_id and j.id=p_job_id and j.status='processing'
    and j.processing_lease_token=p_lease and j.processing_lease_expires_at>statement_timestamp()
  group by j.id having count(c.position)=0 or (count(c.position)=max(c.position)+1 and min(c.total)=max(c.total))
$$;
revoke all on function public.takeoff_reading_prefix(uuid,uuid,uuid) from public,anon,authenticated;
grant execute on function public.takeoff_reading_prefix(uuid,uuid,uuid) to service_role;

-- The live signal is reset when the lease ends. Keep the last actual step for the failure history.
create table private.takeoff_reading_stops (
  job_id uuid primary key references public.takeoff_jobs(id) on delete cascade,
  stage jsonb not null
);
alter table private.takeoff_reading_stops enable row level security;
revoke all on private.takeoff_reading_stops from public,anon,authenticated,service_role;
create function private.capture_takeoff_reading_stop() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.status='processing' and new.status='failed' and old.reading_progress is not null then
    insert into private.takeoff_reading_stops values(new.id,old.reading_progress)
      on conflict (job_id) do update set stage=excluded.stage;
  elsif new.status <> 'failed' then
    delete from private.takeoff_reading_stops where job_id=new.id;
  end if;
  return new;
end;
$$;
revoke all on function private.capture_takeoff_reading_stop() from public,anon,authenticated,service_role;
create trigger capture_takeoff_reading_stop after update of status on public.takeoff_jobs
  for each row when (old.status is distinct from new.status and (new.status='failed' or old.status='failed'))
  execute function private.capture_takeoff_reading_stop();

-- The server first restricts p_jobs to jobs the member can read. No answers, prompts or fingerprints in the summary.
create function public.takeoff_reading_recovery(p_tenant_id uuid, p_actor uuid, p_jobs uuid[])
returns table(job_id uuid, stopped jsonb, recovery jsonb)
language sql stable security definer set search_path = '' as $$
  select j.id, s.stage, case when c.calls > 0 then jsonb_build_object(
    'planId',substring(j.launch_unit_key from 6),'requestId',j.launch_request_id,
    'revision',j.preparation_snapshot->'preparation_revision','calls',c.calls,'total',c.total,
    'mode',case when r.item_list_revision_id is not null then 'list'
      when j.preparation_snapshot#>>'{preparation,measurement_method,kind}'='automatic' then 'automatic'
      else 'direct' end) end
  from public.takeoff_jobs j
  left join public.takeoff_launch_requests r on r.id=j.launch_request_id and r.tenant_id=j.tenant_id
  left join private.takeoff_reading_stops s on s.job_id=j.id
  left join lateral (
    select count(*) as calls, max(cp.total) as total from private.takeoff_reading_checkpoints cp
    where cp.job_id=j.id and j.created_by=p_actor and j.analysis_outcome='failure'
      and j.launch_unit_key like 'plan:%' and j.error_code is distinct from 'TAKEOFF_PDF_NOT_INTERPRETABLE'
      and exists (select from public.takeoff_preparations p where p.tenant_id=j.tenant_id and p.project_id=j.project_id
        and p.revision=(j.preparation_snapshot->>'preparation_revision')::int)
      and private.takeoff_launch_payer_eligible(j.tenant_id,j.project_id,p_actor)
      and not exists (select from public.takeoff_jobs newer where newer.tenant_id=j.tenant_id
        and newer.project_id=j.project_id and newer.launch_unit_key=j.launch_unit_key
        and (newer.created_at,newer.id) > (j.created_at,j.id))
    having count(*)=max(cp.position)+1 and min(cp.total)=max(cp.total)
  ) c on true
  where j.tenant_id=p_tenant_id and j.id=any(p_jobs) and j.status='failed'
$$;
revoke all on function public.takeoff_reading_recovery(uuid,uuid,uuid[]) from public, anon, authenticated;
grant execute on function public.takeoff_reading_recovery(uuid,uuid,uuid[]) to service_role;

create function private.retire_takeoff_reading_checkpoints() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  delete from private.takeoff_reading_checkpoints where job_id=new.id;
  return new;
end;
$$;
revoke all on function private.retire_takeoff_reading_checkpoints() from public,anon,authenticated,service_role;
create trigger retire_takeoff_reading_checkpoints after update of status on public.takeoff_jobs
  for each row when (new.status in ('completed','applied','canceled') and old.status is distinct from new.status)
  execute function private.retire_takeoff_reading_checkpoints();
commit;
