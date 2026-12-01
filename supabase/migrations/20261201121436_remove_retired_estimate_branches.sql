-- Remove retired calculation branches from the routines shared by the remaining engines.
begin;
set local lock_timeout = '2s';

-- Apply the same engine restriction inside the privileged paths for batch
-- receipts, purchase preparation and source review.
create or replace function private.estimate_batch_context(p_version_id uuid,p_write boolean)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare actor uuid:=(select auth.uid()); active_tenant uuid; ctx record;
begin
  if actor is null then perform private.estimate_batch_error('FORBIDDEN'); end if;
  if not pg_catalog.pg_try_advisory_xact_lock_shared(pg_catalog.hashtextextended('estimate-create-actor:'||actor::text,0)) then perform private.estimate_batch_error('CONTEXT_CHANGED'); end if;
  active_tenant:=public.current_tenant_id();
  if active_tenant is null then perform private.estimate_batch_error('NOT_FOUND'); end if;
  if not pg_catalog.pg_try_advisory_xact_lock_shared(pg_catalog.hashtextextended('estimate-calculation:'||active_tenant::text,0)) then perform private.estimate_batch_error('CONTEXT_CHANGED'); end if;
  select v.id,v.tenant_id,v.project_id,v.status,v.updated_at,p.user_id,p.is_archived,m.role into ctx
  from public.estimate_versions v join public.estimate_projects p on p.id=v.project_id and p.tenant_id=v.tenant_id
  join public.tenants t on t.id=v.tenant_id and t.is_active
  join public.tenant_memberships m on m.tenant_id=t.id and m.user_id=actor
  where v.id=p_version_id and v.tenant_id=active_tenant and v.calc_engine_version in (1, 3);
  if not found or not(ctx.user_id=actor or ctx.role='admin') then perform private.estimate_batch_error('NOT_FOUND'); end if;
  if p_write and ctx.role not in('admin','engineer') then perform private.estimate_batch_error('FORBIDDEN'); end if;
  return to_jsonb(ctx)||jsonb_build_object('actor_id',actor);
end $$;

create or replace function private.estimate_purchase_access(p_version_id uuid,p_write boolean)
returns uuid language plpgsql security definer set search_path='' as $$
declare tenant_value uuid; member_role public.tenant_role; owner_id uuid; actor uuid:=auth.uid();
begin
  if actor is null then raise exception using errcode='42501',message='ORDER_DRAFT_ACCESS_DENIED'; end if;
  select tm.tenant_id,tm.role into tenant_value,member_role
    from public.tenant_memberships tm join public.tenants t on t.id=tm.tenant_id
    where tm.user_id=actor and tm.tenant_id=public.current_tenant_id() and t.is_active;
  if tenant_value is null or (p_write and member_role not in ('admin','engineer')) then
    raise exception using errcode='42501',message='ORDER_DRAFT_ACCESS_DENIED';
  end if;
  select p.user_id into owner_id from public.estimate_versions v
    join public.estimate_projects p on p.id=v.project_id and p.tenant_id=v.tenant_id
    where v.id=p_version_id and v.tenant_id=tenant_value and v.calc_engine_version in (1, 3);
  if owner_id is null or (owner_id<>actor and member_role<>'admin' and (p_write or member_role<>'director')) then
    raise exception using errcode='42501',message='ORDER_DRAFT_ACCESS_DENIED';
  end if;
  return tenant_value;
end;
$$;

create or replace function private.source_review_context(p_actor uuid,p_version uuid,p_write boolean)
returns jsonb language plpgsql stable security definer set search_path='' as $$
declare row_context record;
begin
  if p_actor is null or p_version is null then raise exception using errcode='42501',message='SOURCE_REVIEW_ACCESS_DENIED'; end if;
  select v.id,v.project_id,v.tenant_id,v.status,p.user_id,p.is_archived,active.role
    into row_context
  from public.estimate_versions v join public.estimate_projects p on p.id=v.project_id and p.tenant_id=v.tenant_id
  join lateral (
    select m.tenant_id,m.role from public.tenant_memberships m join public.tenants t on t.id=m.tenant_id
    where m.user_id=p_actor and t.is_active order by m.is_default desc,m.created_at asc limit 1
  ) active on active.tenant_id=v.tenant_id
  where v.id=p_version and v.calc_engine_version in (1, 3);
  if not found or row_context.is_archived
    or not(row_context.role in('admin','director') or row_context.user_id=p_actor)
    or (p_write and not(row_context.role='admin' or (row_context.role='engineer' and row_context.user_id=p_actor)))
  then raise exception using errcode='42501',message='SOURCE_REVIEW_ACCESS_DENIED'; end if;
  return to_jsonb(row_context);
end $$;

-- Plan attestations carry only an existence bit. Their readers need no access
-- to the archived quote's recorded prices or write plan.
create function public.has_takeoff_send_attestation(p_tenant_id uuid, p_job_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select (select auth.uid()) is not null
    and p_tenant_id = (select public.current_tenant_id())
    and private.can_access_takeoff_child(p_tenant_id, p_job_id, null, false)
    and exists (
      select 1 from public.takeoff_send_receipts receipt
      where receipt.tenant_id = p_tenant_id and receipt.job_id = p_job_id
        and receipt.command_kind = 'send'
    )
$$;
revoke all on function public.has_takeoff_send_attestation(uuid, uuid) from public, anon, service_role;
grant execute on function public.has_takeoff_send_attestation(uuid, uuid) to authenticated;

create policy takeoff_send_receipt_supported_estimate
  on public.takeoff_send_receipts as restrictive for select to authenticated
  using (exists (
    select 1 from public.estimate_versions version
    where version.id = target_version_id
      and version.tenant_id = takeoff_send_receipts.tenant_id
      and version.calc_engine_version in (1, 3)
  ));

-- Retain the exact shared writer, with projections targeted for historical drafts
-- and a separate writer for current drafts.
CREATE OR REPLACE FUNCTION public.commit_generated_ouvrages(p_version_id uuid, p_draft_id uuid, p_operation_key uuid, p_expected_updated_at timestamptz, p_draft_lock_session_id uuid, p_accepted_candidates jsonb, p_prepared_candidates jsonb, p_fallback_section jsonb, p_item_updates jsonb, p_version_patch jsonb, p_calculation_context jsonb, p_expected_preferred_role jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path = ''
AS $$
declare ctx jsonb; v public.estimate_versions%rowtype; saved private.generated_ouvrage_application_receipts%rowtype;
  accepted jsonb; canonical_accepted jsonb:='[]'; canonical jsonb; prepared jsonb; review jsonb; reviewed_values jsonb; mapping jsonb; components jsonb; summary jsonb; component jsonb; projection jsonb; item_data jsonb; trace jsonb;
  source_ids jsonb; primary_source jsonb; applied_payload jsonb; library_source jsonb; applications jsonb:='[]'; response jsonb; d jsonb; raw_context jsonb; preferred_role jsonb;
  accepted_ids uuid[]; prepared_ids uuid[]; actual_ids uuid[]; supplied_ids uuid[]; created_item_ids uuid[]:='{}'; role_ids uuid[]; all_created_ids uuid[];
  target_tenant uuid; project_owner uuid; actor uuid; target_candidate_id uuid; assembly_id uuid; target_section uuid; next_position integer; ordinal integer:=0; lot_label text; assembly_name text;
  ds_total bigint; ds_fo bigint; ds_mo bigint; hours_total numeric; event_time timestamptz; breakdown jsonb; valid boolean;
  parent_fo numeric; parent_mo numeric; previous_rollup bigint; current_rollup bigint; raw_component jsonb; trace_ids uuid[]; labor_ids uuid[];
  is_v3 boolean:=false; previous_v3_writer text:='';
begin
  ctx:=private.generated_ouvrage_lock(p_version_id,p_draft_id);
  actor:=(ctx->>'actor_id')::uuid; target_tenant:=(ctx->>'tenant_id')::uuid; project_owner:=(ctx->>'user_id')::uuid;
  select * into v from public.estimate_versions where id=p_version_id;
  -- 2.8 (M6): a v3 gets its amounts from the v3 engine (no client projection) under its writer contract.
  is_v3:=v.calc_engine_version=3;
  if p_operation_key is null then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
  canonical:=private.canonical_generated_ouvrage_request(p_version_id,p_draft_id,actor,p_expected_updated_at,p_accepted_candidates);
  canonical_accepted:=canonical->'acceptedCandidates';
  select array_agg((x->>'candidateId')::uuid order by (x->>'candidateId')::uuid) into accepted_ids from jsonb_array_elements(canonical_accepted)x;
  if cardinality(accepted_ids)<>(select count(distinct x) from unnest(accepted_ids)x) then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
  select * into saved from private.generated_ouvrage_application_receipts where version_id=p_version_id and operation_key=p_operation_key;
  if found then
    if saved.actor_id<>actor or saved.tenant_id<>target_tenant or saved.project_id<>v.project_id or saved.canonical_request is distinct from canonical then perform private.generated_ouvrage_error('IDEMPOTENCY_CONFLICT'); end if;
    return saved.response||case when saved.response->>'outcome'='abandoned' then '{}'::jsonb else jsonb_build_object('replayed',true) end||jsonb_build_object('currentVersion',jsonb_build_object('id',v.id,'updatedAt',v.updated_at,'status',v.status));
  end if;
  perform private.generated_ouvrage_mutable(ctx,p_draft_lock_session_id);
  if v.updated_at is distinct from p_expected_updated_at then perform private.generated_ouvrage_error('STALE'); end if;
  perform id from public.estimate_items where version_id=p_version_id order by id for update nowait;
  perform id from public.estimate_generated_ouvrage_candidates where draft_id=p_draft_id order by id for update nowait;
  perform id from public.estimate_generated_ouvrage_subdetail_drafts where draft_id=p_draft_id order by id for update nowait;
  perform id from public.estimate_generated_ouvrage_subdetail_items where draft_id=p_draft_id order by id for update nowait;
  perform id from public.estimate_generated_ouvrage_subdetail_item_sources where draft_id=p_draft_id order by id for update nowait;
  perform id from public.estimate_generated_ouvrage_candidate_sources where draft_id=p_draft_id order by id for update nowait;
  perform id from public.estimate_generated_ouvrage_source_fragments where draft_id=p_draft_id order by id for share nowait;
  if jsonb_typeof(p_prepared_candidates) is distinct from 'array' or jsonb_typeof(p_item_updates) is distinct from 'array'
    or jsonb_typeof(p_version_patch) is distinct from 'object' or jsonb_typeof(p_calculation_context) is distinct from 'object'
    or octet_length(jsonb_build_array(p_prepared_candidates,p_item_updates,p_version_patch,p_calculation_context)::text)>2097152 then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
  select array_agg((x->>'candidateId')::uuid order by (x->>'candidateId')::uuid) into prepared_ids from jsonb_array_elements(p_prepared_candidates)x;
  if prepared_ids is distinct from accepted_ids then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
  select coalesce(array_agg(u.id),'{}') into all_created_ids from jsonb_array_elements(p_prepared_candidates)x cross join lateral unnest(array[(x->>'estimateItemId')::uuid,(x->>'assemblyId')::uuid,(x->>'applicationId')::uuid,(x->>'snapshotId')::uuid])u(id);
  if cardinality(all_created_ids)<>(select count(distinct x) from unnest(all_created_ids)x) or array_position(all_created_ids,null) is not null
    or exists(select 1 from public.estimate_items where id=any(all_created_ids)) or exists(select 1 from public.estimate_assemblies where id=any(all_created_ids))
    or exists(select 1 from public.estimate_generated_ouvrage_applications where id=any(all_created_ids)) or exists(select 1 from public.estimate_generated_ouvrage_work_snapshots where id=any(all_created_ids)) then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
  if is_v3 and (p_version_patch<>'{}'::jsonb or p_item_updates<>'[]'::jsonb) then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
  if not is_v3 and (p_version_patch-array['total_ht_cents','total_tax_cents','total_ttc_cents']<>'{}'::jsonb or not(p_version_patch?&array['total_ht_cents','total_tax_cents','total_ttc_cents'])
    or exists(select 1 from jsonb_each(p_version_patch)n where jsonb_typeof(n.value)<>'number' or n.value::text!~'^[0-9]+$' or n.value::text::numeric>2147483647)) then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
  if exists(select 1 from jsonb_array_elements(p_item_updates)x where jsonb_typeof(x)<>'object' or x-array['id','pu_ht_cents','line_total_ht_cents','line_tax_cents','line_total_ttc_cents']<>'{}'::jsonb or not(x?&array['id','pu_ht_cents','line_total_ht_cents','line_tax_cents','line_total_ttc_cents']))
    or exists(select 1 from jsonb_array_elements(p_item_updates)x cross join lateral jsonb_each(x-'id')n where jsonb_typeof(n.value)<>'number' or n.value::text!~'^[0-9]+$' or n.value::text::numeric>2147483647) then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
  select coalesce(array_agg((x->>'id')::uuid order by (x->>'id')::uuid),'{}') into supplied_ids from jsonb_array_elements(p_item_updates)x;
  if cardinality(supplied_ids)<>(select count(distinct x) from unnest(supplied_ids)x) then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
  select jsonb_build_object('id',id,'name',name,'hourly_rate_cents',hourly_rate_cents,'is_active',is_active,'position',position) into preferred_role
    from public.labor_roles where tenant_id=target_tenant and user_id=project_owner and is_active order by position,id limit 1;
  if coalesce(preferred_role,'null'::jsonb) is distinct from coalesce(p_expected_preferred_role,'null'::jsonb) then perform private.generated_ouvrage_error('CONTEXT_CHANGED'); end if;
  if is_v3 then
    previous_v3_writer:=coalesce(pg_catalog.current_setting('miaouffrage.estimate_v3_writer',true),'');
    perform pg_catalog.set_config('miaouffrage.estimate_v3_writer',p_version_id::text,true);
  end if;
  if exists(select 1 from jsonb_array_elements(canonical_accepted)x where x->'lotId'='null'::jsonb) then
    if jsonb_typeof(p_fallback_section) is distinct from 'object' or p_fallback_section-array['id','created']<>'{}'::jsonb or not(p_fallback_section?&array['id','created']) or jsonb_typeof(p_fallback_section->'created')<>'boolean' then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
    target_section:=(p_fallback_section->>'id')::uuid;
    if (p_fallback_section->>'created')::boolean then
      if target_section=any(all_created_ids) or exists(select 1 from public.estimate_items where id=target_section) then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
      select coalesce(max(position),0)+1 into next_position from public.estimate_items where version_id=p_version_id and parent_id is null;
      insert into public.estimate_items(id,version_id,parent_id,item_type,position,title,source_provider) values(target_section,p_version_id,null,'section',next_position,'À classer','generated_ouvrage');
    elsif not exists(select 1 from public.estimate_items where id=target_section and version_id=p_version_id and tenant_id=target_tenant and item_type='section' and parent_id is null
      and regexp_replace(lower(regexp_replace(normalize(btrim(title),NFD),U&'[\0300-\036f]','','g')),'\s+',' ','g')='a classer') then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
  elsif p_fallback_section is not null and p_fallback_section<>'null'::jsonb then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
  for accepted in select * from jsonb_array_elements(canonical_accepted) loop
    target_candidate_id:=(accepted->>'candidateId')::uuid;
    select x into prepared from jsonb_array_elements(p_prepared_candidates)x where (x->>'candidateId')::uuid=target_candidate_id;
    if prepared-array['candidateId','subdetailId','estimateItemId','assemblyId','applicationId','snapshotId','resolvedLotId','placementMode','estimateItemMapping','componentProjections','item']<>'{}'::jsonb
      or not(prepared?&array['candidateId','subdetailId','estimateItemId','assemblyId','applicationId','snapshotId','resolvedLotId','placementMode','estimateItemMapping','componentProjections','item']) then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
    review:=private.generated_ouvrage_review(p_draft_id,target_candidate_id);
    if review->'candidate'='null'::jsonb then perform private.generated_ouvrage_error('NOT_FOUND'); end if;
    if review->'candidate'->>'resolution_status'<>'pending' or review->'subdetailDraft'->>'status' is distinct from 'reviewed'
      or exists(select 1 from public.estimate_generated_ouvrage_applications app where app.candidate_id=target_candidate_id) then perform private.generated_ouvrage_error('REVIEW_CHANGED'); end if;
    if review->>'reviewToken' is distinct from accepted->>'reviewToken' then perform private.generated_ouvrage_error('REVIEW_CHANGED'); end if;
    -- Historical inconsistent links must not be copied into immutable provenance.
    if exists(select 1 from jsonb_array_elements(review->'candidateSources')l where not exists(select 1 from jsonb_array_elements(review->'fragments')f where f->>'id'=l->>'source_fragment_id'))
      or exists(select 1 from jsonb_array_elements(review->'itemSources')l where not exists(select 1 from jsonb_array_elements(review->'fragments')f where f->>'id'=l->>'source_fragment_id'))
      or exists(select 1 from jsonb_array_elements(review->'items')i where i->>'source_fragment_id' is not null and not exists(select 1 from jsonb_array_elements(review->'fragments')f where f->>'id'=i->>'source_fragment_id')) then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
    if (review->'subdetailDraft'->>'id')::uuid is distinct from (prepared->>'subdetailId')::uuid then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
    reviewed_values:=coalesce(review->'subdetailDraft'->'generation_metadata'->'reviewed_candidate',jsonb_build_object('designation',review->'candidate'->'designation','unit',review->'candidate'->'unit','quantity',review->'candidate'->'quantity'));
    if regexp_replace(btrim(reviewed_values->>'designation'),'\s+',' ','g') is distinct from accepted->>'designation'
      or nullif(btrim(reviewed_values->>'unit'),'') is distinct from accepted->>'unit' or (reviewed_values->>'quantity')::numeric is distinct from (accepted->>'quantity')::numeric then perform private.generated_ouvrage_error('REVIEW_CHANGED'); end if;
    target_section:=coalesce((accepted->>'lotId')::uuid,(p_fallback_section->>'id')::uuid);
    if target_section is distinct from (prepared->>'resolvedLotId')::uuid or prepared->>'placementMode' is distinct from (case when accepted->>'lotId' is null then 'fallback_unclassified' else 'explicit' end) then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
    select title into lot_label from public.estimate_items where id=target_section and version_id=p_version_id and tenant_id=target_tenant and item_type='section';
    if not found then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
    components:=private.generated_ouvrage_components(review,prepared->'componentProjections',(accepted->>'quantity')::numeric);
    if exists(select 1 from jsonb_array_elements(components)x where x->>'costType'='labor') and preferred_role is null then perform private.generated_ouvrage_error('CONTEXT_CHANGED'); end if;
    select coalesce(sum((x->>'dsCents')::bigint),0),coalesce(sum((x->>'dsCents')::bigint)filter(where x->>'costType'<>'labor'),0),coalesce(sum((x->>'dsCents')::bigint)filter(where x->>'costType'='labor'),0) into ds_total,ds_fo,ds_mo from jsonb_array_elements(components)x;
    select coalesce(sum((x->>'hMo')::numeric),0) into hours_total from jsonb_array_elements(prepared->'componentProjections')x;
    mapping:=prepared->'estimateItemMapping';
    if jsonb_typeof(mapping) is distinct from 'object' or mapping-array['source','mode','unitPriceHtCents','hMo','kFo','kMo','laborRoleId','laborRoleName','laborRoleHourlyRateCents','totalDsCents','nonLaborDsCents','laborDsCents','costBreakdown','laborTrace']<>'{}'::jsonb
      or mapping->>'source' is distinct from 'generated_ouvrage_subdetail_review' or mapping->>'mode' not in('no_labor','legacy_labor_allocated','labor_hours_only','labor_hours_role_without_rate')
      or ds_total is distinct from (review->'subdetailDraft'->'summary'->>'ds_cents')::bigint or ds_total is distinct from (mapping->>'totalDsCents')::bigint
      or ds_fo is distinct from (mapping->>'nonLaborDsCents')::bigint or ds_mo is distinct from (mapping->>'laborDsCents')::bigint or hours_total is distinct from (mapping->>'hMo')::numeric then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
    if mapping->>'laborRoleId' is not null and ((mapping->>'laborRoleId')::uuid is distinct from (preferred_role->>'id')::uuid or mapping->>'laborRoleName' is distinct from preferred_role->>'name' or mapping->'laborRoleHourlyRateCents' is distinct from preferred_role->'hourly_rate_cents') then perform private.generated_ouvrage_error('CONTEXT_CHANGED'); end if;
    if mapping->>'laborRoleId' is null and (mapping->>'laborRoleName' is not null or mapping->>'laborRoleHourlyRateCents' is not null) then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
    if (accepted->>'quantity')::numeric<>round((accepted->>'quantity')::numeric,3) or (accepted->>'quantity')::numeric>999999999.999
      or exists(select 1 from unnest(array['hMo','kFo','kMo'])key where jsonb_typeof(mapping->key)<>'number' or (mapping->>key)::numeric<0 or (mapping->>key)::numeric>999999999.999 or (mapping->>key)::numeric<>round((mapping->>key)::numeric,3))
      or jsonb_typeof(mapping->'unitPriceHtCents')<>'number' or (mapping->>'unitPriceHtCents')::numeric<0 or (mapping->>'unitPriceHtCents')::numeric>2147483647 or (mapping->>'unitPriceHtCents')::numeric<>trunc((mapping->>'unitPriceHtCents')::numeric) then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
    parent_fo:=(accepted->>'quantity')::numeric*(mapping->>'unitPriceHtCents')::numeric*(mapping->>'kFo')::numeric;
    parent_mo:=(mapping->>'hMo')::numeric*coalesce((mapping->>'laborRoleHourlyRateCents')::numeric,0)*(mapping->>'kMo')::numeric;
    if round(parent_fo) is distinct from ds_fo or round(parent_mo) is distinct from ds_mo or round(parent_fo+parent_mo) is distinct from ds_total then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
    select coalesce(jsonb_agg(jsonb_build_object('costType',kind,'componentCount',n,'quantity',quantity,'dsCents',ds) order by first_ordinal),'[]') into breakdown from (
      select x.value->>'costType' kind,count(*) n,sum((x.value->>'quantity')::numeric) quantity,sum((x.value->>'dsCents')::bigint)ds,min(x.ordinality)first_ordinal from jsonb_array_elements(components)with ordinality x group by x.value->>'costType') q;
    if mapping->'costBreakdown' is distinct from breakdown or jsonb_typeof(mapping->'laborTrace') is distinct from 'array' or jsonb_array_length(mapping->'laborTrace')<>(select count(*) from jsonb_array_elements(components)x where x->>'costType'='labor') then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
    select coalesce(array_agg((x->>'componentId')::uuid order by (x->>'componentId')::uuid),'{}') into trace_ids from jsonb_array_elements(mapping->'laborTrace')x;
    select coalesce(array_agg((x->>'componentId')::uuid order by (x->>'componentId')::uuid),'{}') into labor_ids from jsonb_array_elements(components)x where x->>'costType'='labor';
    if trace_ids is distinct from labor_ids then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
    for trace in select * from jsonb_array_elements(mapping->'laborTrace') loop
      select x into component from jsonb_array_elements(components)x where (x->>'componentId')::uuid=(trace->>'componentId')::uuid and x->>'costType'='labor';
      select x into projection from jsonb_array_elements(prepared->'componentProjections')x where (x->>'componentId')::uuid=(trace->>'componentId')::uuid;
      select x into raw_component from jsonb_array_elements(review->'items')x where (x->>'id')::uuid=(trace->>'componentId')::uuid;
      if component is null or trace-array['componentId','designation','unit','quantity','derivedHours','hoursSource','dsCents']<>'{}'::jsonb
        or trace->'designation' is distinct from component->'designation' or trace->'unit' is distinct from component->'unit' or trace->'quantity' is distinct from component->'quantity' or trace->'dsCents' is distinct from component->'dsCents'
        or trace->'derivedHours' is distinct from projection->'hMo' or trace->>'hoursSource' is distinct from private.generated_ouvrage_hours(raw_component,(accepted->>'quantity')::numeric)->>'source' then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
    end loop;
    summary:=jsonb_build_object('componentCount',jsonb_array_length(components),'dsCents',ds_total,
      'indicativeTargetPriceCents',review->'subdetailDraft'->'summary'->'indicative_target_price_cents','confidence',review->'subdetailDraft'->'summary'->'confidence',
      'pricingSource',review->'subdetailDraft'->'summary'->'pricing_source','riskSignals',coalesce(review->'subdetailDraft'->'summary'->'risk_signals','[]'),
      'facts',coalesce(review->'subdetailDraft'->'summary'->'facts','[]'),'hypotheses',coalesce(review->'subdetailDraft'->'summary'->'hypotheses','[]'),'inferences',coalesce(review->'subdetailDraft'->'summary'->'inferences','[]'));
    select coalesce(jsonb_agg(x->'source_fragment_id' order by (x->>'source_rank')::integer,x->>'id'),'[]') into source_ids from jsonb_array_elements(review->'candidateSources')x;
    select f into primary_source from jsonb_array_elements(review->'candidateSources')l join jsonb_array_elements(review->'fragments')f on f->>'id'=l->>'source_fragment_id' order by (l->>'source_rank')::integer,l->>'id' limit 1;
    item_data:=prepared->'item';
    if (item_data->>'parent_id')::uuid is distinct from target_section or item_data->>'title' is distinct from accepted->>'designation' or item_data->'description' is distinct from accepted->'unit'
      or item_data->'quantity' is distinct from accepted->'quantity' or item_data->'unit_price_ht_cents' is distinct from mapping->'unitPriceHtCents'
      or item_data->'h_mo' is distinct from mapping->'hMo' or item_data->'k_fo' is distinct from mapping->'kFo' or item_data->'k_mo' is distinct from mapping->'kMo'
      or item_data->'labor_role_id' is distinct from mapping->'laborRoleId' or item_data->>'source_provider' is distinct from 'generated_ouvrage'
      or item_data->>'source_file_name' is distinct from primary_source->>'source_file_name' or item_data->>'source_page' is distinct from primary_source->>'source_page_from' then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
    assembly_id:=(prepared->>'assemblyId')::uuid; assembly_name:=(accepted->>'designation')||' · '||left(target_candidate_id::text,8);
    library_source:=jsonb_build_object('kind','generated_ouvrage','draft_id',p_draft_id,'candidate_id',target_candidate_id,'source_fragment_ids',source_ids,'summary',summary,'estimate_item_mapping',mapping);
    insert into public.estimate_assemblies(id,tenant_id,created_by,name,description,reference_code,unit,pricing_source,ds_cents,indicative_target_price_cents,source_metadata)
      values(assembly_id,target_tenant,actor,assembly_name,'Ouvrage compose genere depuis '||(accepted->>'designation'),'EST383-'||upper(left(target_candidate_id::text,8)),accepted->>'unit','generated_ouvrage_review',ds_total,(summary->>'indicativeTargetPriceCents')::integer,library_source);
    ordinal:=0; previous_rollup:=0;
    for component in select * from jsonb_array_elements(components) loop
      ordinal:=ordinal+1; select x into projection from jsonb_array_elements(prepared->'componentProjections')x where x->>'componentId'=component->>'componentId';
      if component->>'costType'='labor' and ((projection->>'kFo')::numeric<>0 or round((projection->>'hMo')::numeric*(preferred_role->>'hourly_rate_cents')::numeric*(projection->>'kMo')::numeric) is distinct from (projection->>'dsCents')::numeric)
        or component->>'costType'<>'labor' and (projection->>'kMo')::numeric<>0 then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
      insert into public.estimate_assembly_items(tenant_id,assembly_id,title,unit,k_fo,k_mo,h_mo,labor_role_id,default_quantity,position,cost_type,unit_cost_ht_cents,loss_coeff_bp,yield_value,yield_unit,source_metadata)
        values(target_tenant,assembly_id,component->>'designation',component->>'unit',(projection->>'kFo')::numeric,(projection->>'kMo')::numeric,(projection->>'hMo')::numeric,case when component->>'costType'='labor' then (preferred_role->>'id')::uuid else null end,(component->>'quantity')::numeric,ordinal,component->>'costType',(component->>'unitCostHtCents')::integer,(component->>'lossCoeffBp')::integer,(component->>'yieldValue')::numeric,component->>'yieldUnit',
          jsonb_build_object('kind','generated_ouvrage','component_id',component->'componentId','source_label',component->'sourceLabel','confidence',component->'confidence','facts',component->'facts','hypotheses',component->'hypotheses','inferences',component->'inferences','risk_signals',component->'riskSignals','sources',component->'sources'));
      select ds_cents into current_rollup from public.estimate_assemblies where id=assembly_id;
      if current_rollup-previous_rollup is distinct from (projection->>'dsCents')::bigint then perform private.generated_ouvrage_error('APPLY_REJECTED'); end if;
      previous_rollup:=current_rollup;
    end loop;
    -- Reuse the existing canonical rollup, never silently overwrite its result.
    perform public.refresh_estimate_assembly_rollup(assembly_id);
    if not exists(select 1 from public.estimate_assemblies where id=assembly_id and ds_cents=ds_total and coalesce(avg_time_hours,0)=hours_total) then perform private.generated_ouvrage_error('APPLY_REJECTED'); end if;
    if is_v3 then
      -- 2.8 (M6, D16): the line carries the yield per unit, h / Q half up to 4 decimals, never a total of
      -- hours (h_mo is derived); Q = 0 with hours is refused by name. Amounts come from the bridge below.
      if (accepted->>'quantity')::numeric=0 and (mapping->>'hMo')::numeric>0 then
        raise exception using errcode='22023',message='ESTIMATE_V3_GENERATED_HOURS_WITHOUT_QUANTITY',detail=accepted->>'designation';
      end if;
      item_data:=(item_data-'h_mo')||jsonb_build_object('h_mo_per_unit',case when (accepted->>'quantity')::numeric=0 then 0
        else round((mapping->>'hMo')::numeric/(accepted->>'quantity')::numeric,4) end);
      projection:=jsonb_build_object('pu_ht_cents',0,'line_total_ht_cents',0,'line_tax_cents',0,'line_total_ttc_cents',0);
    else
      select x into projection from jsonb_array_elements(p_item_updates)x where (x->>'id')::uuid=(prepared->>'estimateItemId')::uuid;
    end if;
    if projection is null then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
    perform private.generated_ouvrage_insert_line(p_version_id,(prepared->>'estimateItemId')::uuid,item_data,projection);
    created_item_ids:=array_append(created_item_ids,(prepared->>'estimateItemId')::uuid);
    applied_payload:=jsonb_build_object('designation',accepted->'designation','unit',accepted->'unit','quantity',accepted->'quantity','lot_id',target_section,
      'suggested_lot_id',review->'candidate'->'suggested_lot_id','ai_status',review->'candidate'->'ai_status','confidence',review->'candidate'->'confidence','source_fragment_ids',source_ids,
      'requested_lot_id',accepted->'lotId','resolved_lot_id',target_section,'resolved_lot_label',lot_label,'placement_mode',prepared->>'placementMode',
      'fallback_section_created',accepted->>'lotId' is null and coalesce((p_fallback_section->>'created')::boolean,false),'estimate_item_mapping',mapping);
    insert into public.estimate_generated_ouvrage_applications(id,tenant_id,draft_id,candidate_id,target_version_id,estimate_item_id,applied_by,applied_payload)
      values((prepared->>'applicationId')::uuid,target_tenant,p_draft_id,target_candidate_id,p_version_id,(prepared->>'estimateItemId')::uuid,actor,applied_payload);
    insert into public.estimate_generated_ouvrage_work_snapshots(id,tenant_id,project_id,target_version_id,draft_id,parent_work_id,assembly_id,estimate_item_id,applied_by,summary,components,metadata)
      values((prepared->>'snapshotId')::uuid,target_tenant,v.project_id,p_version_id,p_draft_id,target_candidate_id,assembly_id,(prepared->>'estimateItemId')::uuid,actor,
        summary||jsonb_build_object('assembly_name',assembly_name,'assembly_reference_code','EST383-'||upper(left(target_candidate_id::text,8))),components,
        jsonb_build_object('applied_values',applied_payload,'estimate_item_mapping',mapping,'ai_status',review->'candidate'->'ai_status','confidence',review->'candidate'->'confidence'));
    update public.estimate_generated_ouvrage_candidates set resolution_status='inserted',metadata=metadata||jsonb_build_object('applied_values',applied_payload) where id=target_candidate_id;
    applications:=applications||jsonb_build_array(jsonb_build_object('candidateId',target_candidate_id,'subdetailId',prepared->'subdetailId','assemblyId',assembly_id,'estimateItemId',prepared->'estimateItemId','applicationId',prepared->'applicationId','snapshotId',prepared->'snapshotId'));
  end loop;
  select coalesce(array_agg(id order by id),'{}') into actual_ids from public.estimate_items where version_id=p_version_id and item_type='line' and id=any(created_item_ids);
  if not is_v3 and actual_ids is distinct from supplied_ids then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
  select coalesce(array_agg(distinct r.id order by r.id),'{}') into role_ids from public.estimate_items i cross join lateral unnest(array[i.labor_role_id,i.labor_role_atelier_id,i.labor_role_chantier_id])r(id) where i.version_id=p_version_id and i.item_type='line' and r.id is not null;
  select jsonb_build_object('labor_roles',coalesce((select jsonb_agg(jsonb_build_object('id',l.id,'tenant_id',l.tenant_id,'user_id',l.user_id,'hourly_rate_cents',l.hourly_rate_cents) order by l.id) from public.labor_roles l where l.id=any(role_ids) and l.tenant_id=target_tenant and l.user_id=project_owner),'[]'),
    'margin_tiers',case when v.margin_mode='tiered' then coalesce((select jsonb_agg(jsonb_build_object('id',m.id,'threshold_cents',m.threshold_cents,'multiplier',m.multiplier,'position',m.position) order by m.threshold_cents,m.position,m.id) from public.margin_tiers m where m.tenant_id=target_tenant),'[]') else '[]'::jsonb end,
    'labor_split_flag',(select jsonb_build_object('id',f.id,'enabled',f.enabled) from public.feature_flags f where f.tenant_id=target_tenant and f.flag_key='EST_031_LABOR_SPLIT')) into raw_context;
  if raw_context is distinct from p_calculation_context then perform private.generated_ouvrage_error('CONTEXT_CHANGED'); end if;
  select * into v from public.estimate_versions where id=p_version_id;
  if is_v3 then
    update public.estimate_versions set updated_at=now() where id=p_version_id;
    perform public.estimate_v3_complete_entry_for_writer(p_version_id,created_item_ids);
    perform pg_catalog.set_config('miaouffrage.estimate_v3_writer',previous_v3_writer,true);
  else
    perform public.bulk_update_estimate_items(p_version_id,p_item_updates,p_version_patch,v.updated_at);
  end if;
  d:=private.generated_ouvrage_project_draft(p_draft_id);
  update public.estimate_generated_ouvrage_subdetail_drafts set status='applied',applied_at=clock_timestamp() where draft_id=p_draft_id and parent_work_id=any(accepted_ids);
  insert into public.estimate_version_events(estimate_version_id,event_type,created_by,metadata)
    values(p_version_id,'generated_ouvrage_inserted',actor,jsonb_build_object('draft_id',p_draft_id,'candidate_ids',to_jsonb(accepted_ids),'inserted_count',cardinality(accepted_ids)));
  select * into v from public.estimate_versions where id=p_version_id;
  event_time:=clock_timestamp();
  response:=jsonb_build_object('ok',true,'insertedCount',cardinality(accepted_ids),'draftStatus',d->>'status','projectId',v.project_id,'versionId',p_version_id,'applications',applications,
    'version',jsonb_build_object('id',v.id,'updatedAt',v.updated_at),'totals',jsonb_build_object('totalHtCents',v.total_ht_cents,'totalTaxCents',v.total_tax_cents,'totalTtcCents',v.total_ttc_cents),
    'receipt',jsonb_build_object('operationKey',p_operation_key,'actorId',actor,'versionId',p_version_id,'draftId',p_draft_id,'expectedUpdatedAt',p_expected_updated_at,'acceptedCandidates',canonical_accepted,'committedAt',event_time));
  if octet_length(response::text)>2097152 then perform private.generated_ouvrage_error('INVALID_INPUT'); end if;
  insert into private.generated_ouvrage_application_receipts(version_id,operation_key,tenant_id,project_id,draft_id,actor_id,canonical_request,response,committed_at)
    values(p_version_id,p_operation_key,target_tenant,v.project_id,p_draft_id,actor,canonical,response,event_time);
  return response||jsonb_build_object('replayed',false,'currentVersion',jsonb_build_object('id',v.id,'updatedAt',v.updated_at,'status',v.status));
exception when lock_not_available or deadlock_detected then perform private.generated_ouvrage_error('STALE'); return null;
  when invalid_text_representation or numeric_value_out_of_range then perform private.generated_ouvrage_error('INVALID_INPUT'); return null;
  when integrity_constraint_violation then perform private.generated_ouvrage_error('APPLY_REJECTED'); return null;
end $$;
grant execute on function public.commit_generated_ouvrages(uuid,uuid,uuid,timestamptz,uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb) to authenticated;

create or replace function public.enforce_estimate_calc_engine_on_insert()
returns trigger language plpgsql security invoker set search_path = '' as $body$
declare
  insert_contract text := coalesce(current_setting('miaouffrage.estimate_version_insert_contract', true), '');
begin
  if new.calc_engine_version not in (1, 3) then
    raise exception using errcode = '23514', message = 'ESTIMATE_CALC_ENGINE_VERSION_UNSUPPORTED';
  end if;

  if (select auth.uid()) is not null
    and insert_contract not in ('canonical_v3', 'duplicate_source', 'duplicate_source_v3', 'legacy_v1')
  then
    raise exception using errcode = '42501', message = 'ESTIMATE_VERSION_CREATION_RPC_REQUIRED';
  end if;

  if insert_contract in ('canonical_v3', 'duplicate_source_v3') then
    new.calc_engine_version := 3;
  elsif insert_contract = 'legacy_v1' then
    new.calc_engine_version := 1;
  end if;

  if new.calc_engine_version = 3
    and insert_contract not in ('canonical_v3', 'duplicate_source_v3')
    and (current_user <> 'postgres' or insert_contract <> '')
  then
    raise exception using errcode = '0A000', message = 'ESTIMATE_V3_WRITER_NOT_SUPPORTED';
  end if;

  return new;
end;
$body$;

do $migration$
declare
  definition text;
  edit record;
begin
  for edit in select * from (values
    ('public.atomic_create_estimate_item(uuid,jsonb,jsonb,jsonb,timestamptz,uuid,jsonb)'::regprocedure, 1,
      'version_row.calc_engine_version in (2, 3)', 'version_row.calc_engine_version = 3'),
    ('public.save_estimate_settings_atomic(uuid,uuid,uuid,timestamptz,bigint,uuid,jsonb,jsonb,jsonb,jsonb)'::regprocedure, 2,
      'version_row.calc_engine_version in (2, 3)', 'version_row.calc_engine_version = 3'),
    ('public.open_estimate_review_cycle(uuid,uuid,uuid,uuid,uuid[],text,jsonb)'::regprocedure, 1,
      'target_version.calc_engine_version in (2, 3)', 'target_version.calc_engine_version = 3'),
    ('public.guard_estimate_project_snapshot_owner_change()'::regprocedure, 2,
      'version.calc_engine_version in (2, 3)', 'version.calc_engine_version = 3'),
    ('public.guard_labor_role_snapshot_owner_change()'::regprocedure, 2,
      'version.calc_engine_version in (2, 3)', 'version.calc_engine_version = 3'),
    ('public.require_fresh_snapshot_for_publication()'::regprocedure, 1,
      'new.calc_engine_version not in (2, 3)', 'new.calc_engine_version <> 3'),
    ('public.finalize_estimate_assembly_calculation(uuid,timestamptz,bigint,uuid,uuid[],jsonb,jsonb,jsonb)'::regprocedure, 1,
      $old$  if version_row.calc_engine_version=2 and exists(select 1 from unnest(role_ids) r(id)
    where not exists(select 1 from public.labor_roles l where l.id=r.id and l.tenant_id=target_tenant and l.user_id=project_row.user_id)) then
    raise exception using errcode='40001',message='ESTIMATE_ASSEMBLY_CALCULATION_CONTEXT_CHANGED';
  end if;
$old$, ''),
    ('public.read_takeoff_item_send_draft(uuid,uuid,uuid,uuid)'::regprocedure, 1,
      'and version.tenant_id = p_tenant_id and version.project_id = p_project_id) then',
      'and version.tenant_id = p_tenant_id and version.project_id = p_project_id and version.calc_engine_version in (1, 3)) then'),
    ('public.read_takeoff_measure_destination_reviews(uuid,uuid,jsonb)'::regprocedure, 1,
      '(v.id,v.tenant_id,v.project_id)=(version_id,p_tenant_id,p_project_id))) then',
      '(v.id,v.tenant_id,v.project_id)=(version_id,p_tenant_id,p_project_id) and v.calc_engine_version in (1, 3))) then'),
    ('private.takeoff_send_replay(public.takeoff_send_receipts,uuid,uuid,text,text)'::regprocedure, 1,
      $old$if not private.can_access_takeoff_child(p_receipt.tenant_id, p_receipt.job_id, null, false) then$old$,
      $new$if not private.can_access_takeoff_child(p_receipt.tenant_id, p_receipt.job_id, null, false)
    or not exists (select 1 from public.estimate_versions version
      where version.id = p_receipt.target_version_id and version.tenant_id = p_receipt.tenant_id
        and version.calc_engine_version in (1, 3)) then$new$),
    ('public.list_due_estimate_email_dispatches(timestamptz,integer)'::regprocedure, 1,
      $old$where dispatch.request_id is not null$old$,
      $new$where dispatch.request_id is not null
      and exists (select 1 from public.estimate_versions version
        where version.id = dispatch.version_id and version.tenant_id = dispatch.tenant_id
          and version.calc_engine_version in (1, 3))$new$),
    ('public.claim_estimate_email_dispatch(uuid,uuid,uuid,uuid,integer)'::regprocedure, 1,
      $old$and dispatch.request_id is not null$old$,
      $new$and dispatch.request_id is not null
    and exists (select 1 from public.estimate_versions version
      where version.id = dispatch.version_id and version.tenant_id = dispatch.tenant_id
        and version.calc_engine_version in (1, 3))$new$),
    ('public.list_approval_queue(text)'::regprocedure, 1,
      'and version.tenant_id = open_cycle.tenant_id',
      'and version.tenant_id = open_cycle.tenant_id and version.calc_engine_version in (1, 3)'),
    ('public.list_approval_queue(text)'::regprocedure, 1,
      $old$        when version.calc_engine_version <> 2 then null
        when version.calc_snapshot_content_revision = version.content_revision
          and jsonb_typeof(
          version.calc_snapshot_context->'effective_margin_multiplier'
        ) = 'number'
          and (
            version.calc_snapshot_context->>'effective_margin_multiplier'
          )::numeric > 0
        then greatest(
          0,
          round(
            (
              1 - 1 / (
                version.calc_snapshot_context->>
                  'effective_margin_multiplier'
              )::numeric
            ) * 10000
          )::integer
        )
$old$, '')
  ) as patches(target, expected, old_text, new_text) loop
    definition := pg_get_functiondef(edit.target);
    if cardinality(string_to_array(definition, edit.old_text)) <> edit.expected + 1 then
      raise exception 'Unexpected shared estimate function: %', edit.target;
    end if;
    execute replace(definition, edit.old_text, edit.new_text);
  end loop;
end
$migration$;

create or replace function public.estimate_offer_client_items_match(snapshot jsonb, version public.estimate_versions)
returns boolean language sql stable security invoker set search_path = '' as $body$
  select (version).calc_engine_version = 1
    and (select count(*) from jsonb_array_elements(snapshot->'rows')) = (
      select count(*) from public.estimate_items where version_id = (version).id and tenant_id = (version).tenant_id
    )
    and not exists (
      select 1 from jsonb_array_elements(snapshot->'rows') row
      left join public.estimate_items item
        on item.id = (row->>'id')::uuid and item.version_id = (version).id and item.tenant_id = (version).tenant_id
      where item.id is null or row->>'kind' is distinct from item.item_type::text
        or row->'parentId' is distinct from coalesce(to_jsonb(item.parent_id), 'null'::jsonb)
        or (row->>'position')::integer is distinct from item.position
        or row->>'title' is distinct from coalesce(nullif(public.estimate_offer_trim(item.title), ''), 'Sans titre')
        or (item.item_type = 'line' and (
          (row->>'quantity')::numeric is distinct from item.quantity
          or row->>'unit' is distinct from coalesce(nullif(public.estimate_offer_trim(item.description), ''), '-')
        ))
    );
$body$;

-- The engine 1 path remains for existing estimates. Current takeoff writes price through engine 3.
CREATE OR REPLACE FUNCTION public.recalculate_takeoff_estimate_version(p_version_id uuid, p_tenant_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
declare
  target_version public.estimate_versions%rowtype;
  project_owner_id uuid;
  labor_split_enabled boolean := false;
  raw_cost_subtotal numeric := 0;
  effective_margin numeric;
  raw_ht bigint := 0;
  raw_tax bigint := 0;
  scaled_ht integer := 0;
  fixed_scaled_ht numeric;
  fixed_scaled_ht_floor numeric;
  scaled_tax integer := 0;
  discount_cents integer := 0;
  running_ht integer := 0;
  step_bp integer := 0;
  step_discount integer := 0;
  total_ht integer := 0;
  true_tax integer := 0;
  total_tax integer := 0;
  total_ttc integer := 0;
  unrounded_ttc integer := 0;
  rounding_adjustment integer := 0;
  effective_tax_rate_bp integer := 0;
  global_coefficient numeric := 1;
  rounding_step integer := 1;
  max_cents constant integer := 2147483647;
begin
  if coalesce(
    current_setting('app.takeoff_apply_atomic', true),
    ''
  ) <> 'on' then
    raise exception 'TAKEOFF_ATOMIC_APPLY_REQUIRED' using errcode = '42501';
  end if;

  select version.*
    into target_version
  from public.estimate_versions as version
  where version.id = p_version_id
    and version.tenant_id = p_tenant_id
    and version.calc_engine_version = 1
  for update;

  if not found then
    raise exception 'ESTIMATE_VERSION_NOT_FOUND' using errcode = 'P0002';
  end if;

  if target_version.status <> 'draft'::public.estimate_status then
    raise exception 'ESTIMATE_VERSION_READ_ONLY' using errcode = '42501';
  end if;

  select project.user_id
    into project_owner_id
  from public.estimate_projects as project
  where project.id = target_version.project_id
    and project.tenant_id = target_version.tenant_id;

  if project_owner_id is null then
    raise exception 'ESTIMATE_PROJECT_NOT_FOUND' using errcode = 'P0002';
  end if;

  select coalesce(bool_or(flag.enabled), false)
    into labor_split_enabled
  from public.feature_flags as flag
  where flag.tenant_id = target_version.tenant_id
    and flag.flag_key = 'EST_031_LABOR_SPLIT';

  drop table if exists pg_temp._atomic_takeoff_line_calculations;
  create temporary table _atomic_takeoff_line_calculations (
    sequence integer not null unique,
    id uuid primary key,
    quantity numeric not null,
    cost_line_cents bigint not null,
    sale_line_cents integer,
    pu_ht_cents integer,
    tax_rate_bp integer not null,
    line_tax_cents integer,
    line_total_ttc_cents integer
  ) on commit drop;

  insert into pg_temp._atomic_takeoff_line_calculations (
    sequence,
    id,
    quantity,
    cost_line_cents,
    tax_rate_bp
  )
  select
    row_number() over (order by item.position, item.id)::integer,
    item.id,
    greatest(coalesce(item.quantity, 0), 0),
    least(
      max_cents,
      greatest(
        0,
        floor(
          least(
            max_cents::numeric,
            greatest(coalesce(item.quantity, 0), 0)
              * greatest(coalesce(item.unit_price_ht_cents, 0), 0)
              * greatest(coalesce(item.k_fo, 1), 0)
            + case
                when labor_split_enabled and (
                  coalesce(item.h_mo_atelier, 0) > 0
                  or item.labor_role_atelier_id is not null
                  or coalesce(item.h_mo_chantier, 0) > 0
                  or item.labor_role_chantier_id is not null
                  or coalesce(item.k_mo_atelier, 1) <> 1
                  or coalesce(item.k_mo_chantier, 1) <> 1
                ) then
                  greatest(coalesce(item.h_mo_majoration, 1), 0) * (
                    greatest(coalesce(item.h_mo_atelier, 0), 0)
                      * greatest(coalesce(role_atelier.hourly_rate_cents, 0), 0)
                      * greatest(coalesce(item.k_mo_atelier, 1), 0)
                    + greatest(coalesce(item.h_mo_chantier, 0), 0)
                      * greatest(coalesce(role_chantier.hourly_rate_cents, 0), 0)
                      * greatest(coalesce(item.k_mo_chantier, 1), 0)
                  )
                else
                  greatest(coalesce(item.h_mo_majoration, 1), 0)
                    * greatest(coalesce(item.h_mo, 0), 0)
                    * greatest(coalesce(role_legacy.hourly_rate_cents, 0), 0)
                    * greatest(coalesce(item.k_mo, 1), 0)
              end
          ) + 0.5
        )
      )
    ),
    case
      when target_version.contractor_role = 'subcontractor' then 0
      else greatest(coalesce(target_version.tax_rate_bp, item.tax_rate_bp, 0), 0)
    end
  from public.estimate_items as item
  left join public.labor_roles as role_legacy
    on role_legacy.id = item.labor_role_id
   and role_legacy.tenant_id = target_version.tenant_id
   and role_legacy.user_id = project_owner_id
  left join public.labor_roles as role_atelier
    on role_atelier.id = item.labor_role_atelier_id
   and role_atelier.tenant_id = target_version.tenant_id
   and role_atelier.user_id = project_owner_id
  left join public.labor_roles as role_chantier
    on role_chantier.id = item.labor_role_chantier_id
   and role_chantier.tenant_id = target_version.tenant_id
   and role_chantier.user_id = project_owner_id
  where item.version_id = target_version.id
    and item.tenant_id = target_version.tenant_id
    and item.item_type = 'line'::public.estimate_item_type;

  select coalesce(sum(calculation.cost_line_cents), 0)
    into raw_cost_subtotal
  from pg_temp._atomic_takeoff_line_calculations as calculation;

  if target_version.margin_mode = 'tiered'::public.estimate_margin_mode then
    select least(greatest(tier.multiplier, 0), 100)
      into effective_margin
    from public.margin_tiers as tier
    where tier.tenant_id = target_version.tenant_id
    order by
      (tier.threshold_cents <= raw_cost_subtotal) desc,
      case
        when tier.threshold_cents <= raw_cost_subtotal
          then tier.threshold_cents
      end desc nulls last,
      case
        when tier.threshold_cents <= raw_cost_subtotal
          then tier.position
      end desc nulls last,
      case
        when tier.threshold_cents > raw_cost_subtotal
          then tier.threshold_cents
      end asc nulls last,
      case
        when tier.threshold_cents > raw_cost_subtotal
          then tier.position
      end asc nulls last,
      tier.id
    limit 1;

    if effective_margin is null then
      effective_margin := case
        when raw_cost_subtotal >= 100000000 then 1.4
        when raw_cost_subtotal >= 10000000 then 1.45
        else 1.6
      end;
    end if;
  else
    effective_margin := least(
      greatest(coalesce(target_version.margin_multiplier, 1), 0),
      100
    );
  end if;

  with computed as (
    select
      calculation.id,
      least(
        max_cents,
        greatest(
          0,
          floor(
            calculation.cost_line_cents::numeric * effective_margin + 0.5
          )
        )
      )::integer as sale_line_cents
    from pg_temp._atomic_takeoff_line_calculations as calculation
  ), complete as (
    select
      computed.id,
      computed.sale_line_cents,
      least(
        max_cents,
        greatest(
          0,
          floor(
            computed.sale_line_cents::numeric
              * calculation.tax_rate_bp::numeric / 10000 + 0.5
          )
        )
      )::integer as line_tax_cents
    from computed
    join pg_temp._atomic_takeoff_line_calculations as calculation
      on calculation.id = computed.id
  )
  update pg_temp._atomic_takeoff_line_calculations as calculation
  set
    sale_line_cents = complete.sale_line_cents,
    pu_ht_cents = case
      when calculation.quantity > 0 then least(
        max_cents,
        greatest(
          0,
          public.takeoff_round_half_even(
            complete.sale_line_cents::numeric / calculation.quantity
          )
        )
      )
      else 0
    end,
    line_tax_cents = complete.line_tax_cents,
    line_total_ttc_cents = least(
      max_cents,
      complete.sale_line_cents + complete.line_tax_cents
    )
  from complete
  where calculation.id = complete.id;

  select
    coalesce(sum(calculation.sale_line_cents), 0),
    coalesce(sum(calculation.line_tax_cents), 0)
    into raw_ht, raw_tax
  from pg_temp._atomic_takeoff_line_calculations as calculation;

  global_coefficient := greatest(
    coalesce(target_version.global_coefficient, 1),
    0
  );
  if target_version.discount_amount_cents is not null then
    -- Fixed-amount calculations match the active JS coefficient's strict
    -- near-half tolerance. Cap numeric before any bigint/integer conversion.
    fixed_scaled_ht := greatest(raw_ht::numeric * global_coefficient, 0);
    if fixed_scaled_ht >= max_cents then
      scaled_ht := max_cents;
    else
      fixed_scaled_ht_floor := floor(fixed_scaled_ht);
      scaled_ht := (case
        when abs(fixed_scaled_ht - fixed_scaled_ht_floor - 0.5) < 0.000000001
          then fixed_scaled_ht_floor + mod(fixed_scaled_ht_floor, 2)
        else floor(fixed_scaled_ht + 0.5)
      end)::integer;
    end if;
  else
    scaled_ht := least(
      max_cents,
      greatest(
        0,
        public.takeoff_round_half_even(raw_ht::numeric * global_coefficient)
      )
    )::integer;
  end if;

  effective_tax_rate_bp := case
    when target_version.contractor_role = 'subcontractor' then 0
    else greatest(coalesce(target_version.tax_rate_bp, 0), 0)
  end;
  scaled_tax := case
    when global_coefficient = 1 then least(max_cents, greatest(raw_tax, 0))::integer
    else least(
      max_cents,
      greatest(
        0,
        floor(
          scaled_ht::numeric * effective_tax_rate_bp::numeric / 10000 + 0.5
        )::integer
      )
    )
  end;

  if target_version.discount_amount_cents is not null then
    -- Keep the requested amount; only the applied discount is capped.
    discount_cents := least(scaled_ht, target_version.discount_amount_cents);
  elsif target_version.discount_mode = 'cascade'::public.estimate_discount_mode then
    running_ht := scaled_ht;
    foreach step_bp in array coalesce(target_version.discount_steps, '{}'::integer[]) loop
      step_bp := least(greatest(coalesce(step_bp, 0), 0), 10000);
      step_discount := least(
        running_ht,
        greatest(
          0,
          public.takeoff_round_half_even(
            running_ht::numeric * step_bp::numeric / 10000
          )
        )::integer
      );
      discount_cents := discount_cents + step_discount;
      running_ht := running_ht - step_discount;
      exit when running_ht <= 0;
    end loop;
  else
    step_bp := case
      when coalesce(cardinality(target_version.discount_steps), 0) > 0
        then coalesce(target_version.discount_steps[1], 0)
      else coalesce(target_version.discount_bp, 0)
    end;
    step_bp := least(greatest(step_bp, 0), 10000);
    discount_cents := least(
      scaled_ht,
      greatest(
        0,
        public.takeoff_round_half_even(
          scaled_ht::numeric * step_bp::numeric / 10000
        )
      )::integer
    );
  end if;

  total_ht := greatest(scaled_ht - discount_cents, 0);

  true_tax := greatest(
    scaled_tax - floor(
      discount_cents::numeric * effective_tax_rate_bp::numeric / 10000 + 0.5
    )::integer,
    0
  );

  unrounded_ttc := least(max_cents, total_ht + true_tax);
  total_ttc := unrounded_ttc;
  rounding_step := greatest(coalesce(target_version.rounding_step_cents, 1), 1);

  if target_version.contractor_role <> 'subcontractor' then
    if target_version.rounding_mode = 'nearest'::public.estimate_rounding_mode then
      total_ttc := floor(
        total_ttc::numeric / rounding_step::numeric + 0.5
      )::integer * rounding_step;
    elsif target_version.rounding_mode = 'up'::public.estimate_rounding_mode then
      total_ttc := ceil(
        total_ttc::numeric / rounding_step::numeric
      )::integer * rounding_step;
    elsif target_version.rounding_mode = 'down'::public.estimate_rounding_mode then
      total_ttc := floor(
        total_ttc::numeric / rounding_step::numeric
      )::integer * rounding_step;
    end if;
  end if;

  total_ttc := least(max_cents, greatest(total_ttc, total_ht));
  rounding_adjustment := total_ttc - unrounded_ttc;
  total_tax := greatest(total_ttc - total_ht, 0);

  update public.estimate_items as item
  set
    tax_rate_bp = target_version.tax_rate_bp,
    pu_ht_cents = calculation.pu_ht_cents,
    line_total_ht_cents = calculation.sale_line_cents,
    line_tax_cents = calculation.line_tax_cents,
    line_total_ttc_cents = calculation.line_total_ttc_cents,
    updated_at = statement_timestamp()
  from pg_temp._atomic_takeoff_line_calculations as calculation
  where item.id = calculation.id
    and item.version_id = target_version.id
    and item.tenant_id = target_version.tenant_id;

  update public.estimate_versions as version
  set
    total_ht_cents = total_ht,
    total_tax_cents = total_tax,
    total_ttc_cents = total_ttc,
    rounding_adjustment_cents = rounding_adjustment,
    updated_at = statement_timestamp()
  where version.id = target_version.id
    and version.tenant_id = target_version.tenant_id;
end;
$function$;

DROP FUNCTION public.takeoff_allocate_pro_rata(bigint, bigint[]);

-- These tokens predate the current snapshot implementation. Use the same
-- names at every producer and consumer while retaining the existing guards.
do $migration$
declare
  routine record;
  definition text;
begin
  for routine in
    select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'private') and p.prokind = 'f'
      and (strpos(p.prosrc, 'ESTIMATE_V2_SNAPSHOT_') > 0
        or strpos(p.prosrc, 'miaouffrage.estimate_v2_snapshot_freeze') > 0)
    order by p.oid
  loop
    definition := pg_get_functiondef(routine.oid);
    definition := replace(definition, 'ESTIMATE_V2_SNAPSHOT_', 'ESTIMATE_SNAPSHOT_');
    definition := replace(definition, 'miaouffrage.estimate_v2_snapshot_freeze', 'miaouffrage.estimate_snapshot_freeze');
    execute definition;
  end loop;
end
$migration$;

alter table public.estimate_items
  rename constraint estimate_items_v2_snapshot_complete_check to estimate_items_snapshot_complete_check;

commit;
