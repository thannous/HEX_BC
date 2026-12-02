-- TI-697. Keep the selected reading separate from the inclusion of its quantity.
-- A worker that does not publish arrival_policy_version keeps its existing behavior.
begin;

create function public.takeoff_arrival_decision(
  category text, vector_selected boolean, vector_evidence boolean, priced boolean, fixed_rules_clear boolean
) returns jsonb language sql immutable set search_path = '' as $$
  select case
    when category = 'count' then jsonb_build_object('category', category, 'reason', 'Comptage à vérifier sur le plan.')
    when category = 'model_measure' then jsonb_build_object('category', category, 'reason', 'Mesure lue par le modèle, à confirmer.')
    when category = 'hypothesis' then jsonb_build_object('category', category, 'reason', 'Hypothèse à confirmer.')
    when category = 'vector' and vector_selected is true then
      case
        when vector_evidence is not true then jsonb_build_object('category', category, 'reason',
          'Vérifiez la preuve sur le plan, son unité et les caractéristiques de la mesure.')
        when priced is not true then jsonb_build_object('category', category, 'reason',
          'Aucune ligne chiffrée correspondante dans le devis rattaché.')
        when fixed_rules_clear is not true then jsonb_build_object('category', category, 'reason',
          'Vérifiez les règles fixes avant de retenir cette mesure.')
      end
  end
$$;

revoke all on function public.takeoff_arrival_decision(text, boolean, boolean, boolean, boolean)
  from public, anon, authenticated, service_role;

create function private.set_takeoff_model_arrival_selection()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  decision jsonb;
begin
  if new.metadata -> 'arrival_policy_version' is distinct from '1'::jsonb or new.metadata ? 'vector' then
    return new;
  end if;
  -- The earlier hypothesis trigger owns its two persisted reasons and the existing review of an entry.
  if public.takeoff_item_hypothesis_cause(new.metadata, new.quantity_entry_category) is not null then
    return new;
  end if;
  decision := public.takeoff_arrival_decision(
    case when private.takeoff_count_unit_counts(new.unit) then 'count' else 'model_measure' end,
    false, false, false, false);
  new.metadata := new.metadata || jsonb_build_object('arrival_review', decision);
  new.is_excluded := true;
  new.exclusion_reason := decision ->> 'reason';
  return new;
end;
$$;

revoke all on function private.set_takeoff_model_arrival_selection() from public, anon, authenticated, service_role;
create trigger takeoff_model_arrival_selection before insert on public.takeoff_items
for each row execute function private.set_takeoff_model_arrival_selection();

create function private.clear_takeoff_arrival_review() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.metadata ? 'arrival_review' and (not new.is_excluded
      or new.exclusion_reason is distinct from new.metadata #>> '{arrival_review,reason}') then
    new.metadata := new.metadata - 'arrival_review';
  end if;
  if old.metadata -> 'arrival_evidence' = 'true'::jsonb
    and row(new.designation, new.quantity, new.unit, new.source_file_name, new.source_page, new.evidence, new.quantity_entry_category)
      is distinct from row(old.designation, old.quantity, old.unit, old.source_file_name, old.source_page, old.evidence, old.quantity_entry_category) then
    new.metadata := new.metadata - 'arrival_evidence';
  end if;
  return new;
end;
$$;
revoke all on function private.clear_takeoff_arrival_review() from public, anon, authenticated, service_role;
create trigger takeoff_clear_arrival_review before update of is_excluded, exclusion_reason, designation, quantity, unit,
  source_file_name, source_page, evidence, quantity_entry_category on public.takeoff_items
for each row execute function private.clear_takeoff_arrival_review();

create or replace function public.select_takeoff_quantity_sources(p_job_id uuid, p_tenant_id uuid, p_choices jsonb)
returns void language plpgsql security invoker set search_path = pg_catalog as $$
begin
  if not exists(select 1 from public.takeoff_jobs job where job.id=p_job_id and job.tenant_id=p_tenant_id
    and job.status='processing') then
    raise exception 'TAKEOFF_QUANTITY_SOURCE_JOB_INVALID' using errcode='40001';
  end if;
  if jsonb_typeof(p_choices) is distinct from 'array' or exists(
    select 1 from jsonb_to_recordset(p_choices) as choice(id uuid,"group" text,origin text,excluded boolean,comparison jsonb)
    left join public.takeoff_items item on item.id=choice.id and item.job_id=p_job_id and item.tenant_id=p_tenant_id
    where item.id is null or choice.origin not in ('vector','model') or choice.excluded is null
      or choice."group" is null or length(choice."group")>2000
      or (choice.origin='vector') is distinct from (item.metadata ? 'vector')
  ) then
    raise exception 'TAKEOFF_QUANTITY_SOURCE_SELECTION_INVALID' using errcode='22023';
  end if;
  with choices as (
    select choice.*, case when choice.origin = 'vector' and not choice.excluded
        and existing.metadata -> 'arrival_policy_version' = '1'::jsonb then
      public.takeoff_arrival_decision('vector', true, existing.metadata -> 'arrival_evidence' = 'true'::jsonb, false, false)
    end as arrival
    from jsonb_to_recordset(p_choices) as choice(id uuid,"group" text,origin text,excluded boolean,comparison jsonb)
    join public.takeoff_items existing on existing.id=choice.id and existing.job_id=p_job_id and existing.tenant_id=p_tenant_id
  )
  update public.takeoff_items item set
    is_excluded=choice.excluded or choice.arrival is not null,
    exclusion_reason=case when choice.excluded then 'Lecture alternative conservée ; mesure vectorielle prioritaire sur le même périmètre.'
      else choice.arrival ->> 'reason' end,
    metadata=(coalesce(item.metadata,'{}'::jsonb) - 'arrival_review') || jsonb_build_object('quantity_source',
      coalesce(item.metadata->'quantity_source','{}'::jsonb)||jsonb_build_object('version',1,'group',choice."group",
        'origin',choice.origin,'comparison',choice.comparison))
      || case when choice.arrival is null then '{}'::jsonb else jsonb_build_object('arrival_review', choice.arrival) end
  from choices choice
  where item.id=choice.id and item.job_id=p_job_id and item.tenant_id=p_tenant_id;
end;
$$;
-- The pure decision reads no table. Only the existing worker role can call it.
grant execute on function public.takeoff_arrival_decision(text, boolean, boolean, boolean, boolean) to service_role;

create function public.apply_takeoff_arrival_selection(
  p_tenant_id uuid, p_job_id uuid, p_version_id uuid, p_version_revision bigint, p_version_updated_at timestamptz,
  p_rule_stamp text, p_candidates jsonb
) returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  if pg_catalog.jsonb_typeof(p_candidates) is distinct from 'array' then
    raise exception 'TAKEOFF_ARRIVAL_CANDIDATES_INVALID' using errcode = '22023';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('takeoff-rules:' || p_version_id::text, 0));
  perform 1 from public.estimate_versions version
    join public.takeoff_jobs job on job.estimate_version_id = version.id and job.project_id = version.project_id
      and job.tenant_id = version.tenant_id
  where version.id = p_version_id and version.tenant_id = p_tenant_id and version.status = 'draft'
    and version.updated_at = p_version_updated_at and version.content_revision = p_version_revision
    and job.id = p_job_id and job.status = 'completed'
  for update of version;
  if not found or p_rule_stamp is null
    or public.takeoff_rule_version_stamp(p_tenant_id, p_version_id) is distinct from p_rule_stamp then
    return false;
  end if;

  with decisions as (
    select item.id, line.id as priced_line_id,
      public.takeoff_arrival_decision('vector', true, true, true, candidate.fixed_rules_clear) as review
    from pg_catalog.jsonb_to_recordset(p_candidates) as candidate(item_id uuid, line_id uuid, fixed_rules_clear boolean)
    join public.takeoff_items item on item.id = candidate.item_id and item.job_id = p_job_id and item.tenant_id = p_tenant_id
    join public.estimate_items line on line.id = candidate.line_id and line.version_id = p_version_id
      and line.tenant_id = p_tenant_id and line.item_type = 'line' and line.pricing_status = 'priced'
    join public.takeoff_item_geometries geometry on geometry.takeoff_item_id = item.id and geometry.job_id = p_job_id
      and geometry.tenant_id = p_tenant_id
    join public.takeoff_vector_pages page on page.id = geometry.vector_page_id and page.job_id = item.job_id
      and page.tenant_id = item.tenant_id and page.source_page = item.source_page
      and page.source_file_name = item.source_file_name
    where item.is_excluded and not item.is_verified and item.quantity_entry_category is null
      and item.metadata -> 'arrival_policy_version' = '1'::jsonb
      and item.metadata -> 'arrival_evidence' = 'true'::jsonb
      and item.metadata #>> '{quantity_source,origin}' = 'vector'
      and item.metadata #>> '{quantity_source,group}' is not null
      and item.metadata #> '{quantity_source,exploitable}' = 'true'::jsonb
      and item.metadata #>> '{arrival_review,category}' = 'vector'
      and item.exclusion_reason = item.metadata #>> '{arrival_review,reason}'
      and item.source_page is not null and nullif(pg_catalog.btrim(item.source_file_name), '') is not null
      and nullif(pg_catalog.btrim(item.evidence), '') is not null
      -- This vector has a selected group. A concurrent reviewer may have restored its alternative.
      and not exists (
        select 1 from public.takeoff_items alternative
        where alternative.job_id = item.job_id and alternative.tenant_id = item.tenant_id
          and not alternative.is_excluded and not (alternative.metadata ? 'vector')
          and alternative.metadata #>> '{quantity_source,group}' = item.metadata #>> '{quantity_source,group}'
      )
  )
  update public.takeoff_items item set
    is_excluded = decision.review is not null,
    exclusion_reason = decision.review ->> 'reason',
    metadata = (item.metadata - 'arrival_review') || jsonb_build_object('arrival_priced_line_id', decision.priced_line_id)
      || case when decision.review is null then '{}'::jsonb else jsonb_build_object('arrival_review', decision.review) end
  from decisions decision where item.id = decision.id;

  return true;
end;
$$;

revoke all on function public.apply_takeoff_arrival_selection(uuid, uuid, uuid, bigint, timestamptz, text, jsonb)
  from public, anon, authenticated;
grant execute on function public.apply_takeoff_arrival_selection(uuid, uuid, uuid, bigint, timestamptz, text, jsonb)
  to service_role;

commit;
