-- Keep brief changes, register entries and their immutable events in one transaction.
-- No RPC or change to the rights of members. A draft can add suggestions but cannot
-- retire anything. Only a confirmed, current brief is authoritative.
create function private.register_wording(value text) returns text
language sql immutable strict set search_path='' as $$
  select lower(btrim(regexp_replace(value, '[[:space:]]+', ' ', 'g')))
$$;
revoke all on function private.register_wording(text) from public, anon, authenticated, service_role;

-- A bare label, never a question, measurement or technical instruction. Require
-- an affirmative member instruction AND a matching title from a classified source.
create function private.register_scope_evidence(b public.affaire_briefs, label text)
returns uuid language plpgsql stable set search_path='' as $$
declare
  instruction text := private.register_wording(b.generation_metadata#>>'{scope_instruction,text}');
  words text[] := string_to_array(label,' ');
  subject text := array_to_string(words[1:2],' ');
  qualifier text := words[3];
  doc uuid;
begin
  if instruction is null or coalesce(b.generation_metadata#>>'{scope_instruction,mode}','') not in ('filters','areas')
    or label !~ '^[[:alpha:]]+ [[:alpha:]]+( [[:alpha:]]{2,6})?$'
    or label ~ '\m(à|ou|sans|pas|non|hors|sauf|sous|avec|selon|si|prévu|client|indice|vérifier|confirmer|contrôler|provisoire|exclu|manquant)\M'
    or not (instruction = label or starts_with(instruction, label||' uniquement')
      or (qualifier is not null and starts_with(instruction,subject||' uniquement')))
    or instruction ~ '[?]|\m(sauf|hormis|excepté|exclure|hors|sans|exclusion|non|incertain|éventuellement|vérifier|confirmer)\M'
    or instruction ~ ('\mpas\M[^.;,]*\m('||subject||'|'||coalesce(qualifier,subject)||')\M')
    then return null; end if;
  select l.source_document_id into doc
  from jsonb_array_elements_text(b.scope) with ordinality s(value,idx)
  join public.affaire_brief_source_links l on l.brief_id=b.id and l.entry_index=s.idx-1 and l.block_key='scope'
  join public.affaire_intake_documents d on d.id=l.source_document_id and d.project_id=b.project_id
  cross join lateral (select btrim(regexp_replace(split_part(s.value,':',1),'^.* [—–-] ','')) as title) t
  where d.tenant_id=b.tenant_id and d.deleted_at is null and d.deletion_token is null
    and d.upload_status='uploaded' and d.classification_status='classified'
    and (private.register_wording(t.title)=label or (
      qualifier is not null and t.title ~ ('\m'||upper(qualifier)||'$')
      and private.register_wording(t.title) ~ ('^'||words[1]||'( technique)? '||qualifier||'$')))
  order by l.source_document_id limit 1;
  return doc;
end $$;
revoke all on function private.register_scope_evidence(public.affaire_briefs,text) from public, anon, authenticated, service_role;

create function private.register_has_decision(e public.affaire_register_entries)
returns boolean language sql stable set search_path='' as $$
  select e.origin_kind <> 'ai' or e.status <> 'open' or e.severity = 'critical'
    or coalesce(e.metadata#>>'{severityDecision,mode}','')='manual'
    or coalesce((jsonb_strip_nulls(e.metadata) ?| array['followUp','clientClarificationRequest',
       'continuationDecision','revalidationRequest','continuationSource']),false)
    or exists(select 1 from private.estimate_source_coverage_links where register_entry_id=e.id)
    or exists(select 1 from public.affaire_register_events h where h.entry_id=e.id
      and h.event_type not in ('created','synced','deactivated','reactivated'))
$$;
revoke all on function private.register_has_decision(public.affaire_register_entries) from public, anon, authenticated, service_role;

create function private.sync_brief_register(brief_id_in uuid, replay boolean)
returns void language plpgsql security definer set search_path='' as $$
declare
  b public.affaire_briefs%rowtype;
  e public.affaire_register_entries%rowtype;
  item record;
  project_name text;
  confirmed boolean;
  actor uuid;
  evidence uuid;
  sources jsonb;
  link jsonb;
  prior_id uuid;
  entry_key text;
  entry_code text;
  current_ids uuid[] := '{}';
  before_state jsonb;
  event text;
  note text;
begin
  select * into b from public.affaire_briefs where id=brief_id_in for update;
  if not found then return; end if;
  select name into project_name from public.estimate_projects
    where id=b.project_id and tenant_id=b.tenant_id and not is_archived;
  if not found then return; end if;
  confirmed := b.status='confirme' and b.confirmed_at is not null and b.confirmed_by is not null;
  if replay and not confirmed then return; end if;
  if confirmed and private.intake_brief_state(b.project_id,false)='required' then return; end if;
  actor := case when replay then null when confirmed then coalesce(auth.uid(),b.confirmed_by) else coalesce(auth.uid(),b.updated_by,b.created_by) end;

  for item in
    with parts as (
      select k.block, (a.ord-1)::integer idx, left(btrim(a.value),280) wording
      from (values ('assumptions',b.assumptions),('vigilance_points',b.vigilance_points)) k(block,items)
      cross join lateral jsonb_array_elements_text(k.items) with ordinality a(value,ord)
      where (confirmed or k.block='assumptions') and btrim(a.value)<>''
        and not starts_with(a.value,'Analyse IA non faite :')
    )
    select private.register_wording(wording) label, (array_agg(wording order by block desc,idx))[1] wording,
      bool_or(block='vigilance_points') technical,
      bool_or(coalesce(b.generation_metadata->'member_edits'->block @> jsonb_build_array(idx),false)) edited,
      jsonb_agg(jsonb_build_object('block',block,'index',idx) order by block,idx) refs
    from parts group by 1 order by 1
  loop
    select coalesce(jsonb_agg(distinct jsonb_build_object('id',l.source_document_id,'name',l.source_file_name)), '[]')
      into sources from public.affaire_brief_source_links l
      join public.affaire_intake_documents d on d.id=l.source_document_id and d.project_id=b.project_id and d.tenant_id=b.tenant_id
      where l.brief_id=b.id
        and l.project_id=b.project_id and l.tenant_id=b.tenant_id
        and item.refs @> jsonb_build_array(jsonb_build_object('block',l.block_key,'index',l.entry_index));
    evidence := case when confirmed and not item.technical then private.register_scope_evidence(b,item.label) end;
    entry_code := case when item.technical then 'brief_vigilance' end;
    entry_key := 'assumption:'||item.label;
    link := jsonb_strip_nulls(jsonb_build_object('id',b.id,'confirmedAt',b.confirmed_at,
      'refs',item.refs,'sources',sources,'member',item.edited,'scopeDocumentId',evidence));
    -- Match full text, including for historical keys truncated at 240 characters.
    select * into e from public.affaire_register_entries r where r.project_id=b.project_id
      and r.tenant_id=b.tenant_id and r.kind='assumption' and r.scope_type='project'
      and (r.is_active or r.metadata ? 'briefLink') and private.register_wording(r.text)=item.label
      and (r.sync_key is null or not starts_with(r.sync_key,'brief_review:'))
      order by starts_with(r.sync_key,'assumption:') desc nulls last,r.is_active desc,r.id limit 1 for update;
    if found then
      current_ids := array_append(current_ids,e.id);
      if not confirmed then continue; end if;
      if private.register_has_decision(e) or not coalesce(starts_with(e.sync_key,'assumption:'),false) then
        -- A second decision is warranted only for a new technical check or new evidence.
        if not item.technical or e.status not in ('validated','rejected') or
          (e.code is not distinct from entry_code and not exists (
            select 1 from jsonb_array_elements(sources) s where not coalesce(e.metadata#>'{briefLink,sources}','[]')
              @> jsonb_build_array(jsonb_build_object('id',s->>'id'))
          )) then continue; end if;
        prior_id := e.id;
        link := link||jsonb_build_object('priorEntryId',prior_id);
        select 'brief_review:'||prior_id||':'||md5(coalesce(string_agg(s->>'id',',' order by s->>'id'),'')) into entry_key
          from jsonb_array_elements(sources) s;
        select * into e from public.affaire_register_entries r where r.project_id=b.project_id and r.tenant_id=b.tenant_id
          and r.metadata#>>'{briefLink,priorEntryId}'=prior_id::text and r.code='brief_vigilance'
          and (r.sync_key=entry_key or (r.is_active and r.status in ('open','clarify_with_client')))
          order by (r.sync_key=entry_key) desc,r.id limit 1 for update;
        if found and private.register_has_decision(e) then continue; end if;
      elsif e.code='brief_vigilance' and not item.technical then
        continue;
      end if;
    end if;
    before_state := null;
    note := case when evidence is not null then 'Périmètre déjà confirmé dans le brief et justifié par une pièce classée.'
      when item.technical then 'Contrôle technique du brief à vérifier.'
      else 'Hypothèse du brief à examiner.' end;
    if e.id is null then
      insert into public.affaire_register_entries(tenant_id,project_id,kind,code,text,origin_kind,
        scope_label,sync_key,source_document_id,source_file_name,is_active,metadata,created_by,updated_by)
      values(b.tenant_id,b.project_id,'assumption',entry_code,item.wording,'ai',project_name,entry_key,
        (sources#>>'{0,id}')::uuid,sources#>>'{0,name}',evidence is null,jsonb_build_object('briefLink',link),actor,actor)
      on conflict(project_id,sync_key) do nothing returning * into e;
      if not found then continue; end if;
      current_ids := array_append(current_ids,e.id);
      event := 'created';
    else
      if e.metadata->'briefLink'=link and e.is_active=(evidence is null) and e.code is not distinct from entry_code then continue; end if;
      before_state := jsonb_build_object('kind',e.kind,'code',e.code,'status',e.status,'is_active',e.is_active,'briefLink',e.metadata->'briefLink',
        'sourceDocumentId',e.source_document_id,'sourceFileName',e.source_file_name);
      event := case when e.is_active and evidence is not null then 'deactivated'
        when not e.is_active and evidence is null then 'reactivated' else 'synced' end;
      update public.affaire_register_entries set code=entry_code,is_active=evidence is null,
        sync_key=case when starts_with(entry_key,'brief_review:') then entry_key else sync_key end,
        source_document_id=(sources#>>'{0,id}')::uuid,source_file_name=sources#>>'{0,name}',
        metadata=metadata||jsonb_build_object('briefLink',link),updated_by=actor where id=e.id returning * into e;
    end if;
    insert into public.affaire_register_events(tenant_id,project_id,entry_id,actor_user_id,event_type,reason,before_payload,after_payload)
      values(b.tenant_id,b.project_id,e.id,actor,event,'brief.sync',before_state,
        jsonb_build_object('kind',e.kind,'code',e.code,'status',e.status,'text',e.text,'is_active',e.is_active,'briefLink',link,'comment',note));
  end loop;

  if not confirmed then return; end if;
  for e in select * from public.affaire_register_entries r where r.project_id=b.project_id
    and r.tenant_id=b.tenant_id and r.kind='assumption' and r.scope_type='project' and r.code is null
    and r.is_active and starts_with(r.sync_key,'assumption:') and not (r.id=any(current_ids))
    order by r.id for update
  loop
    if private.register_has_decision(e) or e.metadata#>>'{briefLink,member}'='true'
      or e.text ~* '[?]|\m(vérifier|contrôler|comparer|écart|incohérence|contradiction|doublon)\M' then continue; end if;
    update public.affaire_register_entries set is_active=false,updated_by=actor,
      metadata=metadata||jsonb_build_object('briefLink',coalesce(metadata->'briefLink','{}')||
        jsonb_build_object('supersededAt',b.confirmed_at)) where id=e.id;
    insert into public.affaire_register_events(tenant_id,project_id,entry_id,actor_user_id,event_type,reason,before_payload,after_payload)
      values(b.tenant_id,b.project_id,e.id,actor,'deactivated','brief.superseded',
        jsonb_build_object('status',e.status,'text',e.text,'is_active',true,'briefLink',e.metadata->'briefLink'),
        jsonb_build_object('kind',e.kind,'code',e.code,'status',e.status,'is_active',false,'briefId',b.id,'confirmedAt',b.confirmed_at,
          'comment','Hypothèse remplacée par le brief confirmé. Conservée dans l’historique.'));
  end loop;
end $$;
revoke all on function private.sync_brief_register(uuid,boolean) from public, anon, authenticated, service_role;

create function private.on_brief_register_change() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_op='UPDATE' and old.status='confirme' and new.status='confirme' then return null; end if;
  perform private.sync_brief_register(new.id,false);
  return null;
end $$;
revoke all on function private.on_brief_register_change() from public, anon, authenticated, service_role;

-- The publication and editing RPCs replace source links after writing the brief.
create constraint trigger sync_brief_register_on_change
after insert or update of status,assumptions,vigilance_points,scope,generation_metadata on public.affaire_briefs
deferrable initially deferred for each row execute function private.on_brief_register_change();

-- A stale human patch must not overwrite the source links or decide an entry just
-- retired by the confirmation. The syncing transaction only updates the link itself.
create function private.guard_brief_register_revision() returns trigger
language plpgsql set search_path='' as $$
begin
  if old.metadata ? 'briefLink' and old.metadata->'briefLink' is distinct from new.metadata->'briefLink'
    and (old.status<>new.status or old.severity<>new.severity or
      (old.metadata-'briefLink') is distinct from (new.metadata-'briefLink') or not (new.metadata ? 'briefLink')) then
    raise exception using message='AFFAIRE_BRIEF_REGISTER_CHANGED';
  end if;
  return new;
end $$;
revoke all on function private.guard_brief_register_revision() from public, anon, authenticated, service_role;
create trigger guard_brief_register_revision before update on public.affaire_register_entries
  for each row when (old.kind='assumption') execute function private.guard_brief_register_revision();

-- A newly classified piece contradicting an explicit absence warrants review.
-- Never infer which half of a BPU/DQE pair a file contains and never rewrite the answer.
create function private.on_register_document_arrival() returns trigger
language plpgsql security definer set search_path='' as $$
declare
  d public.affaire_intake_documents%rowtype;
  gap public.affaire_register_entries%rowtype;
  point uuid;
  label text;
begin
  if tg_op='UPDATE' and old.document_kind=new.document_kind and old.classification_status='classified'
     and old.upload_status='uploaded' and old.deleted_at is null then return null; end if;
  select * into d from public.affaire_intake_documents where id=new.id and project_id=new.project_id
    and tenant_id=new.tenant_id and deleted_at is null and deletion_token is null
    and upload_status='uploaded' and classification_status='classified' and document_kind=new.document_kind;
  if not found then return null; end if;
  select * into gap from public.affaire_register_entries r
    where r.project_id=d.project_id and r.tenant_id=d.tenant_id and r.scope_type='project'
      and r.kind='missing_piece' and r.is_active and r.sync_key='missing_piece:missing_'||d.document_kind
      and r.status='rejected'
      and not exists(select 1 from public.estimate_projects where id=d.project_id and is_archived)
      and r.metadata#>>'{documentDecision,choices,0,reason}' in ('absent','not_supplied')
      and (d.document_kind<>'bpu_dqe' or r.metadata#>>'{documentDecision,choices,1,reason}' in ('absent','not_supplied'))
      for update;
  if not found then return null; end if;
  label := 'Vérifier la pièce reçue après la décision d’absence · '||left(d.file_name,200);
  insert into public.affaire_register_entries(project_id,tenant_id,scope_label,kind,origin_kind,code,text,
    source_document_id,source_file_name,sync_key,metadata)
    values(d.project_id,d.tenant_id,gap.scope_label,'assumption','system','brief_vigilance',label,
      d.id,d.file_name,'document_review:'||gap.id||':'||d.id,jsonb_build_object('priorEntryId',gap.id))
    on conflict(project_id,sync_key) do nothing returning id into point;
  if found then
    insert into public.affaire_register_events(project_id,tenant_id,entry_id,event_type,reason,after_payload)
      values(d.project_id,d.tenant_id,point,'created','document.contradiction',
        jsonb_build_object('kind','assumption','code','brief_vigilance','status','open','priorEntryId',gap.id,'sourceDocumentId',d.id,
          'comment','Pièce classée après une décision d’absence. Décision initiale conservée.'));
  end if;
  return null;
end $$;
revoke all on function private.on_register_document_arrival() from public, anon, authenticated, service_role;
create constraint trigger review_register_document_arrival
after insert or update of classification_status,document_kind,upload_status,deleted_at on public.affaire_intake_documents
deferrable initially deferred for each row
when (new.document_kind in ('cctp','dpgf','bpu_dqe','plans') and new.classification_status='classified'
  and new.upload_status='uploaded' and new.deleted_at is null)
execute function private.on_register_document_arrival();

-- Include current, previously confirmed briefs. Never mutate the brief or launch a job.
do $$
declare brief_id uuid;
begin
  for brief_id in select id from public.affaire_briefs where status='confirme' order by id
  loop perform private.sync_brief_register(brief_id,true); end loop;
end $$;

-- Retain the role, lock, storage and historical brief rules of 20261111195141.
-- A newly stored plan resolves an automatic gap only. Human dispositions stay
-- available for review, even if they disagree with the incoming document.
create or replace function public.reconcile_affaire_plan_gap(
  p_project_id uuid,
  p_actor_user_id uuid default null
) returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_project public.estimate_projects%rowtype;
  v_upload_id uuid;
  v_entry public.affaire_register_entries%rowtype;
  v_brief public.affaire_briefs%rowtype;
  v_has_plan boolean;
  v_previous_has_plan boolean;
  v_changed boolean := false;
  v_presence_changed boolean := false;
  v_brief_changed boolean := false;
  v_metadata jsonb;
  v_severity text;
  v_impacts jsonb;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'service_role' then
    raise exception using errcode = '42501', message = 'AFFAIRE_PLAN_RECONCILIATION_SERVICE_ROLE_REQUIRED';
  end if;

  -- Every reconciliation rereads committed state after taking the same lock;
  -- an older request can never subsequently publish its old snapshot.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('affaire-plan-gap:' || p_project_id::text, 0));
  select * into v_project from public.estimate_projects where id = p_project_id;
  if not found or v_project.is_archived then
    raise exception using message = 'AFFAIRE_PLAN_PROJECT_NOT_FOUND';
  end if;
  select id into v_upload_id from public.affaire_intake_uploads
    where project_id = p_project_id and tenant_id = v_project.tenant_id order by created_at desc, id desc limit 1;
  if v_upload_id is null then
    return false;
  end if;

  select public.affaire_has_stored_plan(p_project_id) into v_has_plan;

  select has_plan into v_previous_has_plan from private.affaire_plan_presence_state
    where project_id = p_project_id for update;
  if found then
    v_presence_changed := v_previous_has_plan is distinct from v_has_plan;
    if v_presence_changed then
      update private.affaire_plan_presence_state set has_plan = v_has_plan where project_id = p_project_id;
    end if;
  else
    -- New dossiers initialize their observation on their first reconciliation.
    insert into private.affaire_plan_presence_state (project_id, has_plan) values (p_project_id, v_has_plan);
  end if;

  select * into v_entry from public.affaire_register_entries
    where project_id = p_project_id and sync_key = 'missing_piece:missing_plans' for update;

  -- The member chose a specific document. A different plan (or a pending
  -- working copy) says nothing about the continued availability of that source.
  if v_entry.is_active and v_entry.status='validated'
    and v_entry.metadata#>>'{documentDecision,choices,0,reason}'='found' and not exists(
      select 1 from public.affaire_intake_documents d where d.project_id=p_project_id and d.tenant_id=v_project.tenant_id
        and d.id::text=v_entry.metadata#>>'{documentDecision,choices,0,documentId}'
        and d.upload_status='uploaded' and d.deleted_at is null and d.deletion_token is null
    ) then
    perform public.update_affaire_register_entry_with_event(v_entry.id,
      jsonb_build_object('status','open','metadata',v_entry.metadata-'documentDecision'-'businessImpact'||
        jsonb_build_object('previousPlanSource',v_entry.metadata->'documentDecision')),
      'reactivated','plans.presence_sync',jsonb_build_object('status',v_entry.status,'documentDecision',v_entry.metadata->'documentDecision'),
      jsonb_build_object('status','open','comment','Plan justificatif indisponible. Vérifiez la pièce.'),p_actor_user_id);
    v_changed := true;
  elsif not v_has_plan then
    if v_entry.id is null then
      v_metadata := pg_catalog.jsonb_build_object(
        'businessImpact', pg_catalog.jsonb_build_array('affects_hub_readiness', 'affects_takeoff'),
        'structuredLocation', pg_catalog.jsonb_build_object('scopeType', 'project', 'scopeId', null,
          'scopeRef', null, 'scopeLabel', v_project.name, 'versionId', null, 'sourceDocumentId', null, 'sourceFileName', null));
      insert into public.affaire_register_entries
        (tenant_id, project_id, kind, code, text, severity, status, origin_kind, scope_type, scope_label, sync_key, metadata, created_by, updated_by)
      values (v_project.tenant_id, p_project_id, 'missing_piece', 'missing_plans', 'Plans manquants',
        'warning', 'open', 'system', 'project', v_project.name, 'missing_piece:missing_plans', v_metadata, p_actor_user_id, p_actor_user_id)
      returning * into v_entry;
      insert into public.affaire_register_events (entry_id, actor_user_id, event_type, reason, after_payload)
        values (v_entry.id, p_actor_user_id, 'created', 'intake.missing_pieces_sync',
          pg_catalog.jsonb_build_object('kind', 'missing_piece', 'severity', 'warning', 'status', 'open'));
      v_changed := true;
    elsif not v_entry.is_active then
      v_metadata := v_entry.metadata - 'clientClarificationRequest' - 'continuationDecision' - 'continuationSource' - 'revalidationRequest';
      v_severity := case when v_metadata #>> '{severityDecision,mode}' = 'manual'
        and v_metadata #>> '{severityDecision,overriddenSeverity}' in ('info', 'warning', 'critical')
        then v_metadata #>> '{severityDecision,overriddenSeverity}' else 'warning' end;
      v_impacts := case when v_severity = 'critical'
        then pg_catalog.jsonb_build_array('affects_hub_readiness', 'blocks_submission', 'affects_takeoff')
        else pg_catalog.jsonb_build_array('affects_hub_readiness', 'affects_takeoff') end;
      v_metadata := v_metadata || pg_catalog.jsonb_build_object('businessImpact', v_impacts,
        'structuredLocation', pg_catalog.jsonb_build_object('scopeType', 'project', 'scopeId', null,
          'scopeRef', null, 'scopeLabel', v_project.name, 'versionId', null, 'sourceDocumentId', null, 'sourceFileName', null));
      perform public.update_affaire_register_entry_with_event(v_entry.id,
        pg_catalog.jsonb_build_object('status', 'open', 'severity', v_severity, 'is_active', true, 'metadata', v_metadata,
          'scope_label', v_project.name, 'source_file_name', null, 'source_document_id', null),
        'reactivated', 'intake.missing_pieces_sync', pg_catalog.jsonb_build_object('status', v_entry.status, 'is_active', false),
        pg_catalog.jsonb_build_object('status', 'open', 'is_active', true), p_actor_user_id);
      v_changed := true;
      v_presence_changed := true;
    end if;
  elsif v_entry.id is not null and v_entry.is_active
    and v_entry.status='open' and not (jsonb_strip_nulls(v_entry.metadata) ?| array[
      'documentDecision','previousPlanSource','clientClarificationRequest','continuationDecision','revalidationRequest','followUp'])
    and not exists(select 1 from public.affaire_register_events h where h.entry_id=v_entry.id
      and h.event_type not in ('created','synced','deactivated','reactivated')
      and h.created_at >= coalesce((select max(h2.created_at) from public.affaire_register_events h2
        where h2.entry_id=v_entry.id and h2.event_type='reactivated' and h2.reason='plans.presence_sync'),'-infinity')) then
    perform public.update_affaire_register_entry_with_event(v_entry.id,
      pg_catalog.jsonb_build_object('status', case when v_entry.status = 'validated' then v_entry.status else 'validated' end, 'is_active', false),
      'deactivated', 'intake.missing_pieces_sync', pg_catalog.jsonb_build_object('status', v_entry.status, 'is_active', true),
      pg_catalog.jsonb_build_object('status', 'validated', 'is_active', false), p_actor_user_id);
    v_changed := true;
    v_presence_changed := true;
  end if;

  -- Preserve the historical brief text and source links. A plan transition
  -- requires review, and a missing plan invalidates a previously recorded resolution.
  if v_changed or v_presence_changed or not v_has_plan then
    select * into v_brief from public.affaire_briefs where project_id = p_project_id for update;
    if v_brief.id is not null and (
      (not v_has_plan and v_brief.generation_metadata ? 'resolved_plan_gap_indexes') or
      (v_brief.status = 'confirme' and v_presence_changed)
    ) then
      update public.affaire_briefs set status = 'a_confirmer', confirmed_at = null,
        confirmed_by = null, updated_by = p_actor_user_id,
        generation_metadata = case when not v_has_plan then generation_metadata - 'resolved_plan_gap_indexes' else generation_metadata end
        where id = v_brief.id;
      insert into public.affaire_intake_events (upload_id, actor_user_id, event_type, reason, before_payload, after_payload)
        values (coalesce(v_brief.upload_id, v_upload_id), p_actor_user_id, 'brief.updated', 'plans.presence_sync',
          pg_catalog.jsonb_build_object('status', v_brief.status, 'resolved_plan_gap_indexes', v_brief.generation_metadata -> 'resolved_plan_gap_indexes'),
          pg_catalog.jsonb_build_object('status', 'a_confirmer'));
      v_brief_changed := true;
    end if;
  end if;
  return v_changed or v_brief_changed;
end;
$$;

revoke execute on function public.reconcile_affaire_plan_gap(uuid,uuid) from public, anon, authenticated;
grant execute on function public.reconcile_affaire_plan_gap(uuid,uuid) to service_role;
