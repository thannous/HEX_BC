begin;
set local lock_timeout = '5s';

-- Only decisions explicitly recorded for the project brief. Never export the
-- event history, an owner's private notes, a version's rows or a pending reply.
create function private.brief_decision_inputs(project_in uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_agg(jsonb_build_object(
    'id', e.id, 'subject', e.text, 'status', e.status, 'reason', e.metadata->>'briefReason',
    'source', e.source_document_id,
    'proofs', jsonb_path_query_array(e.metadata, '$.documentDecision.choices[*].documentId')
  ) order by e.id)
  from public.affaire_register_entries e
  join public.estimate_projects p on (p.id,p.tenant_id)=(e.project_id,e.tenant_id)
  where e.project_id=project_in and e.is_active and e.scope_type='project' and e.version_id is null
    and e.status in ('validated','rejected') and jsonb_typeof(e.metadata->'briefReason')='string'
    and e.metadata->>'briefReason' ~ '[^[:space:]]';
$$;
revoke all on function private.brief_decision_inputs(uuid) from public,anon,authenticated,service_role;

-- Historical dossiers enter the existing manual launch workflow only on an
-- explicit decision, never on a read, a pending reply or a system resolution.
create function private.require_brief_for_decision() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if public.intake_requires_validated_documents(new.project_id) then return null; end if;
  perform 1 from public.affaire_briefs where project_id=new.project_id for update nowait;
  perform private.lock_affaire_intake_analysis(new.project_id);
  insert into private.affaire_intake_contracts(project_id,requires_validated_documents)
    values(new.project_id,true) on conflict (project_id) do update set requires_validated_documents=true
    where not affaire_intake_contracts.requires_validated_documents;
  return null;
end;
$$;
revoke all on function private.require_brief_for_decision() from public,anon,authenticated,service_role;
create trigger require_brief_for_decision after insert or update of metadata,status,is_active on public.affaire_register_entries
  for each row when (new.is_active and new.scope_type='project' and new.version_id is null
    and new.status in ('validated','rejected') and jsonb_typeof(new.metadata->'briefReason')='string'
    and new.metadata->>'briefReason' ~ '[^[:space:]]')
  execute function private.require_brief_for_decision();

-- Preserve the existing receipt byte-for-byte until the first motivated decision.
-- The locked snapshot already serializes new FK references on the project.
create or replace function public.read_affaire_intake_brief_inputs(p_project_id uuid,p_lock_inputs boolean default false) returns jsonb
language plpgsql security definer set search_path='' set timezone='UTC' as $$
declare decisions jsonb; base jsonb; inputs jsonb; pricing public.affaire_pricing_notes%rowtype;
begin
  if not private.intake_current_brief_enforced(p_project_id) then
    return private.read_affaire_intake_brief_inputs(p_project_id,p_lock_inputs);
  end if;
  if p_lock_inputs then
    perform 1 from public.affaire_briefs where project_id=p_project_id for share nowait;
  end if;
  base:=private.read_affaire_intake_brief_inputs(p_project_id,p_lock_inputs);
  if p_lock_inputs then
    perform 1 from storage.objects o join public.plan_files f on o.bucket_id='plan-files' and o.name=f.file_path
      join public.plan_sets s on s.id=f.plan_set_id where s.project_id=p_project_id order by o.id for share of o nowait;
    -- A managed Storage upgrade could replace the table and its custom triggers.
    -- Never certify an active dossier without the original-restoration fence.
    if not exists(select 1 from pg_catalog.pg_trigger where tgrelid='storage.objects'::regclass
      and tgname='lock_intake_plan_original' and tgfoid=to_regprocedure('private.lock_intake_plan_original()')
      and tgenabled in ('O','A')) then
      raise exception 'INTAKE_STORAGE_GUARD_UNAVAILABLE' using errcode='55000';
    end if;
  end if;
  inputs:=(base-'revision'-'brief_updated_at') || jsonb_strip_nulls(jsonb_build_object(
    'available_plans',private.intake_available_plans(p_project_id,(select tenant_id from public.estimate_projects where id=p_project_id)),
    'plan_decisions',(select nullif(count(*),0) from public.affaire_intake_events e where e.project_id=p_project_id
      and e.event_type='brief.updated' and e.reason='plans.marked_received')));
  if p_lock_inputs then
    perform 1 from public.affaire_pricing_notes where project_id=p_project_id for share nowait;
  end if;
  select n.* into pricing from public.affaire_pricing_notes n
    join public.estimate_projects p on (p.tenant_id,p.id)=(n.tenant_id,n.project_id)
    where n.project_id=p_project_id;
  if pricing.body ~ '[^[:space:]]' then
    inputs:=inputs || jsonb_build_object('pricing_notes',pricing.body,'pricing_notes_revision',pricing.revision);
  end if;
  if p_lock_inputs then
    perform 1 from public.affaire_register_entries
      where project_id=p_project_id and scope_type='project' and version_id is null
      order by id for share nowait;
  end if;
  decisions:=private.brief_decision_inputs(p_project_id);
  if decisions is not null then
    inputs:=inputs || jsonb_build_object('register_decisions',decisions);
  end if;
  return inputs || jsonb_build_object('revision',encode(sha256(convert_to(inputs::text,'UTF8')),'hex'),'brief_updated_at',base->'brief_updated_at');
exception when lock_not_available then
  raise exception 'INTAKE_BRIEF_INPUT_CHANGED' using errcode='40001';
end;
$$;
revoke all on function public.read_affaire_intake_brief_inputs(uuid,boolean) from public,anon,authenticated,service_role;
grant execute on function public.read_affaire_intake_brief_inputs(uuid,boolean) to service_role;

-- Reject workers that echo the new digest but ignore a decision. A review
-- requires an explicit selection (possibly empty) before confirmation.
create function private.check_brief_decisions() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  review jsonb := new.generation_metadata->'decision_review';
  decisions jsonb;
begin
  if not private.intake_current_brief_enforced(new.project_id) then return new; end if;
  -- The service reserves the unique project row before the first publication.
  -- Its real upsert is checked below, inside the same transaction.
  if tg_op='INSERT' and new.status='a_confirmer' and new.last_generated_at is null
     and new.generation_metadata='{}' and current_setting('role') in ('service_role','postgres','none') then
    return new;
  end if;
  if tg_op='UPDATE' and (old.last_generated_at is not distinct from new.last_generated_at
     or current_setting('role') not in ('service_role','postgres','none')) then
    -- A manual edit can choose effects, never replace the proposal or its inputs.
    if (review is not null or old.generation_metadata ? 'decision_review') and
       ((old.generation_metadata->'decision_review')-'accepted' is distinct from review-'accepted'
        or old.generation_metadata->'input_revision' is distinct from new.generation_metadata->'input_revision') then
      raise exception 'INTAKE_BRIEF_INPUT_CHANGED' using errcode='40001';
    end if;
    if new.status='a_confirmer' and old.generation_metadata->'decision_review' is not distinct from review
       and (review is null or old.generation_metadata->'scope_instruction' is not distinct from new.generation_metadata->'scope_instruction') then
      return new;
    end if;
    if review is not null and private.intake_brief_state(new.project_id,true)<>'current' then
      raise exception 'INTAKE_BRIEF_INPUT_CHANGED' using errcode='40001';
    end if;
  elsif review ? 'accepted' or (review is not null and current_setting('role') not in ('service_role','postgres','none')) then
    raise exception 'INTAKE_BRIEF_INPUT_CHANGED' using errcode='40001';
  end if;
  decisions:=private.brief_decision_inputs(new.project_id);
  if decisions is null and review is null then return new; end if;
  if decisions is null or new.generation_metadata->>'input_revision' is null or jsonb_typeof(review->'items') is distinct from 'array'
    or not (review->'items' @> decisions)
    or jsonb_array_length(review->'items')<>jsonb_array_length(decisions)
    or ((new.status='confirme' or review ? 'accepted') and jsonb_typeof(review->'accepted') is distinct from 'array') then
    raise exception 'INTAKE_BRIEF_INPUT_CHANGED' using errcode='40001';
  end if;
  if review ? 'accepted' and (
    jsonb_array_length(review->'accepted')<>(select count(distinct value) from jsonb_array_elements(review->'accepted'))
    or exists (
      select 1 from jsonb_array_elements(review->'accepted') a
      where not exists (
        select 1 from jsonb_array_elements(review->'items') i
        where i->'id'=a.value and i->>'status'='validated' and i->'conflict'='null'::jsonb
          and i->>'target' in ('scope','takeoff','estimate','submission')
      )
    )
  ) then
    raise exception 'INTAKE_BRIEF_INPUT_CHANGED' using errcode='40001';
  end if;
  return new;
end $$;
revoke all on function private.check_brief_decisions() from public,anon,authenticated,service_role;
create trigger check_brief_decisions after insert or update of status,generation_metadata,last_generated_at
  on public.affaire_briefs for each row execute function private.check_brief_decisions();

commit;
