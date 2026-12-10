-- Optional admission used only by the plan sheet. Old clients retain their original receipts.
begin;
set local lock_timeout = '10s';

create function public.custom_takeoff_plan_command(p_tenant_id uuid, p_project_id uuid, p_actor uuid,
  p_intent_key uuid, p_command jsonb, p_payload jsonb default null)
returns table(outcome text, request_id uuid, job_id uuid)
language plpgsql security definer set search_path = '' as $$
declare
  choices jsonb := p_command->'choices';
  manifest jsonb := p_payload->'p_manifest';
  snapshot jsonb := p_payload->'p_snapshot';
  predecessor uuid := (p_command->>'predecessorJobId')::uuid;
  digest text := private.takeoff_sha256(jsonb_build_array('plan_reading',p_actor,p_command - 'predecessorJobId' - 'expectedPlanRequests'));
  receipt record;
begin
  if not private.takeoff_launch_payer_eligible(p_tenant_id,p_project_id,p_actor) then
    raise exception 'TAKEOFF_LAUNCH_PAYER_INELIGIBLE' using errcode = '42501';
  end if;
  -- Receipt recovery never admits a request, even if the preparation or the latest job changed.
  if p_command is null and p_payload is null then
    return query select case when c.answer = 'admitted' then 'replayed' else 'already_running' end,
      c.request_id, c.job_id from private.takeoff_launch_commands c
      where c.tenant_id=p_tenant_id and c.project_id=p_project_id and c.created_by=p_actor and c.intent_key=p_intent_key;
    return;
  end if;
  -- Match the lock order of launch_manual_takeoff_command. Receipt lookup and the per-plan
  -- precondition then see the preceding admission even when two confirmations arrive together.
  if p_payload is not null then
    perform 1 from public.estimate_projects p where p.id=p_project_id and p.tenant_id=p_tenant_id for share;
    perform 1 from public.takeoff_jobs j where j.id=predecessor and j.tenant_id=p_tenant_id
      and j.project_id=p_project_id and (j.launch_request_id is null or j.status in ('completed','applied','canceled'))
      for key share;
    perform private.lock_takeoff_launch_commands(p_project_id);
  end if;
  for receipt in select * from private.replay_takeoff_launch_command(p_tenant_id,p_project_id,p_intent_key,digest) loop
    return query select receipt.outcome,receipt.request_id,receipt.job_id;
    return;
  end loop;
  if p_payload is null then return; end if;
  if manifest->'format_version' is distinct from '2'::jsonb
    or jsonb_typeof(p_command->'expectedPlanRequests') is distinct from 'object'
    or exists (select from jsonb_array_elements_text(p_command->'planFileIds') f(id)
      where not ((p_command->'expectedPlanRequests') ? f.id))
    or exists (select from jsonb_each(p_command->'expectedPlanRequests') expected
      where not ((p_command->'planFileIds') ? expected.key)
        or (expected.value <> 'null'::jsonb and not private.takeoff_item_answer_is_uuid(expected.value)))
    or jsonb_typeof(choices) is distinct from 'object'
    or choices is distinct from snapshot->'plan_reading_choices' or choices is distinct from manifest->'plan_reading_choices'
    or jsonb_typeof(choices->'instruction') is distinct from 'string' or length(choices->>'instruction') > 2000
    or (choices->>'objective' is not null and (choices->>'objective' not in ('measure_all','count','measure_length','measure_area')
      or choices->'objective' is distinct from snapshot#>'{preparation,objective}'))
    or (choices->>'listRevisionId') is distinct from (manifest#>>'{order,list,revision_id}')
    or nullif(choices->'itemIds','null'::jsonb) is distinct from (manifest#>'{order,list,asked_item_ids}')
    or p_command->'planFileIds' is distinct from (select jsonb_agg(plan->'plan_file_id' order by plan->>'plan_file_id')
      from jsonb_array_elements(manifest->'plans') plan)
    or exists (select 1 from jsonb_each(choices->'pages') page_choice
      where not exists (select from jsonb_array_elements(manifest->'plans') plan
        where plan->>'plan_file_id'=page_choice.key and plan->'pages'=page_choice.value))
    or exists (
      select 1 from jsonb_array_elements(manifest->'plans') plan
      where not exists (
        select from public.takeoff_preparations preparation
        cross join lateral jsonb_array_elements(preparation.confirmed_snapshot#>'{preparation,sources}') source
        where preparation.tenant_id=p_tenant_id and preparation.project_id=p_project_id and preparation.confirmed_at is not null
          and source->>'document_id'=plan->>'plan_file_id' and source->'active'='true'::jsonb
          and (plan->'pages')=coalesce(choices->'pages'->(plan->>'plan_file_id'),source->'pages','[]'::jsonb)
          and not exists (select from jsonb_array_elements_text(plan->'pages') page
            where page::integer < 1 or page::integer > coalesce((source->>'sealed_page_count')::integer,
              (source->>'page_count')::integer,(plan->>'page_count')::integer,2000))))
  then raise exception 'TAKEOFF_LAUNCH_SEAL_INVALID' using errcode = '22023'; end if;

  if exists (
    select from jsonb_array_elements(manifest->'plans') selected
    left join lateral (
      select j.launch_request_id from public.takeoff_jobs j
      join public.takeoff_launch_requests r on r.id=j.launch_request_id and r.tenant_id=j.tenant_id and r.project_id=j.project_id
      where j.tenant_id=p_tenant_id and j.project_id=p_project_id and j.plan_set_id=(p_command->>'planSetId')::uuid
        and j.execution_provider <> 'hand' and exists (
          select from jsonb_array_elements(r.manifest->'plans') prior
          where (j.launch_unit_key not like 'plan:%' or j.launch_unit_key is null
              or j.launch_unit_key='plan:' || (prior->>'plan_file_id'))
            and (prior->>'plan_file_id'=selected->>'plan_file_id' or prior->>'logical_id'=selected->>'logical_id'))
      order by j.created_at desc, j.id desc limit 1
    ) latest on true
    where latest.launch_request_id is distinct from
      ((p_command->'expectedPlanRequests')->>(selected->>'plan_file_id'))::uuid
  ) then
    return query select 'stale'::text,null::uuid,null::uuid;
    return;
  end if;

  -- Reuse the list seal's revision lock and canonical membership check for a subset of postes.
  perform set_config('mergeone.takeoff_item_remeasure',p_intent_key::text,true);
  return query select * from private.launch_manual_takeoff_command(p_tenant_id,p_project_id,p_actor,p_intent_key,
    case when predecessor is null then 'initial' else 'reread_plans' end,predecessor,p_payload->>'p_host',
    p_payload->'p_selection',manifest,snapshot,p_payload->'p_jobs',(p_command->>'planSetId')::uuid,
    (p_command->>'preparationRevision')::integer,(p_payload->>'p_module_default')::boolean,digest,true);
  perform set_config('mergeone.takeoff_item_remeasure','',true);
end;
$$;
revoke all on function public.custom_takeoff_plan_command(uuid,uuid,uuid,uuid,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.custom_takeoff_plan_command(uuid,uuid,uuid,uuid,jsonb,jsonb) to service_role;

-- Publication already determined the effective predecessor under the job/request locks. Preserve it and its
-- decisions, marks, entries and contributions. First answers for previously unread items still enter normal review.
create function private.preserve_plan_reading_answer() returns trigger
language plpgsql set search_path = '' as $$
begin
  -- Simply opening a hand analysis creates one empty answer per poste. Only replace such
  -- a placeholder when the estimator has neither entered nor verified work on that scope.
  if exists (
    select from public.takeoff_item_answers a
    where a.id=new.replaces_answer_id and a.tenant_id=new.tenant_id and a.project_id=new.project_id
      and a.item_id=new.item_id and a.plan_logical_id=new.plan_logical_id
      and a.origin='manual' and a.reason_code='HAND_MEASURE' and a.quantity is null
      and not exists (select from public.takeoff_item_answer_decisions d where d.answer_id=a.id
        and d.tenant_id=a.tenant_id and d.project_id=a.project_id and d.kind='accepted')
      and not exists (select from public.takeoff_item_entries e where e.item_id=a.item_id
        and e.tenant_id=a.tenant_id and e.project_id=a.project_id and (e.plan_logical_id=a.plan_logical_id or e.plan_logical_id is null))
      and not exists (select from public.takeoff_count_answer_pages v where v.answer_id=a.id
        and v.tenant_id=a.tenant_id and v.project_id=a.project_id and v.verified_revision >= v.changed_revision)
      and not exists (select from public.takeoff_count_mark_attributions m where m.answer_id=a.id
        and m.tenant_id=a.tenant_id and m.project_id=a.project_id and m.state='retained')
      and not exists (select from public.takeoff_plan_traces t join public.takeoff_count_pages p
        on p.id=t.page_id and p.tenant_id=t.tenant_id and p.project_id=t.project_id
        where t.tenant_id=a.tenant_id and t.project_id=a.project_id and t.item_id=a.item_id
          and p.plan_logical_id=a.plan_logical_id and t.removed_at is null)
  ) then return new; end if;
  new.comparison_only := true;
  new.replaces_answer_id := null;
  return new;
end;
$$;
revoke all on function private.preserve_plan_reading_answer() from public,anon,authenticated,service_role;
create trigger takeoff_plan_reading_proposal before insert on public.takeoff_item_answers
for each row when (new.origin='reading' and new.replaces_answer_id is not null)
execute function private.preserve_plan_reading_answer();

-- A comparison leaves the previously authoritative job in force for that item and plan alone.
create or replace function private.takeoff_item_reading_pairs(p_tenant_id uuid, p_project_id uuid, p_plan_logical_id uuid)
returns table (item_id uuid, plan_logical_id uuid, plan_file_id uuid, plan_name text, plan_generation text, job_id uuid,
  unit_state text, reading text, answer_id uuid, outcome text)
language sql stable security definer set search_path = '' as $$
  with asked as (
    select distinct on (e.item_id, p.logical_id) e.item_id, p.logical_id, p.plan_file_id, p.name, p.generation, j.id as job_id,
      private.takeoff_unit_state(j.status::text, j.analysis_outcome, j.error_code, j.started_at) as unit_state
    from public.takeoff_jobs j
    join public.takeoff_launch_requests r on r.id = j.launch_request_id and r.tenant_id = j.tenant_id
      and r.project_id = j.project_id
    cross join lateral private.takeoff_item_answer_plans(r.manifest, private.takeoff_launch_unit(r.manifest, j.launch_unit_key)) p
    cross join lateral (
      select every.item_id from public.takeoff_list_revision_entries every
      where every.revision_id = r.item_list_revision_id
        and not coalesce(r.manifest #> '{order,list}' ? 'asked_item_ids', false)
      union all
      select named.item_id from private.takeoff_request_asked_items(r) named
      where coalesce(r.manifest #> '{order,list}' ? 'asked_item_ids', false)
      union all
      select manual.item_id from public.takeoff_item_answers manual
      where manual.job_id = j.id and manual.origin = 'manual' and manual.plan_logical_id = p.logical_id) e
    where j.tenant_id = p_tenant_id and j.project_id = p_project_id and r.item_list_revision_id is not null
      and p.logical_id is not null and (p_plan_logical_id is null or p.logical_id = p_plan_logical_id)
      and not exists (select 1 from public.takeoff_item_answers comparison
        where comparison.tenant_id = j.tenant_id and comparison.project_id = j.project_id
          and comparison.job_id = j.id and comparison.item_id = e.item_id
          and comparison.plan_logical_id = p.logical_id and comparison.comparison_only)
    order by e.item_id, p.logical_id, j.created_at desc, j.id desc
  )
  select a.item_id, a.logical_id, a.plan_file_id, a.name, a.generation, a.job_id, a.unit_state,
    case when a.unit_state in ('queued', 'running') then 'in_flight' when head.id is not null then 'answered' else 'ended' end,
    head.id, head.outcome
  from asked a
  left join lateral (select h.id, h.outcome from public.takeoff_item_answers h
    where h.tenant_id = p_tenant_id and h.project_id = p_project_id and h.item_id = a.item_id
      and h.plan_logical_id = a.logical_id and not h.comparison_only
    order by h.reading_revision desc limit 1) head on true
$$;

commit;
