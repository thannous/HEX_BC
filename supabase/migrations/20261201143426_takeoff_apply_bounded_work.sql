-- TI-688: authorize each apply read against its job once, and reuse the estimate writer's bulk insert effects.
begin;

create function private.read_takeoff_apply_items(p_tenant_id uuid, p_job_id uuid)
returns setof public.takeoff_items
language sql stable security definer set search_path = pg_catalog as $$
  select item.*
  from public.takeoff_items as item
  where (select private.can_access_takeoff_child(p_tenant_id, p_job_id, null, false))
    and item.tenant_id = p_tenant_id and item.job_id = p_job_id
    and (item.result_id is null or exists (
      select 1 from public.takeoff_results as result
      where result.id = item.result_id and result.job_id = p_job_id and result.tenant_id = p_tenant_id
    ))
$$;

revoke all on function private.read_takeoff_apply_items(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function private.read_takeoff_apply_items(uuid, uuid) to authenticated;

create function public.read_takeoff_apply_items(p_tenant_id uuid, p_job_id uuid)
returns setof public.takeoff_items
language sql stable security invoker set search_path = pg_catalog
begin atomic
  select * from private.read_takeoff_apply_items(p_tenant_id, p_job_id);
end;

revoke all on function public.read_takeoff_apply_items(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.read_takeoff_apply_items(uuid, uuid) to authenticated;

-- Keep the same line insertion, and replay the per-line effects through the existing bulk writer for ordinary sections.
-- Ouvrage ancestors use the original triggers, whose hierarchy contract also counts ouvrage depth and cycles.
create or replace function private.takeoff_apply_v3_lines(
  p_job_id uuid,
  p_strategy text,
  p_target_section_id uuid
)
returns table (
  takeoff_item_id uuid,
  estimate_item_id uuid,
  created boolean
)
language plpgsql
set search_path = ''
as $$
declare
  job_row public.takeoff_jobs%rowtype;
  target_version public.estimate_versions%rowtype;
  unresolved jsonb;
  parent_max_position integer := 0;
  replay_creation_effects boolean;
  previous_creation_contract text;
  inserted_ids uuid[];
begin
  select job.*
    into job_row
  from public.takeoff_jobs as job
  where job.id = p_job_id;

  select version.*
    into target_version
  from public.estimate_versions as version
  where version.id = job_row.estimate_version_id
    and version.tenant_id = job_row.tenant_id;

  -- Appelée seulement par public.apply_takeoff_job_atomic, qui a déjà contrôlé le job, la version,
  -- la section et le plan de mapping, puis posé le contrat d'écrivain de cette version.
  if target_version.id is null
    or target_version.calc_engine_version is distinct from 3
    or target_version.status is distinct from 'draft'::public.estimate_status
    or coalesce(pg_catalog.current_setting('miaouffrage.estimate_v3_writer', true), '')
      <> target_version.id::text
    or p_strategy is null
    or p_strategy not in ('append', 'merge')
  then
    raise exception using errcode = '0A000', message = 'ESTIMATE_V3_WRITER_NOT_SUPPORTED';
  end if;

  drop table if exists pg_temp._takeoff_v3_apply_source;
  create temporary table _takeoff_v3_apply_source (
    takeoff_item_id uuid primary key,
    source_order integer not null,
    designation text not null,
    unit text not null,
    unit_code text,
    pricing_status public.estimate_line_pricing_status,
    quantity numeric(12,3) not null,
    source_file_name text,
    source_page integer,
    normalized_title text not null,
    unit_key text
  ) on commit drop;

  insert into pg_temp._takeoff_v3_apply_source (
    takeoff_item_id, source_order, designation, unit, unit_code, pricing_status, quantity,
    source_file_name, source_page, normalized_title, unit_key
  )
  select
    item.id,
    row_number() over (order by item.created_at, item.id),
    btrim(item.designation),
    btrim(item.unit),
    resolved.unit_code,
    case when resolved.unit_code is not null then 'priced'::public.estimate_line_pricing_status
      else resolved.pricing_status end,
    item.quantity,
    item.source_file_name,
    item.source_page,
    lower(regexp_replace(btrim(item.designation), '\s+', ' ', 'g')),
    coalesce(resolved.unit_code, 'status:' || resolved.pricing_status::text)
  from public.takeoff_items as item
  cross join lateral private.normalize_unit(item.unit) as resolved
  where item.job_id = job_row.id
    and item.tenant_id = job_row.tenant_id
    and not item.is_excluded;

  -- Une unité que le référentiel ne connaît pas n'est jamais devinée : l'application entière est
  -- refusée, items nommés, avant toute écriture de ligne.
  select jsonb_agg(
      jsonb_build_object(
        'takeoff_item_id', source.takeoff_item_id,
        'designation', source.designation,
        'unit', source.unit
      )
      order by source.source_order
    )
    into unresolved
  from pg_temp._takeoff_v3_apply_source as source
  where source.unit_key is null;

  if unresolved is not null then
    raise exception using
      errcode = '22023',
      message = 'TAKEOFF_V3_UNIT_UNRESOLVED',
      detail = jsonb_build_object('items', unresolved)::text;
  end if;

  drop table if exists pg_temp._takeoff_v3_apply_matches;
  create temporary table _takeoff_v3_apply_matches (
    takeoff_item_id uuid primary key,
    estimate_item_id uuid not null unique
  ) on commit drop;

  if p_strategy = 'merge' then
    insert into pg_temp._takeoff_v3_apply_matches (takeoff_item_id, estimate_item_id)
    with source_ranked as (
      select
        source.takeoff_item_id,
        source.normalized_title,
        source.unit_key,
        row_number() over (
          partition by source.normalized_title, source.unit_key
          order by source.source_order
        ) as match_rank
      from pg_temp._takeoff_v3_apply_source as source
    ), existing_ranked as (
      select
        item.id,
        lower(regexp_replace(btrim(item.title), '\s+', ' ', 'g')) as normalized_title,
        coalesce(item.unit_code, 'status:' || item.pricing_status::text) as unit_key,
        row_number() over (
          partition by
            lower(regexp_replace(btrim(item.title), '\s+', ' ', 'g')),
            coalesce(item.unit_code, 'status:' || item.pricing_status::text)
          order by item.position, item.id
        ) as match_rank
      from public.estimate_items as item
      where item.version_id = target_version.id
        and item.tenant_id = target_version.tenant_id
        and item.item_type = 'line'::public.estimate_item_type
        and item.parent_id is not distinct from p_target_section_id
    )
    select source.takeoff_item_id, existing.id
    from source_ranked as source
    join existing_ranked as existing
      on existing.normalized_title = source.normalized_title
     and existing.unit_key = source.unit_key
     and existing.match_rank = source.match_rank;

    -- La fusion garde le chiffrage de la ligne (prix, heures par unité, statut, unité) : seules la
    -- quantité, la désignation et la provenance viennent du métré.
    return query
    update public.estimate_items as item
    set
      quantity = source.quantity,
      title = source.designation,
      source_provider = 'takeoff',
      source_job_id = job_row.id,
      source_file_name = source.source_file_name,
      source_page = source.source_page,
      source_metadata = coalesce(item.source_metadata, '{}'::jsonb)
        || jsonb_build_object('takeoff_item_id', source.takeoff_item_id),
      updated_at = statement_timestamp()
    from pg_temp._takeoff_v3_apply_matches as matched
    join pg_temp._takeoff_v3_apply_source as source
      on source.takeoff_item_id = matched.takeoff_item_id
    where item.id = matched.estimate_item_id
      and item.version_id = target_version.id
      and item.tenant_id = target_version.tenant_id
    returning source.takeoff_item_id, item.id, false;
  end if;

  select coalesce(max(item.position), 0)
    into parent_max_position
  from public.estimate_items as item
  where item.version_id = target_version.id
    and item.tenant_id = target_version.tenant_id
    and item.parent_id is not distinct from p_target_section_id;

  with recursive ancestors as (
    select item.id, item.parent_id, item.source_metadata, array[item.id] as path, false as cycle
    from public.estimate_items as item
    where item.id = p_target_section_id and item.version_id = target_version.id
    union all
    select item.id, item.parent_id, item.source_metadata, ancestors.path || item.id, item.id = any(ancestors.path)
    from public.estimate_items as item join ancestors on ancestors.parent_id = item.id
    where item.version_id = target_version.id and not ancestors.cycle
  )
  select not exists (select 1 from ancestors where cycle or source_metadata @> '{"kit_metier":true}'::jsonb)
    into replay_creation_effects;

  if replay_creation_effects then
    previous_creation_contract := coalesce(current_setting('miaouffrage.estimate_creation_atomic', true), '');
    perform set_config('miaouffrage.estimate_creation_atomic', target_version.id::text, true);
  end if;

  with inserted as (
    insert into public.estimate_items as item (
      tenant_id, version_id, parent_id, item_type, position, title, description, quantity,
      unit_code, pricing_status, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, h_mo_majoration, k_mo,
      pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents,
      source_provider, source_job_id, source_file_name, source_page, source_metadata
    )
    select
      target_version.tenant_id,
      target_version.id,
      p_target_section_id,
      'line'::public.estimate_item_type,
      parent_max_position + row_number() over (order by source.source_order)::integer,
      source.designation,
      source.unit,
      source.quantity,
      source.unit_code,
      source.pricing_status,
      0,
      target_version.tax_rate_bp,
      1,
      0,
      1,
      1,
      0,
      0,
      0,
      0,
      'takeoff',
      job_row.id,
      source.source_file_name,
      source.source_page,
      jsonb_build_object('takeoff_item_id', source.takeoff_item_id)
    from pg_temp._takeoff_v3_apply_source as source
    where not exists (
      select 1
      from pg_temp._takeoff_v3_apply_matches as matched
      where matched.takeoff_item_id = source.takeoff_item_id
    )
    order by source.source_order
    returning item.id, item.position
  )
  select coalesce(array_agg(inserted.id order by inserted.position), '{}'::uuid[]) into inserted_ids from inserted;

  if replay_creation_effects then
    perform public.estimate_creation_replay_item_effects_for_writer(target_version.id, inserted_ids);
    perform set_config('miaouffrage.estimate_creation_atomic', previous_creation_contract, true);
  end if;

  return query
    select (item.source_metadata ->> 'takeoff_item_id')::uuid, item.id, true
    from unnest(inserted_ids) with ordinality as inserted(id, position)
    join public.estimate_items as item on item.id = inserted.id
    order by inserted.position;
end;
$$;

-- Record unchanged audit and revision effects in bulk after marking the provision on each written line.
create or replace function private.takeoff_mark_provisions(
  p_job_id uuid,
  p_tenant_id uuid,
  p_version_id uuid,
  p_item_links jsonb,
  p_created_ids uuid[]
)
returns void
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  engine smallint;
  old_writer text := coalesce(pg_catalog.current_setting('miaouffrage.estimate_v3_writer', true), '');
  old_replay text := coalesce(pg_catalog.current_setting('miaouffrage.estimate_item_order_atomic', true), '');
  before_rows jsonb[];
  after_rows jsonb[];
begin
  select version.calc_engine_version
    into engine
  from public.estimate_versions as version
  where version.id = p_version_id
    and version.tenant_id = p_tenant_id;

  -- A v3 draft's lines are written under its writer contract (the amounts are not touched).
  if engine = 3 then
    perform pg_catalog.set_config('miaouffrage.estimate_v3_writer', p_version_id::text, true);
    -- Use the same bulk UPDATE audit/revision replay as reordering. The source coverage trigger still sees metadata changes.
    perform pg_catalog.set_config('miaouffrage.estimate_item_order_atomic', p_version_id::text, true);
  end if;

  -- TI-686 M4: the forced lines and their coded reason, from the forced entries of the consumed audit (one per blocked
  -- line, enforce_takeoff_apply_security); a job applies once, the latest audit wins should it not.
  with forced as (
    select distinct on (entry.value ->> 'item_id')
      entry.value ->> 'item_id' as item_id,
      entry.value ->> 'reason_code' as reason_code
    from public.takeoff_apply_override_consumptions as consumed
    join public.audit_logs as audit
      on audit.id = consumed.audit_log_id
     and audit.tenant_id = consumed.tenant_id
    cross join lateral pg_catalog.jsonb_array_elements(
      case when pg_catalog.jsonb_typeof(audit.after_data #> '{metadata,forced_items}') = 'array'
        then audit.after_data #> '{metadata,forced_items}' else '[]'::jsonb end
    ) as entry(value)
    where consumed.job_id = p_job_id
      and consumed.tenant_id = p_tenant_id
      and consumed.estimate_version_id = p_version_id
      and pg_catalog.jsonb_typeof(entry.value) = 'object'
      and pg_catalog.jsonb_typeof(entry.value -> 'item_id') = 'string'
    order by entry.value ->> 'item_id', audit.created_at desc, audit.id desc
  ),
  links as (
    select link.estimate_item_id, link.takeoff_item_id
    from pg_catalog.jsonb_to_recordset(
      case when pg_catalog.jsonb_typeof(p_item_links) = 'array' then p_item_links else '[]'::jsonb end
    ) as link(takeoff_item_id text, estimate_item_id uuid)
    union
    select item.id, item.source_metadata ->> 'takeoff_item_id'
    from public.estimate_items as item
    where item.id = any(coalesce(p_created_ids, '{}'::uuid[]))
      and item.version_id = p_version_id
      and item.tenant_id = p_tenant_id
      and item.item_type = 'line'::public.estimate_item_type
      and item.source_metadata ->> 'mapping_action' = 'apply_assembly'
    -- TI-682 D4: every DPGF target this application composed (its version 2 policy names this takeoff), one it no longer
    -- feeds included (a page it replaces took its part out).
    union
    select item.id, null::text
    from public.estimate_items as item
    where item.version_id = p_version_id
      and item.tenant_id = p_tenant_id
      and item.item_type = 'line'::public.estimate_item_type
      and item.source_provider = 'dpgf'
      and item.source_metadata #>> '{takeoff_quantity_policy,version}' = '2'
      and item.source_metadata #>> '{takeoff_quantity_policy,job_id}' = p_job_id::text
  ),
  -- TI-682 D4: a DPGF target sums the measures it keeps, so it rests on the hypotheses of every line it keeps: the sources
  -- its marker names from the other takeoffs stay while their lines stay in its composition, and leave with them.
  earlier as (
    select item.id as estimate_item_id, pg_catalog.jsonb_agg(source.value) as sources
    from public.estimate_items as item
    cross join lateral pg_catalog.jsonb_array_elements(case
      when pg_catalog.jsonb_typeof(item.source_metadata #> '{takeoff_provision,sources}') = 'array'
        then item.source_metadata #> '{takeoff_provision,sources}' else '[]'::jsonb end) as source(value)
    where item.version_id = p_version_id
      and item.tenant_id = p_tenant_id
      and item.item_type = 'line'::public.estimate_item_type
      and item.source_provider = 'dpgf'
      and item.source_metadata #>> '{takeoff_quantity_policy,version}' = '2'
      and item.source_metadata #>> '{takeoff_quantity_policy,job_id}' = p_job_id::text
      and pg_catalog.jsonb_typeof(item.source_metadata #> '{takeoff_quantity_policy,item_ids}') = 'array'
      and pg_catalog.jsonb_typeof(source.value -> 'takeoff_item_id') = 'string'
      and item.source_metadata #> '{takeoff_quantity_policy,item_ids}' @> pg_catalog.jsonb_build_array(source.value -> 'takeoff_item_id')
      and not exists (select 1 from public.takeoff_items as own
        where own.id = private.takeoff_uuid_or_null(source.value -> 'takeoff_item_id') and own.job_id = p_job_id)
    group by item.id
  ),
  marked as (
    select
      links.estimate_item_id,
      pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'takeoff_item_id', source.id,
          'forced', forced.item_id is not null,
          'forced_reason', forced.reason_code,
          'entry_category', source.quantity_entry_category,
          -- TI-682 lot C: why the source is an hypothesis (entered_hypothesis, estimated, non_observable), or null.
          'hypothesis_cause', public.takeoff_item_hypothesis_cause(source.metadata, source.quantity_entry_category)
        )
        order by source.id
      -- TI-682 lot C: a forced source, or any hypothesis (an entered one as before, now also an estimate or a quantity a
      -- plan cannot show that its reviewer included without entering it).
      ) filter (where forced.item_id is not null
        or public.takeoff_item_hypothesis_cause(source.metadata, source.quantity_entry_category) is not null) as sources
    from links
    left join public.takeoff_items as source
      on source.id::text = links.takeoff_item_id
     and source.job_id = p_job_id
     and source.tenant_id = p_tenant_id
    left join forced
      on forced.item_id = source.id::text
    group by links.estimate_item_id
  ),
  -- TI-682 D4: this takeoff's sources and those a DPGF target keeps of the other takeoffs, by takeoff line.
  combined as materialized (
    select marked.estimate_item_id,
      (select pg_catalog.jsonb_agg(entry.value order by entry.value ->> 'takeoff_item_id')
        from pg_catalog.jsonb_array_elements(coalesce(marked.sources, '[]'::jsonb) || coalesce(earlier.sources, '[]'::jsonb))
          as entry(value)) as sources
    from marked
    left join earlier on earlier.estimate_item_id = marked.estimate_item_id
  ),
  next_state as (
    select
      item.id,
      item as before_row,
      case
        when combined.sources is null then item.source_metadata - 'takeoff_provision'
        else coalesce(item.source_metadata, '{}'::jsonb) || pg_catalog.jsonb_build_object('takeoff_provision',
          pg_catalog.jsonb_build_object('version', 1, 'job_id', p_job_id, 'sources', combined.sources))
      end as source_metadata
    from combined
    join public.estimate_items as item
      on item.id = combined.estimate_item_id
     and item.version_id = p_version_id
     and item.tenant_id = p_tenant_id
     and item.item_type = 'line'::public.estimate_item_type
  ), written as (
    update public.estimate_items as item
    set source_metadata = next_state.source_metadata
    from next_state
    where item.id = next_state.id
      and item.version_id = p_version_id
      and item.tenant_id = p_tenant_id
      and item.source_metadata is distinct from next_state.source_metadata
    returning item.id, to_jsonb(next_state.before_row) as before_data, to_jsonb(item) as after_data
  )
  select array_agg(before_data order by id), array_agg(after_data order by id)
    into before_rows, after_rows
  from written;

  if engine = 3 then
    perform private.estimate_item_order_replay_effects(p_version_id, before_rows, after_rows);
    perform pg_catalog.set_config('miaouffrage.estimate_item_order_atomic', old_replay, true);
    perform pg_catalog.set_config('miaouffrage.estimate_v3_writer', old_writer, true);
  end if;
end;
$$;

-- Empty results have no recorded failure identities to expand or hash.
create or replace function takeoff_internal.override_keys_match(state_keys jsonb, results jsonb)
returns boolean language plpgsql immutable set search_path = pg_catalog as $$
declare
  recorded text;
  current_digest text;
  visible jsonb;
begin
  if state_keys = '[]'::jsonb and results = '[]'::jsonb then return true; end if;
  if jsonb_typeof(state_keys) is distinct from 'array' or jsonb_typeof(results) is distinct from 'array' then return false; end if;
  if jsonb_array_length(state_keys)=1 and (state_keys->>0) ~ '^sha256:[a-f0-9]{64}$' then
    recorded:=substr(state_keys->>0,8);
  end if;
  select value#>>'{details,failure_keys_sha256}' into current_digest
    from jsonb_array_elements(results) where value->>'status'='fail' and value#>>'{details,failure_keys_sha256}' ~ '^[a-f0-9]{64}$' limit 1;
  if current_digest is null then
    visible:=takeoff_internal.complete_keys(results,null);
    if visible is null then return false; end if;
    if recorded is null then return state_keys=visible; end if;
    current_digest:=takeoff_internal.failure_digest(visible);
  end if;
  if recorded is null then
    -- Only real strings without the joining delimiter can represent an old explicit list.
    if exists(select 1 from jsonb_array_elements(state_keys) k(value)
      where jsonb_typeof(k.value)<>'string' or strpos(k.value#>>'{}',chr(10))>0) then return false; end if;
    recorded:=takeoff_internal.failure_digest(state_keys);
  end if;
  return current_digest=recorded;
end
$$;

-- A version supplied only by this job's direct sources has no earlier page conflict. Compound
-- provenance and any other job still go through the full conflict calculation.
create or replace function private.takeoff_page_conflicts(p_version_id uuid, p_job_id uuid, p_new_item_ids uuid[] default null)
returns table (
  estimate_item_id uuid,
  earlier_job_id uuid,
  earlier_item_id uuid,
  source_file_name text,
  source_page integer,
  new_item_ids uuid[],
  page_rank bigint
)
language sql
stable
set search_path = pg_catalog
as $$
  with pages as (
    select page.value, page.ordinality
    from pg_catalog.jsonb_array_elements(case when exists (
      select 1
      from public.estimate_versions as version
      join public.estimate_items as item on item.version_id = version.id and item.tenant_id = version.tenant_id
      left join public.takeoff_items as source on source.tenant_id = version.tenant_id
        and source.id = private.takeoff_uuid_or_null(item.source_metadata -> 'takeoff_item_id')
      where version.id = p_version_id and item.item_type = 'line' and item.source_job_id is not null
        and (item.source_job_id is distinct from p_job_id
          or (source.job_id is not null and source.job_id is distinct from p_job_id)
          or item.source_metadata ?| array['takeoff_length_rounding', 'takeoff_quantity_policy',
            'takeoff_page_replacement', 'takeoff_contributions'])
    ) then private.takeoff_page_contributions(p_version_id, p_job_id, p_new_item_ids) -> 'pages'
      else '[]'::jsonb end) with ordinality as page(value, ordinality)
  ), lines as (
    select pages.value as page, pages.ordinality, (earlier.value ->> 'job_id')::uuid as job_id,
      (line.value #>> '{}')::uuid as estimate_item_id,
      array(select (id.value #>> '{}')::uuid from pg_catalog.jsonb_array_elements(earlier.value -> 'takeoff_item_ids') as id(value))
        as page_item_ids
    from pages
    cross join lateral pg_catalog.jsonb_array_elements(pages.value -> 'earlier') as earlier(value)
    cross join lateral pg_catalog.jsonb_array_elements(earlier.value -> 'estimate_item_ids') as line(value)
  ), sourced as (
    select lines.*, array(select source.id
        from pg_catalog.unnest(private.takeoff_estimate_line_item_ids(item.source_metadata, item.source_job_id)) as source(id)
        where source.id = any(lines.page_item_ids)) as item_ids
    from lines
    join public.estimate_items as item on item.id = lines.estimate_item_id and item.version_id = p_version_id
  )
  select sourced.estimate_item_id, sourced.job_id, source.id, sourced.page ->> 'file_name', (sourced.page ->> 'page')::integer,
    array(select (id.value #>> '{}')::uuid from pg_catalog.jsonb_array_elements(sourced.page -> 'item_ids') as id(value)),
    sourced.ordinality
  from sourced
  cross join lateral pg_catalog.unnest(case when pg_catalog.cardinality(sourced.item_ids) = 0 then array[null::uuid]
    else sourced.item_ids end) as source(id);
$$;

commit;
