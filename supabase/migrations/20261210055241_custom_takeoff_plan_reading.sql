-- Optional admission used only by the plan sheet. Old clients retain their original receipts.
begin;
set local lock_timeout = '10s';

-- The brief confirms its saved revision on the automatic request. Use only its admitted,
-- complete snapshot, never a job's single-plan projection or a more recent unconfirmed draft.
create function public.read_takeoff_plan_preparation(p_tenant_id uuid, p_project_id uuid, p_revision integer)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  prep public.takeoff_preparations;
  seal jsonb;
  restored jsonb;
begin
  select * into prep from public.takeoff_preparations p
    where p.tenant_id=p_tenant_id and p.project_id=p_project_id and p.revision=p_revision;
  if not found then return null; end if;
  if prep.confirmed_at is null then
    select r.preparation_snapshot into seal from public.takeoff_launch_requests r
      where r.tenant_id=p_tenant_id and r.project_id=p_project_id and r.origin='automatic' and r.admitted_at is not null
        and r.brief_framing->'preparationRevision'=to_jsonb(p_revision)
        and r.preparation_snapshot->'preparation_revision'=to_jsonb(p_revision)
        and r.preparation_snapshot#>'{readiness,can_launch}'='true'::jsonb
      order by r.admitted_at desc, r.id desc limit 1;
    return seal;
  end if;
  seal := prep.confirmed_snapshot;
  if not (seal#>'{preparation,sources}' @> '[{"selected_in_plan_set":true}]') then return seal; end if;

  -- The options remember a plan skipped for one launch as selected_in_plan_set. Restore only
  -- a previously attested copy of that exact file and source version. Keep today's pages and settings.
  select jsonb_agg(case when proof.source is null then s.source else
    (s.source - 'selected_in_plan_set') || jsonb_build_object('active',true,'content_hash',proof.source->'content_hash')
      || jsonb_strip_nulls(jsonb_build_object('sealed_page_count',proof.source->'sealed_page_count')) end order by s.ord)
    into restored
  from jsonb_array_elements(seal#>'{preparation,sources}') with ordinality s(source,ord)
  left join lateral (
    select prior.source from public.takeoff_launch_requests r
    cross join lateral jsonb_array_elements(r.preparation_snapshot#>'{preparation,sources}') prior(source)
    where s.source->'selected_in_plan_set'='true' and s.source->>'kind'='plan'
      and r.tenant_id=p_tenant_id and r.project_id=p_project_id and r.admitted_at is not null and r.intent<>'hand_measure'
      and prior.source->'active'='true' and prior.source->>'kind'='plan'
      and prior.source->>'document_id'=s.source->>'document_id' and prior.source->>'plan_set_id'=s.source->>'plan_set_id'
      and prior.source->>'file_path'=s.source->>'file_path'
      and prior.source->>'source_version' is not distinct from s.source->>'source_version'
      and prior.source->>'content_hash' ~ '^[0-9a-f]{64}$'
      and (s.source->>'content_hash' is null or s.source->>'content_hash'=prior.source->>'content_hash')
    order by r.admitted_at desc,r.id desc limit 1
  ) proof on true;
  return jsonb_set(seal,'{preparation,sources}',restored);
end;
$$;
revoke all on function public.read_takeoff_plan_preparation(uuid,uuid,integer) from public,anon,authenticated;
grant execute on function public.read_takeoff_plan_preparation(uuid,uuid,integer) to service_role;

-- Both existing commands still compare the selected files against the confirmed sources, under
-- their original locks. An explicitly scoped rereading also recognises confirmation via the brief.
do $patch$
declare
  proc regprocedure;
  body text;
  anchor text;
begin
  proc := 'private.assert_takeoff_command_plans(uuid,uuid,integer,jsonb,boolean)'::regprocedure;
  body := pg_get_functiondef(proc);
  anchor := '  select coalesce(array_agg(s.value ->> ''document_id''';
  if strpos(body, anchor)=0 then raise exception 'Missing plan scope check'; end if;
  body := overlay(body placing $insert$  if p_named_plans and
      nullif(current_setting('mergeone.takeoff_item_remeasure',true),'') is not null then
    confirmed := coalesce(public.read_takeoff_plan_preparation(p_tenant_id,p_project_id,p_preparation_revision),confirmed);
  end if;
$insert$ from strpos(body,anchor) for 0);
  execute body;

  proc := 'public.launch_takeoff_item_remeasure(uuid,uuid,uuid,uuid,uuid,text,jsonb,jsonb,jsonb,jsonb,uuid,integer,uuid[],jsonb,jsonb,boolean)'::regprocedure;
  body := pg_get_functiondef(proc);
  anchor := '  if prepared.project_id is null or prepared.confirmed_snapshot is null';
  if strpos(body,anchor)=0 then raise exception 'Missing remeasurement scope check'; end if;
  execute replace(body,anchor,$insert$  if prepared.revision=p_preparation_revision then
    prepared.confirmed_snapshot := coalesce(public.read_takeoff_plan_preparation(p_tenant_id,p_project_id,p_preparation_revision),prepared.confirmed_snapshot);
  end if;
$insert$ || anchor);
end
$patch$;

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
  confirmed jsonb;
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
  select public.read_takeoff_plan_preparation(p_tenant_id,p_project_id,p.revision) into confirmed
  from public.takeoff_preparations p where p.tenant_id=p_tenant_id and p.project_id=p_project_id
    and p.revision=(p_command->>'preparationRevision')::integer for share nowait;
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
        select from jsonb_array_elements(confirmed#>'{preparation,sources}') source
        where source->>'document_id'=plan->>'plan_file_id' and source->'active'='true'::jsonb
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

-- Adoption changes only the reading's place in the chain. Its published quantity,
-- pages, observations and digest stay intact, including for a partial reading.
create or replace function private.refuse_takeoff_item_answer_update()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_table_name = 'takeoff_item_answers' then
    if old.replaces_answer_id is not null and new.replaces_answer_id is null
      and to_jsonb(new) - 'replaces_answer_id' = to_jsonb(old) - 'replaces_answer_id' then
      return new;
    end if;
    if old.comparison_only and not new.comparison_only and old.replaces_answer_id is null
      and new.replaces_answer_id is not null
      and to_jsonb(new) - array['comparison_only','replaces_answer_id'] =
          to_jsonb(old) - array['comparison_only','replaces_answer_id']
      and exists (select from public.takeoff_item_review_commands c
        where c.id = nullif(current_setting('mergeone.takeoff_plan_adoption',true),'')::uuid
          and (c.tenant_id,c.project_id,c.actor_id) = (new.tenant_id,new.project_id,auth.uid())
          and c.outcome->>'adopted_proposal_id' = new.id::text
          and c.outcome->>'replaces_answer_id' = new.replaces_answer_id::text) then
      return new;
    end if;
  end if;
  raise exception 'TAKEOFF_ANSWERS_IMMUTABLE' using errcode = '42501';
end;
$$;

create function public.adopt_takeoff_plan_proposal(p_tenant_id uuid, p_project_id uuid, p_proposal_id uuid,
  p_retained_id uuid, p_entry_revision integer, p_decision_revision integer, p_marks_revision integer,
  p_plan_total numeric)
returns text language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := auth.uid();
  proposal public.takeoff_item_answers;
  retained public.takeoff_item_answers;
  receipt uuid := gen_random_uuid();
  decided timestamptz := clock_timestamp();
  result jsonb;
begin
  if actor is null or p_tenant_id is distinct from public.current_tenant_id()
    or private.can_access_takeoff_scope(p_tenant_id,p_project_id,null,false) is not true
    or private.takeoff_item_list_writer(p_tenant_id,p_project_id,actor) is not true then
    raise exception 'TAKEOFF_ITEM_REVIEW_FORBIDDEN' using errcode = '42501';
  end if;
  if (p_plan_total > 0 and p_plan_total < 1000000000) is not true then
    raise exception 'TAKEOFF_ITEM_REVIEW_INVALID' using errcode = '22023';
  end if;

  -- Same ordering as individual retention. No estimate or contribution row is written.
  perform 1 from public.estimate_projects where (tenant_id,id)=(p_tenant_id,p_project_id) for share;
  perform pg_advisory_xact_lock(hashtextextended('takeoff-item-review:' || p_project_id,0));
  perform private.lock_takeoff_item_list(p_project_id);
  select * into proposal from public.takeoff_item_answers where (tenant_id,project_id,id)=(p_tenant_id,p_project_id,p_proposal_id);
  select * into retained from public.takeoff_item_answers where (tenant_id,project_id,id)=(p_tenant_id,p_project_id,p_retained_id);
  if proposal.id is null or retained.id is null or not proposal.comparison_only or proposal.origin <> 'reading'
    or proposal.outcome <> 'measured' or (proposal.item_id,proposal.plan_logical_id) <> (retained.item_id,retained.plan_logical_id)
    or proposal.reading_revision <= retained.reading_revision then return 'stale'; end if;

  if private.lock_takeoff_count_marks_revision(retained.id) is distinct from p_marks_revision
    or not private.takeoff_count_answer_is_current(retained)
    or coalesce((select e.revision from public.takeoff_item_entries e
      where (e.tenant_id,e.project_id,e.item_id,e.plan_logical_id) =
        (p_tenant_id,p_project_id,retained.item_id,retained.plan_logical_id)),0) is distinct from p_entry_revision
    or coalesce((select d.revision from public.takeoff_item_answer_decisions d
      where (d.tenant_id,d.project_id,d.answer_id)=(p_tenant_id,p_project_id,retained.id)),0) is distinct from p_decision_revision
    then return 'stale'; end if;
  if private.lock_takeoff_measure_reviewer(p_tenant_id,p_project_id,actor) is not true then
    raise exception 'TAKEOFF_ITEM_REVIEW_FORBIDDEN' using errcode = '42501';
  end if;

  result := jsonb_build_object('adopted_proposal_id',proposal.id,'replaces_answer_id',retained.id,'plan_total',p_plan_total);
  insert into public.takeoff_item_review_commands(id,tenant_id,project_id,intent_key,actor_id,gesture,command_sha256,outcome)
    values(receipt,p_tenant_id,p_project_id,receipt,actor,'enter_quantity',private.takeoff_sha256(result),result);
  perform set_config('mergeone.takeoff_plan_adoption',receipt::text,true);
  update public.takeoff_item_answers set comparison_only=false,replaces_answer_id=retained.id
    where (tenant_id,project_id,id)=(p_tenant_id,p_project_id,proposal.id);
  perform set_config('mergeone.takeoff_plan_adoption','',true);
  perform private.write_takeoff_plan_entries(p_tenant_id,p_project_id,proposal.plan_logical_id,actor,decided,receipt,
    jsonb_build_object('apply',jsonb_build_array(proposal.item_id),'values',jsonb_build_array(
      jsonb_build_object('item_id',proposal.item_id,'quantity',p_plan_total,'unit',proposal.unit)),
      'entry',jsonb_build_object('category','documented_calculation','note','Relecture du plan · réponse ' || proposal.id)));
  return 'applied';
end;
$$;
revoke all on function public.adopt_takeoff_plan_proposal(uuid,uuid,uuid,uuid,integer,integer,integer,numeric)
  from public,anon,authenticated,service_role;
grant execute on function public.adopt_takeoff_plan_proposal(uuid,uuid,uuid,uuid,integer,integer,integer,numeric) to authenticated;

commit;
