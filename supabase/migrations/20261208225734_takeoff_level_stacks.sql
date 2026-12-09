-- The levels of each building of an affaire, read from the plans during the cadrage and validated by a member.
--
-- One stack per affaire (public.takeoff_level_stacks): its generation, kept even when it becomes empty so that a
-- generation is never reused. Its levels (public.takeoff_building_levels), per building ('' for the affaire's only
-- building), ordered from the lowest up by a rank contiguous from 0, each with its altitude when known: read on a
-- plan by the application ('reading', with the plan revision, the page and the printed line as its proof), typed by
-- a member ('value', optionally with the drawing it was taken from), or unknown. And the plan pages that draw each
-- level (public.takeoff_level_plans): printed on the sheet, or the sheet stands for it (an étage courant). A plan page
-- is a revision of a source of the affaire (its dossier piece, or the plan file uploaded outside the dossier, as
-- takeoff_plan_locations names it) at the digest of its bytes, and a page. No height is stored: a height is the
-- difference of two altitudes, shown, never kept.
--
-- 'reading' means read by the application. The application server reads the sheets itself (the bytes it downloads
-- with its service role, their digest computed there), and records what it read, for one member, one affaire and two
-- hours, in private.takeoff_level_reading_proposals (service role only; never read or written by a member's session).
-- The one writer, public.save_takeoff_level_stack, runs under the member's session: it keeps a reading only when it is
-- the stored one of the same level, unchanged, or an item of that member's unexpired proposal for this affaire; a
-- reading the member edited (its value, label or building) is stored as a typed value with its drawing as reference; a
-- reading nobody read is refused, and one line read proves one level only. A reading is tied to no building. A plan
-- page is linked only when the proposal saw it, or when the stack already links it (to any level: the server saw it
-- then).
--
-- What the previous application versions see: nothing. No existing table, column, constraint, policy, grant or
-- function changes; deleting an affaire also deletes its stack, levels, links and proposals (cascades from
-- estimate_projects, run as the owner). Locks of this migration: estimate_projects in SHARE ROW EXCLUSIVE mode, taken
-- first and without waiting (nowait, as 20261208032108_takeoff_plan_traces.sql), held for the DDL of this short
-- transaction only: it blocks writes to affaires for that time, not their reads. Nothing is copied or backfilled.
-- Requires 20261120204437_takeoff_jobs_by_affaire.sql (private.can_access_takeoff_scope).
begin;

set local lock_timeout = '5s';

-- The new foreign keys reference estimate_projects only (and the new tables themselves).
lock table public.estimate_projects in share row exclusive mode nowait;

create table public.takeoff_level_stacks (
  tenant_id uuid not null,
  project_id uuid not null,
  -- The generation: 1 at the first save, one more at each save. A save names the one it saw.
  revision integer not null check (revision >= 1),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_by uuid not null,
  updated_at timestamptz not null default now(),
  constraint takeoff_level_stacks_pkey primary key (tenant_id, project_id),
  constraint takeoff_level_stacks_project_fkey foreign key (project_id, tenant_id)
    references public.estimate_projects(id, tenant_id) on delete cascade
);

create table public.takeoff_building_levels (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  project_id uuid not null,
  -- '' is the affaire's only building; a stack never mixes it with named buildings (checked by the writer).
  building text not null default '' check (building = btrim(building) and char_length(building) <= 40
    and building !~ '[[:cntrl:]]'),
  -- The canonical token when recognised (RDC, R+1, SS1, TOITURE), else the label as written.
  level text not null check (level = btrim(level) and char_length(level) between 1 and 40 and level !~ '[[:cntrl:]]'),
  -- From the lowest level of its building up, contiguous from 0 (checked by the writer): the validated order.
  rank integer not null check (rank >= 0),
  altitude_m numeric(9,3) check (altitude_m between -1000 and 10000),
  altitude_nature text not null check (altitude_nature in ('fini', 'brut', 'unknown')),
  altitude_datum text check (altitude_datum is null or (altitude_datum = btrim(altitude_datum)
    and char_length(altitude_datum) between 1 and 20 and altitude_datum !~ '[[:cntrl:]]')),
  altitude_source text not null check (altitude_source in ('reading', 'value', 'unknown')),
  -- The proof of a reading: the plan revision (source and digest), the page, the line as printed and the document's
  -- name then. For a typed value, the drawing it was taken from may be kept (source, page, name), without digest or line.
  proof_source_kind text check (proof_source_kind in ('intake_document', 'plan_file')),
  proof_source_id uuid,
  proof_content_hash text check (proof_content_hash ~ '^[0-9a-f]{64}$'),
  proof_page integer check (proof_page >= 1),
  proof_text text check (char_length(proof_text) between 1 and 200 and proof_text !~ '[[:cntrl:]]'),
  proof_document_name text check (char_length(proof_document_name) between 1 and 500),
  set_by uuid not null,
  set_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint takeoff_building_levels_altitude_known check ((altitude_m is null) = (altitude_source = 'unknown')),
  constraint takeoff_building_levels_proof check (case altitude_source
    when 'reading' then proof_source_kind is not null and proof_source_id is not null and proof_content_hash is not null
      and proof_page is not null and proof_text is not null and proof_document_name is not null
    -- A reference: none, a name alone (a drawing outside the dossier), or a source with its name, and a page only with a source.
    when 'value' then proof_content_hash is null and proof_text is null
      and (proof_source_kind is null) = (proof_source_id is null)
      and (proof_source_kind is null or proof_document_name is not null)
      and (proof_page is null or proof_source_kind is not null)
    else proof_source_kind is null and proof_source_id is null and proof_content_hash is null and proof_page is null
      and proof_text is null and proof_document_name is null
    end),
  constraint takeoff_building_levels_scope_key unique (id, tenant_id, project_id),
  -- Deferred: two levels swap their rank or their label in one save.
  constraint takeoff_building_levels_rank_key unique (tenant_id, project_id, building, rank) deferrable initially deferred,
  constraint takeoff_building_levels_level_key unique (tenant_id, project_id, building, level) deferrable initially deferred,
  constraint takeoff_building_levels_stack_fkey foreign key (tenant_id, project_id)
    references public.takeoff_level_stacks(tenant_id, project_id) on delete cascade
);

create table public.takeoff_level_plans (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  project_id uuid not null,
  level_id uuid not null,
  -- The plan revision, as takeoff_plan_locations names it. Copies rotate: no foreign key to a plan file.
  source_kind text not null check (source_kind in ('intake_document', 'plan_file')),
  source_id uuid not null,
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  page integer not null check (page >= 1),
  -- The document's name and its index (title block or dossier) when the server read the page.
  document_name text not null check (char_length(document_name) between 1 and 500),
  plan_revision text check (plan_revision is null or (plan_revision = btrim(plan_revision)
    and char_length(plan_revision) between 1 and 40 and plan_revision !~ '[[:cntrl:]]')),
  zone text check (zone is null or (zone = btrim(zone) and char_length(zone) between 1 and 40 and zone !~ '[[:cntrl:]]')),
  -- Printed: the sheet is the level's own. Stands for: the sheet of another level is the level's too (étage courant).
  basis text not null check (basis in ('printed', 'stands_for')),
  set_by uuid not null,
  set_at timestamptz not null,
  constraint takeoff_level_plans_page_key unique (tenant_id, project_id, level_id, source_kind, source_id, content_hash, page),
  constraint takeoff_level_plans_level_fkey foreign key (level_id, tenant_id, project_id)
    references public.takeoff_building_levels(id, tenant_id, project_id) on delete cascade
);

-- What the server read, for one member, one affaire and a limited time: the lines read (items) and every plan page it
-- saw (sheets). Private: no Data API role reads or writes it; only record_takeoff_level_reading_proposal (service role)
-- creates one, and the writer reads it.
create table private.takeoff_level_reading_proposals (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  project_id uuid not null,
  actor_id uuid not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  items jsonb not null check (jsonb_typeof(items) = 'array'),
  sheets jsonb not null check (jsonb_typeof(sheets) = 'array'),
  constraint takeoff_level_reading_proposals_expiry check (expires_at > created_at),
  constraint takeoff_level_reading_proposals_project_fkey foreign key (project_id, tenant_id)
    references public.estimate_projects(id, tenant_id) on delete cascade
);
create index takeoff_level_reading_proposals_project_idx
  on private.takeoff_level_reading_proposals(project_id, tenant_id, actor_id);
revoke all on table private.takeoff_level_reading_proposals from public, anon, authenticated, service_role;

alter table public.takeoff_level_stacks enable row level security;
alter table public.takeoff_building_levels enable row level security;
alter table public.takeoff_level_plans enable row level security;
-- Read as the affaire is read; no client writes a row directly, only the writer below (as their owner). The server's
-- service role keeps its usual privileges on public tables, as on takeoff_plan_locations; no route of it writes them.
revoke all on table public.takeoff_level_stacks, public.takeoff_building_levels, public.takeoff_level_plans
  from public, anon, authenticated;
grant select on table public.takeoff_level_stacks, public.takeoff_building_levels, public.takeoff_level_plans
  to authenticated;
grant select, insert, update, delete on table public.takeoff_level_stacks, public.takeoff_building_levels,
  public.takeoff_level_plans to service_role;
create policy "Affaire readers can select takeoff level stacks" on public.takeoff_level_stacks
  for select to authenticated
  using ((select private.can_access_takeoff_scope(tenant_id, project_id, null, false)));
create policy "Affaire readers can select takeoff building levels" on public.takeoff_building_levels
  for select to authenticated
  using ((select private.can_access_takeoff_scope(tenant_id, project_id, null, false)));
create policy "Affaire readers can select takeoff level plans" on public.takeoff_level_plans
  for select to authenticated
  using ((select private.can_access_takeoff_scope(tenant_id, project_id, null, false)));

-- Shape checks of the JSON the server and the writer receive. Each returns null (or false) for a malformed value and
-- never raises: a cast runs only after the shape that makes it safe has been seen.
create function private.takeoff_level_json_text(p_value jsonb, p_min integer, p_max integer)
returns text language plpgsql immutable set search_path = '' as $$
declare
  v text;
begin
  if p_value is null or pg_catalog.jsonb_typeof(p_value) <> 'string' then
    return null;
  end if;
  v := p_value #>> '{}';
  if v <> pg_catalog.btrim(v) or pg_catalog.char_length(v) not between p_min and p_max or v ~ '[[:cntrl:]]' then
    return null;
  end if;
  return v;
end;
$$;

create function private.takeoff_level_json_integer(p_value jsonb, p_min integer, p_max integer)
returns integer language plpgsql immutable set search_path = '' as $$
declare
  v numeric;
begin
  if p_value is null or pg_catalog.jsonb_typeof(p_value) <> 'number' then
    return null;
  end if;
  v := (p_value #>> '{}')::numeric;
  if v <> pg_catalog.trunc(v) or v < p_min or v > p_max then
    return null;
  end if;
  return v::integer;
end;
$$;

create function private.takeoff_level_json_uuid(p_value jsonb)
returns uuid language plpgsql immutable set search_path = '' as $$
begin
  if p_value is null or pg_catalog.jsonb_typeof(p_value) <> 'string'
    or (p_value #>> '{}') !~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' then
    return null;
  end if;
  return (p_value #>> '{}')::uuid;
end;
$$;

-- An altitude in metres: between -1000 and 10000, at most three decimals.
create function private.takeoff_level_json_altitude(p_value jsonb)
returns numeric language plpgsql immutable set search_path = '' as $$
declare
  v numeric;
begin
  if p_value is null or pg_catalog.jsonb_typeof(p_value) <> 'number' then
    return null;
  end if;
  v := (p_value #>> '{}')::numeric;
  if v < -1000 or v > 10000 or v <> pg_catalog.round(v, 3) then
    return null;
  end if;
  return v;
end;
$$;

-- True when the object has no key outside the list.
create function private.takeoff_level_json_keys_ok(p_value jsonb, p_keys text[])
returns boolean language sql immutable set search_path = '' as $$
  select pg_catalog.jsonb_typeof(p_value) = 'object'
    and not exists (select 1 from pg_catalog.jsonb_object_keys(p_value) k where k <> all (p_keys))
$$;

-- A plan page: source, digest and page.
create function private.takeoff_level_page_ok(p_value jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
begin
  return pg_catalog.jsonb_typeof(p_value) = 'object'
    and coalesce(p_value ->> 'source_kind' in ('intake_document', 'plan_file'), false)
    and pg_catalog.jsonb_typeof(p_value -> 'source_kind') = 'string'
    and private.takeoff_level_json_uuid(p_value -> 'source_id') is not null
    and pg_catalog.jsonb_typeof(p_value -> 'content_hash') = 'string'
    and coalesce((p_value ->> 'content_hash') ~ '^[0-9a-f]{64}$', false)
    and private.takeoff_level_json_integer(p_value -> 'page', 1, 100000) is not null;
end;
$$;

-- What the server records: one item per line read on a sheet, and every sheet it saw.
create function private.takeoff_level_proposal_ok(p_items jsonb, p_sheets jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  entry jsonb;
begin
  if p_items is null or p_sheets is null or pg_catalog.jsonb_typeof(p_items) <> 'array'
    or pg_catalog.jsonb_typeof(p_sheets) <> 'array'
    or pg_catalog.jsonb_array_length(p_items) > 2000 or pg_catalog.jsonb_array_length(p_sheets) > 2000 then
    return false;
  end if;
  for entry in select value from pg_catalog.jsonb_array_elements(p_sheets) loop
    if not private.takeoff_level_json_keys_ok(entry,
        array['source_kind', 'source_id', 'content_hash', 'page', 'document_name', 'plan_revision'])
      or not private.takeoff_level_page_ok(entry)
      or private.takeoff_level_json_text(entry -> 'document_name', 1, 500) is null
      or (coalesce(entry -> 'plan_revision', 'null'::jsonb) <> 'null'::jsonb
        and private.takeoff_level_json_text(entry -> 'plan_revision', 1, 40) is null) then
      return false;
    end if;
  end loop;
  for entry in select value from pg_catalog.jsonb_array_elements(p_items) loop
    if not private.takeoff_level_json_keys_ok(entry, array['level', 'altitude_m', 'altitude_nature', 'altitude_datum',
        'source_kind', 'source_id', 'content_hash', 'page', 'text', 'document_name'])
      or not private.takeoff_level_page_ok(entry)
      or private.takeoff_level_json_text(entry -> 'level', 1, 40) is null
      or private.takeoff_level_json_altitude(entry -> 'altitude_m') is null
      or pg_catalog.jsonb_typeof(entry -> 'altitude_nature') is distinct from 'string'
      or entry ->> 'altitude_nature' not in ('fini', 'brut', 'unknown')
      or (coalesce(entry -> 'altitude_datum', 'null'::jsonb) <> 'null'::jsonb
        and private.takeoff_level_json_text(entry -> 'altitude_datum', 1, 20) is null)
      or private.takeoff_level_json_text(entry -> 'text', 1, 200) is null
      or private.takeoff_level_json_text(entry -> 'document_name', 1, 500) is null
      -- A line is read on a sheet the server saw.
      or not exists (select 1 from pg_catalog.jsonb_array_elements(p_sheets) sheet
        where sheet -> 'source_kind' = entry -> 'source_kind' and sheet -> 'source_id' = entry -> 'source_id'
          and sheet -> 'content_hash' = entry -> 'content_hash' and sheet -> 'page' = entry -> 'page') then
      return false;
    end if;
  end loop;
  return true;
end;
$$;

-- The stack a member sends: every level, its altitude and its plan pages. Checked whole before anything is written.
create function private.takeoff_level_stack_payload_ok(p_levels jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  entry jsonb;
  proof jsonb;
  link jsonb;
  source text;
  links integer := 0;
begin
  if p_levels is null or pg_catalog.jsonb_typeof(p_levels) <> 'array' or pg_catalog.jsonb_array_length(p_levels) > 200 then
    return false;
  end if;
  for entry in select value from pg_catalog.jsonb_array_elements(p_levels) loop
    if not private.takeoff_level_json_keys_ok(entry, array['id', 'building', 'level', 'rank', 'altitude_m',
        'altitude_nature', 'altitude_datum', 'altitude_source', 'proof', 'plans'])
      or (coalesce(entry -> 'id', 'null'::jsonb) <> 'null'::jsonb and private.takeoff_level_json_uuid(entry -> 'id') is null)
      or private.takeoff_level_json_text(entry -> 'building', 0, 40) is null
      or private.takeoff_level_json_text(entry -> 'level', 1, 40) is null
      or private.takeoff_level_json_integer(entry -> 'rank', 0, 199) is null
      or pg_catalog.jsonb_typeof(entry -> 'altitude_nature') is distinct from 'string'
      or entry ->> 'altitude_nature' not in ('fini', 'brut', 'unknown')
      or (coalesce(entry -> 'altitude_datum', 'null'::jsonb) <> 'null'::jsonb
        and private.takeoff_level_json_text(entry -> 'altitude_datum', 1, 20) is null)
      or pg_catalog.jsonb_typeof(entry -> 'altitude_source') is distinct from 'string'
      or entry ->> 'altitude_source' not in ('reading', 'value', 'unknown')
      or pg_catalog.jsonb_typeof(entry -> 'plans') is distinct from 'array' then
      return false;
    end if;
    source := entry ->> 'altitude_source';
    -- An altitude exactly when it is known.
    if (source = 'unknown') <> (coalesce(entry -> 'altitude_m', 'null'::jsonb) = 'null'::jsonb)
      or (source <> 'unknown' and private.takeoff_level_json_altitude(entry -> 'altitude_m') is null) then
      return false;
    end if;
    proof := coalesce(entry -> 'proof', 'null'::jsonb);
    if source = 'reading' then
      if not private.takeoff_level_json_keys_ok(proof,
          array['source_kind', 'source_id', 'content_hash', 'page', 'text', 'document_name'])
        or not private.takeoff_level_page_ok(proof)
        or private.takeoff_level_json_text(proof -> 'text', 1, 200) is null
        or (proof ? 'document_name' and private.takeoff_level_json_text(proof -> 'document_name', 1, 500) is null) then
        return false;
      end if;
    elsif source = 'value' then
      -- A reference: a sheet the member names (source, optional page) or a drawing's name alone; never a digest or a line.
      if proof <> 'null'::jsonb and (not private.takeoff_level_json_keys_ok(proof,
            array['source_kind', 'source_id', 'page', 'document_name'])
          or (proof ? 'source_kind') <> (proof ? 'source_id')
          or (proof ? 'source_kind' and (pg_catalog.jsonb_typeof(proof -> 'source_kind') <> 'string'
            or proof ->> 'source_kind' not in ('intake_document', 'plan_file')
            or private.takeoff_level_json_uuid(proof -> 'source_id') is null))
          or (proof ? 'page' and (not proof ? 'source_kind' or private.takeoff_level_json_integer(proof -> 'page', 1, 100000) is null))
          or (proof ? 'document_name' and private.takeoff_level_json_text(proof -> 'document_name', 1, 500) is null)
          or not (proof ? 'source_kind' or proof ? 'document_name')) then
        return false;
      end if;
    elsif proof <> 'null'::jsonb then
      return false;
    end if;
    for link in select value from pg_catalog.jsonb_array_elements(entry -> 'plans') loop
      links := links + 1;
      if links > 2000
        or not private.takeoff_level_json_keys_ok(link, array['source_kind', 'source_id', 'content_hash', 'page', 'zone', 'basis'])
        or not private.takeoff_level_page_ok(link)
        or (coalesce(link -> 'zone', 'null'::jsonb) <> 'null'::jsonb and private.takeoff_level_json_text(link -> 'zone', 1, 40) is null)
        or pg_catalog.jsonb_typeof(link -> 'basis') is distinct from 'string'
        or link ->> 'basis' not in ('printed', 'stands_for') then
        return false;
      end if;
    end loop;
    -- One link per plan page of a level.
    if (select count(*) from pg_catalog.jsonb_array_elements(entry -> 'plans'))
      <> (select count(distinct (l ->> 'source_kind', l ->> 'source_id', l ->> 'content_hash', (l ->> 'page')::integer))
        from pg_catalog.jsonb_array_elements(entry -> 'plans') l) then
      return false;
    end if;
  end loop;
  -- Across levels: ids distinct, at most 20 buildings, never '' with named buildings, labels and ranks unique per
  -- building, ranks contiguous from 0.
  if (select count(*) from pg_catalog.jsonb_array_elements(p_levels) e where coalesce(e -> 'id', 'null'::jsonb) <> 'null'::jsonb)
      <> (select count(distinct lower(e ->> 'id')) from pg_catalog.jsonb_array_elements(p_levels) e
        where coalesce(e -> 'id', 'null'::jsonb) <> 'null'::jsonb)
    or (select count(distinct e ->> 'building') from pg_catalog.jsonb_array_elements(p_levels) e) > 20
    or (exists (select 1 from pg_catalog.jsonb_array_elements(p_levels) e where e ->> 'building' = '')
      and exists (select 1 from pg_catalog.jsonb_array_elements(p_levels) e where e ->> 'building' <> ''))
    or exists (select 1 from pg_catalog.jsonb_array_elements(p_levels) e
      group by e ->> 'building', e ->> 'level' having count(*) > 1)
    or exists (select 1 from pg_catalog.jsonb_array_elements(p_levels) e
      group by e ->> 'building'
      having count(distinct (e ->> 'rank')::integer) <> count(*) or max((e ->> 'rank')::integer) <> count(*) - 1) then
    return false;
  end if;
  return true;
end;
$$;

revoke all on function private.takeoff_level_json_text(jsonb, integer, integer),
  private.takeoff_level_json_integer(jsonb, integer, integer), private.takeoff_level_json_uuid(jsonb),
  private.takeoff_level_json_altitude(jsonb), private.takeoff_level_json_keys_ok(jsonb, text[]),
  private.takeoff_level_page_ok(jsonb), private.takeoff_level_proposal_ok(jsonb, jsonb),
  private.takeoff_level_stack_payload_ok(jsonb)
  from public, anon, authenticated, service_role;

-- The stack as stored, for the writer's answer.
create function private.takeoff_level_stack_json(p_tenant_id uuid, p_project_id uuid)
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_build_object(
    'revision', s.revision,
    'levels', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', l.id, 'building', l.building, 'level', l.level, 'rank', l.rank,
        'altitude_m', l.altitude_m, 'altitude_nature', l.altitude_nature, 'altitude_datum', l.altitude_datum,
        'altitude_source', l.altitude_source, 'proof_source_kind', l.proof_source_kind, 'proof_source_id', l.proof_source_id,
        'proof_content_hash', l.proof_content_hash, 'proof_page', l.proof_page, 'proof_text', l.proof_text,
        'proof_document_name', l.proof_document_name, 'set_by', l.set_by, 'set_at', l.set_at,
        'plans', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
            'id', p.id, 'source_kind', p.source_kind, 'source_id', p.source_id, 'content_hash', p.content_hash,
            'page', p.page, 'document_name', p.document_name, 'plan_revision', p.plan_revision, 'zone', p.zone,
            'basis', p.basis, 'set_by', p.set_by, 'set_at', p.set_at)
            order by p.document_name, p.page, p.id)
          from public.takeoff_level_plans p where p.level_id = l.id and p.tenant_id = l.tenant_id), '[]'::jsonb))
        order by l.building, l.rank)
      from public.takeoff_building_levels l where l.tenant_id = s.tenant_id and l.project_id = s.project_id), '[]'::jsonb))
  from public.takeoff_level_stacks s
  where s.tenant_id = p_tenant_id and s.project_id = p_project_id
$$;
revoke all on function private.takeoff_level_stack_json(uuid, uuid) from public, anon, authenticated, service_role;

-- The application server records what it has just read, for one member and one affaire, for two hours. Service role
-- only: a member's session can record nothing.
create function public.record_takeoff_level_reading_proposal(
  p_tenant_id uuid,
  p_actor_id uuid,
  p_project_id uuid,
  p_items jsonb,
  p_sheets jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  recorded private.takeoff_level_reading_proposals%rowtype;
begin
  if p_tenant_id is null or p_actor_id is null or p_project_id is null
    or not private.takeoff_level_proposal_ok(p_items, p_sheets) then
    raise exception 'TAKEOFF_LEVEL_PROPOSAL_INVALID' using errcode = '22023';
  end if;
  -- The affaire first, as the writer and a deletion take it.
  perform 1 from public.estimate_projects p where p.id = p_project_id and p.tenant_id = p_tenant_id for key share;
  if not found then
    raise exception 'TAKEOFF_LEVEL_STACK_NOT_FOUND' using errcode = 'P0002';
  end if;
  -- What can no longer serve leaves: the affaire's expired proposals, whoever read them, skipping those another call
  -- is removing.
  delete from private.takeoff_level_reading_proposals r
  where r.id in (
    select spent.id from private.takeoff_level_reading_proposals spent
    where spent.tenant_id = p_tenant_id and spent.project_id = p_project_id
      and spent.expires_at <= pg_catalog.clock_timestamp()
    order by spent.id
    for update skip locked);
  insert into private.takeoff_level_reading_proposals (tenant_id, project_id, actor_id, created_at, expires_at, items, sheets)
  values (p_tenant_id, p_project_id, p_actor_id, pg_catalog.clock_timestamp(),
    pg_catalog.clock_timestamp() + interval '2 hours', p_items, p_sheets)
  returning * into recorded;
  return pg_catalog.jsonb_build_object('id', recorded.id, 'expires_at', recorded.expires_at);
end;
$$;
revoke all on function public.record_takeoff_level_reading_proposal(uuid, uuid, uuid, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.record_takeoff_level_reading_proposal(uuid, uuid, uuid, jsonb, jsonb) to service_role;

-- The only writer, under the member's session. In this order: the payload is checked whole (nothing is deleted for a
-- malformed one); the member's right to write the affaire; the affaire's row (key share: its deletion locks it first,
-- then cascades to the stack); the right again; the stack's row, created at generation 1 when the member expected 0,
-- else compared with the generation they saw and moved one on; the right a last time before the first write. Then the
-- levels absent from the payload are deleted, each level is updated by its id (kept across a rename or a move) or
-- inserted, and its plan pages are set. A reading is kept only when it is the stored one of the same level id or an
-- item of the member's unexpired proposal named here; a reading whose proof matches but whose label, building or
-- values were edited is stored as a typed value with its drawing as reference; any other reading is refused, and so is
-- one line read kept as the reading of two levels. A save that keeps only stored readings names no proposal. A plan
-- page (a link, or the sheet a
-- typed value names) is accepted only when the proposal saw it or the stack links it before this save. An unchanged
-- level or link keeps its author and date.
create function public.save_takeoff_level_stack(
  p_project_id uuid,
  p_expected_revision integer,
  p_levels jsonb,
  p_proposal_id uuid default null
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  tenant uuid := (select public.current_tenant_id());
  stack public.takeoff_level_stacks%rowtype;
  proposal private.takeoff_level_reading_proposals%rowtype;
  existing public.takeoff_building_levels%rowtype;
  entry jsonb;
  proof jsonb;
  link jsonb;
  item jsonb;
  sheet jsonb;
  stored_link public.takeoff_level_plans%rowtype;
  saved_id uuid;
  final_source text;
  altitude numeric;
  datum text;
  ref_kind text;
  ref_source uuid;
  ref_hash text;
  ref_page integer;
  ref_text text;
  ref_name text;
  changed boolean;
  -- The lines read kept as a reading by this save: one line proves one level.
  used_proofs text[] := '{}';
  proof_key text;
  -- The pages the server saw: the proposal's, then those the stack links before this save.
  pages jsonb;
begin
  if actor is null or tenant is null then
    raise exception 'TAKEOFF_LEVEL_STACK_FORBIDDEN' using errcode = '42501';
  end if;
  if p_project_id is null or p_expected_revision is null or p_expected_revision < 0
    or not private.takeoff_level_stack_payload_ok(p_levels) then
    raise exception 'TAKEOFF_LEVEL_STACK_INVALID' using errcode = '22023';
  end if;
  if not private.can_access_takeoff_scope(tenant, p_project_id, null, true) then
    raise exception 'TAKEOFF_LEVEL_STACK_FORBIDDEN' using errcode = '42501';
  end if;
  -- The affaire first: its deletion locks it, then cascades to the stack.
  perform 1 from public.estimate_projects p where p.id = p_project_id and p.tenant_id = tenant for key share;
  if not found then
    raise exception 'TAKEOFF_LEVEL_STACK_NOT_FOUND' using errcode = 'P0002';
  end if;
  -- The right again, on the affaire as it is now: an archive or a reassignment may have committed during the wait.
  if not private.can_access_takeoff_scope(tenant, p_project_id, null, true) then
    raise exception 'TAKEOFF_LEVEL_STACK_FORBIDDEN' using errcode = '42501';
  end if;
  -- Then the stack: compared and moved one generation on under its row lock. Two first saves both expecting 0: the
  -- second waits on the first's insert and finds it there.
  select * into stack from public.takeoff_level_stacks s where s.tenant_id = tenant and s.project_id = p_project_id for update;
  if not found then
    if p_expected_revision <> 0 then
      raise exception 'TAKEOFF_LEVEL_STACK_CONFLICT' using errcode = '40001';
    end if;
    insert into public.takeoff_level_stacks (tenant_id, project_id, revision, created_by, updated_by)
    values (tenant, p_project_id, 1, actor, actor)
    on conflict on constraint takeoff_level_stacks_pkey do nothing
    returning * into stack;
    if stack.tenant_id is null then
      raise exception 'TAKEOFF_LEVEL_STACK_CONFLICT' using errcode = '40001';
    end if;
  else
    if stack.revision <> p_expected_revision then
      raise exception 'TAKEOFF_LEVEL_STACK_CONFLICT' using errcode = '40001';
    end if;
    update public.takeoff_level_stacks s set revision = s.revision + 1, updated_by = actor, updated_at = now()
    where s.tenant_id = tenant and s.project_id = p_project_id
    returning * into stack;
  end if;
  -- The right a last time, after the last wait and before the first write of a level.
  if not private.can_access_takeoff_scope(tenant, p_project_id, null, true) then
    raise exception 'TAKEOFF_LEVEL_STACK_FORBIDDEN' using errcode = '42501';
  end if;
  if p_proposal_id is not null then
    select * into proposal from private.takeoff_level_reading_proposals r
    where r.id = p_proposal_id and r.tenant_id = tenant and r.project_id = p_project_id and r.actor_id = actor
      and r.expires_at > pg_catalog.clock_timestamp();
    if not found then
      raise exception 'TAKEOFF_LEVEL_PROPOSAL_EXPIRED' using errcode = '42501';
    end if;
  end if;
  -- A level named by its id is a level of this affaire.
  if exists (select 1 from pg_catalog.jsonb_array_elements(p_levels) e
      where coalesce(e -> 'id', 'null'::jsonb) <> 'null'::jsonb
        and not exists (select 1 from public.takeoff_building_levels l
          where l.id = (e ->> 'id')::uuid and l.tenant_id = tenant and l.project_id = p_project_id)) then
    raise exception 'TAKEOFF_LEVEL_STACK_INVALID' using errcode = '22023';
  end if;

  select coalesce(proposal.sheets, '[]'::jsonb) || coalesce(pg_catalog.jsonb_agg(distinct pg_catalog.jsonb_build_object(
      'source_kind', p.source_kind, 'source_id', p.source_id, 'content_hash', p.content_hash, 'page', p.page,
      'document_name', p.document_name, 'plan_revision', p.plan_revision)), '[]'::jsonb)
  into pages
  from public.takeoff_level_plans p where p.tenant_id = tenant and p.project_id = p_project_id;

  delete from public.takeoff_building_levels l
  where l.tenant_id = tenant and l.project_id = p_project_id
    and l.id not in (select (e ->> 'id')::uuid from pg_catalog.jsonb_array_elements(p_levels) e
      where coalesce(e -> 'id', 'null'::jsonb) <> 'null'::jsonb);

  for entry in select value from pg_catalog.jsonb_array_elements(p_levels) loop
    existing := null;
    if coalesce(entry -> 'id', 'null'::jsonb) <> 'null'::jsonb then
      select * into existing from public.takeoff_building_levels l
      where l.id = (entry ->> 'id')::uuid and l.tenant_id = tenant and l.project_id = p_project_id;
    end if;
    final_source := entry ->> 'altitude_source';
    altitude := private.takeoff_level_json_altitude(entry -> 'altitude_m');
    datum := entry ->> 'altitude_datum';
    proof := coalesce(entry -> 'proof', 'null'::jsonb);
    ref_kind := null; ref_source := null; ref_hash := null; ref_page := null; ref_text := null; ref_name := null;

    if final_source = 'reading' then
      ref_kind := proof ->> 'source_kind';
      ref_source := (proof ->> 'source_id')::uuid;
      ref_hash := proof ->> 'content_hash';
      ref_page := (proof ->> 'page')::integer;
      ref_text := proof ->> 'text';
      item := null;
      if existing.id is not null and existing.altitude_source = 'reading'
        and (existing.proof_source_kind, existing.proof_source_id, existing.proof_content_hash, existing.proof_page,
          existing.proof_text) = (ref_kind, ref_source, ref_hash, ref_page, ref_text) then
        -- The stored reading: kept as stored when its values are unchanged.
        ref_name := existing.proof_document_name;
        if existing.level <> entry ->> 'level' or existing.building <> entry ->> 'building' or existing.altitude_m <> altitude
          or existing.altitude_nature <> entry ->> 'altitude_nature' or existing.altitude_datum is distinct from datum then
          final_source := 'value';
        end if;
      else
        select i into item from pg_catalog.jsonb_array_elements(coalesce(proposal.items, '[]'::jsonb)) i
        where i ->> 'source_kind' = ref_kind and (i ->> 'source_id')::uuid = ref_source and i ->> 'content_hash' = ref_hash
          and (i ->> 'page')::integer = ref_page and i ->> 'text' = ref_text
        order by (i ->> 'level' = entry ->> 'level' and (i ->> 'altitude_m')::numeric = altitude
          and i ->> 'altitude_nature' = entry ->> 'altitude_nature' and i ->> 'altitude_datum' is not distinct from datum) desc
        limit 1;
        if item is null then
          raise exception 'TAKEOFF_LEVEL_READING_NOT_ATTESTED' using errcode = '42501';
        end if;
        ref_name := item ->> 'document_name';
        if item ->> 'level' <> entry ->> 'level' or (item ->> 'altitude_m')::numeric <> altitude
          or item ->> 'altitude_nature' <> entry ->> 'altitude_nature' or item ->> 'altitude_datum' is distinct from datum then
          final_source := 'value';
        end if;
      end if;
      -- An edited reading: a typed value, the sheet it was read on kept as its reference.
      if final_source = 'value' then
        ref_hash := null;
        ref_text := null;
      else
        proof_key := pg_catalog.concat_ws('|', ref_kind, ref_source, ref_hash, ref_page, pg_catalog.md5(ref_text));
        if proof_key = any (used_proofs) then
          raise exception 'TAKEOFF_LEVEL_READING_REUSED' using errcode = '22023';
        end if;
        used_proofs := used_proofs || proof_key;
      end if;
    elsif final_source = 'value' and proof <> 'null'::jsonb then
      ref_name := proof ->> 'document_name';
      if proof ? 'source_kind' then
        ref_kind := proof ->> 'source_kind';
        ref_source := (proof ->> 'source_id')::uuid;
        ref_page := (proof ->> 'page')::integer;
        if existing.id is not null and (existing.proof_source_kind, existing.proof_source_id) = (ref_kind, ref_source)
          and existing.proof_page is not distinct from ref_page then
          ref_name := existing.proof_document_name;
        else
          -- A sheet the member names must be one the server saw (any page of it when none is named).
          select s into sheet from pg_catalog.jsonb_array_elements(pages) s
          where s ->> 'source_kind' = ref_kind and (s ->> 'source_id')::uuid = ref_source
            and (ref_page is null or (s ->> 'page')::integer = ref_page)
          limit 1;
          if sheet is null then
            raise exception 'TAKEOFF_LEVEL_PLAN_NOT_READ' using errcode = '42501';
          end if;
          ref_name := sheet ->> 'document_name';
          sheet := null;
        end if;
      end if;
    end if;

    changed := existing.id is null
      or (existing.building, existing.level, existing.altitude_nature, existing.altitude_source)
        is distinct from (entry ->> 'building', entry ->> 'level', entry ->> 'altitude_nature', final_source)
      or (existing.altitude_m, existing.altitude_datum) is distinct from (altitude, datum)
      or (existing.proof_source_kind, existing.proof_source_id, existing.proof_content_hash, existing.proof_page,
        existing.proof_text, existing.proof_document_name) is distinct from (ref_kind, ref_source, ref_hash, ref_page, ref_text, ref_name);

    if existing.id is null then
      insert into public.takeoff_building_levels (tenant_id, project_id, building, level, rank, altitude_m, altitude_nature,
        altitude_datum, altitude_source, proof_source_kind, proof_source_id, proof_content_hash, proof_page, proof_text,
        proof_document_name, set_by, set_at)
      values (tenant, p_project_id, entry ->> 'building', entry ->> 'level', (entry ->> 'rank')::integer, altitude,
        entry ->> 'altitude_nature', datum, final_source, ref_kind, ref_source, ref_hash, ref_page, ref_text, ref_name, actor, now())
      returning id into saved_id;
    else
      saved_id := existing.id;
      update public.takeoff_building_levels l set building = entry ->> 'building', level = entry ->> 'level',
        rank = (entry ->> 'rank')::integer, altitude_m = altitude, altitude_nature = entry ->> 'altitude_nature',
        altitude_datum = datum, altitude_source = final_source, proof_source_kind = ref_kind, proof_source_id = ref_source,
        proof_content_hash = ref_hash, proof_page = ref_page, proof_text = ref_text, proof_document_name = ref_name,
        set_by = case when changed then actor else l.set_by end,
        set_at = case when changed then now() else l.set_at end,
        updated_at = case when changed or l.rank <> (entry ->> 'rank')::integer then now() else l.updated_at end
      where l.id = existing.id;
    end if;

    -- Its plan pages: those no longer named leave, an unchanged one keeps its author and date.
    delete from public.takeoff_level_plans p
    where p.level_id = saved_id and p.tenant_id = tenant and p.project_id = p_project_id
      and not exists (select 1 from pg_catalog.jsonb_array_elements(entry -> 'plans') l
        where l ->> 'source_kind' = p.source_kind and (l ->> 'source_id')::uuid = p.source_id
          and l ->> 'content_hash' = p.content_hash and (l ->> 'page')::integer = p.page);
    for link in select value from pg_catalog.jsonb_array_elements(entry -> 'plans') loop
      stored_link := null;
      select * into stored_link from public.takeoff_level_plans p
      where p.level_id = saved_id and p.tenant_id = tenant and p.project_id = p_project_id
        and p.source_kind = link ->> 'source_kind' and p.source_id = (link ->> 'source_id')::uuid
        and p.content_hash = link ->> 'content_hash' and p.page = (link ->> 'page')::integer;
      if stored_link.id is not null then
        if (stored_link.zone, stored_link.basis) is distinct from (link ->> 'zone', link ->> 'basis') then
          update public.takeoff_level_plans p set zone = link ->> 'zone', basis = link ->> 'basis', set_by = actor, set_at = now()
          where p.id = stored_link.id;
        end if;
      else
        sheet := null;
        select s into sheet from pg_catalog.jsonb_array_elements(pages) s
        where s ->> 'source_kind' = link ->> 'source_kind' and (s ->> 'source_id')::uuid = (link ->> 'source_id')::uuid
          and s ->> 'content_hash' = link ->> 'content_hash' and (s ->> 'page')::integer = (link ->> 'page')::integer
        limit 1;
        if sheet is null then
          raise exception 'TAKEOFF_LEVEL_PLAN_NOT_READ' using errcode = '42501';
        end if;
        insert into public.takeoff_level_plans (tenant_id, project_id, level_id, source_kind, source_id, content_hash, page,
          document_name, plan_revision, zone, basis, set_by, set_at)
        values (tenant, p_project_id, saved_id, link ->> 'source_kind', (link ->> 'source_id')::uuid, link ->> 'content_hash',
          (link ->> 'page')::integer, sheet ->> 'document_name', sheet ->> 'plan_revision', link ->> 'zone', link ->> 'basis',
          actor, now());
      end if;
    end loop;
  end loop;

  return private.takeoff_level_stack_json(tenant, p_project_id);
end;
$$;
revoke all on function public.save_takeoff_level_stack(uuid, integer, jsonb, uuid) from public, anon, service_role;
grant execute on function public.save_takeoff_level_stack(uuid, integer, jsonb, uuid) to authenticated;

commit;
