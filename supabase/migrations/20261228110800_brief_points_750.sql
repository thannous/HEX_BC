-- Keep the full brief point in the register. Existing decisions and keys stay untouched.
begin;
set local lock_timeout = '5s';

CREATE OR REPLACE FUNCTION private.sync_brief_register(brief_id_in uuid, replay boolean)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      select k.block, (a.ord-1)::integer idx, left(btrim(a.value),750) wording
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
end $function$;

REVOKE ALL ON FUNCTION private.sync_brief_register(uuid,boolean) FROM PUBLIC, anon, authenticated, service_role;

commit;
