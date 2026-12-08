begin;

-- Validated room outline proposals on a retained vector sheet.
-- Mirrors write_takeoff_surface_deductions locking, role, dossier stamp, attested source hash and scale checks.
create or replace function public.write_takeoff_room_outline(
  p_tenant_id uuid,
  p_job_id uuid,
  p_page_id uuid,
  p_actor_id uuid,
  p_dossier_stamp text,
  p_source_hash text,
  p_expected_scale jsonb,
  p_intent uuid,
  p_command_sha256 text,
  p_designation text,
  p_area_m2 numeric,
  p_evidence text,
  p_metadata jsonb,
  p_geometry jsonb
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  job public.takeoff_jobs;
  scope record;
  page record;
  existing record;
  current_scale jsonb;
  clean_designation text;
  merged_metadata jsonb;
  created_item_id uuid;
  page_proposals integer;
  total_geometries integer;
  total_segments integer;
  proposed_segments integer;
begin
  if p_intent is null
    or p_command_sha256 is null
    or p_command_sha256 !~ '^[0-9a-f]{64}$'
    or p_metadata is null
    or jsonb_typeof(p_metadata) <> 'object'
    or p_geometry is null
    or jsonb_typeof(p_geometry) <> 'object'
    or p_geometry ->> 'kind' <> 'surface'
    or octet_length(p_geometry::text) > 524288 then
    raise exception 'TAKEOFF_ROOM_OUTLINE_INVALID' using errcode = '22023';
  end if;

  clean_designation := btrim(coalesce(p_designation, ''));
  if char_length(clean_designation) < 1 or char_length(clean_designation) > 200 then
    raise exception 'TAKEOFF_ROOM_OUTLINE_INVALID' using errcode = '22023';
  end if;

  if p_area_m2 is null or p_area_m2 <= 0 or p_area_m2 > 999999999.999 or p_area_m2 <> round(p_area_m2, 3) then
    raise exception 'TAKEOFF_ROOM_OUTLINE_AREA_INVALID' using errcode = '22023';
  end if;

  select j.project_id, j.estimate_version_id into scope
    from public.takeoff_jobs j
    where j.id = p_job_id and j.tenant_id = p_tenant_id;
  if not found then return null; end if;

  perform 1 from public.estimate_projects
    where id = scope.project_id and tenant_id = p_tenant_id for share;
  perform pg_advisory_xact_lock(hashtextextended('takeoff-item-review:' || scope.project_id::text, 0));
  if scope.estimate_version_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('takeoff-rules:' || scope.estimate_version_id::text, 0));
  end if;
  perform pg_advisory_xact_lock(hashtextextended('takeoff-job-rules:' || p_job_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('takeoff-job:' || p_job_id::text, 0));

  select j.* into job
    from public.takeoff_jobs j
    join public.estimate_projects p on p.id = j.project_id and p.tenant_id = j.tenant_id and not p.is_archived
    join public.tenant_memberships m on m.tenant_id = j.tenant_id and m.user_id = p_actor_id
    where j.tenant_id = p_tenant_id
      and j.id = p_job_id
      and j.status = 'completed'
      and j.level = 'C'
      and j.plan_set_id is not null
      and j.project_id = scope.project_id
      and j.estimate_version_id is not distinct from scope.estimate_version_id
      and (m.role = 'admin' or (m.role = 'engineer' and (p.user_id = p_actor_id or j.estimate_version_id is not null)))
    for update of j for share of m;

  if not found
    or p_dossier_stamp is null
    or p_dossier_stamp is distinct from takeoff_internal.rule_dossier_revision_stamp(job.tenant_id, job.project_id) then
    return null;
  end if;

  select p.id, p.result_id, p.plan_file_id, p.source_file_name, p.source_page, p.reading -> 'scale' as scale
    into page
    from public.takeoff_vector_pages p
    where p.id = p_page_id
      and p.tenant_id = job.tenant_id
      and p.job_id = job.id
      and p.plan_file_id is not null
      and exists (
        select 1
        from jsonb_array_elements(job.preparation_snapshot #> '{preparation,sources}') source
        where source ->> 'document_id' = p.plan_file_id::text
          and source ->> 'plan_set_id' = job.plan_set_id::text
          and source ->> 'kind' = 'plan'
          and source ->> 'active' = 'true'
          and source ->> 'confirmed' = 'true'
          and source ->> 'content_hash' = p_source_hash
      )
    for update of p;

  if not found then return null; end if;

  current_scale := page.scale;
  if current_scale is null
    or current_scale ->> 'status' in ('unverified', 'zoned')
    or p_expected_scale is null
    or current_scale is distinct from p_expected_scale then
    return null;
  end if;

  -- Idempotent replay on the same intent + command digest under the job lock.
  select i.id, i.metadata ->> 'room_outline_command_sha256' as command_sha256
    into existing
    from public.takeoff_items i
    where i.tenant_id = job.tenant_id
      and i.job_id = job.id
      and i.metadata ->> 'room_outline_intent' = p_intent::text
    limit 1;
  if found then
    if existing.command_sha256 = p_command_sha256 then
      return jsonb_build_object('item_id', existing.id, 'replayed', true);
    end if;
    return null;
  end if;

  select count(*)::integer into page_proposals
    from public.takeoff_item_geometries g
    where g.tenant_id = job.tenant_id
      and g.job_id = job.id
      and g.vector_page_id = page.id
      and (g.geometry -> 'groups') ? 'proposal:piece';
  if page_proposals >= 200 then
    raise exception 'TAKEOFF_ROOM_OUTLINE_LIMIT_REACHED' using errcode = '22023';
  end if;

  proposed_segments := (
    case when jsonb_typeof(p_geometry -> 'segments_m') = 'array' then jsonb_array_length(p_geometry -> 'segments_m') else 0 end
    + case when jsonb_typeof(p_geometry -> 'polygon_m') = 'array' then (jsonb_array_length(p_geometry -> 'polygon_m') + 1) / 2 else 0 end
    + coalesce((
        select sum((jsonb_array_length(h.value) + 1) / 2)::integer
          from jsonb_array_elements(
            case when jsonb_typeof(p_geometry -> 'holes_m') = 'array' then p_geometry -> 'holes_m' else '[]'::jsonb end
          ) as h(value)
          where jsonb_typeof(h.value) = 'array'
      ), 0)
  );

  select
    count(*)::integer,
    coalesce(sum(
      (case when jsonb_typeof(g.geometry -> 'segments_m') = 'array' then jsonb_array_length(g.geometry -> 'segments_m') else 0 end)
      + (case when jsonb_typeof(g.geometry -> 'polygon_m') = 'array' then (jsonb_array_length(g.geometry -> 'polygon_m') + 1) / 2 else 0 end)
      + coalesce((
          select sum((jsonb_array_length(h.value) + 1) / 2)::integer
            from jsonb_array_elements(
              case when jsonb_typeof(g.geometry -> 'holes_m') = 'array' then g.geometry -> 'holes_m' else '[]'::jsonb end
            ) as h(value)
            where jsonb_typeof(h.value) = 'array'
        ), 0)
    ), 0)::integer
    into total_geometries, total_segments
    from public.takeoff_item_geometries g
    where g.tenant_id = job.tenant_id
      and g.job_id = job.id;
  if total_geometries >= 5000 or total_segments + proposed_segments > 200000 then
    raise exception 'TAKEOFF_ROOM_OUTLINE_LIMIT_REACHED' using errcode = '22023';
  end if;

  merged_metadata := p_metadata || jsonb_build_object(
    'source', 'room_outline_proposal',
    'vector_page_id', page.id,
    'source_hash', p_source_hash,
    'dossier_stamp', p_dossier_stamp,
    'room_outline_intent', p_intent::text,
    'room_outline_command_sha256', p_command_sha256
  );

  insert into public.takeoff_items (
    tenant_id,
    job_id,
    result_id,
    designation,
    quantity,
    unit,
    confidence,
    evidence,
    source_file_name,
    source_page,
    metadata,
    is_excluded,
    is_verified,
    rules_stale,
    rules_stale_at
  ) values (
    job.tenant_id,
    job.id,
    page.result_id,
    clean_designation,
    p_area_m2,
    'm2',
    null,
    coalesce(nullif(btrim(p_evidence), ''), 'Contour de pièce validé sur le plan'),
    page.source_file_name,
    page.source_page,
    merged_metadata,
    false,
    false,
    true,
    clock_timestamp()
  ) returning id into created_item_id;

  insert into public.takeoff_item_geometries (
    takeoff_item_id,
    tenant_id,
    job_id,
    vector_page_id,
    geometry,
    schema_version
  ) values (
    created_item_id,
    job.tenant_id,
    job.id,
    page.id,
    p_geometry,
    1
  );

  return jsonb_build_object('item_id', created_item_id, 'replayed', false);
end;
$$;

revoke all on function public.write_takeoff_room_outline(
  uuid, uuid, uuid, uuid, text, text, jsonb, uuid, text, text, numeric, text, jsonb, jsonb
) from public, anon, authenticated;

grant execute on function public.write_takeoff_room_outline(
  uuid, uuid, uuid, uuid, text, text, jsonb, uuid, text, text, numeric, text, jsonb, jsonb
) to service_role;

commit;
