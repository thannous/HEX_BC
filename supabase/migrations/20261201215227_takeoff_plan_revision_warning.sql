-- TI-758: a conflict between plan versions suspends the detail's priority and stays a review warning.
begin;

create or replace function public.takeoff_item_rule_blocked(
  p_rule_results jsonb,
  p_rules_stale boolean,
  p_is_verified boolean
)
returns boolean
language sql
stable
set search_path = pg_catalog, pg_temp
as $$
  select coalesce(p_rules_stale, false) or exists (
    select 1
    from pg_catalog.jsonb_array_elements(
      case when pg_catalog.jsonb_typeof(p_rule_results) = 'array' then p_rule_results else '[]'::jsonb end
    ) as entry(value)
    where entry.value ->> 'status' = 'fail'
      and coalesce(entry.value ->> 'code', '') not in ('DN_NETWORK_NETWORK_MISSING', 'DN_NETWORK_MATERIAL_MISSING', 'DN_NETWORK_DN_MISSING', 'DN_NETWORK_DN_NOT_IN_SERIES', 'ZONE_OVERLAP_DUPLICATE', 'ZONE_OVERLAP_UNREGISTERED', 'ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN', 'PLAN_REVISION_CONFLICT', 'SCALE_DIMENSION_MISMATCH', 'AREA_PRINTED_MISMATCH', 'ROOM_OVERLAP', 'CLOSED_BOX_LABEL', 'CLOSED_BOX_SHAPE', 'NON_OBSERVABLE_TO_ENTER')
      and (
        entry.value -> 'acceptable' is distinct from 'true'::jsonb
        or not coalesce(p_is_verified, false)
      )
      and not public.takeoff_rule_failure_left_out(entry.value)
  );
$$;

-- Fingerprint the same dossier inputs as readPlanRevisionSelection. Hash individual rows before aggregating and
-- order by stable IDs. The preparation's revision and draft also cover changes that affect schema validation.
create function takeoff_internal.rule_dossier_revision_stamp(p_tenant_id uuid, p_project_id uuid)
returns text language sql stable security invoker set search_path = pg_catalog as $$
  select encode(sha256(convert_to(jsonb_build_array(
    (select jsonb_build_array(prep.revision, encode(sha256(convert_to(prep.draft::text, 'UTF8')), 'hex'))
      from public.takeoff_preparations prep
      where prep.tenant_id = p_tenant_id and prep.project_id = p_project_id),
    (select string_agg(encode(sha256(convert_to(jsonb_build_array(
        file.id, file.plan_set_id, file.file_name, file.file_path, file.file_size_bytes, file.file_hash,
        file.page_count, file.updated_at, file.metadata -> 'original_file_name', file.metadata -> 'revision',
        file.metadata -> 'logical_document_id'
      )::text, 'UTF8')), 'hex'), '' order by file.id)
      from public.plan_sets plans
      join public.plan_files file on file.plan_set_id = plans.id and file.tenant_id = plans.tenant_id
      where plans.tenant_id = p_tenant_id and plans.project_id = p_project_id
        and (file.metadata ->> 'intake_cleanup_pending') is distinct from 'true')
  )::text, 'UTF8')), 'hex');
$$;
revoke all on function takeoff_internal.rule_dossier_revision_stamp(uuid, uuid) from public, anon, authenticated;
grant execute on function takeoff_internal.rule_dossier_revision_stamp(uuid, uuid) to service_role;

-- Keep the revision inputs as a separate part of the stamp. A batch that reopens lines may advance the line stamp,
-- but the next batch must still use the same dossier and read-plan inputs.
create or replace function public.takeoff_rule_version_stamp(p_tenant_id uuid, p_estimate_version_id uuid)
returns text language sql stable security invoker set search_path = pg_catalog as $$
  with job_ids as (
    select id from public.takeoff_jobs
    where tenant_id = p_tenant_id and estimate_version_id = p_estimate_version_id
    union
    select takeoff_job_id from public.takeoff_version_links
    where tenant_id = p_tenant_id and target_version_id = p_estimate_version_id
  ), jobs as materialized (
    select job.id, job.status, job.project_id, job.estimate_version_id,
      job.preparation_snapshot #> '{preparation,sources}' as sources
    from job_ids join public.takeoff_jobs job on job.id = job_ids.id
    where job.tenant_id = p_tenant_id
      and job.status in ('completed'::public.takeoff_job_status, 'applied'::public.takeoff_job_status)
  ), vector_jobs as materialized (
    select job.* from jobs job where exists (select 1 from public.takeoff_vector_pages page
      where page.tenant_id = p_tenant_id and page.job_id = job.id)
  ), projects as (
    select distinct project_id from vector_jobs where project_id is not null
  )
  select case when exists (select 1 from vector_jobs) then encode(sha256(convert_to(jsonb_build_array(
    (select string_agg(takeoff_internal.rule_dossier_revision_stamp(p_tenant_id, project_id), '' order by project_id) from projects),
    (select string_agg(encode(sha256(convert_to(jsonb_build_array(job.id, job.project_id, job.status, job.sources,
        (select string_agg(encode(sha256(convert_to(jsonb_build_array(page.id, page.plan_file_id, page.source_file_name,
            page.source_page)::text, 'UTF8')), 'hex'), '' order by page.id)
          from public.takeoff_vector_pages page where page.tenant_id = p_tenant_id and page.job_id = job.id)
      )::text, 'UTF8')), 'hex'), '' order by job.id) from vector_jobs job)
  )::text, 'UTF8')), 'hex') || ':' else '' end || md5(
    coalesce((select string_agg(job.id::text || ':' || job.status::text, ',' order by job.id)
      from jobs job where job.estimate_version_id = p_estimate_version_id), '') || '|' ||
    coalesce((select string_agg(item.id::text || ':' || item.updated_at::text, ',' order by item.id)
      from public.takeoff_items item join jobs job on job.id = item.job_id
      where item.tenant_id = p_tenant_id and job.estimate_version_id = p_estimate_version_id), '') || '|' ||
    coalesce((select string_agg(item.id::text || ':' || item.updated_at::text, ',' order by item.id)
      from public.estimate_items item where item.tenant_id = p_tenant_id and item.version_id = p_estimate_version_id
        and item.source_provider = 'dpgf'), '') || '|' ||
    coalesce((select string_agg(link.id::text || ':' || link.estimate_item_id::text || ':' || link.takeoff_item_id::text || ':' || link.updated_at::text, ',' order by link.id)
      from public.takeoff_dpgf_links link where link.tenant_id = p_tenant_id and link.version_id = p_estimate_version_id), '') || '|' ||
    coalesce((select string_agg(decision.id::text || ':' || decision.updated_at::text, ',' order by decision.id)
      from public.takeoff_dpgf_review_decisions decision where decision.tenant_id = p_tenant_id
        and decision.version_id = p_estimate_version_id), '')
  );
$$;

create or replace function public.takeoff_rule_job_stamp(p_tenant_id uuid, p_project_id uuid, p_job_id uuid)
returns text language sql stable security invoker set search_path = '' as $$
  -- A job without vector pages never reads plan revision choices. Keep its saved send receipts comparable.
  select case when exists (select 1 from public.takeoff_vector_pages page
    where page.tenant_id = j.tenant_id and page.job_id = j.id)
    then takeoff_internal.rule_dossier_revision_stamp(j.tenant_id, j.project_id) || ':' else '' end ||
    md5((jsonb_build_array(j.id, j.status, j.preparation_snapshot,
    (select jsonb_agg(jsonb_build_array(i.id, i.updated_at, i.rules_stale_at, i.designation, i.quantity, i.unit,
        i.metadata, i.source_file_name, i.source_page, i.is_excluded, i.is_verified, i.quantity_entry_category) order by i.id)
      from public.takeoff_items i where i.job_id = j.id and i.tenant_id = j.tenant_id),
    (select jsonb_agg(jsonb_build_array(p.id, p.plan_file_id, p.source_file_name, p.source_page, p.reading, p.rule_anchors) order by p.id)
      from public.takeoff_vector_pages p where p.job_id = j.id and p.tenant_id = j.tenant_id),
    (select jsonb_agg(jsonb_build_array(g.takeoff_item_id, g.vector_page_id, g.geometry - 'transform') order by g.takeoff_item_id)
      from public.takeoff_item_geometries g where g.job_id = j.id and g.tenant_id = j.tenant_id)
  ) || coalesce((select jsonb_build_array(jsonb_agg(jsonb_build_array(a.id, a.content_sha256, head.id) order by a.id))
      from public.takeoff_item_answers a
      cross join lateral (select h.id from public.takeoff_item_answers h
        where h.tenant_id = a.tenant_id and h.project_id = a.project_id and h.item_id = a.item_id
          and h.plan_logical_id = a.plan_logical_id and not h.comparison_only
        order by h.reading_revision desc limit 1) head
      where a.job_id = j.id and a.tenant_id = j.tenant_id
      having count(*) > 0), '[]'::jsonb))::text)
  from public.takeoff_jobs j
  where j.id = p_job_id and j.project_id = p_project_id and j.tenant_id = p_tenant_id
    and j.estimate_version_id is null;
$$;

commit;
