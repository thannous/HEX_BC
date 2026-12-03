begin;
set local lock_timeout = '5s';

-- Mark new deposits and dossiers already awaiting their first classification.
-- Completed briefs and launches already in flight keep their existing receipts.
alter table private.affaire_intake_contracts
  add column requires_validated_documents boolean not null default false;

update private.affaire_intake_contracts c set requires_validated_documents = true
where exists (
  select 1 from public.affaire_intake_documents d where d.project_id = c.project_id
    and d.upload_status = 'uploaded' and d.classification_status = 'awaiting_launch'
    and d.deleted_at is null and d.deletion_token is null
);

create function private.require_validated_documents_on_deposit() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update private.affaire_intake_contracts set requires_validated_documents = true
  where project_id = new.project_id and not requires_validated_documents;
  return null;
end;
$$;
revoke all on function private.require_validated_documents_on_deposit() from public, anon, authenticated, service_role;
-- This runs after enter_intake_launch_contract creates the row.
create trigger require_validated_documents_on_deposit
  after insert or update of upload_status on public.affaire_intake_documents
  for each row when (new.upload_status = 'uploaded' and new.classification_status = 'awaiting_launch' and new.deleted_at is null)
  execute function private.require_validated_documents_on_deposit();

create function private.intake_documents_validated(p_project_id uuid) returns boolean
language sql stable set search_path = '' as $$
  -- An empty dossier has no category to validate. Publication may then retire an
  -- existing brief, but a newly uploaded piece still has to pass this check.
  select coalesce(bool_and(
    d.deletion_token is null and d.classification_status = 'classified'
    and d.document_kind <> 'a_classer'
    and (d.classification_source is not distinct from 'manual' or d.manually_overridden_at is not null)
    and not ('Analyse IA en cours.' = any(d.issues))
  ), true)
  from public.affaire_intake_documents d
  where d.project_id = p_project_id and d.upload_status = 'uploaded' and d.deleted_at is null
$$;
revoke all on function private.intake_documents_validated(uuid) from public, anon, authenticated, service_role;

create function public.intake_requires_validated_documents(p_project_id uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.affaire_intake_contracts c
    where c.project_id = p_project_id and c.requires_validated_documents)
$$;
revoke all on function public.intake_requires_validated_documents(uuid) from public, anon, authenticated, service_role;
grant execute on function public.intake_requires_validated_documents(uuid) to service_role;

-- A historical client may still classify pieces, but a brief-only press is
-- subject to the same validation as the explicit brief phase.
create or replace function public.start_affaire_intake_analysis(p_project_id uuid,p_read_scans boolean)
returns table(outcome text,launch_id uuid,piece_count integer)
language plpgsql security definer set search_path='' as $$
declare reservation record;
begin
  select * into strict reservation from public.launch_affaire_intake_analysis(p_project_id,p_read_scans);
  if reservation.outcome='nothing_waiting' then
    if public.intake_requires_validated_documents(p_project_id) and not private.intake_documents_validated(p_project_id) then
      return query select 'needs_validation'::text,null::uuid,0;
      return;
    end if;
    insert into public.affaire_intake_uploads(project_id,tenant_id,created_by,status,launch_read_scans)
    select p.id,p.tenant_id,auth.uid(),'launch_queued',p_read_scans from public.estimate_projects p
    where p.id=p_project_id and public.intake_payer_can_write(auth.uid(),p.tenant_id,p.id)
      and (private.intake_brief_publication_due(p.id) or (
        not exists(select 1 from public.affaire_briefs b where b.project_id=p.id)
        and exists(select 1 from public.affaire_intake_documents d join public.affaire_intake_uploads u on u.id=d.upload_id
          where d.project_id=p.id and u.status='deposited' and d.upload_status='uploaded'
            and d.deleted_at is null and d.deletion_token is null and
            (d.classification_source='manual' or d.manually_overridden_at is not null or d.analysis_completed_at is not null))))
      and not exists(select 1 from public.affaire_intake_documents d where d.project_id=p.id and d.deleted_at is null
        and d.upload_status='uploaded' and (d.deletion_token is not null or d.classification_status in ('queued','processing','awaiting_launch')))
    returning id into launch_id;
    if found then outcome:='brief_only'; piece_count:=0; return next; return; end if;
  end if;
  return query select reservation.outcome,reservation.launch_id,reservation.piece_count;
end;
$$;

create or replace function private.intake_current_brief_enforced(p_project_id uuid,p_at timestamptz default clock_timestamp()) returns boolean
language sql stable security definer set search_path='' as $$
  select exists (
    select 1 from private.affaire_intake_contracts c where c.project_id = p_project_id
      and (c.requires_validated_documents or exists (
        select 1 from private.intake_current_brief_activation where active_from <= p_at
      ))
  )
$$;

create or replace function private.record_current_intake_publication() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if (public.intake_requires_validated_documents(new.project_id) or exists (
    select 1 from private.affaire_intake_ai_batches a where a.launch_id = new.id
      and a.selection->>'phase' = 'brief'
  )) and not private.intake_documents_validated(new.project_id) then
    -- The publisher already holds the document locks and computed this revision.
    raise exception 'INTAKE_BRIEF_VALIDATION_REQUIRED' using errcode = '40001';
  end if;
  -- The publishing RPC already locked (or inserted) the brief, checked the
  -- current digest and lease, and owns the input locks through commit.
  update private.affaire_intake_contracts set published_revision=new.brief_published_revision,published_upload_id=new.id,
    published_brief_id=(select b.id from public.affaire_briefs b where b.project_id=new.project_id)
    where project_id=new.project_id;
  return null;
end;
$$;

create or replace function private.check_intake_publication_on_close() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if exists (
    select 1 from private.affaire_intake_ai_batches a where a.launch_id = new.id
      and a.selection->>'phase' = 'classify'
  ) then return new; end if;
  if new.brief_published_revision is not null then
    if new.brief_published_revision = (public.read_affaire_intake_brief_inputs(new.project_id,true)->>'revision')
      and (new.status<>'failed' or not exists (
        -- finish(..., 'failed') marks these contributing pieces failed after updating the lot.
        select 1 from public.affaire_intake_documents d where d.analysis_launch_id=new.id and d.upload_status='uploaded'
          and d.classification_status in ('queued','processing') and d.deleted_at is null and d.deletion_token is null
          and d.classification_source is distinct from 'manual' and d.manually_overridden_at is null
      )) then return new; end if;
  end if;
  if public.intake_requires_validated_documents(new.project_id)
    and not exists (select 1 from private.affaire_intake_ai_batches a
      where a.launch_id=new.id and a.selection->>'phase' is not null)
    and exists (select 1 from public.affaire_intake_documents d where d.analysis_launch_id=new.id
      and d.project_id=new.project_id) then
    -- A deposit can turn a running legacy batch into classification only.
    -- Close it without presenting an outdated publication as its result.
    new.brief_published_revision:=null;
    return new;
  end if;
  if new.status<>'failed' then
    raise exception 'INTAKE_BRIEF_INPUT_CHANGED' using errcode='40001';
  end if;
  new.brief_published_revision:=null;
  return new;
end;
$$;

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
  if source = 'personal_api_key' then ceiling := 2000000000; end if;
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

-- A reader's edit and the remapped document links represent a single revision.
-- RLS applies to the brief and each source just as it does to their direct writes.
create function public.save_affaire_brief_edit(p_project_id uuid,p_brief_id uuid,p_expected_updated_at timestamptz,
  p_changes jsonb,p_sources jsonb) returns boolean
language plpgsql security invoker set search_path='' as $$
begin
  update public.affaire_briefs set summary=p_changes->>'summary',scope=p_changes->'scope',
    vigilance_points=p_changes->'vigilance_points',assumptions=p_changes->'assumptions',
    missing_elements=p_changes->'missing_elements',generation_metadata=p_changes->'generation_metadata',
    status='a_confirmer',confirmed_at=null,confirmed_by=null,updated_by=auth.uid()
    where id=p_brief_id and project_id=p_project_id and updated_at=p_expected_updated_at;
  if not found then return false; end if;

  delete from public.affaire_brief_source_links where brief_id=p_brief_id;
  insert into public.affaire_brief_source_links(brief_id,source_document_id,created_by,block_key,entry_index,source_file_name,rationale)
    select p_brief_id,s."sourceDocumentId",auth.uid(),s."blockKey",s."entryIndex",s."sourceFileName",s.rationale
    from jsonb_to_recordset(p_sources) s("sourceDocumentId" uuid,"blockKey" text,"entryIndex" integer,"sourceFileName" text,rationale text);
  return true;
end;
$$;
revoke all on function public.save_affaire_brief_edit(uuid,uuid,timestamptz,jsonb,jsonb) from public, anon, authenticated, service_role;
grant execute on function public.save_affaire_brief_edit(uuid,uuid,timestamptz,jsonb,jsonb) to authenticated;

commit;
