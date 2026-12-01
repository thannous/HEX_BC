-- TI-688: transfer pilot counters, not the underlying lines or override audits.
begin;

-- Keep the same whole-array validation as TakeoffRuleResultsSchema. JS string limits count UTF-16 units.
create function private.takeoff_pilot_text_fits(p_value jsonb, p_limit integer)
returns boolean language sql immutable parallel safe
return case
  when pg_catalog.jsonb_typeof(p_value) is distinct from 'string' then false
  when pg_catalog.octet_length(p_value #>> '{}') <= p_limit then true
  when pg_catalog.length(p_value #>> '{}') > p_limit then false
  -- A supplementary character accounts for three extra UTF-8 bytes and one extra UTF-16 unit.
  when pg_catalog.length(p_value #>> '{}') + (pg_catalog.octet_length(p_value #>> '{}')
    - pg_catalog.length(p_value #>> '{}')) / 3 <= p_limit then true
  else pg_catalog.length(p_value #>> '{}') + pg_catalog.regexp_count(p_value #>> '{}', U&'[\+010000-\+10FFFF]') <= p_limit
end;

-- The pilot counts an excluded partner only if it belongs to the failing line's own job.
create function private.takeoff_pilot_failure_left_out(p_result jsonb, p_tenant_id uuid, p_job_id uuid)
returns boolean language plpgsql stable set search_path = pg_catalog as $$
begin
  if p_result ->> 'code' not in ('ZONE_OVERLAP_DUPLICATE', 'ROOM_OVERLAP')
    or not public.takeoff_rule_failure_left_out(p_result) then
    return false;
  end if;
  -- The shared predicate checked that all ids are distinct valid UUID strings and match excluded lines.
  return not exists (
    select 1
    from jsonb_array_elements(case p_result ->> 'code'
      when 'ZONE_OVERLAP_DUPLICATE' then p_result #> '{details,partners}'
      else p_result #> '{details,overlapping_item_ids}' end) as partner(value)
    where not exists (
      select 1 from public.takeoff_items as item
      where item.id = (case p_result ->> 'code'
        when 'ZONE_OVERLAP_DUPLICATE' then partner.value ->> 'item_id' else partner.value #>> '{}' end)::uuid
        and item.tenant_id = p_tenant_id and item.job_id = p_job_id
        and (item.result_id is null or exists (
          select 1 from public.takeoff_results as result
          where result.id = item.result_id and result.job_id = item.job_id and result.tenant_id = item.tenant_id
        ))
    )
  );
end;
$$;

-- This read checks the same job predicates as takeoff_jobs RLS once per job, then reuses that scope for children.
-- The active tenant and admin role also gate both audit_logs and override consumption reads.
create function private.read_takeoff_pilot_metrics(
  p_tenant_id uuid, p_cutoff timestamptz, p_level public.takeoff_job_level, p_high_score numeric
)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog as $$
declare
  payload jsonb;
begin
  if (select auth.uid()) is null or p_tenant_id is distinct from (select public.current_tenant_id())
    or not coalesce((select public.has_tenant_role(p_tenant_id, array['admin'::public.tenant_role])), false) then
    raise exception 'TAKEOFF_METRICS_ADMIN_REQUIRED' using errcode = '42501';
  end if;

  with jobs as materialized (
    select job.id, job.status, job.level, job.model, job.duration_ms, job.cost_cents, job.retry_count,
      job.error_code, job.created_at
    from public.takeoff_jobs as job
    where job.tenant_id = p_tenant_id and job.created_at >= p_cutoff and (p_level is null or job.level = p_level)
      and (private.can_access_takeoff_scope(job.tenant_id, job.project_id, job.estimate_version_id, false)
        or private.can_read_sent_takeoff_job(job.tenant_id, job.project_id, job.id))
  ), results as materialized (
    select result.id, result.job_id, result.confidence, result.created_at
    from public.takeoff_results as result join jobs on jobs.id = result.job_id
    where result.tenant_id = p_tenant_id
  ), items as materialized (
    select item.id, item.job_id, item.created_at, item.confidence,
      item.source_page >= 1 and btrim(item.evidence, E' \t\n\v\f\r' || U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF') <> ''
        as localized_proof,
      item.is_excluded, item.is_verified, item.rule_results, jobs.status, jobs.level
    from public.takeoff_items as item join jobs on jobs.id = item.job_id
    where item.tenant_id = p_tenant_id and (item.created_at >= p_cutoff or jobs.status = 'applied')
      and (item.result_id is null or exists (select 1 from results where results.id = item.result_id and results.job_id = item.job_id))
  ), window_items as (
    select * from items where created_at >= p_cutoff
  ), corrections as materialized (
    select audit.record_id, audit.action, audit.after_data -> 'metadata' as metadata
    from public.audit_logs as audit join jobs on jobs.id = audit.record_id
    where audit.tenant_id = p_tenant_id and audit.created_at >= p_cutoff
      and audit.action in ('takeoff.item.excluded', 'takeoff.item.modified', 'takeoff.dpgf.review_decision')
  ), correction_fields as (
    select record_id, action,
      case when action = 'takeoff.item.modified' and metadata ->> 'field' in (
        'designation', 'quantity', 'unit', 'is_verified'
      ) then metadata ->> 'field' end as field,
      action = 'takeoff.item.modified' and metadata ->> 'field' = 'is_verified'
        and metadata -> 'next_value' = 'true'::jsonb as verified,
      case when action = 'takeoff.dpgf.review_decision' and metadata ->> 'next_decision' in (
        'keep_dpgf', 'keep_takeoff', 'manual_fix', 'out_of_scope'
      ) then metadata ->> 'next_decision' end as decision
    from corrections
  ), correction_events as (
    select record_id, action, jsonb_build_object('metadata', jsonb_build_object('field', field,
      'next_value', coalesce(verified, false), 'next_decision', decision)) as after_data,
      count(*) as occurrences
    from correction_fields
    where action = 'takeoff.item.excluded' or field is not null or decision is not null
    group by record_id, action, field, coalesce(verified, false), decision
  ), material_corrections as (
    select distinct corrections.metadata ->> 'item_id' as item_id
    from corrections join jobs on jobs.id = corrections.record_id and jobs.status = 'applied'
    where jsonb_typeof(corrections.metadata -> 'item_id') = 'string'
      and (corrections.action = 'takeoff.item.excluded' or (corrections.action = 'takeoff.item.modified'
        and corrections.metadata ->> 'field' in ('designation', 'quantity', 'unit', 'is_excluded')))
  ), calibration as (
    select count(*) filter (where item.status = 'applied' and item.confidence is not null) as "appliedScoredItems",
      count(*) filter (where item.status = 'applied' and item.confidence >= p_high_score) as "appliedHighScoreItems",
      count(*) filter (where item.status = 'applied' and item.confidence >= p_high_score and correction.item_id is not null)
        as "appliedHighScoreMateriallyCorrectedItems",
      count(*) filter (where item.status in ('completed', 'applied') and item.level = 'C' and not item.is_excluded)
        as "levelCIncludedItems",
      count(*) filter (where item.status in ('completed', 'applied') and item.level = 'C' and not item.is_excluded
        and item.localized_proof)
        as "levelCLocalizedProofItems"
    from window_items as item left join material_corrections as correction on correction.item_id = item.id::text
  ), forced as materialized (
    select distinct on (consumption.job_id, lower(entry.value ->> 'item_id'))
      consumption.job_id, lower(entry.value ->> 'item_id') as item_id, entry.value
    from public.takeoff_apply_override_consumptions as consumption
    join jobs on jobs.id = consumption.job_id and jobs.status = 'applied'
    join public.audit_logs as audit on audit.id = consumption.audit_log_id and audit.record_id = consumption.job_id
      and audit.tenant_id = consumption.tenant_id and audit.action = 'takeoff.apply.override' and audit.created_at >= p_cutoff
    cross join lateral jsonb_array_elements(case when jsonb_typeof(audit.after_data #> '{metadata,forced_items}') = 'array'
      then audit.after_data #> '{metadata,forced_items}' else '[]'::jsonb end) with ordinality as entry(value, ordinal)
    where consumption.tenant_id = p_tenant_id and jsonb_typeof(entry.value -> 'item_id') = 'string'
    order by consumption.job_id, lower(entry.value ->> 'item_id'), audit.id desc, entry.ordinal desc
  ), applied_items as materialized (
    select item.id, item.job_id, item.is_verified, item.rule_results, forced.value as forced_entry
    from items as item left join forced on forced.job_id = item.job_id and forced.item_id = item.id::text
    where item.status = 'applied' and not item.is_excluded
  ), rule_entries as (
    select item.id, item.job_id, item.is_verified, item.forced_entry, entry.value,
      -- As with TakeoffRuleResultsSchema, one unreadable entry invalidates the whole array.
      bool_and((
          jsonb_typeof(entry.value) = 'object'
          and entry.value ->> 'rule' in ('dn_network', 'zone_overlap', 'zone_coverage', 'scale_dimension',
            'area_printed', 'room_overlap', 'closed_box', 'non_observable')
          and entry.value ->> 'status' in ('pass', 'fail')
          and private.takeoff_pilot_text_fits(entry.value -> 'code', 64)
          and private.takeoff_pilot_text_fits(entry.value -> 'reason', 1000)
          and jsonb_typeof(entry.value -> 'acceptable') = 'boolean'
          and case when jsonb_typeof(entry.value -> 'version') = 'number' then
            (entry.value ->> 'version')::numeric > 0
            and (entry.value ->> 'version')::numeric <= 9007199254740991
            and trunc((entry.value ->> 'version')::numeric) = (entry.value ->> 'version')::numeric
            else false end
          and (details.value is null or (
            jsonb_typeof(details.value) = 'object'
            and (not details.value ? 'evaluation_scope' or details.value ->> 'evaluation_scope' = 'job')
            and (not details.value ? 'cross_job_comparison' or details.value ->> 'cross_job_comparison' = 'deferred')
            and case when not details.value ? 'partners' then true
              when jsonb_typeof(details.value -> 'partners') = 'array' then
                jsonb_array_length(details.value -> 'partners') <= 50 and not exists (
                  select 1 from jsonb_array_elements(details.value -> 'partners') as partner(value)
                  where (
                    jsonb_typeof(partner.value) = 'object'
                    and jsonb_typeof(partner.value -> 'item_id') = 'string'
                    and jsonb_typeof(partner.value -> 'job_id') = 'string'
                    and (partner.value -> 'zone' = 'null'::jsonb or private.takeoff_pilot_text_fits(partner.value -> 'zone', 16))
                    and private.takeoff_pilot_text_fits(partner.value -> 'designation', 500)
                    and case when jsonb_typeof(partner.value -> 'overlap_m') = 'number' then
                      abs((partner.value ->> 'overlap_m')::numeric) <= 1.7976931348623157e308::numeric else false end
                    and jsonb_typeof(partner.value -> 'resolved') = 'boolean'
                    and (not partner.value ? 'plan' or partner.value ->> 'plan' in ('enlarged', 'overview'))
                    and case when not partner.value ? 'differs' then true
                      when jsonb_typeof(partner.value -> 'differs') = 'array' then
                        jsonb_array_length(partner.value -> 'differs') between 1 and 3 and not exists (
                          select 1 from jsonb_array_elements_text(partner.value -> 'differs') as diff(value)
                          where (diff.value in ('network', 'material', 'dn')) is not true
                        ) else false end
                  ) is not true
                ) else false end
          ))
      ) is true) over (partition by item.id) as readable
    from applied_items as item
    cross join lateral jsonb_array_elements(case
      when item.rule_results @> '[{"status":"fail"}]'::jsonb then
        case when jsonb_array_length(item.rule_results) <= 16 then item.rule_results else '[]'::jsonb end
      else '[]'::jsonb end) as entry(value)
    cross join lateral (select entry.value -> 'details' as value) as details
  ), failures as (
    select entry.id, entry.value ->> 'rule' as rule,
      entry.forced_entry is not null
        and public.takeoff_item_rule_blocked(jsonb_build_array(entry.value), false, entry.is_verified) as forced,
      entry.forced_entry ->> 'reason_code' = 'rule_false_positive'
        and jsonb_typeof(entry.forced_entry -> 'false_positive_rules') = 'array'
        and (entry.forced_entry -> 'false_positive_rules') ? (entry.value ->> 'rule') as declared
    from rule_entries as entry
    where entry.readable and entry.value ->> 'status' = 'fail'
      and not private.takeoff_pilot_failure_left_out(entry.value, p_tenant_id, entry.job_id)
  ), rules as (
    select rule, count(distinct id) as failed, count(distinct id) filter (where forced) as forced,
      count(distinct id) filter (where forced and declared) as declared
    from failures group by rule
  ), item_counts as (
    select job_id, count(*) as count from window_items group by job_id
  ), runs as (
    select run.job_id, sum(run.input_tokens) as input_tokens, sum(run.reasoning_tokens) as reasoning_tokens,
      sum(run.output_tokens) as output_tokens, count(*) as occurrences,
      count(*) filter (where run.timed_out) as timed_out_count,
      count(*) filter (where run.budget_exceeded) as budget_exceeded_count
    from public.takeoff_run_metrics as run join jobs on jobs.id = run.job_id
    where run.tenant_id = p_tenant_id and run.created_at >= p_cutoff and (p_level is null or run.level = p_level)
      and (run.result_id is null or exists (select 1 from results where results.id = run.result_id and results.job_id = run.job_id))
    group by run.job_id
  )
  select jsonb_build_object(
    'jobs', coalesce((select jsonb_agg(to_jsonb(jobs) order by jobs.id) from jobs), '[]'::jsonb),
    'results', coalesce((select jsonb_agg(jsonb_build_object('job_id', job_id, 'confidence', confidence) order by id)
      from results where confidence is not null and created_at >= p_cutoff), '[]'::jsonb),
    'runMetrics', coalesce((select jsonb_agg(to_jsonb(runs)) from runs), '[]'::jsonb),
    'auditLogs', coalesce((select jsonb_agg(to_jsonb(correction_events)) from correction_events), '[]'::jsonb),
    'itemCounts', coalesce((select jsonb_object_agg(job_id, count) from item_counts), '{}'::jsonb),
    'calibration', (select to_jsonb(calibration) from calibration),
    'ruleCounts', coalesce((select jsonb_object_agg(rule, to_jsonb(rules) - 'rule') from rules), '{}'::jsonb),
    'forcedLines', (select count(*) from applied_items where forced_entry is not null)
  ) into payload;
  return payload;
end;
$$;

revoke all on function private.takeoff_pilot_text_fits(jsonb, integer) from public, anon, authenticated, service_role;
revoke all on function private.takeoff_pilot_failure_left_out(jsonb, uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function private.read_takeoff_pilot_metrics(uuid, timestamptz, public.takeoff_job_level, numeric)
  from public, anon, authenticated, service_role;
grant execute on function private.read_takeoff_pilot_metrics(uuid, timestamptz, public.takeoff_job_level, numeric) to authenticated;

create function public.read_takeoff_pilot_metrics(
  p_tenant_id uuid, p_cutoff timestamptz, p_high_score numeric, p_level public.takeoff_job_level default null
)
returns jsonb language sql stable security invoker set search_path = pg_catalog
begin atomic
  select private.read_takeoff_pilot_metrics(p_tenant_id, p_cutoff, p_level, p_high_score);
end;

revoke all on function public.read_takeoff_pilot_metrics(uuid, timestamptz, numeric, public.takeoff_job_level)
  from public, anon, authenticated, service_role;
grant execute on function public.read_takeoff_pilot_metrics(uuid, timestamptz, numeric, public.takeoff_job_level) to authenticated;

commit;
