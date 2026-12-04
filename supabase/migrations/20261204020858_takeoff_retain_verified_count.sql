-- An individual review can acknowledge the DPGF gap against the verified mark count.
-- The bulk review keeps its unforced eligibility and the ordinary acknowledgement remains valid.
begin;
set local lock_timeout='2s';

-- Protect the selected sheets and competing plan copies. A change to another kind of source is not a plan change.
create function private.takeoff_symbol_scope_stamp(p_tenant uuid,p_project uuid)
returns text language sql stable set search_path='' as $$
  with preparation as (
    select p.draft,p.confirmed_snapshot from public.takeoff_preparations p
    where p.tenant_id=p_tenant and p.project_id=p_project
  ), sources as (
    select s.value from preparation p cross join lateral jsonb_array_elements(case
      when jsonb_typeof(p.draft->'sources')='array' then p.draft->'sources'
      when jsonb_typeof(p.confirmed_snapshot#>'{preparation,sources}')='array' then p.confirmed_snapshot#>'{preparation,sources}'
      else '[]'::jsonb end) s where s.value->>'kind'='plan'
  ), decisions as (
    select d.value from preparation p cross join lateral jsonb_array_elements(case
      when jsonb_typeof(p.draft->'plan_revision_decisions')='array' then p.draft->'plan_revision_decisions'
      else '[]'::jsonb end) d
  )
  select private.takeoff_sha256(jsonb_build_array(
    (select jsonb_agg(jsonb_build_array(s.value->'document_id',s.value->'document_name',s.value->'source_version',
      s.value->'content_hash',s.value->'revision',s.value->'plan_set_id',s.value->'logical_document_id',
      s.value->'declared_logical_document_id',s.value->'inferred_logical_reference',s.value->'plan_identity',
      s.value->'active',s.value->'confirmed',s.value->'page_count',
      (select jsonb_agg(distinct pg.value order by pg.value) from jsonb_array_elements(case
        when jsonb_typeof(s.value->'pages')='array' then s.value->'pages' else '[]'::jsonb end) pg))
      order by s.value->>'document_id') from sources s),
    (select jsonb_agg(d.value order by d.value::text) from decisions d),
    (select string_agg(private.takeoff_sha256(jsonb_build_array(f.id,f.plan_set_id,f.file_path,f.file_name,
      f.file_hash,f.page_count,f.updated_at,f.metadata->'original_file_name',f.metadata->'revision',
      f.metadata->'logical_document_id')), '' order by f.id)
      from public.plan_sets s join public.plan_files f on f.plan_set_id=s.id and f.tenant_id=s.tenant_id
      where s.tenant_id=p_tenant and s.project_id=p_project
      and (f.metadata->>'intake_cleanup_pending') is distinct from 'true')
  ));
$$;
revoke all on function private.takeoff_symbol_scope_stamp(uuid,uuid) from public,anon,authenticated,service_role;

create function public.read_takeoff_symbol_scope_stamp(p_tenant_id uuid,p_project_id uuid)
returns text language sql stable security definer set search_path='' as $$
  select private.takeoff_symbol_scope_stamp(p_tenant_id,p_project_id);
$$;
revoke all on function public.read_takeoff_symbol_scope_stamp(uuid,uuid) from public,anon,authenticated;
grant execute on function public.read_takeoff_symbol_scope_stamp(uuid,uuid) to service_role;

-- The explicit DPGF-gap choice is based on a recorded search with every scoped sheet accounted for.
create function private.takeoff_verified_count_scope(a public.takeoff_item_answers)
returns text language plpgsql stable set search_path='' as $$
declare
  report jsonb;
  plan jsonb;
  stamp text;
begin
  if not private.takeoff_count_answer_is_current(a) or not exists (
    select 1 from private.resolve_takeoff_plan_location_source(a.tenant_id,a.project_id,a.plan_file_id) f
    where f.current_copy and f.source_id=a.plan_logical_id
  ) then return null; end if;
  select c.result->'report' into report from public.takeoff_count_mark_commands c
    where c.tenant_id=a.tenant_id and c.project_id=a.project_id and c.kind='edit'
    and c.result ? 'symbol_item_id' and c.result->>'symbol_item_id'=a.item_id::text
    order by c.created_at desc,c.id desc limit 1;
  if report->>'scopeStamp' is null then return null; end if;
  stamp:=private.takeoff_symbol_scope_stamp(a.tenant_id,a.project_id);
  if report->>'scopeStamp' is distinct from stamp then return null; end if;
  select p.value into plan from jsonb_array_elements(report->'plans') p where p.value->>'answerId'=a.id::text;
  if plan is null or coalesce((plan->>'omitted')::integer,0)>0 or exists (
    select 1 from jsonb_array_elements(plan->'pages') p where p.value->>'status' in ('not_read','revision_unresolved')
  ) or array(select distinct (p.value->>'page')::integer from jsonb_array_elements(plan->'pages') p
    where p.value->>'status' in ('vector','raster','limited','unreadable','limit') order by 1)
    is distinct from private.takeoff_count_answer_scope(a) then return null; end if;
  return stamp;
end;
$$;
revoke all on function private.takeoff_verified_count_scope(public.takeoff_item_answers)
  from public,anon,authenticated,service_role;

-- The preview and writer use these same live decisions. A sent receipt remains historical.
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
      case when d.command_id=l.command_id then retained.revision else retained.restored_revision end as saved_revision,
      retained.acknowledged->>'count_scope' as count_scope
    from requested p join private.takeoff_measure_lineage l on l.answer_id=p.answer_id
    join public.takeoff_item_answer_decisions d on d.answer_id=l.answer_id and d.kind='accepted'
    join private.takeoff_retained_measures retained on retained.command_id=l.command_id
  ), current_individual as materialized (
    select i.answer_id,i.count_scope,i.saved_revision=private.takeoff_measure_revision(f.facts,i.restored) as effective
    from individual i left join private.takeoff_measure_batch_facts(p_tenant_id,p_project_id,
      array(select selected.answer_id from individual selected)) f on f.answer_id=i.answer_id
  ), count_dossier as materialized (
    select private.takeoff_symbol_scope_stamp(p_tenant_id,p_project_id) as stamp
    where exists(select 1 from individual i where i.count_scope is not null)
  )
  select p.item_id, p.plan_logical_id, p.plan_file_id, p.plan_name, p.plan_generation, p.job_id, p.unit_state, p.reading,
    p.answer_id, p.outcome, loc.location_key, loc.location_label, d.kind, coalesce(d.revision, 0),
    case when p_plan_logical_id is null then pe.id end, a.job_id, coalesce(aj.status::text = 'applied', false),
    case when d.kind='accepted' and private.takeoff_answer_surface_deductions_stale(a) then 'none'
    when individual.answer_id is not null and individual.effective is not true then 'none'
    when aj.status is distinct from 'applied' and individual.count_scope is not null and (
      individual.count_scope is distinct from (select stamp from count_dossier) or not exists (
        select 1 from private.resolve_takeoff_plan_location_source(a.tenant_id,a.project_id,a.plan_file_id) f
        where f.current_copy and f.source_id=a.plan_logical_id
      )) then 'none'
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

create function private.takeoff_measure_review(a public.takeoff_item_answers,p_verified_count boolean)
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
  counted jsonb;
  count_scope text;
  count_quantity numeric;
  reference_quantity numeric;
begin
  select p.* into pair from private.takeoff_item_table_pairs(a.tenant_id,a.project_id,a.plan_logical_id) p where p.answer_id=a.id;
  if not found or facts is null then return jsonb_build_object('reason','answer_changed'); end if;
  options:=private.takeoff_item_quantity_options(a.id);
  if p_verified_count then
    counted:=options->'verified';
    count_quantity:=(counted->>'quantity')::numeric;
    reference_quantity:=(facts->>'reference')::numeric;
    if count_quantity is not null then count_scope:=private.takeoff_verified_count_scope(a); end if;
  end if;
  reason:=case
    when pair.sent then 'sent'
    when pair.reading<>'answered' then 'coverage_incomplete'
    when a.outcome<>'measured' and not (p_verified_count and a.outcome in ('not_found','uncertain')) then 'not_measured'
    when exists(select 1 from public.takeoff_item_entries e where e.tenant_id=a.tenant_id and e.project_id=a.project_id
      and e.item_id=a.item_id and (e.plan_logical_id=a.plan_logical_id or e.plan_logical_id is null)) then 'entered'
    when p_verified_count and (count_quantity is null or options->'available' is distinct from 'true'::jsonb) then 'quantity_choice'
    when p_verified_count and a.outcome='measured' and options->'alternative_quantity'=counted->'quantity' then 'quantity_choice'
    when p_verified_count and count_scope is null then 'count_scope_changed'
    when p_verified_count and private.takeoff_item_send_unit(counted->>'unit')
      is distinct from private.takeoff_item_send_unit(facts->>'expected_unit') then 'unit_mismatch'
    when not p_verified_count and options->'available'='true'
      and options->'alternative_quantity' is distinct from options#>'{verified,quantity}' then 'quantity_choice'
    when private.takeoff_answer_surface_deductions_stale(a) then 'plan_revision_changed'
    when pair.decision_effective<>'none' then 'already_decided'
    when facts->'unit_conflict'='true' then 'unit_conflict'
    when not p_verified_count and jsonb_array_length(facts->'rows')=0 then 'missing_evidence' end;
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
  return facts || case when p_verified_count then jsonb_build_object(
    'quantity',count_quantity,'unit',counted->'unit','gap',abs(count_quantity-reference_quantity),
    'gap_required',coalesce(private.takeoff_quantity_requires_review(reference_quantity,count_quantity),false),
    'quantity_source','verified_count','counted_pages',counted->'pages','count_scope',count_scope) else '{}'::jsonb end
    || jsonb_build_object('revision',private.takeoff_sha256(case when p_verified_count
    then jsonb_build_array(facts,pair.decision_revision,'verified_count',counted,count_scope)
      else jsonb_build_array(facts,pair.decision_revision) end),
    'facts_revision',private.takeoff_measure_revision(facts,false),'restored_revision',private.takeoff_measure_revision(facts,true),
    'decision_revision',pair.decision_revision,'reason',reason,'rows_to_justify',rows_to_justify,
    'rules_required',rules_required,'proof_required',proof_required);
end;
$$;

revoke all on function private.takeoff_measure_review(public.takeoff_item_answers,boolean)
  from public,anon,authenticated,service_role;

create or replace function private.takeoff_measure_review(a public.takeoff_item_answers)
returns jsonb language sql stable set search_path='' as $$
  select private.takeoff_measure_review(a,false)
$$;

create or replace function public.read_takeoff_measure_review(p_tenant_id uuid,p_project_id uuid,p_answer_id uuid)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare
  a public.takeoff_item_answers;
  review jsonb;
  counted jsonb;
begin
  if auth.uid() is null or p_tenant_id is distinct from public.current_tenant_id()
    or not coalesce(private.can_access_takeoff_scope(p_tenant_id,p_project_id,null,false),false) then
    raise exception 'TAKEOFF_ITEM_REVIEW_FORBIDDEN' using errcode='42501';
  end if;
  select * into strict a from public.takeoff_item_answers
    where (tenant_id,project_id,id)=(p_tenant_id,p_project_id,p_answer_id);
  review:=private.takeoff_measure_review(a);
  if review->>'reason' in ('quantity_choice','not_measured') then
    counted:=private.takeoff_measure_review(a,true);
    if counted->>'reason' is null and counted->'gap_required'='true'::jsonb then
      review:=review || jsonb_build_object('verified_count',jsonb_build_object(
        'revision',counted->'revision','quantity',counted->'quantity','unit',counted->'unit',
        'gap',counted->'gap','pages',counted->'counted_pages','gap_required',counted->'gap_required',
        'rules_required',counted->'rules_required','proof_required',counted->'proof_required'));
    end if;
  end if;
  return review;
end;
$$;

create or replace function public.retain_takeoff_measure(p_tenant_id uuid,p_project_id uuid,p_answer_id uuid,
  p_intent_key uuid,p_acknowledgement jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  actor uuid:=auth.uid();
  a public.takeoff_item_answers;
  job public.takeoff_jobs;
  prior public.takeoff_item_review_commands;
  review jsonb;
  receipt uuid:=gen_random_uuid();
  digest text:=private.takeoff_sha256(jsonb_build_array('retain_measure',p_answer_id,p_acknowledgement));
  decided timestamptz;
  result jsonb;
  reason text;
  chosen_source text:=p_acknowledgement->>'quantity_source';
begin
  if actor is null or p_tenant_id is distinct from public.current_tenant_id()
    or not coalesce(private.can_access_takeoff_scope(p_tenant_id,p_project_id,null,false),false)
    or not coalesce(private.takeoff_item_list_writer(p_tenant_id,p_project_id,actor),false) then
    raise exception 'TAKEOFF_ITEM_REVIEW_FORBIDDEN' using errcode='42501';
  end if;
  if p_intent_key is null or (private.takeoff_item_send_keys(p_acknowledgement - 'quantity_source',
    array['revision','gap_checked','rules_checked','proof_checked'])
    and (p_acknowledgement->>'revision') ~ '^[0-9a-f]{64}$'
    and jsonb_typeof(p_acknowledgement->'revision')='string'
    and jsonb_typeof(p_acknowledgement->'gap_checked')='boolean' and jsonb_typeof(p_acknowledgement->'rules_checked')='boolean'
    and jsonb_typeof(p_acknowledgement->'proof_checked')='boolean'
    and (not (p_acknowledgement ? 'quantity_source') or p_acknowledgement->'quantity_source'='"verified_count"'::jsonb)) is not true then
    raise exception 'TAKEOFF_ITEM_REVIEW_INVALID' using errcode='22023';
  end if;
  -- Project first (the send and publication lock it too), review, list, job rules,
  -- marks, then contributions in ID order. Re-read the decision and every acknowledgement under these locks.
  perform 1 from public.estimate_projects where id=p_project_id and tenant_id=p_tenant_id for share;
  -- Match the symbol-search lock order: the preparation precedes the job and the marks.
  if chosen_source is not null then
    perform 1 from public.takeoff_preparations p where p.tenant_id=p_tenant_id and p.project_id=p_project_id for share;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('takeoff-item-review:'||p_project_id,0));
  perform private.lock_takeoff_item_list(p_project_id);
  if p_tenant_id is distinct from public.current_tenant_id() or
    not coalesce(private.takeoff_item_list_writer(p_tenant_id,p_project_id,actor),false) then
    raise exception 'TAKEOFF_ITEM_REVIEW_FORBIDDEN' using errcode='42501';
  end if;
  select * into prior from public.takeoff_item_review_commands
    where (tenant_id,project_id,intent_key)=(p_tenant_id,p_project_id,p_intent_key);
  if found then
    if prior.actor_id<>actor or prior.command_sha256<>digest then raise exception 'TAKEOFF_ITEM_REVIEW_INTENT_CONFLICT' using errcode='23505'; end if;
    return prior.outcome || '{"replayed":true}'::jsonb;
  end if;
  select * into strict a from public.takeoff_item_answers where (tenant_id,project_id,id)=(p_tenant_id,p_project_id,p_answer_id);
  select * into strict job from public.takeoff_jobs where (tenant_id,project_id,id)=(p_tenant_id,p_project_id,a.job_id);
  if job.estimate_version_id is null then
    perform pg_advisory_xact_lock(hashtextextended('takeoff-job-rules:'||job.id,0));
    perform pg_advisory_xact_lock(hashtextextended('takeoff-job:'||job.id,0));
  else perform pg_advisory_xact_lock(hashtextextended('takeoff-rules:'||job.estimate_version_id,0));
  end if;
  perform 1 from public.takeoff_jobs where id=job.id for share;
  perform private.lock_takeoff_count_marks_revision(a.id);
  perform 1 from public.takeoff_items i join public.takeoff_item_answer_observations o on o.takeoff_item_id=i.id
    where o.answer_id=a.id and o.role='contribution' order by i.id for update of i;
  if private.lock_takeoff_measure_reviewer(p_tenant_id,p_project_id,actor) is not true then
    raise exception 'TAKEOFF_ITEM_REVIEW_FORBIDDEN' using errcode='42501';
  end if;
  select private.takeoff_measure_review(current_answer,chosen_source is not null) into strict review
    from public.takeoff_item_answers current_answer
    where (current_answer.tenant_id,current_answer.project_id,current_answer.id)=(p_tenant_id,p_project_id,p_answer_id);
  if review->>'reason'='answer_changed' or review->'revision' is distinct from p_acknowledgement->'revision' then
    return jsonb_build_object('outcome','stale');
  end if;
  reason:=coalesce(review->>'reason',case
    when review->'gap_required'='true' and p_acknowledgement->'gap_checked'<>'true' then 'gap_confirmation_required'
    when review->'proof_required'='true' and p_acknowledgement->'proof_checked'<>'true' then 'proof_confirmation_required'
    when review->'rules_required'='true' and p_acknowledgement->'rules_checked'<>'true' then 'rules_confirmation_required' end);
  if reason is not null then return jsonb_build_object('outcome','refused','reason',reason); end if;
  decided:=clock_timestamp();
  with verified as (
    update public.takeoff_items i set is_verified=true,verified_at=decided,verified_by=actor
    from public.takeoff_item_answer_observations o where o.answer_id=a.id and o.role='contribution' and o.takeoff_item_id=i.id
      and not i.is_verified returning i.id
  ) insert into public.takeoff_item_review_events(tenant_id,project_id,command_id,item_id,answer_id,plan_logical_id,
    takeoff_item_id,event,before,after,actor_id,at)
  select a.tenant_id,a.project_id,receipt,a.item_id,a.id,a.plan_logical_id,id,'row_verified','{"is_verified":false}','{"is_verified":true}',actor,decided
    from verified;
  insert into public.takeoff_item_answer_decisions as d(answer_id,tenant_id,project_id,item_id,plan_logical_id,kind,revision,actor_id,
      decided_at,command_id,marks_revision,quantity_source)
    values(a.id,a.tenant_id,a.project_id,a.item_id,a.plan_logical_id,'accepted',1,actor,decided,receipt,(review->>'marks_revision')::integer,chosen_source)
    on conflict(answer_id) do update set kind='accepted',revision=d.revision+1,actor_id=actor,decided_at=decided,command_id=receipt,
      reason=null,note=null,marks_revision=excluded.marks_revision,quantity_source=excluded.quantity_source,chosen_entry_revision=null;
  result:=jsonb_build_object('outcome','applied','command_id',receipt,'item_id',a.item_id,'answer_id',a.id);
  insert into public.takeoff_item_review_commands(id,tenant_id,project_id,intent_key,actor_id,gesture,command_sha256,outcome,created_at)
    values(receipt,a.tenant_id,a.project_id,p_intent_key,actor,'accept_measured',digest,result,decided);
  insert into private.takeoff_retained_measures(command_id,acknowledged,revision,restored_revision) values(receipt,
    review || jsonb_build_object('confirmation',p_acknowledgement),review->>'facts_revision',review->>'restored_revision');
  insert into private.takeoff_measure_lineage(answer_id,command_id) values(a.id,receipt);
  insert into public.takeoff_item_review_events(tenant_id,project_id,command_id,item_id,answer_id,plan_logical_id,event,before,after,actor_id,at)
    values(a.tenant_id,a.project_id,receipt,a.item_id,a.id,a.plan_logical_id,'accepted','{"kind":"none"}',
      jsonb_build_object('kind','accepted','quantity',review->'quantity','unit',review->'unit','individual',true)
      || case when chosen_source is not null then jsonb_build_object('quantity_source',chosen_source) else '{}'::jsonb end,
      actor,decided);
  return result || '{"replayed":false}'::jsonb;
end;
$$;

commit;
