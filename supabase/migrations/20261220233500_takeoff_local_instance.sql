-- A Mac may serve several local checkouts. Route at admission, before the next
-- poll can see the work. Neither the payment identity nor the Mac's slot changes.
begin;
set local lock_timeout = '5s';

create table private.takeoff_instance_routes (
  request_id uuid unique references public.takeoff_launch_requests(id) on delete cascade,
  job_id uuid unique references public.takeoff_jobs(id) on delete cascade,
  instance text not null check (instance ~ '^[0-9a-f]{64}$'),
  check (num_nonnulls(request_id, job_id) = 1)
);
alter table private.takeoff_instance_routes enable row level security;
revoke all on private.takeoff_instance_routes from public, anon, authenticated, service_role;

-- The server supplies a hash of checkout and listening port only for a local
-- stack. Never trust a browser-supplied header to route an automatic launch.
create function private.takeoff_local_instance() returns text
language sql stable set search_path = '' as $$
  select case when current_setting('role') = 'service_role' then
    nullif(current_setting('request.headers',true),'')::jsonb ->> 'x-mergeone-instance' end
$$;

create function private.route_takeoff_request() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  origin text := private.takeoff_local_instance();
begin
  -- A fresh mandate is a new explicit gesture. A poll, lease renewal, receipt
  -- replay or terminal state transition cannot change an existing route.
  if new.execution_host_id is not null and new.state = 'evaluating' and origin is not null then
    insert into private.takeoff_instance_routes(request_id, instance) values(new.id, origin)
      on conflict (request_id) do update set instance = excluded.instance;
  end if;
  return new;
end;
$$;
create trigger route_takeoff_request_insert after insert on public.takeoff_launch_requests
  for each row execute function private.route_takeoff_request();
create trigger route_takeoff_request_mandate after update of mandate_revision on public.takeoff_launch_requests
  for each row when (new.mandate_revision is distinct from old.mandate_revision)
  execute function private.route_takeoff_request();

create function private.route_takeoff_job() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  origin text := private.takeoff_local_instance();
  expected text;
begin
  if tg_op = 'UPDATE' then
    -- Only a creator's explicit resubmission (RLS + compare-and-set) moves
    -- this job. The automatic failed -> processing path keeps its route.
    if current_setting('role') = 'authenticated' and auth.uid() = new.created_by then
      origin := nullif(current_setting('request.headers',true),'')::jsonb ->> 'x-mergeone-instance';
      if origin is not null then
        insert into private.takeoff_instance_routes(job_id, instance) values(new.id, origin)
          on conflict (job_id) do update set instance = excluded.instance;
      end if;
    end if;
    return new;
  end if;
  -- The older version-based RPC runs under the creator's RLS. Only that
  -- creator can narrow dispatch of their own new job, never pick up work.
  if new.launch_request_id is null and current_setting('role') = 'authenticated'
     and new.created_by = auth.uid() and current_setting('mergeone.takeoff_admission_job', true) = new.id::text then
    origin := nullif(current_setting('request.headers',true),'')::jsonb ->> 'x-mergeone-instance';
  end if;
  select instance into expected from private.takeoff_instance_routes where request_id = new.launch_request_id;
  if expected is not null and origin is distinct from expected then
    raise exception 'TAKEOFF_INSTANCE_MISMATCH';
  end if;
  if origin is not null then
    insert into private.takeoff_instance_routes(job_id, instance) values(new.id, origin);
  end if;
  return new;
end;
$$;
create trigger route_takeoff_job after insert on public.takeoff_jobs
  for each row when (new.execution_provider = 'chatgpt_local')
  execute function private.route_takeoff_job();

create trigger route_takeoff_resubmission after update of status on public.takeoff_jobs
  for each row when (new.execution_provider = 'chatgpt_local' and new.status='pending'
    and old.status in ('failed','canceled'))
  execute function private.route_takeoff_job();

-- Legacy and hosted jobs have no route. A process lacking the header can never
-- take a routed job, even if it runs an older dispatcher or knows the job id.
create function private.takeoff_request_here(target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select from private.takeoff_instance_routes
    where request_id = target and instance is distinct from private.takeoff_local_instance())
$$;
create function private.takeoff_job_here(target uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select not exists (select from private.takeoff_instance_routes
    where job_id = target and instance is distinct from private.takeoff_local_instance())
$$;
revoke all on function private.takeoff_local_instance(), private.route_takeoff_request(),
  private.route_takeoff_job(), private.takeoff_request_here(uuid), private.takeoff_job_here(uuid)
  from public, anon, authenticated, service_role;

-- Keep the existing admission, budget, module and lease checks. Filter before
-- LIMIT/SKIP LOCKED (no head-of-line blocking), and again in the atomic claim.
-- Both payment wrappers call these same routines. Assert each edit exactly.
do $migration$
declare
  edit record;
  body text;
begin
  for edit in select * from (values
    ('public.claim_takeoff_launch_evaluations(text,uuid,integer,boolean)'::regprocedure,
      'r.execution_host_id = p_host_id', 'private.takeoff_request_here(r.id)', 1),
    ('public.dispatch_next_takeoff_host_job(text,boolean)'::regprocedure,
      'j.execution_host_id = p_host_id', 'private.takeoff_job_here(j.id)', 2),
    ('public.claim_observed_local_takeoff_job(uuid,uuid,text,timestamptz,uuid,timestamptz,text,text,text,integer)'::regprocedure,
      'j.id = p_job_id and j.tenant_id = p_tenant_id', 'private.takeoff_job_here(j.id)', 1),
    ('public.claim_local_takeoff_job(uuid,uuid,text,timestamptz,uuid,timestamptz,text,text)'::regprocedure,
      'j.execution_host_id = p_host_id', 'private.takeoff_job_here(j.id)', 1)
  ) as patches(target, anchor, predicate, occurrences)
  loop
    body := pg_get_functiondef(edit.target);
    if cardinality(string_to_array(body,edit.anchor)) <> edit.occurrences + 1 then
      raise exception 'Unexpected takeoff queue definition for %', edit.target;
    end if;
    execute replace(body, edit.anchor, edit.anchor || ' and ' || edit.predicate);
  end loop;
end;
$migration$;
commit;
