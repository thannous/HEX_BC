-- Publish locally matched symbols into the existing mark review. Only the server
-- that verifies and reads the sealed PDF can publish machine evidence. The report
-- and proposals commit together, under the same mark revisions as a human edit.

set local lock_timeout = '3s';

create index takeoff_count_mark_commands_symbol_search_idx on public.takeoff_count_mark_commands
  (tenant_id, project_id, (result ->> 'symbol_item_id'), created_at desc, id desc)
  where kind = 'edit' and result ? 'symbol_item_id';

create function public.read_takeoff_symbol_search(p_tenant_id uuid, p_project_id uuid, p_item_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select c.result - 'symbol_item_id' from public.takeoff_count_mark_commands c
  where private.can_access_takeoff_scope(p_tenant_id, p_project_id, null, false) is true
    and c.tenant_id = p_tenant_id and c.project_id = p_project_id and c.kind = 'edit'
    and c.result ? 'symbol_item_id' and c.result ->> 'symbol_item_id' = p_item_id::text
  order by c.created_at desc, c.id desc limit 1
$$;
revoke all on function public.read_takeoff_symbol_search(uuid, uuid, uuid) from public, anon, service_role;
grant execute on function public.read_takeoff_symbol_search(uuid, uuid, uuid) to authenticated;

create function private.can_save_takeoff_symbol_search(p_tenant_id uuid, p_project_id uuid, p_actor_id uuid)
returns boolean language sql stable set search_path = '' as $$
  select p_tenant_id = (
    select m.tenant_id from public.tenant_memberships m join public.tenants t on t.id = m.tenant_id and t.is_active
    where m.user_id = p_actor_id order by m.is_default desc, m.created_at limit 1
  ) and exists (
    select 1 from public.estimate_projects p
    join public.tenant_memberships m on m.tenant_id = p.tenant_id and m.user_id = p_actor_id
    where p.tenant_id = p_tenant_id and p.id = p_project_id and not p.is_archived
      and (m.role = 'admin' or (m.role = 'engineer' and p.user_id = p_actor_id))
  )
$$;
revoke all on function private.can_save_takeoff_symbol_search(uuid, uuid, uuid) from public, anon, authenticated, service_role;

create function public.save_takeoff_symbol_search(p_tenant_id uuid, p_project_id uuid, p_actor_id uuid,
  p_item_id uuid, p_intent_key uuid, p_preparation_revision integer, p_report jsonb, p_pages jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  source_answer uuid := (p_report #>> '{example,answerId}')::uuid;
  answer_ids uuid[];
  answer public.takeoff_item_answers%rowtype;
  this_command uuid := pg_catalog.gen_random_uuid();
  input_digest text;
  previous public.takeoff_count_mark_commands%rowtype;
  prep_revision integer;
  result jsonb;
  revisions jsonb := '{}'::jsonb;
  changed uuid[] := '{}';
  report_plan jsonb;
  entry jsonb;
  candidate jsonb;
  proposal jsonb;
  page_number integer;
  target_page_id uuid;
  bounds numeric[];
  hit_x numeric;
  hit_y numeric;
  mark_id uuid;
  next_revision integer;
  total_added integer := 0;
  count_on_page integer;
  last_event uuid;
begin
  if p_tenant_id is null or p_project_id is null or p_actor_id is null or p_item_id is null or p_intent_key is null
    or source_answer is null or jsonb_typeof(p_report -> 'plans') is distinct from 'array'
    or jsonb_array_length(p_report -> 'plans') not between 1 and 12
    or pg_catalog.octet_length(p_report::text) > 900000
    or jsonb_typeof(p_pages) is distinct from 'array' or jsonb_array_length(p_pages) > 12
    or pg_catalog.octet_length(p_pages::text) > 4000000 then
    raise exception 'TAKEOFF_MARKS_INVALID' using errcode = '22023';
  end if;
  if private.can_save_takeoff_symbol_search(p_tenant_id, p_project_id, p_actor_id) is not true then
    raise exception 'TAKEOFF_MARKS_FORBIDDEN' using errcode = '42501';
  end if;
  perform 1 from public.estimate_projects p where p.tenant_id = p_tenant_id and p.id = p_project_id for share;
  input_digest := private.takeoff_sha256(jsonb_build_array(p_project_id, p_item_id, p_report -> 'example', p_report -> 'exclusions'));
  -- A transport retry of the same rectangle and exclusions returns the original report.
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('takeoff-symbol-search:' || p_intent_key::text, 0));
  if private.can_save_takeoff_symbol_search(p_tenant_id, p_project_id, p_actor_id) is not true then
    raise exception 'TAKEOFF_MARKS_FORBIDDEN' using errcode = '42501';
  end if;
  select c.* into previous from public.takeoff_count_mark_commands c
    where c.tenant_id = p_tenant_id and c.kind = 'edit' and c.intent_key = p_intent_key;
  if found then
    if previous.project_id <> p_project_id or previous.actor_id <> p_actor_id
      or previous.content_sha256 <> input_digest or not (previous.result ? 'symbol_item_id') then
      raise exception 'TAKEOFF_MARKS_INTENT_CONFLICT' using errcode = '23505';
    end if;
    return previous.result - 'symbol_item_id';
  end if;
  select p.revision into prep_revision from public.takeoff_preparations p
    where p.project_id = p_project_id and p.tenant_id = p_tenant_id for share;
  if coalesce(prep_revision, 0) is distinct from p_preparation_revision then
    raise exception 'TAKEOFF_SYMBOL_SCOPE_CHANGED' using errcode = '40001';
  end if;

  answer_ids := array(select source_answer union select (p.value ->> 'answerId')::uuid from jsonb_array_elements(p_pages) p);
  -- Same ordering as edits: project, jobs, answers, mark revisions, page geometries.
  perform j.id from public.takeoff_jobs j where j.tenant_id = p_tenant_id and j.project_id = p_project_id
    and j.id in (select a.job_id from public.takeoff_item_answers a where a.id = any(answer_ids))
    order by j.id for share;
  for answer in select a.* from public.takeoff_item_answers a
    where a.id = any (answer_ids) and a.tenant_id = p_tenant_id and a.project_id = p_project_id
      and a.item_id = p_item_id order by a.id for key share
  loop
    select p.value into report_plan from jsonb_array_elements(p_report -> 'plans') p
      where p.value ->> 'answerId' = answer.id::text;
    if report_plan is null or report_plan ->> 'fileId' is distinct from answer.plan_file_id::text
      or report_plan ->> 'jobId' is distinct from answer.job_id::text
      or report_plan ->> 'generation' is distinct from answer.plan_generation
      or report_plan ->> 'sha256' is distinct from answer.plan_content_sha256
      or not private.takeoff_count_answer_is_current(answer)
      or not exists (select 1 from public.takeoff_jobs j where j.id = answer.job_id and j.status = 'completed')
      or not exists (select 1 from private.resolve_takeoff_plan_location_source(p_tenant_id, p_project_id, answer.plan_file_id) f
        where f.current_copy and f.source_id = answer.plan_logical_id)
      or not exists (select 1 from public.takeoff_list_revision_entries e where e.revision_id = answer.list_revision_id
        and e.item_id = answer.item_id and private.takeoff_count_unit_counts(e.expected_unit)) then
      raise exception 'TAKEOFF_SYMBOL_SCOPE_CHANGED' using errcode = '40001';
    end if;
    insert into public.takeoff_count_answer_states (answer_id, tenant_id, project_id, revision, member_edited)
    values (answer.id, p_tenant_id, p_project_id, 0, false) on conflict (answer_id) do nothing;
    perform 1 from public.takeoff_count_answer_states s where s.answer_id = answer.id for update;
    answer_ids := array_remove(answer_ids, answer.id);
  end loop;
  if cardinality(answer_ids) <> 0 then
    raise exception 'TAKEOFF_SYMBOL_SCOPE_CHANGED' using errcode = '40001';
  end if;

  if private.can_save_takeoff_symbol_search(p_tenant_id, p_project_id, p_actor_id) is not true then
    raise exception 'TAKEOFF_MARKS_FORBIDDEN' using errcode = '42501';
  end if;
  for entry in select p.value from jsonb_array_elements(p_pages) p
    join public.takeoff_item_answers a on a.id = (p.value ->> 'answerId')::uuid
    order by a.plan_logical_id, a.plan_content_sha256, (p.value ->> 'page')::integer
  loop
    select a.* into strict answer from public.takeoff_item_answers a where a.id = (entry ->> 'answerId')::uuid;
    page_number := (entry ->> 'page')::integer;
    if not coalesce(page_number = any(private.takeoff_count_answer_scope(answer)), false) then
      raise exception 'TAKEOFF_MARKS_PAGE_OUTSIDE' using errcode = '22023';
    end if;
    if jsonb_typeof(entry -> 'marks') is distinct from 'array' or jsonb_array_length(entry -> 'marks') > 200 then
      raise exception 'TAKEOFF_MARKS_INVALID' using errcode = '22023';
    end if;
    if jsonb_array_length(entry -> 'marks') = 0 then continue; end if;
    if not private.takeoff_count_mark_publication_well_formed(
      jsonb_build_array(entry - array['answerId', 'marks']), entry -> 'marks') then
      raise exception 'TAKEOFF_MARKS_INVALID' using errcode = '22023';
    end if;
    target_page_id := private.takeoff_count_page_for(answer, page_number, entry -> 'geometry');
    count_on_page := 0;
    for candidate in select m.value from jsonb_array_elements(entry -> 'marks') m loop
      proposal := candidate #> '{proposals,0}';
      if (candidate ->> 'page')::integer <> page_number or jsonb_array_length(candidate -> 'proposals') <> 1
        or proposal ->> 'item_id' is distinct from p_item_id::text or proposal ->> 'state' is distinct from 'proposed'
        or proposal ->> 'method' not in ('symbol_vector', 'symbol_raster', 'symbol_keypoints') then
        raise exception 'TAKEOFF_MARKS_INVALID' using errcode = '22023';
      end if;
      hit_x := (candidate ->> 'x')::numeric;
      hit_y := (candidate ->> 'y')::numeric;
      bounds := private.takeoff_count_mark_box(candidate -> 'box');
      -- Consult both the original evidence (even after a move or a removal) and the
      -- current mark. A replay never restores a false positive or doubles a manual point.
      if exists (select 1 from public.takeoff_count_mark_proposals q
        where q.answer_id = answer.id and q.page_id = target_page_id and (q.source_key = proposal ->> 'source_key'
          or (q.source_ref is distinct from 'example:' || this_command::text
            and private.takeoff_count_same_object(target_page_id, q.x, q.y, hit_x, hit_y)
            and (q.box is null or bounds is null
              or greatest(0, least(q.box[3], bounds[3]) - greatest(q.box[1], bounds[1]))
                * greatest(0, least(q.box[4], bounds[4]) - greatest(q.box[2], bounds[2]))
                >= 0.55 * least((q.box[3] - q.box[1]) * (q.box[4] - q.box[2]),
                  (bounds[3] - bounds[1]) * (bounds[4] - bounds[2]))))))
        or exists (select 1 from public.takeoff_count_mark_attributions a join public.takeoff_count_marks m on m.id = a.mark_id
          where a.answer_id = answer.id and a.page_id = target_page_id and (m.origin = 'manual' or m.position_revision > 1)
            and (private.takeoff_count_same_object(target_page_id, m.x, m.y, hit_x, hit_y)
              or (m.position_revision > 1 and exists (
                select 1 from public.takeoff_count_mark_events e
                where e.answer_id = answer.id and e.mark_id = m.id and e.page = page_number and e.gesture in ('move', 'add')
                  and private.takeoff_count_same_object(target_page_id, (e.after ->> 'x')::numeric,
                    (e.after ->> 'y')::numeric, hit_x, hit_y))))) then
        continue;
      end if;
      insert into public.takeoff_count_marks (tenant_id, project_id, page_id, origin, x, y, box, position_revision, created_job_id)
        values (p_tenant_id, p_project_id, target_page_id, 'machine', hit_x, hit_y, bounds, 1, answer.job_id) returning id into mark_id;
      insert into public.takeoff_count_mark_attributions (mark_id, answer_id, tenant_id, project_id, page_id, state)
        values (mark_id, answer.id, p_tenant_id, p_project_id, target_page_id, 'proposed');
      insert into public.takeoff_count_mark_proposals (tenant_id, project_id, mark_id, page_id, answer_id, job_id, generation,
        source_key, method, method_version, proposed_state, x, y, box, raw_centre, raw_box, raw_frame, source_ref, confidence)
      values (p_tenant_id, p_project_id, mark_id, target_page_id, answer.id, answer.job_id, 1,
        proposal ->> 'source_key', proposal ->> 'method', proposal ->> 'method_version', 'proposed', hit_x, hit_y, bounds,
        private.takeoff_count_mark_numbers(proposal -> 'raw_centre', 2, -10000000, 10000000),
        private.takeoff_count_mark_numbers(proposal -> 'raw_box', 4, -10000000, 10000000),
        proposal ->> 'raw_frame', 'example:' || this_command::text, (proposal ->> 'confidence')::numeric);
      count_on_page := count_on_page + 1;
    end loop;
    if count_on_page = 0 then continue; end if;
    if not (answer.id = any(changed)) then
      select s.revision + 1 into next_revision from public.takeoff_count_answer_states s where s.answer_id = answer.id;
      revisions := revisions || jsonb_build_object(answer.id::text, jsonb_build_object('expected', next_revision - 1, 'new', next_revision));
      changed := array_append(changed, answer.id);
    end if;
    next_revision := (revisions #>> array[answer.id::text, 'new'])::integer;
    total_added := total_added + count_on_page;
    last_event := private.takeoff_count_mark_event(this_command, p_tenant_id, p_project_id, answer.id, next_revision,
      'proposed', null, page_number, null, jsonb_build_object('proposed', count_on_page, 'symbol_example', true), null, null, p_actor_id);
    insert into public.takeoff_count_answer_pages (answer_id, page, tenant_id, project_id, changed_revision)
      values (answer.id, page_number, p_tenant_id, p_project_id, next_revision)
      on conflict (answer_id, page) do update set changed_revision = excluded.changed_revision;
    update public.takeoff_count_answer_states s set revision = next_revision, last_event_id = last_event,
      updated_at = pg_catalog.clock_timestamp() where s.answer_id = answer.id;
  end loop;
  if exists (select 1 from public.takeoff_count_mark_attributions a where a.answer_id = any(changed)
    group by a.answer_id having count(*) > 20000) then
    raise exception 'TAKEOFF_MARKS_LIMIT_EXCEEDED' using errcode = '22023';
  end if;
  result := jsonb_build_object('report', p_report, 'added', total_added, 'answerIds', to_jsonb(changed));
  insert into public.takeoff_count_mark_commands (id, tenant_id, project_id, kind, intent_key, actor_id, content_sha256, revisions, result)
    values (this_command, p_tenant_id, p_project_id, 'edit', p_intent_key, p_actor_id, input_digest, revisions,
      result || jsonb_build_object('symbol_item_id', p_item_id));
  if private.can_save_takeoff_symbol_search(p_tenant_id, p_project_id, p_actor_id) is not true then
    raise exception 'TAKEOFF_MARKS_FORBIDDEN' using errcode = '42501';
  end if;
  return result;
end;
$$;
revoke all on function public.save_takeoff_symbol_search(uuid, uuid, uuid, uuid, uuid, integer, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.save_takeoff_symbol_search(uuid, uuid, uuid, uuid, uuid, integer, jsonb, jsonb) to service_role;
