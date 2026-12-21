-- A decision is not a measurement. Only the server action, after review access
-- and a human confirmation, can settle one on the exact draft it displayed.
create function public.review_takeoff_outline_answer(
  p_tenant uuid, p_project uuid, p_job uuid, p_actor uuid, p_target uuid,
  p_revision integer, p_question text, p_title text, p_source text,
  p_section text, p_quantity numeric, p_unit text
) returns boolean language plpgsql security definer set search_path = '' as $$
declare
  draft private.takeoff_outline_drafts%rowtype;
  job public.takeoff_jobs%rowtype;
  answer jsonb;
  idx integer;
  item uuid;
begin
  if p_actor is null or private.takeoff_item_list_writer(p_tenant,p_project,p_actor) is not true then
    raise insufficient_privilege;
  end if;
  select * into job from public.takeoff_jobs
    where tenant_id = p_tenant and project_id = p_project and id = p_job and status = 'completed' for update;
  if not found or exists (select 1 from public.takeoff_launch_requests r
      where r.id = job.launch_request_id and r.item_list_revision_id is not null) then return false; end if;
  if private.takeoff_outline_root(p_tenant,p_project,coalesce(job.launch_request_id,p_job))
      is distinct from p_target then return false; end if;
  select * into draft from private.takeoff_outline_drafts
    where tenant_id = p_tenant and project_id = p_project and target_id = p_target and revision = p_revision for update;
  if not found then return false; end if;
  select a.value, a.ordinality - 1 into answer, idx from jsonb_array_elements(draft.outline->'answers') with ordinality a
    where a.value->>'key' = p_question and not (a.value ? 'review')
      and (a.value->>'job' = p_job::text or (
        job.launch_unit_key = 'plan:' || (a.value->>'file')
        and (public.takeoff_outline_family(p_tenant,p_project,p_target,false)->'replaced') ? (a.value->>'job')
        and not exists (select from public.takeoff_jobs other where other.id<>p_job and other.tenant_id=p_tenant
          and other.project_id=p_project and other.launch_unit_key=job.launch_unit_key and other.status in ('completed','applied')
          and private.takeoff_outline_root(p_tenant,p_project,other.launch_request_id)=p_target)));
  if not found or (job.launch_unit_key like 'plan:%' and 'plan:' || (answer->>'file') is distinct from job.launch_unit_key)
    then return false; end if;
  if p_quantity is not null then
    if not (p_quantity > 0 and p_quantity <= 999999999 and p_quantity = round(p_quantity, 3))
      or nullif(btrim(p_unit),'') is null or (answer->>'page')::integer is null then return false; end if;
    insert into public.takeoff_items (tenant_id, job_id, designation, quantity, unit, source_file_name, source_page,
      evidence, metadata, is_verified, verified_by, verified_at, quantity_entered_by, quantity_entered_at,
      quantity_entry_category, quantity_entry_note)
    values (p_tenant, p_job, p_title, p_quantity, p_unit, p_source, (answer->>'page')::integer,
      concat_ws(' · ', nullif(answer->>'zone',''), answer->>'text'),
      jsonb_build_object('outline_answer', p_question, 'outline_section', p_section,
        'source_document', case when answer->>'file' is null then jsonb_build_object('kind','job_upload')
          else jsonb_build_object('kind','plan_file','plan_file_id',answer->>'file') end),
      true, p_actor, now(), p_actor, now(), 'written_confirmation', left(answer->>'text',500))
    returning id into item;
  end if;
  update private.takeoff_outline_drafts set revision = revision + 1, edited_by = p_actor, edited_at = now(),
    outline = jsonb_set(outline, array['answers',idx::text,'review'],
      jsonb_build_object('actor',p_actor,'at',now(),'item',item))
    where tenant_id = p_tenant and project_id = p_project and target_id = p_target;
  return true;
end $$;
revoke all on function public.review_takeoff_outline_answer(uuid,uuid,uuid,uuid,uuid,integer,text,text,text,text,numeric,text)
  from public, anon, authenticated;
grant execute on function public.review_takeoff_outline_answer(uuid,uuid,uuid,uuid,uuid,integer,text,text,text,text,numeric,text)
  to service_role;

-- Keep a single writer, including the dry run, lock, mapping, price, page,
-- accumulation and receipt checks. Only place newly created lines, by their
-- actual item links, never by title. Existing sections must match the full path.
create function private.place_takeoff_outline(
  p_tenant uuid, p_version uuid, p_tree jsonb, p_root uuid, p_created boolean,
  p_links jsonb, p_created_ids uuid[]
) returns jsonb language plpgsql set search_path = '' as $$
declare
  branch jsonb;
  ids uuid[] := '{}';
  parent uuid;
  section uuid;
  next_pos integer;
  created boolean;
  sections jsonb := '[]';
  previous_writer text := coalesce(current_setting('miaouffrage.estimate_v3_writer',true),'');
  moved uuid[] := '{}';
  line uuid;
begin
  if exists (select 1 from public.estimate_versions v where v.id=p_version and v.tenant_id=p_tenant and v.calc_engine_version=3) then
    perform set_config('miaouffrage.estimate_v3_writer',p_version::text,true);
  end if;
  for branch in select value from jsonb_array_elements(p_tree) loop
    parent := ids[(branch->>'parent')::int + 1];
    if (branch->>'parent') is not null and parent is null then raise exception 'TAKEOFF_SEND_PREVIEW_STALE'; end if;
    section := (branch->>'id')::uuid;
    created := section is null;
    if cardinality(ids) = 0 then
      if p_created <> created or (not created and section <> p_root) then raise exception 'TAKEOFF_SEND_PREVIEW_STALE'; end if;
      section := p_root;
    end if;
    if section is null then
      select coalesce(max(i.position),0)+1 into next_pos from public.estimate_items i
        where i.tenant_id = p_tenant and i.version_id = p_version and i.parent_id is not distinct from parent;
      insert into public.estimate_items (tenant_id,version_id,parent_id,item_type,position,title)
        values (p_tenant,p_version,parent,'section',next_pos,branch->>'title') returning id into section;
    elsif not exists (select 1 from public.estimate_items i where i.tenant_id=p_tenant and i.version_id=p_version
      and i.id=section and i.parent_id is not distinct from parent and i.title=branch->>'title' and i.item_type='section') then
      raise exception 'TAKEOFF_SEND_PREVIEW_STALE';
    end if;
    insert into pg_temp._takeoff_send_refs(id,ref) values (section,'outline:' || cardinality(ids))
      on conflict (id) do update set ref=excluded.ref;
    ids := array_append(ids,section);
    sections := sections || jsonb_build_array(jsonb_build_object('id',section,'title',branch->>'title','created',created));
    select coalesce(max(i.position),0) into next_pos from public.estimate_items i
      where i.version_id=p_version and i.tenant_id=p_tenant and i.parent_id=section;
    for line in select (l.value->>'estimate_item_id')::uuid from jsonb_array_elements(p_links) with ordinality l
        where (branch->'items') ? (l.value->>'takeoff_item_id')
        and (l.value->>'estimate_item_id')::uuid = any(p_created_ids) group by 1 order by min(l.ordinality)
    loop
      -- A grouped line may have multiple links but must have exactly one destination.
      if line = any(moved) then raise exception 'TAKEOFF_SEND_OUTLINE_CONFLICT'; end if;
      moved := array_append(moved,line);
      if section <> p_root then
        next_pos := next_pos + 1;
        update public.estimate_items i set parent_id=section,position=next_pos
          where i.tenant_id=p_tenant and i.version_id=p_version and i.id=line and i.item_type='line' and i.parent_id=p_root;
        if not found then raise exception 'TAKEOFF_SEND_PREVIEW_STALE'; end if;
      end if;
    end loop;
  end loop;
  if exists (select 1 from public.estimate_items i where i.id=any(p_created_ids) and i.item_type='line'
      and i.version_id=p_version and i.tenant_id=p_tenant and not (i.id=any(moved))) then raise exception 'TAKEOFF_SEND_PREVIEW_STALE'; end if;
  perform set_config('miaouffrage.estimate_v3_writer',previous_writer,true);
  return sections;
end $$;
revoke all on function private.place_takeoff_outline(uuid,uuid,jsonb,uuid,boolean,jsonb,uuid[]) from public, anon, authenticated, service_role;

-- Extend the current writer in place without replacing subsequent fixes with
-- a copy of an earlier migration. Stop if any insertion point has drifted.
do $patch$
declare
  writer text := pg_get_functiondef('private.takeoff_send_execute(uuid,uuid,public.tenant_role,uuid,jsonb,boolean)'::regprocedure);
  edit record;
begin
  for edit in select * from (values
    ('  section_id uuid;', $new$  section_id uuid;
  outline_sections jsonb;
  outline_revision integer;$new$),
    ('  -- Earlier takeoff lines of the same item', $new$  if p_command #> '{section,tree}' is not null then
    select revision into outline_revision from private.takeoff_outline_drafts d
      where d.tenant_id=p_tenant and d.project_id=(select v.project_id from public.estimate_versions v where v.id=target_version)
      and d.target_id=(p_command #>> '{section,target}')::uuid for share;
    if coalesce(outline_revision,0) is distinct from (p_command #>> '{section,revision}')::integer then
      raise exception 'TAKEOFF_SEND_PREVIEW_STALE';
    end if;
    outline_sections := private.place_takeoff_outline(p_tenant,target_version,p_command #> '{section,tree}',
      section_id,section_created,links,created_ids);
  end if;

  -- Earlier takeoff lines of the same item$new$),
    ('and earlier.parent_id = section_id', 'and (outline_sections is not null or earlier.parent_id = section_id)'),
    ($old$'sections_created', case when section_created
      then$old$, $new$'sections_created', case when outline_sections is not null then
        coalesce((select jsonb_agg(s.value - 'id' - 'created') from jsonb_array_elements(outline_sections) s where (s.value->>'created')::boolean),'[]'::jsonb)
      when section_created then$new$),
    ($old$'sections', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('id', section_id, 'created', section_created,
      'title', (select item.title from public.estimate_items as item where item.id = section_id))),$old$,
      $new$'sections', coalesce(outline_sections,pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('id', section_id, 'created', section_created,
      'title', (select item.title from public.estimate_items as item where item.id = section_id)))),$new$),
    ($old$'sections_created', case when section_created then pg_catalog.jsonb_build_array(section_id)$old$,
      $new$'sections_created', case when outline_sections is not null then
        coalesce((select jsonb_agg(s.value->'id') from jsonb_array_elements(outline_sections) s where (s.value->>'created')::boolean),'[]'::jsonb)
      when section_created then pg_catalog.jsonb_build_array(section_id)$new$)
  ) as patches(anchor, replacement)
  loop
    if cardinality(string_to_array(writer,edit.anchor)) <> 2 then raise exception 'Unexpected send writer near %',edit.anchor; end if;
    writer := replace(writer, edit.anchor, edit.replacement);
  end loop;
  execute writer;
end $patch$;

-- A later successful reading of exactly the same file supersedes the
-- earlier failure for display only. Preserve historical attempts, current
-- revision checks and the independently computed set of compared peers.
do $patch$
declare
  body text := pg_get_functiondef('public.read_takeoff_send_context(uuid,uuid,uuid,uuid)'::regprocedure);
  anchor text := 'where sibling.launch_request_id = job.launch_request_id and sibling.id <> job.id';
begin
  if cardinality(string_to_array(body,anchor)) <> 2 then raise exception 'Unexpected send context'; end if;
  execute replace(body,anchor,anchor || $new$
          and not exists (select 1 from plan_readings retry
            where retry.file_id=sibling.file_id and retry.current_copy and sibling.status='failed'
              and private.takeoff_unit_state(retry.status::text,retry.analysis_outcome,retry.error_code,retry.started_at)='succeeded'
              and private.takeoff_outline_root(p_tenant_id,p_project_id,retry.launch_request_id)
                = private.takeoff_outline_root(p_tenant_id,p_project_id,sibling.launch_request_id)
              and (public.takeoff_outline_family(p_tenant_id,p_project_id,retry.launch_request_id,false)->'replaced') ? sibling.id::text)$new$);
end $patch$;
