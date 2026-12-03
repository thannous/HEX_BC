begin;

alter table public.takeoff_vector_pages add column surface_basis jsonb
  constraint takeoff_vector_page_surface_basis_valid check (surface_basis is null or (
    jsonb_typeof(surface_basis) = 'object'
    and (surface_basis - array['revision', 'declaration']) = '{}'::jsonb
    and surface_basis ->> 'revision' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
    and (surface_basis -> 'declaration' = 'null'::jsonb or (
      jsonb_typeof(surface_basis -> 'declaration') = 'object'
      and ((surface_basis -> 'declaration') - array['basis', 'source', 'reference']) = '{}'::jsonb
      and surface_basis #>> '{declaration,basis}' in ('net_floor', 'shab', 'equipped', 'other')
      and surface_basis #>> '{declaration,source}' in ('legend', 'title_block', 'area_schedule', 'other_document')
      and jsonb_typeof(surface_basis #> '{declaration,reference}') = 'string'
      and char_length(btrim(surface_basis #>> '{declaration,reference}')) between 1 and 500
    ))
  ) is true);

comment on column public.takeoff_vector_pages.surface_basis is
  'TI-705: operator declaration and source for printed surface labels on this exact sheet. A withdrawal keeps its revision.';

-- Compare the exact sheet and the rule inputs read by the server before writing either of them.
create function public.save_takeoff_page_surface_basis(
  p_tenant_id uuid, p_job_id uuid, p_project_id uuid, p_version_id uuid, p_actor_id uuid,
  p_page_id uuid, p_expected_revision uuid, p_basis jsonb, p_stamp text, p_items jsonb
)
returns jsonb language plpgsql security invoker set search_path = pg_catalog, pg_temp as $$
declare
  previous jsonb;
  current_stamp text;
  writable uuid[];
  written integer;
  reopened integer;
begin
  if jsonb_typeof(p_basis) is distinct from 'object' or not (p_basis ? 'declaration')
    or jsonb_typeof(p_items) is distinct from 'array' then
    raise exception 'TAKEOFF_SURFACE_BASIS_INVALID' using errcode = '22023';
  end if;

  perform 1 from public.estimate_projects where id = p_project_id and tenant_id = p_tenant_id for share;
  perform pg_advisory_xact_lock(hashtextextended('takeoff-item-review:' || p_project_id, 0));
  if p_version_id is not null then
    perform pg_advisory_xact_lock(hashtextextended('takeoff-rules:' || p_version_id, 0));
  end if;
  perform pg_advisory_xact_lock(hashtextextended('takeoff-job-rules:' || p_job_id, 0));
  perform pg_advisory_xact_lock(hashtextextended('takeoff-job:' || p_job_id, 0));
  perform 1 from public.takeoff_jobs where id = p_job_id and tenant_id = p_tenant_id and project_id = p_project_id
    and estimate_version_id is not distinct from p_version_id and status = 'completed' for update;
  if not found then return null; end if;

  perform 1 from public.tenant_memberships where tenant_id = p_tenant_id and user_id = p_actor_id for share;
  perform 1 from public.tenants where id = p_tenant_id for share;
  if public.takeoff_item_list_may_write(p_tenant_id, p_project_id, p_actor_id) is not true then
    raise exception 'TAKEOFF_SURFACE_BASIS_FORBIDDEN' using errcode = '42501';
  end if;

  select surface_basis into previous from public.takeoff_vector_pages
    where id = p_page_id and job_id = p_job_id and tenant_id = p_tenant_id for update;
  if not found then return null; end if;
  if coalesce(previous -> 'declaration', 'null'::jsonb) = p_basis -> 'declaration' then
    return jsonb_build_object('page_basis', previous, 'reopened', 0);
  end if;
  if previous ->> 'revision' is distinct from p_expected_revision::text then return null; end if;

  select array_agg(job.id) into writable from (
    select id from public.takeoff_jobs
    where tenant_id = p_tenant_id and project_id = p_project_id and status = 'completed'
      and (id = p_job_id or estimate_version_id = p_version_id)
    order by id for share
  ) job;
  begin
    perform 1 from public.takeoff_items where tenant_id = p_tenant_id and job_id = any(writable)
      order by id for update nowait;
  exception when lock_not_available then
    return null;
  end;
  current_stamp := case when p_version_id is null
    then public.takeoff_rule_job_stamp(p_tenant_id, p_project_id, p_job_id)
    else public.takeoff_rule_version_stamp(p_tenant_id, p_version_id) end;
  if current_stamp is null or p_stamp is distinct from current_stamp then return null; end if;

  update public.takeoff_vector_pages set surface_basis = p_basis
    where id = p_page_id and job_id = p_job_id and tenant_id = p_tenant_id;

  select count(*), count(*) filter (where saved.reopened) into written, reopened
  from takeoff_internal.persist_rule_results(p_tenant_id, p_version_id, writable, p_items, '[]'::jsonb) saved;
  if written <> jsonb_array_length(p_items) then
    raise exception 'TAKEOFF_SURFACE_BASIS_CHANGED' using errcode = '40001';
  end if;

  insert into public.audit_logs (tenant_id, user_id, table_name, record_id, estimate_version_id, action, before_data, after_data)
    values (p_tenant_id, p_actor_id, 'takeoff_vector_pages', p_page_id, p_version_id, 'UPDATE', previous,
      jsonb_build_object('job_id', p_job_id, 'surface_basis', p_basis));
  return jsonb_build_object('page_basis', p_basis, 'reopened', reopened);
end;
$$;
revoke all on function public.save_takeoff_page_surface_basis(uuid, uuid, uuid, uuid, uuid, uuid, uuid, jsonb, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.save_takeoff_page_surface_basis(uuid, uuid, uuid, uuid, uuid, uuid, uuid, jsonb, text, jsonb)
  to service_role;

-- A declaration also invalidates computations and send previews made against the previous page.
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
    (select jsonb_agg(jsonb_build_array(p.id, p.plan_file_id, p.source_file_name, p.source_page, p.reading, p.rule_anchors)
      || case when p.surface_basis is null then '[]'::jsonb else jsonb_build_array(p.surface_basis -> 'revision') end order by p.id)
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
            || case when page.surface_basis is null then '[]'::jsonb else jsonb_build_array(page.surface_basis -> 'revision') end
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

-- Keep the measured area and the automatic quantity distinct, and reopen an old comparison even if it now passes.
create or replace function takeoff_internal.persist_rule_results(
  p_tenant_id uuid, p_estimate_version_id uuid, writable uuid[],
  p_items jsonb, p_transforms jsonb
)
returns table (item_id uuid, reopened boolean, failures_grew boolean)
language plpgsql security invoker set search_path = pg_catalog, pg_temp as $$
declare
  grew boolean;
  reopened_ids uuid[];
  written uuid[];
begin
  update public.takeoff_item_geometries as stored
  set geometry = pg_catalog.jsonb_set(stored.geometry, '{transform}', coalesce(entry.transform, 'null'::jsonb))
  from pg_catalog.jsonb_to_recordset(coalesce(p_transforms, '[]'::jsonb)) as entry(item_id uuid, transform jsonb)
  where stored.takeoff_item_id = entry.item_id
    and stored.tenant_id = p_tenant_id
    and stored.job_id = any(writable)
    and (
      entry.transform is null
      or entry.transform = 'null'::jsonb
      or (pg_catalog.jsonb_typeof(entry.transform) = 'array' and pg_catalog.jsonb_array_length(entry.transform) = 6)
    );

  -- Lock only current rows of writable jobs, then decide and persist once from those exact rows.
  with locked as materialized (
    select item.id, item.job_id, item.is_verified, item.verified_at, item.verified_by, item.rule_results,
      entry.results, entry.complete_failure_keys,
      -- Only rule writers and the staged send can supply this computed quantity.
      entry.surface_quantity
    from public.takeoff_items item join jsonb_to_recordset(p_items) entry(id uuid, results jsonb,
      expected_updated_at timestamptz, expected_stale_at timestamptz, complete_failure_keys jsonb, surface_quantity jsonb) on item.id=entry.id
    where item.tenant_id=p_tenant_id and item.job_id=any(writable) and item.updated_at=entry.expected_updated_at
      and item.rules_stale_at is not distinct from entry.expected_stale_at
    for update of item
  ), identities as materialized (
    select line.*, coalesce(proof.failure_keys,public.takeoff_rule_failure_keys(line.rule_results)) as previous_keys,
      takeoff_internal.complete_keys(line.results,line.complete_failure_keys) as next_keys
    from locked line left join takeoff_internal.rule_failure_proofs proof on proof.item_id=line.id
  ), mark_unproved as (
    update public.takeoff_items item set rules_stale=true,rules_stale_at=statement_timestamp()
    from identities line where item.id=line.id and not item.rules_stale and line.next_keys is null
  ), decisions as materialized (
    select line.*, fresh.codes
    from identities line cross join lateral (
      select string_agg(distinct split_part(key,'|',2), ', ' order by split_part(key,'|',2)) as codes
      from (select value as key from jsonb_array_elements_text(line.next_keys)
        except select value from jsonb_array_elements_text(line.previous_keys)
        union all
        select 'area_printed|AREA_COMPARISON_CHANGED'
        where line.is_verified and exists (
          select 1 from jsonb_array_elements(line.rule_results) old_area
          cross join jsonb_array_elements(line.results) new_area
          where old_area ->> 'rule' = 'area_printed' and new_area ->> 'rule' = 'area_printed'
            and (new_area ->> 'version')::integer >= 4
            and (old_area -> 'version', old_area #> '{details,quantity_context_key}')
              is distinct from (new_area -> 'version', new_area #> '{details,quantity_context_key}')
        )) as added
    ) fresh where line.next_keys is not null
  ), saved as (
    update public.takeoff_items item set
      rule_results=d.results, rules_evaluated_at=statement_timestamp(), rules_stale=false,
      quantity=coalesce((d.surface_quantity ->> 'quantity')::numeric, item.quantity),
      metadata=case when d.surface_quantity is null then item.metadata
        when d.surface_quantity -> 'proof' = 'null'::jsonb then item.metadata - 'page_surface_measure'
        else jsonb_set(coalesce(item.metadata, '{}'::jsonb), '{page_surface_measure}', d.surface_quantity -> 'proof') end,
      is_verified=case when d.codes is null then item.is_verified else false end,
      verified_at=case when d.codes is null or not d.is_verified then item.verified_at else null end,
      verified_by=case when d.codes is null or not d.is_verified then item.verified_by else null end,
      updated_at=case when d.codes is null and d.surface_quantity is null then item.updated_at else now() end
    from decisions d where item.id=d.id
    returning item.id, item.job_id, d.is_verified as was_verified, d.verified_at, d.verified_by,
      d.rule_results as previous, d.codes, d.complete_failure_keys, d.surface_quantity
  ), keep_proofs as (
    insert into takeoff_internal.rule_failure_proofs as p (item_id,failure_keys)
    select id,complete_failure_keys from saved where complete_failure_keys is not null
    on conflict on constraint rule_failure_proofs_pkey do update set failure_keys=excluded.failure_keys
    where p.failure_keys is distinct from excluded.failure_keys
  ), clear_proofs as (
    delete from takeoff_internal.rule_failure_proofs p using saved
    where p.item_id=saved.id and saved.complete_failure_keys is null
  ), journal as (
    insert into public.audit_logs (tenant_id,user_id,table_name,record_id,estimate_version_id,action,before_data,after_data)
    select p_tenant_id,null,'takeoff_items',s.job_id,p_estimate_version_id,'takeoff.item.modified',
      jsonb_build_object('is_verified',true,'verified_at',s.verified_at,'verified_by',s.verified_by,
        'rule_failures',public.takeoff_rule_failure_keys(s.previous)),
      jsonb_build_object('schema_version',1,'action','takeoff.item.modified','job_id',s.job_id,
        'tenant_id',p_tenant_id,'user_id',null,'metadata',jsonb_build_object('item_id',s.id,'field','is_verified',
        'previous_value',true,'next_value',false,'reason',case when s.codes = 'AREA_COMPARISON_CHANGED' then 'Le contexte de comparaison des surfaces a changé.'
          else left('Règles recalculées : contrôle à refaire (' || s.codes || ').',500) end))
    from saved s where s.was_verified and s.codes is not null
  )
  select coalesce(array_agg(id),'{}'::uuid[]),coalesce(array_agg(id) filter (where codes is not null and was_verified),'{}'::uuid[]),
         coalesce(bool_or(codes is not null or surface_quantity is not null),false)
    into written,reopened_ids,grew from saved;
  return query select id, id = any(reopened_ids), grew from unnest(written) as w(id);
end;
$$;

-- Keep the four D9 motives and reuse the printed basis established by the label or the sheet.
create or replace function public.validate_takeoff_rule_acceptance()
returns trigger language plpgsql
set search_path = pg_catalog
as $$
declare
  justification jsonb := new.verification_justification;
  network_reasons constant text[] := array['system_documented', 'gas_pe_buried_outside', 'gas_pe_facade_transition'];
  gas_pe_reasons constant text[] := array['gas_pe_buried_outside', 'gas_pe_facade_transition'];
  scale_reasons constant text[] := array['scale_confirmed_by_other_dimensions', 'dimension_not_to_scale',
    'quantity_from_dimensions', 'scale_confirmed_by_issuer'];
  area_reasons constant text[] := array['printed_area_basis_identified', 'measured_outline_retained',
    'confirmed_by_other_document', 'deviation_explained'];
  surface_bases constant text[] := array['net_floor', 'shab', 'equipped', 'other'];
  written boolean;
  needs_dn boolean;
  needs_scale boolean;
  needs_area boolean;
  gas_pe boolean;
  part jsonb;
begin
  if not new.is_verified then
    new.verification_justification := null;
    return new;
  end if;
  -- Computations only preserve a previous attestation or withdraw it; they cannot invent a user decision.
  if current_user <> 'authenticated'
    or coalesce(current_setting('app.takeoff_apply_atomic', true), '') = 'on' then return new; end if;
  written := new.verification_justification is distinct from old.verification_justification;
  if written and (new.verified_by is distinct from (select auth.uid()) or new.verified_at is null) then
    raise exception 'TAKEOFF_ITEM_VERIFICATION_INVALID' using errcode = '42501';
  end if;
  if new.rules_stale then
    raise exception 'TAKEOFF_RULES_STALE' using errcode = '23514';
  end if;
  if exists (select 1 from jsonb_array_elements(new.rule_results) r
    where r->>'status'='fail' and coalesce(r->>'acceptable','false') <> 'true') then
    raise exception 'TAKEOFF_RULE_NOT_ACCEPTABLE' using errcode = '23514';
  end if;

  -- What asks for a reason is the failure's code, never its cause (which the last storage bound drops).
  select coalesce(bool_or(r->>'rule' = 'dn_network'), false),
    coalesce(bool_or(r->>'code' = 'SCALE_DIMENSION_MISMATCH'), false),
    coalesce(bool_or(r->>'code' = 'AREA_PRINTED_MISMATCH'), false),
    coalesce(bool_or(r->>'code' = 'DN_NETWORK_GAS_PE_REQUIRES_JUSTIFICATION'), false)
    into needs_dn, needs_scale, needs_area, gas_pe
  from jsonb_array_elements(new.rule_results) r
  where r->>'status' = 'fail';

  if not (needs_dn or needs_scale or needs_area) then
    -- No failure of the line asks for a reason: one written now is not kept, one kept from before is not rewritten.
    if written then new.verification_justification := null; end if;
    return new;
  end if;

  if jsonb_typeof(justification) is distinct from 'object' then
    raise exception 'TAKEOFF_RULE_JUSTIFICATION_REQUIRED' using errcode = '23514';
  end if;
  if exists (select 1 from jsonb_object_keys(justification) as key(name)
      where key.name <> all (array['reason_code', 'system_reference', 'scale_dimension', 'area_printed']))
    or (written and (
      (not needs_dn and (justification ? 'reason_code' or justification ? 'system_reference'))
      or (not needs_scale and justification ? 'scale_dimension')
      or (not needs_area and justification ? 'area_printed')))
  then
    raise exception 'TAKEOFF_RULE_JUSTIFICATION_REQUIRED' using errcode = '23514';
  end if;

  if needs_dn then
    if jsonb_typeof(justification->'reason_code') is distinct from 'string'
      or jsonb_typeof(justification->'system_reference') is distinct from 'string'
      or (justification->>'reason_code') <> all (network_reasons)
      or char_length(regexp_replace(justification->>'system_reference', '^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$', '', 'g'))
        not between 10 and 500
    then
      raise exception 'TAKEOFF_RULE_JUSTIFICATION_REQUIRED' using errcode = '23514';
    end if;
    if gas_pe and (justification->>'reason_code') <> all (gas_pe_reasons) then
      raise exception 'TAKEOFF_RULE_GAS_PE_REASON_REQUIRED' using errcode = '23514';
    end if;
    if not gas_pe and (justification->>'reason_code') = any (gas_pe_reasons) then
      raise exception 'TAKEOFF_RULE_GAS_PE_REASON_NOT_APPLICABLE' using errcode = '23514';
    end if;
  end if;

  if needs_scale then
    part := justification->'scale_dimension';
    if jsonb_typeof(part) is distinct from 'object' then
      raise exception 'TAKEOFF_RULE_JUSTIFICATION_REQUIRED' using errcode = '23514';
    end if;
    if exists (select 1 from jsonb_object_keys(part) as key(name) where key.name <> all (array['reason_code', 'note']))
      or jsonb_typeof(part->'reason_code') is distinct from 'string'
      or jsonb_typeof(part->'note') is distinct from 'string'
      or (part->>'reason_code') <> all (scale_reasons)
      or char_length(regexp_replace(part->>'note', '^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$', '', 'g')) not between 10 and 500
    then
      raise exception 'TAKEOFF_RULE_JUSTIFICATION_REQUIRED' using errcode = '23514';
    end if;
  end if;

  if needs_area then
    part := justification->'area_printed';
    if jsonb_typeof(part) is distinct from 'object' then
      raise exception 'TAKEOFF_RULE_JUSTIFICATION_REQUIRED' using errcode = '23514';
    end if;
    if exists (select 1 from jsonb_object_keys(part) as key(name)
        where key.name <> all (array['reason_code', 'retained_basis', 'note']))
      or jsonb_typeof(part->'reason_code') is distinct from 'string'
      or jsonb_typeof(part->'retained_basis') is distinct from 'string'
      or jsonb_typeof(part->'note') is distinct from 'string'
      or (part->>'reason_code') <> all (area_reasons)
      or (part->>'retained_basis') <> all (surface_bases)
      or char_length(regexp_replace(part->>'note', '^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$', '', 'g')) not between 10 and 500
    then
      raise exception 'TAKEOFF_RULE_JUSTIFICATION_REQUIRED' using errcode = '23514';
    end if;
    if exists (select 1 from jsonb_array_elements(new.rule_results) r
      where r->>'status' = 'fail' and r->>'code' = 'AREA_PRINTED_MISMATCH'
        and r #>> '{details,printed_basis}' is not null
        and r #>> '{details,printed_basis}' <> part->>'retained_basis') then
      raise exception 'TAKEOFF_RULE_AREA_BASIS_CHANGED' using errcode = '23514';
    end if;
    -- D17: on the price line's basis both surfaces compare and the higher is retained, to the thousandth (quantities
    -- are numeric(12,3)). The quantity is raised before V: a quantity changed in this request leaves the rules stale.
    -- D21: a measured outline retained says the printed surface covers another outline; nothing compares then.
    if written and (part->>'reason_code') <> 'measured_outline_retained'
      and exists (select 1 from jsonb_array_elements(new.rule_results) r
        where r->>'status' = 'fail' and r->>'code' = 'AREA_PRINTED_MISMATCH'
          and r #>> '{details,expected_basis}' = part->>'retained_basis'
          and ((r->>'version')::integer < 4 or r #> '{details,comparable}' = 'true'::jsonb)
          and new.quantity < case when jsonb_typeof(r #> '{details,printed_m2}') = 'number' then greatest(
            (r #>> '{details,printed_m2}')::numeric,
            case when (r->>'version')::integer >= 4 and jsonb_typeof(r #> '{details,measured_m2}') = 'number'
              then (r #>> '{details,measured_m2}')::numeric end) - 0.0005 end)
    then
      raise exception 'TAKEOFF_RULE_AREA_QUANTITY_BELOW_PRINTED' using errcode = '23514';
    end if;
  end if;
  return new;
end;
$$;

-- Retaining a post uses the same D17 bounds as reviewing its lines.
create or replace function private.takeoff_measure_batch_facts(p_tenant uuid,p_project uuid,p_answers uuid[])
returns table(answer_id uuid,facts jsonb) language sql stable set search_path='' set timezone='UTC' as $$
  with answers as materialized (
    select a.* from public.takeoff_item_answers a
    where a.id=any(p_answers) and a.tenant_id=p_tenant and a.project_id=p_project
  ), latest as (
    select r.id,r.revision from public.takeoff_list_revisions r where r.tenant_id=p_tenant
      and r.project_id=p_project order by r.revision desc limit 1
  ), entry as (
    select a.id as answer_id,e.revision_id,e.expected_unit,e.reference_quantity,e.origin,latest.revision
    from answers a cross join latest join public.takeoff_list_revision_entries e on e.revision_id=latest.id and e.item_id=a.item_id
  ), threshold as (
    select public.takeoff_low_confidence_threshold((select f.value from public.feature_flags f where f.tenant_id=p_tenant
      and f.flag_key='TAKEOFF_LOW_CONFIDENCE_THRESHOLD' and f.enabled)) as value
  ), rows_ as (
    select a.id as answer_id,o.id as observation_id,i.id,i.quantity,i.unit,i.updated_at,i.rules_evaluated_at,i.is_verified,i.verified_at,i.verified_by,
      i.verification_justification,i.rule_results,private.takeoff_sha256(private.takeoff_measure_row_facts(i)) as facts_hash,
      not exists(select 1 from jsonb_array_elements(i.rule_results) r where r->>'status'='fail'
        and r->>'code'='AREA_PRINTED_MISMATCH'
        and i.verification_justification#>>'{area_printed,reason_code}' <> 'measured_outline_retained'
        and r#>>'{details,expected_basis}'=i.verification_justification#>>'{area_printed,retained_basis}'
        and ((r->>'version')::integer < 4 or r #> '{details,comparable}' = 'true'::jsonb)
        and case when jsonb_typeof(r#>'{details,printed_m2}')='number' then i.quantity < greatest(
          (r#>>'{details,printed_m2}')::numeric,
          case when (r->>'version')::integer >= 4 and jsonb_typeof(r#>'{details,measured_m2}')='number'
            then (r#>>'{details,measured_m2}')::numeric end) - 0.0005 else false end) as printed_floor_met,
      case when j.revision is not null then j.revision=private.takeoff_sha256(jsonb_build_array(
        private.takeoff_measure_row_facts(i),i.verified_by,i.verified_at)) end as stamp_valid,
      private.takeoff_item_row_anomalies(a.outcome,a.reason_code,i.id is not null,i.is_excluded,i.rules_stale,i.rule_results,
        i.confidence,t.value,i.evidence,i.source_page,i.metadata,i.quantity_entry_category,i.unit,e.expected_unit) as anomalies
    from entry e join answers a on a.id=e.answer_id cross join threshold t
    join public.takeoff_item_answer_observations o on o.answer_id=a.id and o.role='contribution'
    left join public.takeoff_items i on i.id=o.takeoff_item_id and i.tenant_id=a.tenant_id and i.job_id=a.job_id
    left join private.takeoff_measure_justifications j on j.item_id=i.id
  ), amounts as (
    select r.answer_id,private.takeoff_item_total(array_agg(r.quantity)) as quantity,min(r.unit) as unit,
      count(distinct private.takeoff_unit_token(r.unit))>1 as unit_conflict,
      jsonb_agg(jsonb_build_object('id',r.id,'observation_id',r.observation_id,
      'revision',r.facts_hash,'updated_at',r.updated_at,'rules_evaluated_at',r.rules_evaluated_at,'anomalies',r.anomalies,
      'verified_by',r.verified_by,'verified_at',r.verified_at,'justification',r.verification_justification,
      'rule_results',r.rule_results,'justified',coalesce(r.is_verified and r.verified_at is not null and r.verified_by is not null
        and r.verification_justification is not null and r.printed_floor_met and r.stamp_valid,false)) order by r.observation_id) as rows
    from rows_ r group by r.answer_id
  )
  select a.id,jsonb_build_object('answer_id',a.id,'item_id',a.item_id,'plan_id',a.plan_logical_id,'answer_revision',a.content_sha256,
    'list_revision_id',e.revision_id,'list_revision',e.revision,'reference',e.reference_quantity,'origin',e.origin,
    'marks_revision',private.takeoff_count_marks_revision(a.id),'quantity',q.quantity,'unit',q.unit,
    'confidence_threshold',(select value from threshold),'expected_unit',e.expected_unit,'gap',abs(q.quantity-e.reference_quantity),
    'gap_required',coalesce(private.takeoff_quantity_requires_review(e.reference_quantity,q.quantity),false),
    'unit_conflict',coalesce(q.unit_conflict,false),'rows',coalesce(q.rows,'[]'::jsonb))
  from entry e join answers a on a.id=e.answer_id left join amounts q on q.answer_id=a.id
$$;

create function private.validate_takeoff_equipped_surface_entry()
returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $$
begin
  if new.quantity_entry_category is not null and exists (
    select 1 from jsonb_array_elements(new.rule_results) rule
    where rule ->> 'rule' = 'area_printed' and rule #>> '{details,expected_basis}' = 'equipped'
  ) and (new.quantity <= 0 or char_length(regexp_replace(coalesce(new.quantity_entry_note, ''),
    '^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$', '', 'g')) not between 10 and 500) then
    raise exception 'TAKEOFF_EQUIPPED_SURFACE_JUSTIFICATION_REQUIRED' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function private.validate_takeoff_equipped_surface_entry() from public, anon, authenticated;
create trigger validate_takeoff_equipped_surface_entry before update of quantity_entry_category, quantity_entry_note
  on public.takeoff_items for each row execute function private.validate_takeoff_equipped_surface_entry();

-- Same area units and designation precedence as requiresEquippedSurface in quantity-policy.ts.
create function takeoff_internal.requires_equipped_surface(p_designation text, p_unit text)
returns boolean language sql immutable set search_path = pg_catalog, pg_temp as $$
  with tokens as (
    select lower(regexp_replace(normalize(coalesce(p_designation, ''), NFD), '[̀-ͯ]', '', 'g')) as designation,
      regexp_replace(lower(regexp_replace(normalize(coalesce(p_unit, ''), NFKD), '[̀-ͯ]', '', 'g')), '[^a-z0-9]+', '', 'g') as unit
  ), hits as (
    select tokens.*,
      regexp_instr(designation, '\mplanchers?[[:space:]]+chauffants?\M') as heating,
      regexp_instr(designation, '\mchapes?\M|\mrevetements?[[:space:]]+(de[[:space:]]+)?sol\M|\mcarrelages?\M|\mparquets?\M|^surface[[:space:]]+[«"]') as floor_work
    from tokens
  )
  select unit in ('m2', 'sqm', 'mm2', 'cm2', 'km2', 'ft2', 'ha', 'metrecarre', 'metrescarres')
    and ((heating > 0 and (floor_work = 0 or heating < floor_work))
      or (designation ~ '\msurface[[:space:]]+(reellement[[:space:]]+)?equipee\M'
        and designation !~ '\mshab\M|\msurface[[:space:]]+habitable\M|\msol[[:space:]]+net\M|\msurface[[:space:]]+nette[[:space:]]+(au|de)[[:space:]]+sol\M|\msurface[[:space:]]+(utile|brute|de[[:space:]]+plancher)\M'))
  from hits;
$$;
revoke all on function takeoff_internal.requires_equipped_surface(text, text) from public, anon, authenticated;
grant execute on function takeoff_internal.requires_equipped_surface(text, text) to service_role;

-- A historical heated floor is a rule input in its own right. It can predate vector reading and metadata.rule_inputs.
create or replace function public.takeoff_rule_version_has_inputs(p_tenant_id uuid, p_estimate_version_id uuid)
returns boolean language sql stable security invoker set search_path = pg_catalog, pg_temp as $$
  select exists (
    select 1 from public.takeoff_jobs j
    join public.takeoff_items i on i.job_id = j.id and i.tenant_id = j.tenant_id
    where j.tenant_id = p_tenant_id and j.estimate_version_id = p_estimate_version_id
      and j.status in ('completed', 'applied')
      and (i.metadata ? 'rule_inputs' or (j.status = 'completed' and (i.rule_results @> '[{"rule":"area_printed"}]'::jsonb
        or takeoff_internal.requires_equipped_surface(i.designation, i.unit))))
  );
$$;

-- Existing archived/applied results retain the rule version they were verified with.
update public.takeoff_items item set rules_stale = true, rules_stale_at = clock_timestamp()
from public.takeoff_jobs job
where job.id = item.job_id and job.tenant_id = item.tenant_id and job.status = 'completed'
  and (item.rule_results @> '[{"rule":"area_printed","version":3}]'::jsonb
    or takeoff_internal.requires_equipped_surface(item.designation, item.unit));


-- A change to calibration also updates the quantities and reviews of comparable offers on its price lines.
create or replace function public.save_takeoff_calibration_check(
  p_tenant_id uuid, p_job_id uuid, p_project_id uuid, p_version_id uuid, p_actor_id uuid,
  p_page_id uuid, p_expected_scale jsonb, p_check jsonb, p_stamp text, p_items jsonb
)
returns integer
language plpgsql security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  prior_scale jsonb;
  prior_checks jsonb;
  replaced_id text := p_check ->> 'replaces_check_id';
  current_stamp text;
  writable uuid[];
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
  perform 1 from public.takeoff_jobs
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
    select array_agg(job.id) into writable from (
      select id from public.takeoff_jobs
      where tenant_id = p_tenant_id and project_id = p_project_id and status = 'completed'
        and (id = p_job_id or estimate_version_id = p_version_id)
      order by id for share
    ) job;
    begin
      perform 1 from public.takeoff_items where tenant_id = p_tenant_id and job_id = any(writable)
        order by id for update nowait;
    exception when lock_not_available then
      return null;
    end;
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
  from takeoff_internal.persist_rule_results(p_tenant_id, p_version_id, coalesce(writable, array[p_job_id]), p_items, '[]'::jsonb) saved;
  if written <> jsonb_array_length(p_items) then
    raise exception 'TAKEOFF_CALIBRATION_CHECK_CHANGED' using errcode = '40001';
  end if;
  return reopened;
end;
$$;

-- An equipped area still to be documented cannot be used as a priced hypothesis.
create or replace function private.takeoff_apply_forced_item_valid(
  p_forced jsonb,
  p_item public.takeoff_items,
  p_justifications jsonb
)
returns boolean
language plpgsql
stable
set search_path = pg_catalog
as $$
declare
  reason text;
  justification jsonb;
  blocking_rules text[];
  named jsonb;
begin
  if pg_catalog.jsonb_typeof(p_forced) is distinct from 'object'
    or pg_catalog.jsonb_typeof(p_forced -> 'item_id') is distinct from 'string'
    or p_forced ->> 'item_id' is distinct from p_item.id::text
    or pg_catalog.jsonb_typeof(p_forced -> 'reason_code') is distinct from 'string'
    or pg_catalog.jsonb_typeof(p_forced -> 'justification_index') is distinct from 'number'
    or pg_catalog.jsonb_typeof(p_justifications) is distinct from 'array'
  then
    return false;
  end if;

  if p_item.rule_results @> '[{"code":"AREA_EQUIPPED_TO_ENTER","status":"fail"}]'::jsonb
    or (takeoff_internal.requires_equipped_surface(p_item.designation, p_item.unit)
      and (p_item.quantity <= 0 or p_item.quantity_entry_category is null
        or coalesce(char_length(regexp_replace(p_item.quantity_entry_note, '^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$', '', 'g')), 0)
          not between 10 and 500)) then
    return false;
  end if;

  reason := p_forced ->> 'reason_code';
  if reason not in ('rule_false_positive', 'additional_evidence', 'engineer_or_client_confirmation',
    'controlled_correction', 'duplicate_resolved', 'priced_hypothesis')
  then
    return false;
  end if;

  -- Exactly its keys: the rules at fault for a false positive, and only for it.
  if exists (
      select 1 from pg_catalog.jsonb_object_keys(p_forced) as entry_key(name)
      where entry_key.name not in ('item_id', 'reason_code', 'justification_index', 'false_positive_rules')
    )
    or (p_forced ? 'false_positive_rules') is distinct from (reason = 'rule_false_positive')
  then
    return false;
  end if;

  -- An integer index of a justification of 10 to 500 characters once its blanks are trimmed.
  if (p_forced ->> 'justification_index') !~ '^[0-9]{1,9}$'
    or (p_forced ->> 'justification_index')::integer >= pg_catalog.jsonb_array_length(p_justifications)
  then
    return false;
  end if;
  justification := p_justifications -> (p_forced ->> 'justification_index')::integer;
  if pg_catalog.jsonb_typeof(justification) is distinct from 'string'
    or pg_catalog.char_length(pg_catalog.regexp_replace(justification #>> '{}', '^[ \t\n\r\f\v]+|[ \t\n\r\f\v]+$', '', 'g'))
      not between 10 and 500
  then
    return false;
  end if;

  if reason not in ('rule_false_positive', 'duplicate_resolved') then
    return true;
  end if;

  -- A reason that names a rule: on readable results not to compute again, the rules whose failure blocks the line, one
  -- failure at a time through the predicate the trigger counts lines with (TI-681).
  if pg_catalog.jsonb_typeof(p_item.rule_results) is distinct from 'array' or coalesce(p_item.rules_stale, false) then
    return false;
  end if;
  select coalesce(pg_catalog.array_agg(distinct entry.value ->> 'rule'), '{}'::text[])
    into blocking_rules
  from pg_catalog.jsonb_array_elements(p_item.rule_results) as entry(value)
  where pg_catalog.jsonb_typeof(entry.value) = 'object'
    and pg_catalog.jsonb_typeof(entry.value -> 'rule') = 'string'
    and public.takeoff_item_rule_blocked(pg_catalog.jsonb_build_array(entry.value), false, p_item.is_verified);

  if reason = 'duplicate_resolved' then
    return blocking_rules && array['zone_overlap', 'room_overlap']::text[];
  end if;

  -- A false positive names one or more of those rules, each once.
  named := p_forced -> 'false_positive_rules';
  return pg_catalog.jsonb_typeof(named) = 'array'
    and pg_catalog.jsonb_array_length(named) > 0
    and not exists (
      select 1 from pg_catalog.jsonb_array_elements(named) as named_rule(value)
      where pg_catalog.jsonb_typeof(named_rule.value) is distinct from 'string'
        or not ((named_rule.value #>> '{}') = any(blocking_rules))
    )
    and (select pg_catalog.count(distinct named_rule.value) from pg_catalog.jsonb_array_elements(named) as named_rule(value))
      = pg_catalog.jsonb_array_length(named);
exception
  when others then
    return false;
end;
$$;

commit;
