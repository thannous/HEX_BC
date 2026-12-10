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
  digest text := private.takeoff_sha256(jsonb_build_array('plan_reading',p_actor,p_command));
  receipt record;
begin
  if not private.takeoff_launch_payer_eligible(p_tenant_id,p_project_id,p_actor) then
    raise exception 'TAKEOFF_LAUNCH_PAYER_INELIGIBLE' using errcode = '42501';
  end if;
  for receipt in select * from private.replay_takeoff_launch_command(p_tenant_id,p_project_id,p_intent_key,digest) loop
    return query select receipt.outcome,receipt.request_id,receipt.job_id;
    return;
  end loop;
  if p_payload is null then return; end if;
  if manifest->'format_version' is distinct from '2'::jsonb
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
          and (plan->'pages')=coalesce(choices->'pages'->(plan->>'plan_file_id'),source->'pages')
          and (source->'pages'='[]'::jsonb or source->'pages' @> plan->'pages')
          and not exists (select from jsonb_array_elements_text(plan->'pages') page
            where page::integer < 1 or page::integer > coalesce((source->>'sealed_page_count')::integer,
              (source->>'page_count')::integer,(plan->>'page_count')::integer,2000))))
  then raise exception 'TAKEOFF_LAUNCH_SEAL_INVALID' using errcode = '22023'; end if;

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
create function private.keep_answer_on_custom_plan_reading() returns trigger
language plpgsql set search_path = '' as $$
begin
  if exists (select 1 from public.takeoff_jobs j where (j.tenant_id,j.project_id,j.id) =
      (new.tenant_id,new.project_id,new.job_id) and j.preparation_snapshot ? 'plan_reading_choices') then
    new.comparison_only := true;
    new.replaces_answer_id := null;
  end if;
  return new;
end;
$$;
revoke all on function private.keep_answer_on_custom_plan_reading() from public,anon,authenticated,service_role;
create trigger takeoff_custom_reading_proposal before insert on public.takeoff_item_answers
for each row when (new.origin='reading' and new.replaces_answer_id is not null)
execute function private.keep_answer_on_custom_plan_reading();

commit;
