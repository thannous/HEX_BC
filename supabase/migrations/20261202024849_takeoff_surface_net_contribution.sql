begin;

-- Keep an explicitly selected surface and its live contribution in the same transaction.
-- The geometry and its brut stay readable. Recomputing a contribution withdraws its verification,
-- so the recorded unit price and the estimate move only through an ordinary confirmed send.
create or replace function public.write_takeoff_surface_deductions(
  p_tenant_id uuid, p_job_id uuid, p_item_id uuid, p_page_id uuid,
  p_actor_id uuid, p_dossier_stamp text, p_source_hash text,
  p_expected_revision integer, p_expected_scale jsonb, p_deductions jsonb
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  job public.takeoff_jobs;
  scope record;
  target record;
  bound uuid;
  bound_excluded boolean;
  supplied_answer uuid;
  supplied_contribution uuid;
  prior_report jsonb;
  current_scale jsonb;
  reported jsonb;
  net numeric;
begin
  if p_deductions ? 'bind_answer' then
    supplied_answer := (p_deductions ->> 'bind_answer')::uuid;
    supplied_contribution := (p_deductions ->> 'bind_contribution')::uuid;
    if supplied_answer is null or supplied_contribution is null then return false; end if;
  end if;
  select j.project_id, j.estimate_version_id into scope from public.takeoff_jobs j
    where j.id = p_job_id and j.tenant_id = p_tenant_id;
  if not found then return false; end if;
  perform 1 from public.estimate_projects
    where id = scope.project_id and tenant_id = p_tenant_id for share;
  perform pg_advisory_xact_lock(hashtextextended('takeoff-item-review:' || scope.project_id::text, 0));
  if scope.estimate_version_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('takeoff-rules:' || scope.estimate_version_id::text, 0));
  end if;
  perform pg_advisory_xact_lock(hashtextextended('takeoff-job-rules:' || p_job_id::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('takeoff-job:' || p_job_id::text, 0));
  -- Same ordering as application: lock the job before changing a child.
  select j.* into job
    from public.takeoff_jobs j
    join public.estimate_projects p on p.id = j.project_id and p.tenant_id = j.tenant_id and not p.is_archived
    join public.tenant_memberships m on m.tenant_id = j.tenant_id and m.user_id = p_actor_id
    where j.tenant_id = p_tenant_id and j.id = p_job_id and j.status = 'completed' and j.level = 'C'
      and j.project_id = scope.project_id and j.estimate_version_id is not distinct from scope.estimate_version_id
      and (m.role = 'admin' or (m.role = 'engineer' and (p.user_id = p_actor_id or j.estimate_version_id is not null)))
    for update of j for share of m;

  if not found or p_dossier_stamp is null
    or p_dossier_stamp is distinct from takeoff_internal.rule_dossier_revision_stamp(job.tenant_id, job.project_id)
    or p_expected_revision is null or p_expected_revision < 0 then
    return false;
  end if;

  select g.surface_deductions, page.reading -> 'scale'
    into prior_report, current_scale
    from public.takeoff_item_geometries g, public.takeoff_vector_pages page, public.takeoff_items item
    where g.tenant_id = job.tenant_id and g.job_id = job.id and g.takeoff_item_id = p_item_id and g.vector_page_id = p_page_id
      and page.id = g.vector_page_id and page.tenant_id = g.tenant_id and page.job_id = g.job_id
      and item.id = g.takeoff_item_id and item.tenant_id = g.tenant_id and item.job_id = g.job_id
      and item.source_page = page.source_page and item.unit = 'm2'
      and g.geometry ->> 'kind' = 'surface'
      and coalesce((g.surface_deductions ->> 'revision')::integer, 0) = p_expected_revision
      and exists (select 1 from jsonb_array_elements(job.preparation_snapshot #> '{preparation,sources}') source
        where source ->> 'document_id' = page.plan_file_id::text
          and source ->> 'plan_set_id' = job.plan_set_id::text
          and source ->> 'kind' = 'plan' and source ->> 'active' = 'true' and source ->> 'confirmed' = 'true'
          and source ->> 'content_hash' = p_source_hash)
    for update of g, page;
  if not found or current_scale ->> 'status' = 'unverified'
    or p_expected_scale is null or current_scale is distinct from p_expected_scale then
    return false;
  end if;

  -- A vector alternative is evidence for one or more answers. Only the operator's explicit choice may bind it,
  -- and only to a single live contribution to that answer on the same sheet and in the same unit.
  select i.id, i.is_excluded into bound, bound_excluded from public.takeoff_items i
  where i.tenant_id = job.tenant_id and i.job_id = job.id and i.metadata #>> '{surface_deductions,geometry_id}' = p_item_id::text
  for update;
  if supplied_answer is not null then
    perform 1 from public.tenants where id = job.tenant_id for share;
    if prior_report is null or public.takeoff_item_list_may_write(job.tenant_id, job.project_id, p_actor_id) is not true then
      return false;
    end if;
    select i.id, i.quantity, i.metadata #>> '{surface_deductions,geometry_id}' as geometry into target
    from public.takeoff_item_answers a
    join public.takeoff_item_answer_observations c on c.answer_id = a.id and c.role = 'contribution'
    join public.takeoff_items i on i.id = c.takeoff_item_id and i.tenant_id = a.tenant_id and i.job_id = a.job_id
    join public.takeoff_vector_pages page on page.id = p_page_id and page.job_id = a.job_id and page.tenant_id = a.tenant_id
    where a.id = supplied_answer and i.id = supplied_contribution
      and a.tenant_id = job.tenant_id and a.project_id = job.project_id and a.job_id = job.id
      and a.outcome = 'measured' and not a.comparison_only
      and a.plan_file_id = page.plan_file_id and a.plan_content_sha256 = p_source_hash
      and not exists (select 1 from public.takeoff_item_answers newer
        where newer.tenant_id = a.tenant_id and newer.project_id = a.project_id and newer.item_id = a.item_id
          and newer.plan_logical_id = a.plan_logical_id and not newer.comparison_only and newer.reading_revision > a.reading_revision)
      and c.page = page.source_page and i.source_page = page.source_page
      and i.unit = 'm2' and not i.is_excluded and i.quantity_entry_category is null
      and lower(regexp_replace(btrim(c.measurement_basis), '\s+', ' ', 'g'))
        in ('sol net', 'surface nette au sol', 'surface nette de sol')
      and exists (select 1 from public.takeoff_item_answer_observations v
        where v.answer_id = a.id and v.vector_item_id = p_item_id and v.page = page.source_page and v.role = 'alternative')
      and (select count(*) from public.takeoff_item_answer_observations other
        where other.answer_id = a.id and other.role = 'contribution' and other.page = page.source_page) = 1
    for update of i;
    if not found or (bound is not null and bound <> target.id)
      or (target.geometry is not null and (target.geometry <> p_item_id::text
        or target.quantity is distinct from (prior_report ->> 'net_m2')::numeric)) then return false; end if;
    bound := target.id;
    reported := prior_report;
  else
    if p_deductions ->> 'revision' is distinct from (p_expected_revision + 1)::text then return false; end if;
    reported := p_deductions;
    if bound_excluded then
      -- Let the excluded line's geometry be edited. A later reinclusion still needs a fresh report.
      update public.takeoff_items i set metadata = jsonb_set(i.metadata, '{surface_deductions}',
        jsonb_build_object('previous', i.metadata -> 'surface_deductions'))
      where i.id = bound and i.tenant_id = job.tenant_id and i.job_id = job.id;
      bound := null;
    end if;
    update public.takeoff_item_geometries g set surface_deductions = reported
    where g.takeoff_item_id = p_item_id and g.vector_page_id = p_page_id
      and g.tenant_id = job.tenant_id and g.job_id = job.id;

    -- Keep the job's overlay budget while allowing reductions at the limit.
    if octet_length(reported::text) > coalesce(octet_length(prior_report::text), 0) and (
      select sum(octet_length(g.surface_deductions::text))
      from public.takeoff_item_geometries g
      where g.tenant_id = job.tenant_id and g.job_id = job.id and g.surface_deductions is not null
    ) > 2 * 1024 * 1024 then
      raise exception 'TAKEOFF_SURFACE_DEDUCTIONS_TOO_LARGE' using errcode = '22023';
    end if;
  end if;

  if bound is not null then
    net := (reported ->> 'net_m2')::numeric;
    if net = 0 then raise exception 'TAKEOFF_SURFACE_NET_ZERO' using errcode = '22023'; end if;
    if net is null or net < 0 or net > 999999999.999 or net <> round(net, 3) then
      raise exception 'TAKEOFF_SURFACE_NET_INVALID' using errcode = '22023';
    end if;
    update public.takeoff_items i set quantity = net,
      metadata = jsonb_set(i.metadata, '{surface_deductions}', jsonb_build_object('geometry_id', p_item_id,
        'revision', reported -> 'revision', 'page_id', p_page_id, 'source_hash', p_source_hash,
        'dossier_stamp', p_dossier_stamp)),
      is_verified = false, verified_at = null, verified_by = null, verification_justification = null,
      rules_stale = i.rules_stale or coalesce(jsonb_typeof(i.metadata -> 'rule_inputs') = 'object', false),
      rules_stale_at = case when jsonb_typeof(i.metadata -> 'rule_inputs') = 'object' then clock_timestamp() else i.rules_stale_at end
    where i.id = bound and i.tenant_id = job.tenant_id and i.job_id = job.id
      and i.unit = 'm2' and not i.is_excluded and i.quantity_entry_category is null
      and (i.metadata #> '{surface_deductions,revision}' is null
        or i.quantity = (prior_report ->> 'net_m2')::numeric)
      and (supplied_answer is null or i.metadata #> '{surface_deductions,revision}' is distinct from reported -> 'revision'
        or i.metadata #>> '{surface_deductions,dossier_stamp}' is distinct from p_dossier_stamp);
    if not found and supplied_answer is null then
      raise exception 'TAKEOFF_SURFACE_CONTRIBUTION_CHANGED' using errcode = '40001';
    end if;
  end if;

  return true;
end;
$$;


-- Resolve a changed dossier at the same point as the ordinary retention decision. Both
-- forms of approval use the live decision projection. The receipt and historical price
-- stay as recorded. Reporting the surface again refreshes the stamp after checking the sheet.
create function private.takeoff_answer_surface_deductions_stale(a public.takeoff_item_answers)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from public.takeoff_item_answer_observations o
    join public.takeoff_items i on i.id=o.takeoff_item_id and i.tenant_id=a.tenant_id and i.job_id=a.job_id
    where o.answer_id=a.id and o.role='contribution' and not i.is_excluded
      and case when i.metadata ? 'surface_deductions' then
        i.metadata #>> '{surface_deductions,dossier_stamp}'
          is distinct from takeoff_internal.rule_dossier_revision_stamp(a.tenant_id,a.project_id)
        else false end
  )
$$;
revoke all on function private.takeoff_answer_surface_deductions_stale(public.takeoff_item_answers)
  from public, anon, authenticated, service_role;

create or replace function private.takeoff_item_table_pairs(p_tenant_id uuid, p_project_id uuid, p_plan_logical_id uuid)
returns table (item_id uuid, plan_logical_id uuid, plan_file_id uuid, plan_name text, plan_generation text, job_id uuid,
  unit_state text, reading text, answer_id uuid, outcome text, location_key text, location_label text,
  decision_kind text, decision_revision integer, plan_entry_id uuid, answer_job_id uuid, sent boolean,
  decision_effective text)
language sql stable security definer set search_path = '' as $$
  with requested as materialized (
    select p.* from private.takeoff_item_reading_pairs(p_tenant_id,p_project_id,p_plan_logical_id) p
  ), individual as materialized (
    select l.answer_id,d.command_id<>l.command_id as restored,
      case when d.command_id=l.command_id then retained.revision else retained.restored_revision end as saved_revision
    from requested p join private.takeoff_measure_lineage l on l.answer_id=p.answer_id
    join public.takeoff_item_answer_decisions d on d.answer_id=l.answer_id and d.kind='accepted'
    join private.takeoff_retained_measures retained on retained.command_id=l.command_id
  ), current_individual as materialized (
    select i.answer_id,i.saved_revision=private.takeoff_measure_revision(f.facts,i.restored) as effective
    from individual i left join private.takeoff_measure_batch_facts(p_tenant_id,p_project_id,
      array(select selected.answer_id from individual selected)) f on f.answer_id=i.answer_id
  )
  select p.item_id, p.plan_logical_id, p.plan_file_id, p.plan_name, p.plan_generation, p.job_id, p.unit_state, p.reading,
    p.answer_id, p.outcome, loc.location_key, loc.location_label, d.kind, coalesce(d.revision, 0),
    case when p_plan_logical_id is null then pe.id end, a.job_id, coalesce(aj.status::text = 'applied', false),
    case when d.kind='accepted' and private.takeoff_answer_surface_deductions_stale(a) then 'none'
    when individual.answer_id is not null and individual.effective is not true then 'none'
    else private.takeoff_item_decision_effective(d.kind,exists (select 1 from public.takeoff_item_answer_observations o
        join public.takeoff_items i on i.id = o.takeoff_item_id
        where o.answer_id = p.answer_id and o.role = 'contribution' and not i.is_verified),
      d.marks_revision,private.takeoff_count_marks_revision(p.answer_id)) end
  from requested p
  left join public.takeoff_item_answers a on a.id = p.answer_id
  left join public.takeoff_jobs aj on aj.id = a.job_id and aj.tenant_id = p_tenant_id
  left join public.takeoff_item_answer_decisions d on d.answer_id = p.answer_id
  left join current_individual individual on individual.answer_id=p.answer_id
  left join public.takeoff_item_entries pe on pe.tenant_id = p_tenant_id and pe.project_id = p_project_id
    and pe.item_id = p.item_id and pe.plan_logical_id = p.plan_logical_id
  left join lateral (
    select coalesce(l.building, '') || '|' || coalesce(l.level, '') as location_key,
      pg_catalog.concat_ws(' · ', l.building, l.level) as location_label
    from public.takeoff_plan_locations l
    where l.tenant_id = p_tenant_id and l.project_id = p_project_id and l.source_id = p.plan_logical_id
      and (l.building is not null or l.level is not null)
    order by l.updated_at desc, l.id
    limit 1
  ) loc on true
$$;

create or replace function private.takeoff_measure_review(a public.takeoff_item_answers)
returns jsonb language plpgsql stable set search_path='' as $$
declare
  facts jsonb := private.takeoff_measure_facts(a);
  pair record;
  reason text;
  row_ jsonb;
  rows_to_justify uuid[] := '{}';
  rules_required boolean := false;
  proof_required boolean := false;
  options jsonb;
begin
  select p.* into pair from private.takeoff_item_table_pairs(a.tenant_id,a.project_id,a.plan_logical_id) p where p.answer_id=a.id;
  if not found or facts is null then return jsonb_build_object('reason','answer_changed'); end if;
  options:=private.takeoff_item_quantity_options(a.id);
  reason:=case
    when pair.sent then 'sent'
    when pair.reading<>'answered' then 'coverage_incomplete'
    when a.outcome<>'measured' then 'not_measured'
    when exists(select 1 from public.takeoff_item_entries e where e.tenant_id=a.tenant_id and e.project_id=a.project_id
      and e.item_id=a.item_id and (e.plan_logical_id=a.plan_logical_id or e.plan_logical_id is null)) then 'entered'
    when options->'available'='true' and options->'alternative_quantity' is distinct from options#>'{verified,quantity}'
      then 'quantity_choice'
    when private.takeoff_answer_surface_deductions_stale(a) then 'plan_revision_changed'
    when pair.decision_effective<>'none' then 'already_decided'
    when facts->'unit_conflict'='true' then 'unit_conflict'
    when jsonb_array_length(facts->'rows')=0 then 'missing_evidence' end;
  for row_ in select value from jsonb_array_elements(facts->'rows') loop
    reason:=coalesce(reason,(select x from unnest(array['missing_evidence','rules_stale','unit_mismatch','alert','hypothesis']) x
      where row_->'anomalies' ? x limit 1));
    proof_required:=proof_required or row_->'anomalies' ? 'low_confidence';
    if row_->'anomalies' ? 'rule_failed' then
      rules_required:=true;
      if exists(select 1 from jsonb_array_elements(row_->'rule_results') r where r->>'status'='fail'
          and r->'acceptable' is distinct from 'true'::jsonb) then
        reason:=coalesce(reason,'rule_not_acceptable');
      elsif not exists(select 1 from jsonb_array_elements(row_->'rule_results') r where r->>'status'='fail'
          and (r->>'rule'='dn_network' or r->>'code' in ('SCALE_DIMENSION_MISMATCH','AREA_PRINTED_MISMATCH'))) then
        reason:=coalesce(reason,'rule_without_coded_justification');
      elsif row_->'justified' is distinct from 'true'::jsonb then
        rows_to_justify:=array_append(rows_to_justify,(row_->>'id')::uuid);
      end if;
    end if;
  end loop;
  if cardinality(rows_to_justify)>0 then reason:=coalesce(reason,'justification_required'); end if;
  return facts || jsonb_build_object('revision',private.takeoff_sha256(jsonb_build_array(facts,pair.decision_revision)),
    'facts_revision',private.takeoff_measure_revision(facts,false),'restored_revision',private.takeoff_measure_revision(facts,true),
    'decision_revision',pair.decision_revision,'reason',reason,'rows_to_justify',rows_to_justify,
    'rules_required',rules_required,'proof_required',proof_required);
end;
$$;

create or replace function private.takeoff_revision_sources(a public.takeoff_item_answers)
returns jsonb language sql stable set search_path='' as $$
  with entry as (
    select e.* from public.takeoff_item_entries e where e.tenant_id=a.tenant_id and e.project_id=a.project_id
      and e.item_id=a.item_id and e.plan_logical_id=a.plan_logical_id
  ), spec as (
    select e.expected_unit,e.reference_quantity from public.takeoff_list_revision_entries e
    where e.revision_id=a.list_revision_id and e.item_id=a.item_id
  ), rows_ as (
    select i.quantity,i.unit,i.is_excluded,private.takeoff_item_row_anomalies(a.outcome,a.reason_code,true,
      i.is_excluded,i.rules_stale,i.rule_results,i.confidence,public.takeoff_low_confidence_threshold(
        (select f.value from public.feature_flags f where f.tenant_id=a.tenant_id
          and f.flag_key='TAKEOFF_LOW_CONFIDENCE_THRESHOLD' and f.enabled limit 1)),
      i.evidence,i.source_page,i.metadata,i.quantity_entry_category,i.unit,spec.expected_unit) as anomalies
    from public.takeoff_item_answer_observations o join public.takeoff_items i on i.id=o.takeoff_item_id
      and i.tenant_id=a.tenant_id and i.job_id=a.job_id cross join spec
    where o.answer_id=a.id and o.role='contribution'
  )
  select jsonb_build_object('answer_revision',a.content_sha256,'marks_revision',private.takeoff_count_marks_revision(a.id),
    'plan_entry_revision',(select e.revision from entry e),'entry',(select to_jsonb(e) from entry e),
    'whole_entry',exists(select 1 from public.takeoff_item_entries e where e.tenant_id=a.tenant_id and e.project_id=a.project_id
      and e.item_id=a.item_id and e.plan_logical_id is null),
    'unit',s.expected_unit,'reference',s.reference_quantity,'verified',private.takeoff_verified_count(a.id),
    'measured',case when not private.takeoff_answer_surface_deductions_stale(a) then (select private.takeoff_item_total(array_agg(r.quantity)) from rows_ r where not r.is_excluded having count(*)>0) end,
    'measured_unit',case when not private.takeoff_answer_surface_deductions_stale(a) then (select min(r.unit) from rows_ r where not r.is_excluded) end,
    'anomaly',exists(select 1 from rows_ r where cardinality(r.anomalies)>0),
    'mixed_units',(select count(distinct private.takeoff_unit_token(r.unit))>1 from rows_ r where not r.is_excluded))
  from spec s
$$;

commit;
