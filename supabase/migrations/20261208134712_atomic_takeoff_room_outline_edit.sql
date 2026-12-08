begin;

-- Serialize the item, vector page and rule inputs with room creation, calibration and send.
create function public.edit_takeoff_room_outline(
  p_tenant_id uuid, p_job_id uuid, p_page_id uuid, p_item_id uuid, p_actor_id uuid,
  p_expected_updated_at timestamptz, p_request jsonb, p_geometry jsonb default null, p_proof jsonb default null
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  scope record;
  job public.takeoff_jobs;
  page public.takeoff_vector_pages;
  current_item public.takeoff_items;
  saved_item public.takeoff_items;
  stored public.takeoff_item_geometries;
  changes jsonb := p_request -> 'changes';
  intent text := p_request ->> 'intent';
  digest text := p_request ->> 'digest';
  removal boolean := p_request ->> 'action' = 'remove';
  replayed boolean := false;
  geometry_changed boolean := false;
  area numeric;
  reason text := p_request ->> 'reason';
  old_segments bigint;
  next_segments integer;
  total_segments bigint;
  saved_metadata jsonb;
  changed_at timestamptz;
begin
  if p_expected_updated_at is null or intent is null or digest is null or digest !~ '^[0-9a-f]{64}$'
    or coalesce(p_request ->> 'action', '') not in ('update', 'remove')
    or (removal and (nullif(btrim(reason), '') is null or char_length(reason) > 500))
    or (changes is not null and (jsonb_typeof(changes) is distinct from 'object'
      or jsonb_typeof(changes -> 'metadata') is distinct from 'object'
      or nullif(btrim(changes ->> 'designation'), '') is null
      or char_length(changes ->> 'designation') > 200
      or char_length(changes ->> 'evidence') > 500)) then
    raise exception 'TAKEOFF_ROOM_OUTLINE_INVALID' using errcode = '22023';
  end if;

  select j.project_id, j.estimate_version_id into scope from public.takeoff_jobs j
    where j.id = p_job_id and j.tenant_id = p_tenant_id;
  if not found then return null; end if;
  if p_geometry is null then
    perform 1 from public.estimate_projects where id = scope.project_id and tenant_id = p_tenant_id for share;
  else
    -- Block new plan sets or preparations until the measured contour commits.
    perform 1 from public.estimate_projects where id = scope.project_id and tenant_id = p_tenant_id for update nowait;
  end if;
  if not found then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended('takeoff-item-review:' || scope.project_id::text, 0));
  if scope.estimate_version_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('takeoff-rules:' || scope.estimate_version_id::text, 0));
  end if;
  perform pg_advisory_xact_lock(hashtextextended('takeoff-job-rules:' || p_job_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('takeoff-job:' || p_job_id::text, 0));

  select j.* into job
    from public.takeoff_jobs j
    join public.estimate_projects project on project.id = j.project_id and project.tenant_id = j.tenant_id
      and not project.is_archived
    join public.tenants tenant on tenant.id = j.tenant_id and tenant.is_active
    join public.tenant_memberships member on member.tenant_id = j.tenant_id and member.user_id = p_actor_id
    where j.id = p_job_id and j.tenant_id = p_tenant_id
      and j.status = 'completed' and j.level = 'C' and j.plan_set_id is not null
      and j.project_id = scope.project_id and j.estimate_version_id is not distinct from scope.estimate_version_id
      and (member.role = 'admin' or (member.role = 'engineer' and project.user_id = p_actor_id))
      and (j.estimate_version_id is null or exists (
        select 1 from public.estimate_versions version
        where version.id = j.estimate_version_id and version.tenant_id = j.tenant_id and version.project_id = j.project_id
      ))
    for update of j for share of member, tenant;
  if not found then return null; end if;

  select p.* into page from public.takeoff_vector_pages p
    where p.id = p_page_id and p.tenant_id = p_tenant_id and p.job_id = p_job_id and p.plan_file_id is not null
    for update;
  if not found then return null; end if;
  select i.* into current_item from public.takeoff_items i
    where i.id = p_item_id and i.tenant_id = p_tenant_id and i.job_id = p_job_id
      and i.metadata ->> 'source' = 'room_outline_proposal'
    for update nowait;
  if not found then return null; end if;
  select g.* into stored from public.takeoff_item_geometries g
    where g.takeoff_item_id = p_item_id and g.tenant_id = p_tenant_id and g.job_id = p_job_id
      and g.vector_page_id = p_page_id and g.geometry ->> 'kind' = 'surface'
      and (g.geometry -> 'groups') ? 'proposal:piece'
    for update nowait;
  if not found then return null; end if;

  -- Replay before checking the original token. The result is valid only while the recorded content still holds.
  if removal and current_item.is_excluded then
    changes := null;
    replayed := true;
  elsif not removal and current_item.metadata ->> 'room_outline_edit_intent' = intent then
    if current_item.metadata ->> 'room_outline_edit_command_sha256' is distinct from digest then
      raise exception 'TAKEOFF_ROOM_OUTLINE_INTENT_CONFLICT' using errcode = 'PT409';
    end if;
    replayed := true;
    if current_item.metadata ->> 'room_outline_edit_atomic' = intent then
      if jsonb_build_object('designation', current_item.designation, 'quantity', current_item.quantity,
        'evidence', current_item.evidence) is distinct from current_item.metadata -> 'room_outline_edit_target' then
        return null;
      end if;
      changes := null;
    end if;
  end if;

  if changes is null then
    if (not replayed and current_item.is_excluded)
      or ((not replayed or (not removal and current_item.metadata ->> 'room_outline_edit_atomic' is distinct from intent))
        and current_item.updated_at is distinct from p_expected_updated_at) then
      return null;
    end if;
    return jsonb_build_object('item', to_jsonb(current_item), 'geometry', stored.geometry,
      'replayed', replayed, 'changed', false);
  end if;
  if current_item.is_excluded or current_item.updated_at is distinct from p_expected_updated_at
    or stored.geometry -> 'polygon_m' is distinct from p_request -> 'previous_polygon' then
    return null;
  end if;

  saved_metadata := changes -> 'metadata';
  if p_geometry is not null then
    if jsonb_typeof(p_geometry) is distinct from 'object' or p_geometry ->> 'kind' is distinct from 'surface'
      or not coalesce((p_geometry -> 'groups') ? 'proposal:piece', false)
      or octet_length(p_geometry::text) > 524288
      or jsonb_typeof(p_geometry -> 'area_m2') is distinct from 'number'
      or jsonb_typeof(p_geometry -> 'polygon_m') is distinct from 'array' then
      raise exception 'TAKEOFF_ROOM_OUTLINE_INVALID' using errcode = '22023';
    end if;
    area := (p_geometry ->> 'area_m2')::numeric;
    if area <= 0 or area > 999999999.999 or area <> round(area, 3)
      or jsonb_array_length(p_geometry -> 'polygon_m') not between 6 and 192
      or mod(jsonb_array_length(p_geometry -> 'polygon_m'), 2) <> 0 then
      raise exception 'TAKEOFF_ROOM_OUTLINE_INVALID' using errcode = '22023';
    end if;
    if current_item.unit <> 'm2' or current_item.quantity_entry_category is not null
      or current_item.quantity_reductions <> '[]'::jsonb
      or coalesce(current_item.metadata -> 'surface_deductions', 'null'::jsonb) <> 'null'::jsonb
      or coalesce(stored.surface_deductions -> 'zones', '[]'::jsonb) <> '[]'::jsonb
      or (current_item.quantity is distinct from (stored.geometry ->> 'area_m2')::numeric
        and not coalesce(p_request -> 'repair_polygon' = current_item.metadata -> 'room_outline_edit_polygon_m'
          and current_item.metadata ? 'room_outline_edit_pending'
          and current_item.quantity = (current_item.metadata #>> '{room_outline_edit_target,quantity}')::numeric, false)) then
      raise exception 'TAKEOFF_ROOM_OUTLINE_QUANTITY_CONFLICT' using errcode = 'PT409';
    end if;

    -- Stabilize the inputs used by the dossier fingerprint before comparing it and the exact page scale.
    perform 1 from public.takeoff_preparations prep
      where prep.tenant_id = p_tenant_id and prep.project_id = job.project_id for share nowait;
    perform 1 from public.plan_sets plans where plans.tenant_id = p_tenant_id and plans.project_id = job.project_id
      order by plans.id for update nowait;
    perform 1 from public.plan_sets plans join public.plan_files file
      on file.plan_set_id = plans.id and file.tenant_id = plans.tenant_id
      where plans.tenant_id = p_tenant_id and plans.project_id = job.project_id
      order by file.id for share of file nowait;
    if p_proof ->> 'dossier_stamp' is null
      or p_proof ->> 'dossier_stamp' is distinct from takeoff_internal.rule_dossier_revision_stamp(p_tenant_id, job.project_id)
      or p_proof -> 'scale' is null
      or page.reading -> 'scale' is distinct from p_proof -> 'scale'
      or not exists (
        select 1 from jsonb_array_elements(job.preparation_snapshot #> '{preparation,sources}') source
        where source ->> 'document_id' = page.plan_file_id::text
          and source ->> 'plan_set_id' = job.plan_set_id::text
          and source ->> 'kind' = 'plan' and source ->> 'active' = 'true' and source ->> 'confirmed' = 'true'
          and source ->> 'content_hash' = p_proof ->> 'source_hash'
      ) then return null; end if;

    -- Room replacements have only an outer polygon. Other geometries may also have segments and holes.
    if p_geometry -> 'segments_m' is distinct from '[]'::jsonb or p_geometry ? 'holes_m' then
      raise exception 'TAKEOFF_ROOM_OUTLINE_INVALID' using errcode = '22023';
    end if;
    next_segments := jsonb_array_length(p_geometry -> 'polygon_m') / 2;
    old_segments := jsonb_array_length(stored.geometry -> 'polygon_m') / 2;
    if next_segments > old_segments then
      select coalesce(sum(
        (case when jsonb_typeof(g.geometry -> 'segments_m') = 'array' then jsonb_array_length(g.geometry -> 'segments_m') else 0 end)
        + (case when jsonb_typeof(g.geometry -> 'polygon_m') = 'array' then (jsonb_array_length(g.geometry -> 'polygon_m') + 1) / 2 else 0 end)
        + coalesce((select sum((jsonb_array_length(h.value) + 1) / 2)
          from jsonb_array_elements(case when jsonb_typeof(g.geometry -> 'holes_m') = 'array'
            then g.geometry -> 'holes_m' else '[]'::jsonb end) h(value) where jsonb_typeof(h.value) = 'array'), 0)
      ), 0) into total_segments from public.takeoff_item_geometries g
        where g.tenant_id = p_tenant_id and g.job_id = p_job_id and g.takeoff_item_id <> p_item_id;
      if total_segments + next_segments > 200000 then
        raise exception 'TAKEOFF_ROOM_OUTLINE_LIMIT_REACHED' using errcode = '22023';
      end if;
    end if;

    saved_metadata := saved_metadata || jsonb_build_object('source_hash', p_proof -> 'source_hash', 'dossier_stamp', p_proof -> 'dossier_stamp');
    geometry_changed := p_geometry -> 'polygon_m' is distinct from stored.geometry -> 'polygon_m';
  end if;

  changed_at := clock_timestamp();
  if not removal then
    saved_metadata := saved_metadata || jsonb_build_object('room_outline_edit_atomic', intent,
      'room_outline_edit_intent', intent, 'room_outline_edit_command_sha256', digest,
      'room_outline_edit_actor', p_actor_id, 'room_outline_edited_at', changed_at,
      'room_outline_edit_target', jsonb_build_object('designation', changes ->> 'designation',
        'quantity', coalesce(area, current_item.quantity), 'evidence', changes ->> 'evidence'));
  end if;

  -- An edit invalidates approval and all dependent rules, including a contour edit at the same area.
  update public.takeoff_items i set designation = changes ->> 'designation',
    quantity = coalesce(area, current_item.quantity), evidence = changes ->> 'evidence', metadata = saved_metadata,
    is_excluded = removal, exclusion_reason = case when removal then reason end,
    is_verified = false, verified_at = null, verified_by = null, verification_justification = null,
    rules_stale = true, rules_stale_at = changed_at, updated_at = changed_at
    where i.id = p_item_id and i.tenant_id = p_tenant_id and i.job_id = p_job_id returning i.* into saved_item;
  if geometry_changed then
    update public.takeoff_item_geometries g set geometry = p_geometry
      where g.takeoff_item_id = p_item_id and g.tenant_id = p_tenant_id and g.job_id = p_job_id and g.vector_page_id = p_page_id;
  end if;

  -- The existing review audit trigger journals authenticated writes. This service-only write
  -- records the same events with the checked actor, and adds the actual polygon change.
  insert into public.audit_logs (tenant_id, user_id, table_name, record_id, estimate_version_id, action, after_data)
  select p_tenant_id, p_actor_id, 'takeoff_items', p_job_id, job.estimate_version_id, event.action,
    jsonb_build_object('schema_version', 1, 'action', event.action, 'job_id', p_job_id, 'tenant_id', p_tenant_id,
      'user_id', p_actor_id, 'metadata', jsonb_build_object('item_id', p_item_id) || event.details)
  from (
    select 'takeoff.item.modified' as action, jsonb_build_object('field', field.name,
      'previous_value', field.previous, 'next_value', field.next, 'reason', null) as details
    from (values
      ('designation', to_jsonb(current_item.designation), to_jsonb(saved_item.designation)),
      ('quantity', to_jsonb(current_item.quantity), to_jsonb(saved_item.quantity)),
      ('evidence', to_jsonb(current_item.evidence), to_jsonb(saved_item.evidence)),
      ('is_verified', to_jsonb(current_item.is_verified), to_jsonb(saved_item.is_verified)),
      ('polygon_m', stored.geometry -> 'polygon_m',
        case when geometry_changed then p_geometry -> 'polygon_m' else stored.geometry -> 'polygon_m' end)
    ) field(name, previous, next)
    where field.previous is distinct from field.next
    union all
    select 'takeoff.item.excluded', jsonb_build_object('is_excluded', true, 'reason', reason) where removal
  ) event;

  return jsonb_build_object('item', to_jsonb(saved_item),
    'geometry', case when geometry_changed then p_geometry else stored.geometry end,
    'replayed', replayed, 'changed', true);
end;
$$;

revoke all on function public.edit_takeoff_room_outline(uuid, uuid, uuid, uuid, uuid, timestamptz, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.edit_takeoff_room_outline(uuid, uuid, uuid, uuid, uuid, timestamptz, jsonb, jsonb, jsonb)
  to service_role;

commit;
