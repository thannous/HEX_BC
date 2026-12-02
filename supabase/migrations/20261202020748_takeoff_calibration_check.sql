-- One transaction records the check on the immutable reading and updates affected rule decisions.
-- The server calculates the distances and result identities; only service_role can submit them.
create function public.save_takeoff_calibration_check(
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
  current_stamp text;
  written integer;
  reopened integer;
begin
  if jsonb_typeof(p_items) is distinct from 'array'
    or jsonb_typeof(p_check) is distinct from 'object'
    or coalesce(p_check ->> 'id', '') !~ '^[0-9a-f]{64}$'
    or jsonb_typeof(p_check #> '{comparison,consistent}') is distinct from 'boolean'
    or (p_check #> '{comparison,consistent}' = 'true'::jsonb and jsonb_array_length(p_items) <> 0) then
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

  -- Keep the authorization current until the check and its review writes commit.
  perform 1 from public.tenant_memberships where tenant_id = p_tenant_id and user_id = p_actor_id for share;
  perform 1 from public.tenants where id = p_tenant_id for share;
  if public.takeoff_item_list_may_write(p_tenant_id, p_project_id, p_actor_id) is not true then
    raise exception 'TAKEOFF_CALIBRATION_CHECK_FORBIDDEN' using errcode = '42501';
  end if;

  select reading -> 'scale' into prior_scale from public.takeoff_vector_pages
    where id = p_page_id and job_id = p_job_id and tenant_id = p_tenant_id for update;
  if not found or jsonb_typeof(prior_scale -> 'calibration') is distinct from 'object' then return null; end if;
  if prior_scale #> '{calibration,checks}' @> jsonb_build_array(jsonb_build_object('id', p_check -> 'id')) then return 0; end if;
  if prior_scale is distinct from p_expected_scale then return null; end if;
  if p_check #> '{comparison,consistent}' = 'false'::jsonb then
    current_stamp := case when p_version_id is null
      then public.takeoff_rule_job_stamp(p_tenant_id, p_project_id, p_job_id)
      else public.takeoff_rule_version_stamp(p_tenant_id, p_version_id) end;
    if p_stamp is distinct from current_stamp then return null; end if;
  end if;

  update public.takeoff_vector_pages
    set reading = jsonb_set(reading, '{scale,calibration,checks}',
      coalesce(prior_scale #> '{calibration,checks}', '[]'::jsonb) || jsonb_build_array(p_check))
    where id = p_page_id and job_id = p_job_id and tenant_id = p_tenant_id;

  select count(*), count(*) filter (where saved.reopened) into written, reopened
  from takeoff_internal.persist_rule_results(p_tenant_id, p_version_id, array[p_job_id], p_items, '[]'::jsonb) saved;
  if written <> jsonb_array_length(p_items) then
    raise exception 'TAKEOFF_CALIBRATION_CHECK_CHANGED' using errcode = '40001';
  end if;
  return reopened;
end;
$$;
revoke all on function public.save_takeoff_calibration_check(uuid, uuid, uuid, uuid, uuid, uuid, jsonb, jsonb, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.save_takeoff_calibration_check(uuid, uuid, uuid, uuid, uuid, uuid, jsonb, jsonb, text, jsonb)
  to service_role;

-- A contradiction of a calibration needs the existing coded confirmation before applying the quantity.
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
      and (coalesce(entry.value ->> 'code', '') not in ('DN_NETWORK_NETWORK_MISSING', 'DN_NETWORK_MATERIAL_MISSING', 'DN_NETWORK_DN_MISSING', 'DN_NETWORK_DN_NOT_IN_SERIES', 'ZONE_OVERLAP_DUPLICATE', 'ZONE_OVERLAP_UNREGISTERED', 'ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN', 'PLAN_REVISION_CONFLICT', 'SCALE_DIMENSION_MISMATCH', 'AREA_PRINTED_MISMATCH', 'ROOM_OVERLAP', 'CLOSED_BOX_LABEL', 'CLOSED_BOX_SHAPE', 'NON_OBSERVABLE_TO_ENTER')
        or (entry.value ->> 'code' = 'SCALE_DIMENSION_MISMATCH'
          and entry.value #>> '{details,scale_source}' = 'calibration'))
      and (
        entry.value -> 'acceptable' is distinct from 'true'::jsonb
        or not coalesce(p_is_verified, false)
      )
      and not public.takeoff_rule_failure_left_out(entry.value)
  );
$$;
