-- The « Liaisons verticales » rubric of an affaire (lot 2a of the vertical links): the vertical networks of the building
-- (waste and rain water columns, risers, dry risers) a member declares by hand, grouped by technical shaft, each placed
-- between the levels validated at the cadrage (20261208225734_takeoff_level_stacks.sql).
--
-- One register per affaire (public.takeoff_vertical_registers): the rubric's generation, kept when the rubric becomes
-- empty so that a generation is never reused. Its shafts (public.takeoff_vertical_shafts, « GT n »), its verticals
-- (public.takeoff_verticals, named NATURE.NUMBER, in a shaft or not), and the runs of each vertical
-- (public.takeoff_vertical_runs, a tronçon of constant material and diameter, from the bottom up). A run's ends name
-- levels of the stack; each end is never chosen (no level, no label), linked (the level and its label read by the
-- server at the save) or removed (the level left the stack: no level, its label kept). No height, length or slab count
-- is stored: the application computes them from the levels as they are now.
--
-- What the previous application versions see: their stack save (save_takeoff_level_stack) still works unchanged; once
-- runs exist, a level it deletes also detaches the runs that name it (the run keeps the level's label). No existing
-- table, column, constraint, policy, grant or function changes; deleting an affaire also deletes its register, shafts,
-- verticals and runs (cascades from estimate_projects, run as the owner). Locks of this migration: estimate_projects and
-- takeoff_building_levels (the two foreign-key targets that exist already) in SHARE ROW EXCLUSIVE mode, taken first and
-- without waiting, held for the DDL of this short transaction only: they block writes to affaires and levels for that
-- time, not their reads. Nothing is copied or backfilled.
-- Requires 20261120204437_takeoff_jobs_by_affaire.sql (private.can_access_takeoff_scope) and
-- 20261208225734_takeoff_level_stacks.sql (the levels and the private JSON shape helpers).
begin;

set local lock_timeout = '5s';

lock table public.estimate_projects, public.takeoff_building_levels in share row exclusive mode nowait;

create table public.takeoff_vertical_registers (
  tenant_id uuid not null,
  project_id uuid not null,
  -- The generation: 1 at the first save, one more at each save. A save names the one it saw.
  revision integer not null check (revision >= 1),
  created_by uuid not null,
  created_at timestamptz not null default now(),
  updated_by uuid not null,
  updated_at timestamptz not null default now(),
  constraint takeoff_vertical_registers_pkey primary key (tenant_id, project_id),
  constraint takeoff_vertical_registers_project_fkey foreign key (project_id, tenant_id)
    references public.estimate_projects(id, tenant_id) on delete cascade
);

create table public.takeoff_vertical_shafts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  project_id uuid not null,
  -- « GT n ».
  number integer not null check (number between 1 and 999),
  label text check (label is null or (label = btrim(label) and char_length(label) between 1 and 60 and label !~ '[[:cntrl:]]')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint takeoff_vertical_shafts_scope_key unique (id, tenant_id, project_id),
  -- Deferred: two shafts swap their numbers in one save.
  constraint takeoff_vertical_shafts_number_key unique (tenant_id, project_id, number) deferrable initially deferred,
  constraint takeoff_vertical_shafts_register_fkey foreign key (tenant_id, project_id)
    references public.takeoff_vertical_registers(tenant_id, project_id) on delete cascade
);

create table public.takeoff_verticals (
  -- Stable across saves: later lots reference a vertical by its id.
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  project_id uuid not null,
  -- A code (EU, EP, CS, or one the base list does not know); its label lives in the application.
  nature text not null check (nature ~ '^[A-Z][A-Z0-9]{0,7}$'),
  -- Digits as the application proposes them, or a mark printed on the plan (B1).
  number text not null check (number ~ '^[A-Z0-9]{1,6}$'),
  shaft_id uuid,
  -- Display order, from 0.
  rank integer not null check (rank >= 0),
  note text check (note is null or (note = btrim(note) and char_length(note) between 1 and 120 and note !~ '[[:cntrl:]]')),
  -- The member whose save last changed the vertical or one of its runs, and when.
  set_by uuid not null,
  set_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint takeoff_verticals_scope_key unique (id, tenant_id, project_id),
  -- Deferred: two verticals swap their names or their places in one save.
  constraint takeoff_verticals_name_key unique (tenant_id, project_id, nature, number) deferrable initially deferred,
  constraint takeoff_verticals_rank_key unique (tenant_id, project_id, rank) deferrable initially deferred,
  constraint takeoff_verticals_register_fkey foreign key (tenant_id, project_id)
    references public.takeoff_vertical_registers(tenant_id, project_id) on delete cascade,
  constraint takeoff_verticals_shaft_fkey foreign key (shaft_id, tenant_id, project_id)
    references public.takeoff_vertical_shafts(id, tenant_id, project_id) on delete set null (shaft_id)
);
create index takeoff_verticals_shaft_idx on public.takeoff_verticals (shaft_id, tenant_id, project_id)
  where shaft_id is not null;

create table public.takeoff_vertical_runs (
  -- Stable across saves: a run edited keeps its id, and its sibling runs keep theirs (and their removed-level labels).
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  project_id uuid not null,
  vertical_id uuid not null,
  -- From the bottom up, from 0.
  position integer not null check (position >= 0),
  bottom_level_id uuid,
  top_level_id uuid,
  -- The level's label read by the server at the save; kept when the level leaves the stack.
  bottom_level_label text check (bottom_level_label is null or (bottom_level_label = btrim(bottom_level_label)
    and char_length(bottom_level_label) between 1 and 40 and bottom_level_label !~ '[[:cntrl:]]')),
  top_level_label text check (top_level_label is null or (top_level_label = btrim(top_level_label)
    and char_length(top_level_label) between 1 and 40 and top_level_label !~ '[[:cntrl:]]')),
  -- Ticked by default: the run goes through the slab of its upper level.
  crosses_top_slab boolean not null default true,
  -- Typed by the member: replaces the difference of the two altitudes.
  typed_height_m numeric(7,2) check (typed_height_m > 0 and typed_height_m <= 999),
  -- A length added to the run (roof outlet, foot of column), with its note.
  extra_length_m numeric(7,2) not null default 0 check (extra_length_m between 0 and 999),
  extra_note text check (extra_note is null or (extra_note = btrim(extra_note) and char_length(extra_note) between 1 and 120
    and extra_note !~ '[[:cntrl:]]')),
  -- Free text, as the poste qualifiers.
  material text check (material is null or (material = btrim(material) and char_length(material) between 1 and 60
    and material !~ '[[:cntrl:]]')),
  diameter text check (diameter is null or (diameter = btrim(diameter) and char_length(diameter) between 1 and 20
    and diameter !~ '[[:cntrl:]]')),
  constraint takeoff_vertical_runs_bottom_label check (bottom_level_id is null or bottom_level_label is not null),
  constraint takeoff_vertical_runs_top_label check (top_level_id is null or top_level_label is not null),
  constraint takeoff_vertical_runs_distinct_levels check (bottom_level_id is null or top_level_id is null
    or bottom_level_id <> top_level_id),
  -- Deferred: two runs swap their places in one save.
  constraint takeoff_vertical_runs_position_key unique (vertical_id, position) deferrable initially deferred,
  constraint takeoff_vertical_runs_vertical_fkey foreign key (vertical_id, tenant_id, project_id)
    references public.takeoff_verticals(id, tenant_id, project_id) on delete cascade,
  -- A level deleted from the stack detaches the run's end only; the label stays.
  constraint takeoff_vertical_runs_bottom_level_fkey foreign key (bottom_level_id, tenant_id, project_id)
    references public.takeoff_building_levels(id, tenant_id, project_id) on delete set null (bottom_level_id),
  constraint takeoff_vertical_runs_top_level_fkey foreign key (top_level_id, tenant_id, project_id)
    references public.takeoff_building_levels(id, tenant_id, project_id) on delete set null (top_level_id)
);
create index takeoff_vertical_runs_bottom_level_idx on public.takeoff_vertical_runs (bottom_level_id, tenant_id, project_id)
  where bottom_level_id is not null;
create index takeoff_vertical_runs_top_level_idx on public.takeoff_vertical_runs (top_level_id, tenant_id, project_id)
  where top_level_id is not null;

-- Direct writes. Only the writer below (as the owner) writes these tables. The service role keeps its table rights, as on
-- every public table (security-invariants.test.sql), but its direct write is refused: it would bypass the writer and its
-- generation. A cascade or a level's set-null runs as the owner and passes.
create function private.refuse_takeoff_vertical_direct_write()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if current_user = 'service_role' then
    raise exception 'TAKEOFF_VERTICAL_REGISTER_WRITER_REQUIRED' using errcode = '42501';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke all on function private.refuse_takeoff_vertical_direct_write() from public, anon, authenticated, service_role;

do $$
declare
  relation text;
begin
  foreach relation in array array['takeoff_vertical_registers', 'takeoff_vertical_shafts', 'takeoff_verticals',
    'takeoff_vertical_runs']
  loop
    execute format('alter table public.%I enable row level security', relation);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', relation);
    execute format('grant select on public.%I to authenticated', relation);
    execute format('grant select, insert, update, delete on public.%I to service_role', relation);
    execute format('create trigger %I before insert or update or delete on public.%I for each row execute function '
      || 'private.refuse_takeoff_vertical_direct_write()', relation || '_writer', relation);
    -- Read as the affaire is read, in the tenant the member works in now.
    execute format('create policy %I on public.%I for select to authenticated using '
      || '((select private.can_access_takeoff_scope(tenant_id, project_id, null, false)))', relation || '_reader_select',
      relation);
  end loop;
end;
$$;

-- A length in metres: within the bounds, at most two decimals; else null. Never raises.
create function private.takeoff_vertical_json_metres(p_value jsonb, p_min numeric, p_max numeric)
returns numeric language plpgsql immutable set search_path = '' as $$
declare
  v numeric;
begin
  if p_value is null or pg_catalog.jsonb_typeof(p_value) <> 'number' then
    return null;
  end if;
  v := (p_value #>> '{}')::numeric;
  if v < p_min or v > p_max or v <> pg_catalog.round(v, 2) then
    return null;
  end if;
  return v;
end;
$$;

-- An optional value: absent or JSON null.
create function private.takeoff_vertical_json_absent(p_value jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_value, 'null'::jsonb) = 'null'::jsonb
$$;

-- The rubric a member sends, checked whole before anything is read or written: shafts by number, verticals with their
-- runs, bounds, distinct ids, numbers and names. Returns false for a malformed value; never raises.
create function private.takeoff_vertical_payload_ok(p_shafts jsonb, p_verticals jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  shaft jsonb;
  vertical jsonb;
  run jsonb;
  runs integer := 0;
begin
  if p_shafts is null or p_verticals is null or pg_catalog.jsonb_typeof(p_shafts) <> 'array'
    or pg_catalog.jsonb_typeof(p_verticals) <> 'array'
    or pg_catalog.jsonb_array_length(p_shafts) > 200 or pg_catalog.jsonb_array_length(p_verticals) > 400 then
    return false;
  end if;
  for shaft in select value from pg_catalog.jsonb_array_elements(p_shafts) loop
    if not private.takeoff_level_json_keys_ok(shaft, array['id', 'number', 'label'])
      or (not private.takeoff_vertical_json_absent(shaft -> 'id') and private.takeoff_level_json_uuid(shaft -> 'id') is null)
      or private.takeoff_level_json_integer(shaft -> 'number', 1, 999) is null
      or (not private.takeoff_vertical_json_absent(shaft -> 'label')
        and private.takeoff_level_json_text(shaft -> 'label', 1, 60) is null) then
      return false;
    end if;
  end loop;
  for vertical in select value from pg_catalog.jsonb_array_elements(p_verticals) loop
    if not private.takeoff_level_json_keys_ok(vertical, array['id', 'nature', 'number', 'shaft', 'note', 'runs'])
      or (not private.takeoff_vertical_json_absent(vertical -> 'id')
        and private.takeoff_level_json_uuid(vertical -> 'id') is null)
      or pg_catalog.jsonb_typeof(vertical -> 'nature') is distinct from 'string'
      or not coalesce((vertical ->> 'nature') ~ '^[A-Z][A-Z0-9]{0,7}$', false)
      or pg_catalog.jsonb_typeof(vertical -> 'number') is distinct from 'string'
      or not coalesce((vertical ->> 'number') ~ '^[A-Z0-9]{1,6}$', false)
      -- A vertical names its shaft by the shaft's number, one of the payload's.
      or (not private.takeoff_vertical_json_absent(vertical -> 'shaft')
        and (private.takeoff_level_json_integer(vertical -> 'shaft', 1, 999) is null
          or not exists (select 1 from pg_catalog.jsonb_array_elements(p_shafts) s
            where private.takeoff_level_json_integer(s -> 'number', 1, 999)
              = private.takeoff_level_json_integer(vertical -> 'shaft', 1, 999))))
      or (not private.takeoff_vertical_json_absent(vertical -> 'note')
        and private.takeoff_level_json_text(vertical -> 'note', 1, 120) is null)
      or pg_catalog.jsonb_typeof(vertical -> 'runs') is distinct from 'array'
      or pg_catalog.jsonb_array_length(vertical -> 'runs') > 12 then
      return false;
    end if;
    for run in select value from pg_catalog.jsonb_array_elements(vertical -> 'runs') loop
      runs := runs + 1;
      if runs > 1200
        or not private.takeoff_level_json_keys_ok(run, array['id', 'bottom_level_id', 'bottom_removed', 'top_level_id',
          'top_removed', 'crosses_top_slab', 'typed_height_m', 'extra_length_m', 'extra_note', 'material', 'diameter'])
        or (not private.takeoff_vertical_json_absent(run -> 'id') and private.takeoff_level_json_uuid(run -> 'id') is null)
        or (not private.takeoff_vertical_json_absent(run -> 'bottom_level_id')
          and private.takeoff_level_json_uuid(run -> 'bottom_level_id') is null)
        or (not private.takeoff_vertical_json_absent(run -> 'top_level_id')
          and private.takeoff_level_json_uuid(run -> 'top_level_id') is null)
        -- « Keep the removed level's label »: an end without a level.
        or (run ? 'bottom_removed' and pg_catalog.jsonb_typeof(run -> 'bottom_removed') <> 'boolean')
        or (run ? 'top_removed' and pg_catalog.jsonb_typeof(run -> 'top_removed') <> 'boolean')
        or (run -> 'bottom_removed' = 'true'::jsonb and not private.takeoff_vertical_json_absent(run -> 'bottom_level_id'))
        or (run -> 'top_removed' = 'true'::jsonb and not private.takeoff_vertical_json_absent(run -> 'top_level_id'))
        or private.takeoff_level_json_uuid(run -> 'bottom_level_id') = private.takeoff_level_json_uuid(run -> 'top_level_id')
        or pg_catalog.jsonb_typeof(run -> 'crosses_top_slab') is distinct from 'boolean'
        or (not private.takeoff_vertical_json_absent(run -> 'typed_height_m')
          and private.takeoff_vertical_json_metres(run -> 'typed_height_m', 0.01, 999) is null)
        or private.takeoff_vertical_json_metres(run -> 'extra_length_m', 0, 999) is null
        or (not private.takeoff_vertical_json_absent(run -> 'extra_note')
          and private.takeoff_level_json_text(run -> 'extra_note', 1, 120) is null)
        or (not private.takeoff_vertical_json_absent(run -> 'material')
          and private.takeoff_level_json_text(run -> 'material', 1, 60) is null)
        or (not private.takeoff_vertical_json_absent(run -> 'diameter')
          and private.takeoff_level_json_text(run -> 'diameter', 1, 20) is null) then
        return false;
      end if;
    end loop;
  end loop;
  -- Across the payload: shaft ids and numbers distinct, vertical ids and names distinct, run ids distinct.
  if (select count(*) from pg_catalog.jsonb_array_elements(p_shafts) s where not private.takeoff_vertical_json_absent(s -> 'id'))
      <> (select count(distinct private.takeoff_level_json_uuid(s -> 'id')) from pg_catalog.jsonb_array_elements(p_shafts) s)
    or (select count(distinct private.takeoff_level_json_integer(s -> 'number', 1, 999))
      from pg_catalog.jsonb_array_elements(p_shafts) s) <> pg_catalog.jsonb_array_length(p_shafts)
    or (select count(*) from pg_catalog.jsonb_array_elements(p_verticals) v where not private.takeoff_vertical_json_absent(v -> 'id'))
      <> (select count(distinct private.takeoff_level_json_uuid(v -> 'id')) from pg_catalog.jsonb_array_elements(p_verticals) v)
    or (select count(distinct (v ->> 'nature', v ->> 'number')) from pg_catalog.jsonb_array_elements(p_verticals) v)
      <> pg_catalog.jsonb_array_length(p_verticals)
    or (select count(*) from pg_catalog.jsonb_array_elements(p_verticals) v
        cross join pg_catalog.jsonb_array_elements(v -> 'runs') r where not private.takeoff_vertical_json_absent(r -> 'id'))
      <> (select count(distinct private.takeoff_level_json_uuid(r -> 'id')) from pg_catalog.jsonb_array_elements(p_verticals) v
        cross join pg_catalog.jsonb_array_elements(v -> 'runs') r) then
    return false;
  end if;
  return true;
end;
$$;

-- The route of a vertical as the levels are now: its known ends lie in one building, each run goes up (bottom rank below
-- top rank), and in position order a run ends at or below the start of the next (a shared level is valid).
create function private.takeoff_vertical_route_ok(p_tenant_id uuid, p_project_id uuid, p_runs jsonb)
returns boolean language sql stable set search_path = '' as $$
  with ends as (
    select r.ord, e.side, l.building, l.rank
    from pg_catalog.jsonb_array_elements(p_runs) with ordinality as r(run, ord)
    cross join lateral (values (0, r.run -> 'bottom_level_id'), (1, r.run -> 'top_level_id')) as e(side, level)
    join public.takeoff_building_levels l on l.id = private.takeoff_level_json_uuid(e.level)
      and l.tenant_id = p_tenant_id and l.project_id = p_project_id
  ), ordered as (
    select ord, rank, pg_catalog.lag(ord) over w as previous_ord, pg_catalog.lag(rank) over w as previous_rank
    from ends window w as (order by ord, side)
  )
  select (select count(distinct building) from ends) <= 1
    and not exists (select 1 from ordered where previous_rank is not null
      and (rank < previous_rank or (rank = previous_rank and previous_ord = ord)))
$$;

revoke all on function private.takeoff_vertical_json_metres(jsonb, numeric, numeric),
  private.takeoff_vertical_json_absent(jsonb), private.takeoff_vertical_payload_ok(jsonb, jsonb),
  private.takeoff_vertical_route_ok(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;

-- The reader: the whole rubric of the affaire in the member's active tenant, as one JSON object read from one snapshot
-- (one statement): the register's generation and the level stack's (0 when either has never been saved), the stack's
-- levels (heights are computed from them), every shaft, vertical and run in order. Security invoker: the rows are those
-- the member's row security lets them read. A flat read through the Data API stops at 1,000 rows; this one does not, so a
-- rubric saved back from it is never one cut short.
create function public.read_takeoff_vertical_register(p_project_id uuid)
returns jsonb language sql stable security invoker set search_path = '' as $$
  with scope as (select (select public.current_tenant_id()) as tenant_id, p_project_id as project_id)
  select pg_catalog.jsonb_build_object(
    'revision', coalesce((select r.revision from public.takeoff_vertical_registers r, scope
      where r.tenant_id = scope.tenant_id and r.project_id = scope.project_id), 0),
    'stack_revision', coalesce((select s.revision from public.takeoff_level_stacks s, scope
      where s.tenant_id = scope.tenant_id and s.project_id = scope.project_id), 0),
    'levels', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', l.id, 'building', l.building, 'level', l.level, 'rank', l.rank, 'altitude_m', l.altitude_m,
        'altitude_nature', l.altitude_nature, 'altitude_datum', l.altitude_datum) order by l.building, l.rank)
      from public.takeoff_building_levels l, scope
      where l.tenant_id = scope.tenant_id and l.project_id = scope.project_id), '[]'::jsonb),
    'shafts', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', t.id, 'number', t.number, 'label', t.label) order by t.number)
      from public.takeoff_vertical_shafts t, scope
      where t.tenant_id = scope.tenant_id and t.project_id = scope.project_id), '[]'::jsonb),
    'verticals', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
        'id', v.id, 'nature', v.nature, 'number', v.number, 'shaft_id', v.shaft_id, 'rank', v.rank, 'note', v.note,
        'set_by', v.set_by, 'set_at', v.set_at,
        'runs', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
            'id', x.id, 'position', x.position, 'bottom_level_id', x.bottom_level_id,
            'bottom_level_label', x.bottom_level_label, 'top_level_id', x.top_level_id, 'top_level_label', x.top_level_label,
            'crosses_top_slab', x.crosses_top_slab, 'typed_height_m', x.typed_height_m, 'extra_length_m', x.extra_length_m,
            'extra_note', x.extra_note, 'material', x.material, 'diameter', x.diameter) order by x.position)
          from public.takeoff_vertical_runs x
          where x.vertical_id = v.id and x.tenant_id = v.tenant_id and x.project_id = v.project_id), '[]'::jsonb))
        order by v.rank)
      from public.takeoff_verticals v, scope
      where v.tenant_id = scope.tenant_id and v.project_id = scope.project_id), '[]'::jsonb))
$$;
revoke all on function public.read_takeoff_vertical_register(uuid) from public, anon, service_role;
grant execute on function public.read_takeoff_vertical_register(uuid) to authenticated;

-- The only writer, under the member's session. In this order: the payload is checked whole (nothing is deleted for a
-- malformed one); the member's right to write the affaire; the affaire's row (key share: its deletion locks it first,
-- then cascades); the right again; the level stack's row when it exists (share: the stack's writer holds it for update
-- during its whole save, so the two saves never interleave on levels or runs); the register's row, created at
-- generation 1 when the member expected 0; the right a last time. Then both generations are compared with those the
-- member saw (either moved: a conflict), every id named is checked (a shaft, vertical, run or level of another affaire,
-- or a run moved to another vertical: refused), and the route of each new or changed vertical is checked against the
-- levels as they are now (a route the stack made invalid may be saved back unchanged). Only then is anything written:
-- the register moves one generation on, the verticals and runs absent from the payload are deleted, shafts, verticals
-- and runs are updated by their ids or inserted, and the shafts absent from the payload are deleted. A level's label is
-- read from the level, never taken from the client; a removed end keeps its label only when the payload says so.
-- A vertical keeps its author and date unless the save changes it or one of its runs.
create function public.save_takeoff_vertical_register(
  p_project_id uuid,
  p_expected_revision integer,
  p_expected_stack_revision integer,
  p_shafts jsonb,
  p_verticals jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  tenant uuid := (select public.current_tenant_id());
  register public.takeoff_vertical_registers%rowtype;
  stack_revision integer;
  created boolean := false;
  shaft jsonb;
  vertical jsonb;
  run jsonb;
  vertical_rank integer;
  run_position integer;
  shaft_ids jsonb := '{}'::jsonb;
  saved_id uuid;
  stored_vertical public.takeoff_verticals%rowtype;
  stored_run public.takeoff_vertical_runs%rowtype;
  shaft_ref uuid;
  bottom_id uuid;
  top_id uuid;
  bottom_label text;
  top_label text;
  typed numeric;
  extra numeric;
  removed integer;
  changed boolean;
  run_changed boolean;
begin
  if actor is null or tenant is null then
    raise exception 'TAKEOFF_VERTICAL_REGISTER_FORBIDDEN' using errcode = '42501';
  end if;
  if p_project_id is null or p_expected_revision is null or p_expected_revision < 0
    or p_expected_stack_revision is null or p_expected_stack_revision < 0
    or not private.takeoff_vertical_payload_ok(p_shafts, p_verticals) then
    raise exception 'TAKEOFF_VERTICAL_REGISTER_INVALID' using errcode = '22023';
  end if;
  if not private.can_access_takeoff_scope(tenant, p_project_id, null, true) then
    raise exception 'TAKEOFF_VERTICAL_REGISTER_FORBIDDEN' using errcode = '42501';
  end if;
  -- The affaire first: its deletion locks it, then cascades to the register and the stack.
  perform 1 from public.estimate_projects p where p.id = p_project_id and p.tenant_id = tenant for key share;
  if not found then
    raise exception 'TAKEOFF_VERTICAL_REGISTER_NOT_FOUND' using errcode = 'P0002';
  end if;
  -- The right again, on the affaire as it is now: an archive or a reassignment may have committed during the wait.
  if not private.can_access_takeoff_scope(tenant, p_project_id, null, true) then
    raise exception 'TAKEOFF_VERTICAL_REGISTER_FORBIDDEN' using errcode = '42501';
  end if;
  -- Then the level stack, read and held as it is: a stack save waits for this one, or this one waits for it and then
  -- finds its generation moved. Without a stack, no level may be named, refused here: the checks below read newer
  -- snapshots, where a first stack committed meanwhile would let a level through unheld.
  select s.revision into stack_revision from public.takeoff_level_stacks s
  where s.tenant_id = tenant and s.project_id = p_project_id for share;
  if not found then
    if exists (select 1 from pg_catalog.jsonb_array_elements(p_verticals) v
        cross join pg_catalog.jsonb_array_elements(v -> 'runs') r
        cross join lateral (values (r -> 'bottom_level_id'), (r -> 'top_level_id')) as e(level)
        where not private.takeoff_vertical_json_absent(e.level)) then
      raise exception 'TAKEOFF_VERTICAL_REGISTER_INVALID' using errcode = '22023';
    end if;
    stack_revision := 0;
  end if;
  -- Then the register: compared and moved one generation on under its row lock. Two first saves both expecting 0: the
  -- second waits on the first's insert and finds it there.
  select * into register from public.takeoff_vertical_registers r
  where r.tenant_id = tenant and r.project_id = p_project_id for update;
  if not found then
    if p_expected_revision <> 0 then
      raise exception 'TAKEOFF_VERTICAL_REGISTER_CONFLICT' using errcode = '40001';
    end if;
    insert into public.takeoff_vertical_registers (tenant_id, project_id, revision, created_by, updated_by)
    values (tenant, p_project_id, 1, actor, actor)
    on conflict on constraint takeoff_vertical_registers_pkey do nothing
    returning * into register;
    if register.tenant_id is null then
      raise exception 'TAKEOFF_VERTICAL_REGISTER_CONFLICT' using errcode = '40001';
    end if;
    created := true;
  elsif register.revision <> p_expected_revision then
    raise exception 'TAKEOFF_VERTICAL_REGISTER_CONFLICT' using errcode = '40001';
  end if;
  -- The right a last time, after the last wait and before the first change of a row.
  if not private.can_access_takeoff_scope(tenant, p_project_id, null, true) then
    raise exception 'TAKEOFF_VERTICAL_REGISTER_FORBIDDEN' using errcode = '42501';
  end if;
  -- The levels the member saw: the stack's generation then.
  if stack_revision <> p_expected_stack_revision then
    raise exception 'TAKEOFF_VERTICAL_REGISTER_CONFLICT' using errcode = '40001';
  end if;

  -- Every id named is this affaire's: a shaft, a vertical, a run of the vertical that names it, a level. A removed end
  -- kept is one the stored run has.
  if exists (select 1 from pg_catalog.jsonb_array_elements(p_shafts) s
      where not private.takeoff_vertical_json_absent(s -> 'id')
        and not exists (select 1 from public.takeoff_vertical_shafts t
          where t.id = private.takeoff_level_json_uuid(s -> 'id') and t.tenant_id = tenant and t.project_id = p_project_id))
    or exists (select 1 from pg_catalog.jsonb_array_elements(p_verticals) v
      where not private.takeoff_vertical_json_absent(v -> 'id')
        and not exists (select 1 from public.takeoff_verticals t
          where t.id = private.takeoff_level_json_uuid(v -> 'id') and t.tenant_id = tenant and t.project_id = p_project_id))
    or exists (select 1 from pg_catalog.jsonb_array_elements(p_verticals) v
      cross join pg_catalog.jsonb_array_elements(v -> 'runs') r
      where not private.takeoff_vertical_json_absent(r -> 'id')
        and not exists (select 1 from public.takeoff_vertical_runs x
          where x.id = private.takeoff_level_json_uuid(r -> 'id') and x.tenant_id = tenant and x.project_id = p_project_id
            and x.vertical_id is not distinct from private.takeoff_level_json_uuid(v -> 'id')))
    or exists (select 1 from pg_catalog.jsonb_array_elements(p_verticals) v
      cross join pg_catalog.jsonb_array_elements(v -> 'runs') r
      cross join lateral (values (r -> 'bottom_level_id'), (r -> 'top_level_id')) as e(level)
      where not private.takeoff_vertical_json_absent(e.level)
        and not exists (select 1 from public.takeoff_building_levels l
          where l.id = private.takeoff_level_json_uuid(e.level) and l.tenant_id = tenant and l.project_id = p_project_id))
    or exists (select 1 from pg_catalog.jsonb_array_elements(p_verticals) v
      cross join pg_catalog.jsonb_array_elements(v -> 'runs') r
      where (r -> 'bottom_removed' = 'true'::jsonb and not exists (select 1 from public.takeoff_vertical_runs x
          where x.id = private.takeoff_level_json_uuid(r -> 'id') and x.tenant_id = tenant and x.project_id = p_project_id
            and x.bottom_level_id is null and x.bottom_level_label is not null))
        or (r -> 'top_removed' = 'true'::jsonb and not exists (select 1 from public.takeoff_vertical_runs x
          where x.id = private.takeoff_level_json_uuid(r -> 'id') and x.tenant_id = tenant and x.project_id = p_project_id
            and x.top_level_id is null and x.top_level_label is not null))) then
    raise exception 'TAKEOFF_VERTICAL_REGISTER_INVALID' using errcode = '22023';
  end if;
  -- The route of each new or changed vertical (its levels in position order), against the levels as they are now.
  if exists (select 1 from pg_catalog.jsonb_array_elements(p_verticals) v
      where (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(
            private.takeoff_level_json_uuid(r.run -> 'bottom_level_id'), private.takeoff_level_json_uuid(r.run -> 'top_level_id'))
            order by r.ord), '[]'::jsonb)
          from pg_catalog.jsonb_array_elements(v -> 'runs') with ordinality as r(run, ord))
        is distinct from (select coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_array(x.bottom_level_id, x.top_level_id)
            order by x.position), '[]'::jsonb)
          from public.takeoff_vertical_runs x
          where x.vertical_id = private.takeoff_level_json_uuid(v -> 'id') and x.tenant_id = tenant and x.project_id = p_project_id)
        and not private.takeoff_vertical_route_ok(tenant, p_project_id, v -> 'runs')) then
    raise exception 'TAKEOFF_VERTICAL_REGISTER_INVALID' using errcode = '22023';
  end if;

  if not created then
    update public.takeoff_vertical_registers r set revision = r.revision + 1, updated_by = actor, updated_at = now()
    where r.tenant_id = tenant and r.project_id = p_project_id;
  end if;

  -- The verticals absent from the payload leave, with their runs.
  delete from public.takeoff_verticals t
  where t.tenant_id = tenant and t.project_id = p_project_id
    and t.id not in (select private.takeoff_level_json_uuid(v -> 'id') from pg_catalog.jsonb_array_elements(p_verticals) v
      where not private.takeoff_vertical_json_absent(v -> 'id'));

  -- The shafts, by id or new; the number each vertical names resolves to the shaft's id.
  for shaft in select value from pg_catalog.jsonb_array_elements(p_shafts) loop
    if private.takeoff_vertical_json_absent(shaft -> 'id') then
      insert into public.takeoff_vertical_shafts (tenant_id, project_id, number, label)
      values (tenant, p_project_id, private.takeoff_level_json_integer(shaft -> 'number', 1, 999), shaft ->> 'label')
      returning id into saved_id;
    else
      saved_id := private.takeoff_level_json_uuid(shaft -> 'id');
      -- Rewritten only when a value differs.
      update public.takeoff_vertical_shafts t set number = private.takeoff_level_json_integer(shaft -> 'number', 1, 999),
        label = shaft ->> 'label', updated_at = now()
      where t.id = saved_id and (t.number, t.label) is distinct from
        (private.takeoff_level_json_integer(shaft -> 'number', 1, 999), shaft ->> 'label');
    end if;
    shaft_ids := shaft_ids || pg_catalog.jsonb_build_object(private.takeoff_level_json_integer(shaft -> 'number', 1, 999)::text,
      saved_id);
  end loop;

  for vertical, vertical_rank in
    select value, (ordinality - 1)::integer from pg_catalog.jsonb_array_elements(p_verticals) with ordinality
  loop
    stored_vertical := null;
    if not private.takeoff_vertical_json_absent(vertical -> 'id') then
      select * into stored_vertical from public.takeoff_verticals t
      where t.id = private.takeoff_level_json_uuid(vertical -> 'id') and t.tenant_id = tenant and t.project_id = p_project_id;
    end if;
    shaft_ref := case when private.takeoff_vertical_json_absent(vertical -> 'shaft') then null
      else (shaft_ids ->> private.takeoff_level_json_integer(vertical -> 'shaft', 1, 999)::text)::uuid end;
    changed := stored_vertical.id is null
      or (stored_vertical.nature, stored_vertical.number, stored_vertical.shaft_id, stored_vertical.note)
        is distinct from (vertical ->> 'nature', vertical ->> 'number', shaft_ref, vertical ->> 'note');
    if stored_vertical.id is null then
      insert into public.takeoff_verticals (tenant_id, project_id, nature, number, shaft_id, rank, note, set_by, set_at)
      values (tenant, p_project_id, vertical ->> 'nature', vertical ->> 'number', shaft_ref, vertical_rank,
        vertical ->> 'note', actor, now())
      returning id into saved_id;
    else
      saved_id := stored_vertical.id;
      -- Its runs absent from the payload leave.
      delete from public.takeoff_vertical_runs x
      where x.vertical_id = saved_id and x.tenant_id = tenant and x.project_id = p_project_id
        and x.id not in (select private.takeoff_level_json_uuid(r -> 'id') from pg_catalog.jsonb_array_elements(vertical -> 'runs') r
          where not private.takeoff_vertical_json_absent(r -> 'id'));
      get diagnostics removed = row_count;
      changed := changed or removed > 0;
    end if;

    for run, run_position in
      select value, (ordinality - 1)::integer from pg_catalog.jsonb_array_elements(vertical -> 'runs') with ordinality
    loop
      stored_run := null;
      if not private.takeoff_vertical_json_absent(run -> 'id') then
        select * into stored_run from public.takeoff_vertical_runs x
        where x.id = private.takeoff_level_json_uuid(run -> 'id') and x.tenant_id = tenant and x.project_id = p_project_id;
      end if;
      bottom_id := private.takeoff_level_json_uuid(run -> 'bottom_level_id');
      top_id := private.takeoff_level_json_uuid(run -> 'top_level_id');
      -- A linked end takes the level's label now; a removed end kept keeps its label; any other end has none.
      bottom_label := case when bottom_id is not null then (select l.level from public.takeoff_building_levels l
          where l.id = bottom_id and l.tenant_id = tenant and l.project_id = p_project_id)
        when run -> 'bottom_removed' = 'true'::jsonb then stored_run.bottom_level_label end;
      top_label := case when top_id is not null then (select l.level from public.takeoff_building_levels l
          where l.id = top_id and l.tenant_id = tenant and l.project_id = p_project_id)
        when run -> 'top_removed' = 'true'::jsonb then stored_run.top_level_label end;
      typed := private.takeoff_vertical_json_metres(run -> 'typed_height_m', 0.01, 999);
      extra := private.takeoff_vertical_json_metres(run -> 'extra_length_m', 0, 999);
      -- What the member changed (a label refreshed from a renamed level is not the member's change).
      run_changed := stored_run.id is null
        or (stored_run.position, stored_run.bottom_level_id, stored_run.top_level_id,
          stored_run.bottom_level_label is null, stored_run.top_level_label is null, stored_run.crosses_top_slab,
          stored_run.typed_height_m, stored_run.extra_length_m, stored_run.extra_note, stored_run.material, stored_run.diameter)
        is distinct from (run_position, bottom_id, top_id, bottom_label is null, top_label is null,
          (run ->> 'crosses_top_slab')::boolean, typed, extra, run ->> 'extra_note', run ->> 'material', run ->> 'diameter');
      if stored_run.id is null then
        insert into public.takeoff_vertical_runs (tenant_id, project_id, vertical_id, position, bottom_level_id, top_level_id,
          bottom_level_label, top_level_label, crosses_top_slab, typed_height_m, extra_length_m, extra_note, material, diameter)
        values (tenant, p_project_id, saved_id, run_position, bottom_id, top_id, bottom_label, top_label,
          (run ->> 'crosses_top_slab')::boolean, typed, extra, run ->> 'extra_note', run ->> 'material', run ->> 'diameter');
      elsif run_changed or (stored_run.bottom_level_label, stored_run.top_level_label) is distinct from (bottom_label, top_label) then
        update public.takeoff_vertical_runs x set position = run_position, bottom_level_id = bottom_id, top_level_id = top_id,
          bottom_level_label = bottom_label, top_level_label = top_label, crosses_top_slab = (run ->> 'crosses_top_slab')::boolean,
          typed_height_m = typed, extra_length_m = extra, extra_note = run ->> 'extra_note', material = run ->> 'material',
          diameter = run ->> 'diameter'
        where x.id = stored_run.id;
      end if;
      changed := changed or run_changed;
    end loop;

    -- A vertical is rewritten only when it or its runs changed, or its place did.
    if stored_vertical.id is not null and (changed or stored_vertical.rank <> vertical_rank) then
      update public.takeoff_verticals t set nature = vertical ->> 'nature', number = vertical ->> 'number', shaft_id = shaft_ref,
        rank = vertical_rank, note = vertical ->> 'note',
        set_by = case when changed then actor else t.set_by end,
        set_at = case when changed then now() else t.set_at end,
        updated_at = now()
      where t.id = saved_id;
    end if;
  end loop;

  -- The shafts absent from the payload leave; no vertical names them any more.
  delete from public.takeoff_vertical_shafts t
  where t.tenant_id = tenant and t.project_id = p_project_id
    and t.id not in (select value::uuid from pg_catalog.jsonb_each_text(shaft_ids));

  return public.read_takeoff_vertical_register(p_project_id);
end;
$$;
revoke all on function public.save_takeoff_vertical_register(uuid, integer, integer, jsonb, jsonb) from public, anon, service_role;
grant execute on function public.save_takeoff_vertical_register(uuid, integer, integer, jsonb, jsonb) to authenticated;

commit;
