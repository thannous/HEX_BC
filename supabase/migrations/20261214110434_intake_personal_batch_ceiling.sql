begin;
set local lock_timeout = '5s';

-- The existing remaining-balance constraint and reservations still apply.
-- Keep earlier immutable authorizations, including the legacy two-dollar batches.
alter table private.affaire_intake_ai_batches
  drop constraint affaire_intake_ai_batches_ceiling_nano_usd_check,
  add constraint intake_batch_personal_ceiling check (
    case when selection->>'source' = 'personal_api_key'
      then ceiling_nano_usd between 10000000 and 9007199254740991
        and ceiling_nano_usd % 10000000 = 0
        and ceiling_nano_usd = coalesce((selection->>'ceilingNanoUsd')::bigint, 2000000000)
      else ceiling_nano_usd = 0 end
  ) not valid;

create or replace function public.start_affaire_intake_ai_batch(
  p_project_id uuid, p_tenant_id uuid, p_payer_id uuid, p_selection jsonb, p_retry boolean
) returns table(outcome text, batch_id uuid, piece_count integer)
language plpgsql security definer set search_path = '' as $$
declare
  reservation record;
  prior_sub text;
  phase text := p_selection->>'phase';
  source text := p_selection->>'source';
  ceiling bigint := 0;
  reads_scans boolean;
begin
  if not public.intake_payer_can_write(p_payer_id, p_tenant_id, p_project_id) then
    raise exception 'INTAKE_LAUNCH_FORBIDDEN' using errcode = '42501';
  end if;
  if source is null or source not in ('rules_only', 'chatgpt_plan', 'personal_api_key') or p_retry is null
    or (source <> 'rules_only' and coalesce(p_selection#>>'{preferences,model}', '') = '')
    or (source = 'chatgpt_plan' and (
      coalesce(p_selection#>>'{connection,profileId}', '') = '' or coalesce(p_selection#>>'{connection,authorizationId}', '') = ''))
    or (source = 'personal_api_key' and (
      coalesce(p_selection#>>'{connection,id}', '') = '' or coalesce((p_selection#>>'{connection,version}')::integer, 0) < 1)) then
    raise exception 'INTAKE_SELECTION_INVALID' using errcode = '22023';
  end if;
  if phase is not null and (phase not in ('classify', 'brief') or p_retry) then
    raise exception 'INTAKE_SELECTION_INVALID' using errcode = '22023';
  end if;
  reads_scans := source <> 'rules_only' and phase is distinct from 'brief';
  -- Only the service can admit a batch. Pre-upgrade applications authorized exactly 2 USD.
  if source = 'personal_api_key' then
    ceiling := 2000000000;
    if p_selection ? 'ceilingNanoUsd' then
      if jsonb_typeof(p_selection->'ceilingNanoUsd') <> 'number'
        or (p_selection->>'ceilingNanoUsd') !~ '^[1-9][0-9]{0,15}$' then
        raise exception 'INTAKE_SELECTION_INVALID' using errcode = '22023';
      end if;
      ceiling := (p_selection->>'ceilingNanoUsd')::bigint;
      if ceiling > 9007199254740991 or ceiling % 10000000 <> 0 then
        raise exception 'INTAKE_SELECTION_INVALID' using errcode = '22023';
      end if;
    end if;
  elsif p_selection ? 'ceilingNanoUsd' then
    raise exception 'INTAKE_SELECTION_INVALID' using errcode = '22023';
  end if;
  if p_retry then
    batch_id := gen_random_uuid();
    outcome := 'retry';
    piece_count := 0;
  elsif phase = 'brief' then
    -- Match the project, dossier and membership lock order used by a classification launch.
    perform 1 from public.estimate_projects p where p.id = p_project_id and p.tenant_id = p_tenant_id for share;
    perform private.lock_affaire_intake_analysis(p_project_id);
    perform 1 from public.tenant_memberships m join public.tenants t on t.id = m.tenant_id
      where m.user_id = p_payer_id for share of m, t;
    if not public.intake_payer_can_write(p_payer_id, p_tenant_id, p_project_id) then
      raise exception 'INTAKE_LAUNCH_FORBIDDEN' using errcode = '42501';
    end if;
    select u.id into batch_id from public.affaire_intake_uploads u where u.project_id = p_project_id
      and u.status in ('launch_queued', 'launch_processing');
    piece_count := 0;
    if batch_id is not null then
      outcome := 'already_running';
    elsif not private.intake_documents_validated(p_project_id) then
      outcome := 'needs_validation';
    else
      insert into private.affaire_intake_contracts (project_id, requires_validated_documents)
        values (p_project_id, true) on conflict (project_id) do update set requires_validated_documents = true;
      if private.intake_brief_state(p_project_id, false) = 'required' and (
        exists(select 1 from public.affaire_briefs b where b.project_id = p_project_id)
        or exists(select 1 from public.affaire_intake_documents d where d.project_id = p_project_id
          and d.upload_status = 'uploaded' and d.deleted_at is null)
      ) then
        insert into public.affaire_intake_uploads (project_id, tenant_id, created_by, status, launch_read_scans)
          values (p_project_id, p_tenant_id, p_payer_id, 'launch_queued', false) returning id into batch_id;
        outcome := 'brief_only';
      else
        outcome := 'nothing_waiting';
      end if;
    end if;
  else
    -- The existing admission holds the project, document and membership locks
    -- and rechecks the same active member. Keep the delegated identity local.
    prior_sub := current_setting('request.jwt.claim.sub', true);
    perform set_config('request.jwt.claim.sub', p_payer_id::text, true);
    if phase = 'classify' then
      select * into strict reservation from public.launch_affaire_intake_analysis(p_project_id, reads_scans);
    else
      select * into strict reservation from public.start_affaire_intake_analysis(p_project_id, reads_scans);
    end if;
    perform set_config('request.jwt.claim.sub', coalesce(prior_sub, ''), true);
    outcome := reservation.outcome;
    batch_id := reservation.launch_id;
    piece_count := reservation.piece_count;
  end if;
  if outcome = 'launched' and phase = 'classify' then
    insert into private.affaire_intake_contracts (project_id, requires_validated_documents)
      values (p_project_id, true) on conflict (project_id) do update set requires_validated_documents = true;
  end if;
  if outcome in ('retry', 'launched', 'brief_only') then
    insert into private.affaire_intake_ai_batches
      (id, launch_id, project_id, tenant_id, payer_id, selection, ceiling_nano_usd, remaining_nano_usd)
    values (batch_id, case when not p_retry then batch_id end, p_project_id, p_tenant_id, p_payer_id,
      p_selection, ceiling, ceiling);
  end if;
  return next;
end;
$$;

create or replace function public.reserve_affaire_intake_ai_call(
  p_batch_id uuid,p_tenant_id uuid,p_project_id uuid,p_payer_id uuid,
  p_lease_token uuid,p_stage text,p_model text,p_effort text,p_bound bigint
) returns uuid language plpgsql security definer set search_path = '' as $$
declare
  batch private.affaire_intake_ai_batches%rowtype;
  call_id uuid;
begin
  if p_lease_token is not null then
    perform 1 from public.affaire_intake_uploads where id = p_batch_id
      and tenant_id = p_tenant_id and project_id = p_project_id and created_by = p_payer_id
      and status = 'launch_processing' and processing_lease_token = p_lease_token
      and processing_lease_expires_at > clock_timestamp() for no key update;
    if not found then raise exception 'INTAKE_LEASE_LOST' using errcode = '40001'; end if;
  end if;
  select * into batch from private.affaire_intake_ai_batches where id = p_batch_id
    and tenant_id = p_tenant_id and project_id = p_project_id and payer_id = p_payer_id for update;
  if not found or (batch.launch_id is null) <> (p_lease_token is null)
    or not public.intake_payer_can_write(batch.payer_id, batch.tenant_id, batch.project_id) then
    raise exception 'INTAKE_LAUNCH_FORBIDDEN' using errcode = '42501';
  end if;
  if batch.ceiling_nano_usd = 0 or p_bound <= 0 then
    raise exception 'INTAKE_AI_BOUND_INVALID' using errcode = '22023';
  end if;
  if batch.finished_at is not null then
    raise exception 'INTAKE_AI_BATCH_CLOSED' using errcode = '40001';
  end if;
  if batch.budget_stop_message is not null then return null; end if;
  if p_bound is null or p_bound > batch.remaining_nano_usd then
    update private.affaire_intake_ai_batches set budget_stop_message = 'Analyse interrompue car la prochaine demande dépasserait le plafond du lot. Les résultats déjà enregistrés sont conservés.' where id = batch.id;
    return null;
  end if;
  update private.affaire_intake_ai_batches set remaining_nano_usd = remaining_nano_usd - p_bound where id = batch.id;
  insert into private.affaire_intake_ai_calls(batch_id, lease_token, stage, model, reasoning_effort, bound_nano_usd)
    values (batch.id, p_lease_token, p_stage, p_model, p_effort, p_bound) returning id into call_id;
  return call_id;
end;
$$;

-- Keep the existing service-only RPC boundary on both replacements.
revoke all on function public.start_affaire_intake_ai_batch(uuid,uuid,uuid,jsonb,boolean),
  public.reserve_affaire_intake_ai_call(uuid,uuid,uuid,uuid,uuid,text,text,text,bigint)
  from public, anon, authenticated;
grant execute on function public.start_affaire_intake_ai_batch(uuid,uuid,uuid,jsonb,boolean),
  public.reserve_affaire_intake_ai_call(uuid,uuid,uuid,uuid,uuid,text,text,text,bigint)
  to service_role;
commit;
