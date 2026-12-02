begin;

-- A small revision token lets the version stamp avoid loading each full page reading.
alter table public.takeoff_vector_pages add column calibration_check_head text
  check (calibration_check_head ~ '^[0-9a-f]{64}$');

-- Keep the previous check in the reading while committing its replacement and affected review together.
create or replace function public.save_takeoff_calibration_check(
  p_tenant_id uuid, p_job_id uuid, p_project_id uuid, p_version_id uuid, p_actor_id uuid,
  p_page_id uuid, p_expected_scale jsonb, p_check jsonb, p_stamp text, p_items jsonb
)
returns integer
language plpgsql security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  job public.takeoff_jobs%rowtype;
  prior_scale jsonb;
  prior_checks jsonb;
  replaced_id text := p_check ->> 'replaces_check_id';
  current_stamp text;
  written integer;
  reopened integer;
begin
  if jsonb_typeof(p_items) is distinct from 'array'
    or jsonb_typeof(p_check) is distinct from 'object'
    or coalesce(p_check ->> 'id', '') !~ '^[0-9a-f]{64}$'
    or (p_check ? 'replaces_check_id' and coalesce(replaced_id, '') !~ '^[0-9a-f]{64}$')
    or jsonb_typeof(p_check #> '{comparison,consistent}') is distinct from 'boolean'
    or (replaced_id is null and p_check #> '{comparison,consistent}' = 'true'::jsonb
      and jsonb_array_length(p_items) <> 0) then
    raise exception 'TAKEOFF_CALIBRATION_CHECK_INVALID' using errcode = '22023';
  end if;

  perform 1 from public.estimate_projects
    where id = p_project_id and tenant_id = p_tenant_id for share;
  perform pg_advisory_xact_lock(hashtextextended('takeoff-item-review:' || p_project_id, 0));
  if p_version_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('takeoff-rules:' || p_version_id, 0));
  end if;
  perform pg_advisory_xact_lock(hashtextextended('takeoff-job-rules:' || p_job_id, 0));
  perform pg_advisory_xact_lock(hashtextextended('takeoff-job:' || p_job_id, 0));
  select * into job from public.takeoff_jobs
    where id = p_job_id and tenant_id = p_tenant_id and project_id = p_project_id
    and estimate_version_id is not distinct from p_version_id and status = 'completed' for update;
  if not found then return null; end if;

  perform 1 from public.tenant_memberships where tenant_id = p_tenant_id and user_id = p_actor_id for share;
  perform 1 from public.tenants where id = p_tenant_id for share;
  if public.takeoff_item_list_may_write(p_tenant_id, p_project_id, p_actor_id) is not true then
    raise exception 'TAKEOFF_CALIBRATION_CHECK_FORBIDDEN' using errcode = '42501';
  end if;

  select reading -> 'scale' into prior_scale from public.takeoff_vector_pages
    where id = p_page_id and job_id = p_job_id and tenant_id = p_tenant_id for update;
  if not found or jsonb_typeof(prior_scale -> 'calibration') is distinct from 'object' then return null; end if;
  prior_checks := coalesce(prior_scale #> '{calibration,checks}', '[]'::jsonb);
  if prior_checks @> jsonb_build_array(jsonb_build_object('id', p_check -> 'id')) then return 0; end if;
  if prior_scale is distinct from p_expected_scale or jsonb_array_length(prior_checks) >= 100 then return null; end if;
  if replaced_id is not null and (
    not prior_checks @> jsonb_build_array(jsonb_build_object('id', replaced_id))
    or prior_checks @> jsonb_build_array(jsonb_build_object('replaces_check_id', replaced_id))
  ) then return null; end if;
  if replaced_id is not null or p_check #> '{comparison,consistent}' = 'false'::jsonb then
    current_stamp := case when p_version_id is null
      then public.takeoff_rule_job_stamp(p_tenant_id, p_project_id, p_job_id)
      else public.takeoff_rule_version_stamp(p_tenant_id, p_version_id) end;
    if p_stamp is distinct from current_stamp then return null; end if;
  end if;

  update public.takeoff_vector_pages
    set reading = jsonb_set(reading, '{scale,calibration,checks}', prior_checks || jsonb_build_array(p_check)),
      calibration_check_head = p_check ->> 'id'
    where id = p_page_id and job_id = p_job_id and tenant_id = p_tenant_id;

  select count(*), count(*) filter (where saved.reopened) into written, reopened
  from takeoff_internal.persist_rule_results(p_tenant_id, p_version_id, array[p_job_id], p_items, '[]'::jsonb) saved;
  if written <> jsonb_array_length(p_items) then
    raise exception 'TAKEOFF_CALIBRATION_CHECK_CHANGED' using errcode = '40001';
  end if;
  return reopened;
end;
$$;

-- An earlier rule computation cannot restore a replaced check. Keep the existing stamp for
-- untouched pages and preserve the boundary between the dossier and line parts of the stamp.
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
        (select string_agg(encode(sha256(convert_to((jsonb_build_array(page.id, page.plan_file_id, page.source_file_name,
            page.source_page) || case when page.calibration_check_head is null then '[]'::jsonb
              else jsonb_build_array(page.calibration_check_head) end
            )::text, 'UTF8')), 'hex'), '' order by page.id)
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

commit;
