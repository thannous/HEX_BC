begin;

-- User overlays belong to an immutable measured item and its vector page.
-- The existing geometry table's read policy also applies to the overlays.
alter table public.takeoff_item_geometries
  add column surface_deductions jsonb
  check (surface_deductions is null or (
    jsonb_typeof(surface_deductions) = 'object'
    and octet_length(surface_deductions::text) <= 131072
    and jsonb_typeof(surface_deductions -> 'zones') = 'array'
    and jsonb_typeof(surface_deductions -> 'revision') = 'number'
  ));

create function public.read_takeoff_surface_dossier_stamp(p_tenant_id uuid, p_project_id uuid)
returns text language sql stable security invoker set search_path = '' as $$
  select takeoff_internal.rule_dossier_revision_stamp(p_tenant_id, p_project_id)
$$;
revoke all on function public.read_takeoff_surface_dossier_stamp(uuid, uuid) from public, anon, authenticated;
grant execute on function public.read_takeoff_surface_dossier_stamp(uuid, uuid) to service_role;

create function public.write_takeoff_surface_deductions(
  p_tenant_id uuid, p_job_id uuid, p_item_id uuid, p_page_id uuid,
  p_actor_id uuid, p_dossier_stamp text, p_source_hash text,
  p_expected_revision integer, p_expected_scale jsonb, p_deductions jsonb
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  job public.takeoff_jobs;
  previous_bytes integer;
begin
  -- Serialize with the calibration check before comparing the scale and changing the overlay.
  select j.* into job
    from public.takeoff_jobs j
    join public.estimate_projects p on p.id = j.project_id and p.tenant_id = j.tenant_id and not p.is_archived
    join public.tenant_memberships m on m.tenant_id = j.tenant_id and m.user_id = p_actor_id
    where j.tenant_id = p_tenant_id and j.id = p_job_id and j.status = 'completed' and j.level = 'C'
      and (m.role = 'admin' or (m.role = 'engineer' and (p.user_id = p_actor_id or j.estimate_version_id is not null)))
    for update of j;

  if not found or p_dossier_stamp is null
    or p_dossier_stamp is distinct from takeoff_internal.rule_dossier_revision_stamp(job.tenant_id, job.project_id)
    or p_expected_revision < 0 or p_deductions ->> 'revision' is distinct from (p_expected_revision + 1)::text then
    return false;
  end if;

  select octet_length(g.surface_deductions::text) into previous_bytes
    from public.takeoff_item_geometries g
    where g.tenant_id = job.tenant_id and g.job_id = job.id and g.takeoff_item_id = p_item_id and g.vector_page_id = p_page_id;

  update public.takeoff_item_geometries g
    set surface_deductions = p_deductions
    from public.takeoff_vector_pages page, public.takeoff_items item
    where g.tenant_id = job.tenant_id and g.job_id = job.id and g.takeoff_item_id = p_item_id and g.vector_page_id = p_page_id
      and page.id = g.vector_page_id and page.tenant_id = g.tenant_id and page.job_id = g.job_id
      and page.reading -> 'scale' = p_expected_scale
      and item.id = g.takeoff_item_id and item.tenant_id = g.tenant_id and item.job_id = g.job_id
      and item.source_page = page.source_page and item.unit = 'm2'
      and g.geometry ->> 'kind' = 'surface'
      and coalesce((g.surface_deductions ->> 'revision')::integer, 0) = p_expected_revision
      and exists (select 1 from jsonb_array_elements(job.preparation_snapshot #> '{preparation,sources}') source
        where source ->> 'document_id' = page.plan_file_id::text
          and source ->> 'plan_set_id' = job.plan_set_id::text
          and source ->> 'kind' = 'plan' and source ->> 'active' = 'true' and source ->> 'confirmed' = 'true'
          and source ->> 'content_hash' = p_source_hash);

  if not found then return false; end if;

  -- The job lock serializes growth. A failure rolls back the update, and
  -- reductions remain possible while the overlay is at its limit.
  if octet_length(p_deductions::text) > coalesce(previous_bytes, 0) and (
    select sum(octet_length(g.surface_deductions::text))
    from public.takeoff_item_geometries g
    where g.tenant_id = job.tenant_id and g.job_id = job.id and g.surface_deductions is not null
  ) > 2 * 1024 * 1024 then
    raise exception 'TAKEOFF_SURFACE_DEDUCTIONS_TOO_LARGE' using errcode = '22023';
  end if;
  return true;
end;
$$;
revoke all on function public.write_takeoff_surface_deductions(uuid, uuid, uuid, uuid, uuid, text, text, integer, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.write_takeoff_surface_deductions(uuid, uuid, uuid, uuid, uuid, text, text, integer, jsonb, jsonb) to service_role;

commit;
