-- Hand measures on a plan, storage: the tracés an estimator lays by hand on a page of a plan for a poste, and their commands.
--
-- A tracé measures by hand what the automatic takeoff missed: a length (an open polyline along a run) or a surface (a
-- closed polygon), laid freehand (« hand ») or snapped on a stroke of the PDF (« drawing »), for one poste (an item of the
-- affaire's list) on one page of one exact copy of a plan. Its points are normalised to [0, 1] on the visible page (after
-- its own /Rotate, from its top-left corner), as a counted mark's centre is. Nothing here stores a value: a length or an
-- area is derived, every time it is read, from the points, the page's size in points and the scale the page allows
-- (src/lib/takeoff/plan-traces). The estimator retains their total through the existing « Saisir une quantité » entry.
--
-- The page is the counted marks' page of evidence (public.takeoff_count_pages, 20261122144104_takeoff_count_marks.sql):
-- the plan's logical identity, the digest of its bytes and the original page, with its geometry descriptor version 1.
-- A command finds that page or inserts it with the geometry it gives; a later command must give the same geometry (a page
-- the worker attested or a counted mark registered first included). To add a tracé or register a page, the copy it names
-- (logical identity, copy, generation, digest) must be one a reading of this affaire sealed: the plan the detail of an
-- item shows with its digest (src/lib/takeoff/item-detail-plan-server.ts, a reading's sealed copy) is an answer's
-- plan_logical_id, plan_file_id, plan_generation and plan_content_sha256; a new page records the reading's copy and
-- generation, and must be a page the plan has. Nothing the client says is trusted.
--
-- Objects:
--   - public.takeoff_plan_trace_commands: one row per command applied (its intention key, unique in the affaire, and the
--     digest of its content; a replay answers its stored outcome). Never read by members.
--   - public.takeoff_plan_traces: the tracés, immutable facts; a removal is soft (who, when, by which command).
--   - public.takeoff_plan_trace_scales: the current scale posed by hand on a page (two points of a known dimension and
--     its real length); replaced or cleared ones stay in the journal.
--   - public.takeoff_plan_trace_page_states: the revision of a page's tracés, one more per command applied (the client
--     sends the revision it saw: a stale one answers « stale », nothing written).
--   - public.takeoff_plan_trace_events: the journal, append-only: added, removed, scale_set, scale_cleared, before and
--     after, in the command's order.
--   - public.edit_takeoff_plan_traces: the one writer (the member's session, the operator rule of the marks).
--   - public.read_takeoff_plan_traces: the reader of one copy's pages (the affaire's read rule).
--
-- Frozen: a poste's tracés on a plan already sent to the estimate for that poste are the proof of the quantity sent: no
-- add, no removal for that poste on that plan, and no change of the hand scale of a page that carries one of them
-- (it would change their value). « Sent » is what the item table says « Plan déjà envoyé au devis »
-- (private.takeoff_item_table_pairs: the current reading of the poste on the plan belongs to an applied takeoff), or a
-- live part of a send by item for the poste on that plan (public.takeoff_item_send_parts, the entry path's own check).
--
-- What the previous application version sees while this is applied and after: nothing changes in its writes or answers.
-- Every new relation is written only by the writer above (as its owner); no column, constraint, policy or function of
-- an existing relation changes. The new foreign keys reference takeoff_count_pages and takeoff_list_items: their
-- internal triggers there fire when a row is deleted or rekeyed (empty for every row a released writer deletes).
--
-- Locks of the writer, in the takeoff order: the affaire's row for share (a send holds it for no key update: the two
-- exclude each other, so « sent » is read committed), then one transaction advisory key per page of evidence (plan,
-- digest, page), then the rows it writes. The right is checked again after the last wait.
--
-- Locks of this migration: taken first, in one statement, without waiting (nowait); held for the DDL only. Nothing is
-- copied or backfilled.
begin;

set local lock_timeout = '5s';
-- The bodies are validated when they first run (the database tests run every one), as #447 and #461 do.
set local check_function_bodies = off;

-- The new foreign keys reference takeoff_count_pages and takeoff_list_items only (and the new tables themselves).
lock table public.takeoff_count_pages, public.takeoff_list_items in share row exclusive mode nowait;

-- 1. Direct writes. Only the writer (as the owner) writes these relations; the service role keeps its table rights, as on
--    every public table, but its direct write is refused; a cascade runs as the owner.
create function private.refuse_takeoff_plan_trace_direct_write()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if current_user = 'service_role' then
    raise exception 'TAKEOFF_TRACES_WRITER_REQUIRED' using errcode = '42501';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke all on function private.refuse_takeoff_plan_trace_direct_write() from public, anon, authenticated, service_role;

-- The facts never change. A tracé only gains its removal (once); a command and an event never change.
create function private.refuse_takeoff_plan_trace_update()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  -- Read as documents: a field of another table's row is never named.
  if tg_table_name = 'takeoff_plan_traces' then
    if to_jsonb(old) -> 'removed_at' = 'null'::jsonb and to_jsonb(new) -> 'removed_at' <> 'null'::jsonb
      and (to_jsonb(new) - array['removed_by', 'removed_at', 'removed_command_id'])
        = (to_jsonb(old) - array['removed_by', 'removed_at', 'removed_command_id']) then
      return new;
    end if;
  end if;
  raise exception 'TAKEOFF_TRACES_IMMUTABLE' using errcode = '42501';
end;
$$;
revoke all on function private.refuse_takeoff_plan_trace_update() from public, anon, authenticated, service_role;

-- 2. The commands applied: one per intention key in the affaire, with the digest of its content, the revision it saw and
--    the one it gave the page, and its outcome for a replay. Written first by the writer: what it changes names it.
create table public.takeoff_plan_trace_commands (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  project_id uuid not null,
  page_id uuid not null,
  intent_key uuid not null,
  actor_id uuid not null,
  content_sha256 text not null check (content_sha256 ~ '^[0-9a-f]{64}$'),
  seen_revision integer not null check (seen_revision between 0 and 999999),
  revision integer not null check (revision between 1 and 1000000),
  gesture_count integer not null check (gesture_count between 1 and 50),
  result jsonb not null check (pg_catalog.jsonb_typeof(result) = 'object' and pg_catalog.octet_length(result::text) <= 4096),
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint takeoff_plan_trace_commands_seen_check check (revision = seen_revision + 1),
  constraint takeoff_plan_trace_commands_page_fkey foreign key (page_id, tenant_id, project_id)
    references public.takeoff_count_pages (id, tenant_id, project_id) on delete cascade,
  constraint takeoff_plan_trace_commands_intent_key unique (tenant_id, project_id, intent_key),
  constraint takeoff_plan_trace_commands_scope_key unique (id, tenant_id, project_id, page_id)
);
create index takeoff_plan_trace_commands_page_idx on public.takeoff_plan_trace_commands (page_id);

-- 3. The tracés. The identity is the client's (an add is idempotent: the same identity with another content is refused).
--    The points are checked by the writer (each {x, y} within [0, 1]); the table holds their bounds.
create table public.takeoff_plan_traces (
  id uuid primary key,
  tenant_id uuid not null,
  project_id uuid not null,
  page_id uuid not null,
  item_id uuid not null,
  kind text not null check (kind in ('length', 'surface')),
  origin text not null check (origin in ('hand', 'drawing')),
  points jsonb not null,
  created_by uuid not null,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  added_command_id uuid not null,
  removed_by uuid,
  removed_at timestamptz,
  removed_command_id uuid,
  constraint takeoff_plan_traces_points_check check (pg_catalog.jsonb_typeof(points) = 'array'
    and pg_catalog.jsonb_array_length(points) between case kind when 'length' then 2 else 3 end and 1000),
  constraint takeoff_plan_traces_removal_check check ((removed_by is null) = (removed_at is null)
    and (removed_at is null) = (removed_command_id is null)),
  constraint takeoff_plan_traces_page_fkey foreign key (page_id, tenant_id, project_id)
    references public.takeoff_count_pages (id, tenant_id, project_id) on delete cascade,
  constraint takeoff_plan_traces_item_fkey foreign key (item_id, tenant_id, project_id)
    references public.takeoff_list_items (id, tenant_id, project_id) on delete cascade,
  constraint takeoff_plan_traces_added_fkey foreign key (added_command_id, tenant_id, project_id, page_id)
    references public.takeoff_plan_trace_commands (id, tenant_id, project_id, page_id) on delete cascade,
  constraint takeoff_plan_traces_removed_fkey foreign key (removed_command_id, tenant_id, project_id, page_id)
    references public.takeoff_plan_trace_commands (id, tenant_id, project_id, page_id) on delete cascade
);
-- The page's cascade and the journal's lookups by page; the live tracés of a page (the reader, the limits).
create index takeoff_plan_traces_page_idx on public.takeoff_plan_traces (page_id);
create index takeoff_plan_traces_live_page_idx on public.takeoff_plan_traces (page_id) where removed_at is null;
create index takeoff_plan_traces_item_idx on public.takeoff_plan_traces (item_id);
create index takeoff_plan_traces_added_idx on public.takeoff_plan_traces (added_command_id);
create index takeoff_plan_traces_removed_idx on public.takeoff_plan_traces (removed_command_id) where removed_command_id is not null;

-- 4. The current hand scale of a page: two points of a dimension printed on it (normalised as the tracés) and its real
--    length. At most one per page; replaced or cleared, it stays in the journal.
create table public.takeoff_plan_trace_scales (
  page_id uuid primary key,
  tenant_id uuid not null,
  project_id uuid not null,
  from_x numeric not null check (from_x >= 0 and from_x <= 1),
  from_y numeric not null check (from_y >= 0 and from_y <= 1),
  to_x numeric not null check (to_x >= 0 and to_x <= 1),
  to_y numeric not null check (to_y >= 0 and to_y <= 1),
  length numeric not null check (length > 0 and length <= 100000),
  unit text not null check (unit in ('m', 'cm', 'mm')),
  set_by uuid not null,
  set_at timestamptz not null default pg_catalog.clock_timestamp(),
  set_command_id uuid not null,
  constraint takeoff_plan_trace_scales_span_check check ((from_x, from_y) <> (to_x, to_y)),
  constraint takeoff_plan_trace_scales_page_fkey foreign key (page_id, tenant_id, project_id)
    references public.takeoff_count_pages (id, tenant_id, project_id) on delete cascade,
  constraint takeoff_plan_trace_scales_command_fkey foreign key (set_command_id, tenant_id, project_id, page_id)
    references public.takeoff_plan_trace_commands (id, tenant_id, project_id, page_id) on delete cascade
);
create index takeoff_plan_trace_scales_command_idx on public.takeoff_plan_trace_scales (set_command_id);

-- 5. The revision of a page's tracés: one more per command applied (0, no row, before any).
create table public.takeoff_plan_trace_page_states (
  page_id uuid primary key,
  tenant_id uuid not null,
  project_id uuid not null,
  revision integer not null check (revision between 1 and 1000000),
  last_command_id uuid not null,
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint takeoff_plan_trace_page_states_page_fkey foreign key (page_id, tenant_id, project_id)
    references public.takeoff_count_pages (id, tenant_id, project_id) on delete cascade,
  constraint takeoff_plan_trace_page_states_command_fkey foreign key (last_command_id, tenant_id, project_id, page_id)
    references public.takeoff_plan_trace_commands (id, tenant_id, project_id, page_id) on delete cascade
);
create index takeoff_plan_trace_page_states_command_idx on public.takeoff_plan_trace_page_states (last_command_id);
create index takeoff_plan_trace_page_states_affaire_idx on public.takeoff_plan_trace_page_states (project_id, tenant_id);

-- 6. The journal: one event per gesture that changed something, in the command's order, with the page revision the
--    command gave, before and after. Append-only; it goes only with its affaire's pages.
create table public.takeoff_plan_trace_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  project_id uuid not null,
  page_id uuid not null,
  command_id uuid not null,
  revision integer not null check (revision between 1 and 1000000),
  ordinal integer not null check (ordinal between 1 and 50),
  event text not null check (event in ('added', 'removed', 'scale_set', 'scale_cleared')),
  trace_id uuid,
  item_id uuid,
  before jsonb check (before is null or (pg_catalog.jsonb_typeof(before) = 'object'
    and pg_catalog.octet_length(before::text) <= 131072)),
  after jsonb check (after is null or (pg_catalog.jsonb_typeof(after) = 'object'
    and pg_catalog.octet_length(after::text) <= 131072)),
  actor_id uuid not null,
  occurred_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint takeoff_plan_trace_events_shape_check check (
    (event in ('added', 'removed')) = (trace_id is not null and item_id is not null)
    and (event <> 'added' or (before is null and after is not null))
    and (event <> 'removed' or (before is not null and after is not null))
    and (event <> 'scale_set' or after is not null)
    and (event <> 'scale_cleared' or (before is not null and after is null))),
  constraint takeoff_plan_trace_events_command_fkey foreign key (command_id, tenant_id, project_id, page_id)
    references public.takeoff_plan_trace_commands (id, tenant_id, project_id, page_id) on delete cascade,
  constraint takeoff_plan_trace_events_order_key unique (command_id, ordinal)
);
create index takeoff_plan_trace_events_page_idx on public.takeoff_plan_trace_events (page_id, revision, ordinal);
create index takeoff_plan_trace_events_trace_idx on public.takeoff_plan_trace_events (trace_id) where trace_id is not null;

do $$
declare
  relation text;
begin
  foreach relation in array array['takeoff_plan_trace_commands', 'takeoff_plan_traces', 'takeoff_plan_trace_scales',
    'takeoff_plan_trace_page_states', 'takeoff_plan_trace_events']
  loop
    execute format('alter table public.%I enable row level security', relation);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', relation);
    execute format('grant select, insert, update, delete on public.%I to service_role', relation);
    execute format('create trigger %I before insert or update or delete on public.%I for each row execute function '
      || 'private.refuse_takeoff_plan_trace_direct_write()', relation || '_writer', relation);
    if relation in ('takeoff_plan_trace_commands', 'takeoff_plan_traces', 'takeoff_plan_trace_events') then
      execute format('create trigger %I before update on public.%I for each row execute function '
        || 'private.refuse_takeoff_plan_trace_update()', relation || '_immutable', relation);
    end if;
    -- The readers of the affaire, in the tenant the member works in now (the rule of the counted marks). The commands
    -- (intention keys) are never read by members.
    if relation <> 'takeoff_plan_trace_commands' then
      execute format('create policy %I on public.%I for select to authenticated using '
        || '((select private.can_access_takeoff_scope(tenant_id, project_id, null, false)))', relation || '_reader_select',
        relation);
      execute format('grant select on public.%I to authenticated', relation);
    end if;
  end loop;
end;
$$;

-- 7. Checks of a command's input, before anything is read under a lock (the marks' and B1's checks of a JSON value are
--    reused: private.takeoff_item_answer_is_uuid, _is_text, _is_number, private.takeoff_count_page_geometry).

-- A number written with at most 30 decimal places. A normalised coordinate needs far fewer: a JavaScript double of at
-- least 1e-13 prints within 30 (17 significant digits), and 1e-13 of a sheet is a billionth of a point. The bound keeps
-- a stored tracé (1,000 points) under about 80 KB, so its journal row always fits the journal's 128 KiB, whoever calls.
create function private.takeoff_plan_trace_precise(p_value jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(pg_catalog.jsonb_typeof(p_value) = 'number' and pg_catalog.scale((p_value #>> '{}')::numeric) <= 30, false)
$$;

-- A point {x, y}, both numbers within [0, 1] with at most 30 decimal places and nothing else, typed; null otherwise.
create function private.takeoff_plan_trace_point(p_value jsonb)
returns jsonb language plpgsql immutable set search_path = '' as $$
begin
  if pg_catalog.jsonb_typeof(p_value) is distinct from 'object' then
    return null;
  end if;
  if (p_value - array['x', 'y']) <> '{}'::jsonb
    or not private.takeoff_item_answer_is_number(p_value -> 'x', 0, 1, false)
    or not private.takeoff_item_answer_is_number(p_value -> 'y', 0, 1, false)
    or not private.takeoff_plan_trace_precise(p_value -> 'x') or not private.takeoff_plan_trace_precise(p_value -> 'y') then
    return null;
  end if;
  return pg_catalog.jsonb_build_object('x', (p_value ->> 'x')::numeric, 'y', (p_value ->> 'y')::numeric);
end;
$$;

-- A tracé's points: 2 to 1,000 for a length, 3 to 1,000 for a surface, each a point; typed, in order; null otherwise.
create function private.takeoff_plan_trace_points(p_value jsonb, p_kind text)
returns jsonb language plpgsql immutable set search_path = '' as $$
declare
  minimum integer;
begin
  if p_kind is null or p_kind not in ('length', 'surface') or pg_catalog.jsonb_typeof(p_value) is distinct from 'array' then
    return null;
  end if;
  -- (A CASE inside an IF condition would end the condition at its first THEN.)
  minimum := case p_kind when 'length' then 2 else 3 end;
  if pg_catalog.jsonb_array_length(p_value) < minimum
    or pg_catalog.jsonb_array_length(p_value) > 1000
    or exists (select 1 from pg_catalog.jsonb_array_elements(p_value) v(value)
      where private.takeoff_plan_trace_point(v.value) is null) then
    return null;
  end if;
  return (select pg_catalog.jsonb_agg(private.takeoff_plan_trace_point(v.value) order by v.n)
    from pg_catalog.jsonb_array_elements(p_value) with ordinality v(value, n));
end;
$$;

-- A command's shape: {command_version: 1, intent_key, page: {plan_logical_id, plan_file_id, plan_generation (text or
-- null), plan_content_sha256, page, geometry}, seen_revision, gestures: 1 to 50 of
-- {type: add, id, item_id, kind, origin, points} | {type: remove, id} | {type: set_scale, from, to, length, unit} |
-- {type: clear_scale}}, one add per identity, at most 4,000,000 bytes.
create function private.takeoff_plan_trace_command_well_formed(p_command jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  page_value jsonb;
  gesture jsonb;
  kind text;
  shaped boolean;
begin
  if pg_catalog.jsonb_typeof(p_command) is distinct from 'object' or pg_catalog.jsonb_typeof(p_command -> 'page') is distinct from 'object'
    or pg_catalog.jsonb_typeof(p_command -> 'gestures') is distinct from 'array' then
    return false;
  end if;
  page_value := p_command -> 'page';
  if not coalesce(pg_catalog.octet_length(p_command::text) <= 4000000
      and (p_command - array['command_version', 'intent_key', 'page', 'seen_revision', 'gestures']) = '{}'::jsonb
      and p_command -> 'command_version' = '1'::jsonb
      and private.takeoff_item_answer_is_uuid(p_command -> 'intent_key')
      and private.takeoff_item_answer_is_number(p_command -> 'seen_revision', 0, 999999, true)
      and pg_catalog.jsonb_array_length(p_command -> 'gestures') between 1 and 50
      and (page_value - array['plan_logical_id', 'plan_file_id', 'plan_generation', 'plan_content_sha256', 'page', 'geometry'])
        = '{}'::jsonb
      and private.takeoff_item_answer_is_uuid(page_value -> 'plan_logical_id')
      and private.takeoff_item_answer_is_uuid(page_value -> 'plan_file_id')
      and page_value ? 'plan_generation'
      and (page_value -> 'plan_generation' = 'null'::jsonb
        or (private.takeoff_item_answer_is_text(page_value -> 'plan_generation', null, 200)
          and (page_value ->> 'plan_generation') = pg_catalog.btrim(page_value ->> 'plan_generation')))
      and pg_catalog.jsonb_typeof(page_value -> 'plan_content_sha256') = 'string'
      and (page_value ->> 'plan_content_sha256') ~ '^[0-9a-f]{64}$'
      and private.takeoff_item_answer_is_number(page_value -> 'page', 1, 100000, true)
      and exists (select 1 from private.takeoff_count_page_geometry(page_value -> 'geometry')), false) then
    return false;
  end if;
  for gesture in select g.value from pg_catalog.jsonb_array_elements(p_command -> 'gestures') g(value) loop
    if pg_catalog.jsonb_typeof(gesture) is distinct from 'object' then
      return false;
    end if;
    kind := gesture ->> 'kind';
    -- Assigned, not tested in the IF: a CASE inside an IF condition would end the condition at its first THEN.
    shaped := coalesce(case gesture ->> 'type'
        when 'add' then (gesture - array['type', 'id', 'item_id', 'kind', 'origin', 'points']) = '{}'::jsonb
          and private.takeoff_item_answer_is_uuid(gesture -> 'id')
          and private.takeoff_item_answer_is_uuid(gesture -> 'item_id')
          and pg_catalog.jsonb_typeof(gesture -> 'kind') = 'string' and kind in ('length', 'surface')
          and pg_catalog.jsonb_typeof(gesture -> 'origin') = 'string' and (gesture ->> 'origin') in ('hand', 'drawing')
          and private.takeoff_plan_trace_points(gesture -> 'points', kind) is not null
        when 'remove' then (gesture - array['type', 'id']) = '{}'::jsonb
          and private.takeoff_item_answer_is_uuid(gesture -> 'id')
        when 'set_scale' then (gesture - array['type', 'from', 'to', 'length', 'unit']) = '{}'::jsonb
          and private.takeoff_plan_trace_point(gesture -> 'from') is not null
          and private.takeoff_plan_trace_point(gesture -> 'to') is not null
          and private.takeoff_plan_trace_point(gesture -> 'from') <> private.takeoff_plan_trace_point(gesture -> 'to')
          and private.takeoff_item_answer_is_number(gesture -> 'length', 0, 100000, false, true)
          and private.takeoff_plan_trace_precise(gesture -> 'length')
          and pg_catalog.jsonb_typeof(gesture -> 'unit') = 'string' and (gesture ->> 'unit') in ('m', 'cm', 'mm')
        when 'clear_scale' then (gesture - array['type']) = '{}'::jsonb
        else false end, false);
    if not shaped then
      return false;
    end if;
  end loop;
  -- One add per identity.
  return (select count(distinct pg_catalog.lower(g.value ->> 'id')) = count(*)
    from pg_catalog.jsonb_array_elements(p_command -> 'gestures') g(value) where g.value ->> 'type' = 'add');
end;
$$;

-- 8. The facts the writer and the reader judge by, under the owner's rights.

-- The copy of a plan as a reading of this affaire sealed it: an answer of the affaire names this logical plan, this copy
-- and these bytes (and this generation, when one is named). The detail of an item shows the copy its reading sealed, with
-- these four (ItemDetailPlanView.plan: key, planFileId, generation, contentSha256). Gives the copy and the generation as
-- the latest such answer has them (what a new page of evidence records), or no row.
create function private.takeoff_plan_trace_sealed_copy(p_tenant_id uuid, p_project_id uuid, p_plan_logical_id uuid,
  p_plan_file_id uuid, p_plan_generation text, p_plan_content_sha256 text)
returns table (plan_file_id uuid, plan_generation text) language sql stable security definer set search_path = '' as $$
  select a.plan_file_id, a.plan_generation from public.takeoff_item_answers a
  where a.tenant_id = p_tenant_id and a.project_id = p_project_id and a.plan_logical_id = p_plan_logical_id
    and a.plan_file_id = p_plan_file_id and a.plan_content_sha256 = p_plan_content_sha256
    and (p_plan_generation is null or a.plan_generation = p_plan_generation)
  order by a.published_at desc, a.id
  limit 1
$$;

-- The last page of a sealed copy, as the database knows it, in this order: the page count its launch sealed with these
-- bytes (the launch manifest's plan entry), else the page count the copy's row records, else the last page any answer
-- of the copy searched or could not read. Null when the copy is not sealed.
create function private.takeoff_plan_trace_last_page(p_tenant_id uuid, p_project_id uuid, p_plan_logical_id uuid,
  p_plan_file_id uuid, p_plan_content_sha256 text)
returns integer language sql stable security definer set search_path = '' as $$
  with sealing as (
    select a.job_id, a.searched_pages, a.unreadable_pages from public.takeoff_item_answers a
    where a.tenant_id = p_tenant_id and a.project_id = p_project_id and a.plan_logical_id = p_plan_logical_id
      and a.plan_file_id = p_plan_file_id and a.plan_content_sha256 = p_plan_content_sha256
  )
  select coalesce(
    (select max((p.value ->> 'page_count')::numeric::integer)
      from (select distinct s.job_id from sealing s) s
      join public.takeoff_jobs j on j.id = s.job_id and j.tenant_id = p_tenant_id
      join public.takeoff_launch_requests r on r.id = j.launch_request_id and r.tenant_id = j.tenant_id
      cross join lateral pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(r.manifest -> 'plans') = 'array'
        then r.manifest -> 'plans' else '[]'::jsonb end) p(value)
      where private.takeoff_item_answer_is_uuid(p.value -> 'plan_file_id')
        and (case when private.takeoff_item_answer_is_uuid(p.value -> 'plan_file_id') then (p.value ->> 'plan_file_id')::uuid end)
          = p_plan_file_id
        and p.value ->> 'content_sha256' = p_plan_content_sha256
        and private.takeoff_item_answer_is_number(p.value -> 'page_count', 1, 100000, true)),
    (select f.page_count from public.plan_files f where f.id = p_plan_file_id and f.tenant_id = p_tenant_id
      and f.page_count between 1 and 100000 and exists (select 1 from sealing)),
    (select max(x.page) from sealing s cross join lateral pg_catalog.unnest(s.searched_pages || s.unreadable_pages) x(page)))
$$;

-- Whether a poste's quantity on a plan was sent to an estimate: its current reading on that plan belongs to an applied
-- takeoff (what the item table says « Plan déjà envoyé au devis », private.takeoff_item_table_pairs), or a send by item
-- left a live part for the poste on that plan (an entered quantity sent; the entry path's own check).
create function private.takeoff_plan_trace_item_sent(p_tenant_id uuid, p_project_id uuid, p_item_id uuid,
  p_plan_logical_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.takeoff_item_send_parts s
      where s.tenant_id = p_tenant_id and s.project_id = p_project_id and s.item_id = p_item_id
        and s.plan_logical_id = p_plan_logical_id and s.state = 'live')
    or coalesce((select j.status::text = 'applied' from public.takeoff_item_answers a
      join public.takeoff_jobs j on j.id = a.job_id and j.tenant_id = a.tenant_id
      where a.tenant_id = p_tenant_id and a.project_id = p_project_id and a.item_id = p_item_id
        and a.plan_logical_id = p_plan_logical_id and not a.comparison_only
      order by a.reading_revision desc limit 1), false)
$$;

-- A tracé and a hand scale as the journal and the reader give them.
create function private.takeoff_plan_trace_document(p_trace public.takeoff_plan_traces)
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_build_object('id', p_trace.id, 'item_id', p_trace.item_id, 'kind', p_trace.kind,
    'origin', p_trace.origin, 'points', p_trace.points, 'created_by', p_trace.created_by, 'created_at', p_trace.created_at)
$$;

create function private.takeoff_plan_trace_scale_document(p_scale public.takeoff_plan_trace_scales)
returns jsonb language sql stable set search_path = '' as $$
  select case when p_scale.page_id is not null then pg_catalog.jsonb_build_object(
    'from', pg_catalog.jsonb_build_object('x', p_scale.from_x, 'y', p_scale.from_y),
    'to', pg_catalog.jsonb_build_object('x', p_scale.to_x, 'y', p_scale.to_y),
    'length', p_scale.length, 'unit', p_scale.unit, 'set_by', p_scale.set_by, 'set_at', p_scale.set_at) end
$$;

-- 9. The writer, with the member's session: p_command as checked above. Answers {outcome: applied | stale | replayed,
--    revision}: applied (the page's new revision), stale (the revision seen is not the page's: nothing written, its
--    revision), replayed (the same intention key with the same content: the revision it gave, nothing written).
--    The right: an operator of the affaire (its admin, or the engineer who owns it; never on an archived affaire), checked
--    again after every wait. Refuses, with nothing written: TAKEOFF_TRACES_INVALID, _FORBIDDEN, _INTENT_CONFLICT,
--    _PLAN_NOT_FOUND (an add, or a new page, on a copy no reading of the affaire sealed), _PAGE_GEOMETRY_CONFLICT,
--    _ITEM_NOT_FOUND, _INVALID also for a new page beyond the plan's last page,
--    _TRACE_CONFLICT (an identity already used with another content, or removed), _TRACE_NOT_FOUND, _PLAN_SENT,
--    _LIMIT_EXCEEDED (300 live tracés or 20,000 points on the page). A removal of a tracé already removed, an add of a
--    live tracé with the same content and a clear without a scale change nothing (no event) but the revision.
create function public.edit_takeoff_plan_traces(p_project_id uuid, p_command jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := (select auth.uid());
  tenant uuid := public.current_tenant_id();
  page_value jsonb;
  plan_logical uuid;
  plan_file uuid;
  plan_generation text;
  plan_sha text;
  page_number integer;
  intent uuid;
  seen integer;
  digest text;
  existing public.takeoff_plan_trace_commands%rowtype;
  given_box numeric[];
  given_rotation integer;
  given_user_unit numeric;
  given_width numeric;
  given_height numeric;
  this_page public.takeoff_count_pages%rowtype;
  sealed_file uuid;
  sealed_generation text;
  adding boolean;
  removed_now timestamptz;
  current_revision integer;
  next_revision integer;
  this_command uuid := pg_catalog.gen_random_uuid();
  result jsonb;
  this_gesture jsonb;
  this_trace public.takeoff_plan_traces%rowtype;
  this_scale public.takeoff_plan_trace_scales%rowtype;
  new_points jsonb;
  ordinal integer := 0;
begin
  if actor is null or p_project_id is null or not coalesce(private.takeoff_plan_trace_command_well_formed(p_command), false) then
    raise exception 'TAKEOFF_TRACES_INVALID' using errcode = '22023';
  end if;
  -- The right proceeds only when it is true: an operator without an active tenant (suspended) gets a null predicate.
  if tenant is null or private.can_access_takeoff_scope(tenant, p_project_id, null, true) is not true then
    raise exception 'TAKEOFF_TRACES_FORBIDDEN' using errcode = '42501';
  end if;
  page_value := p_command -> 'page';
  plan_logical := (page_value ->> 'plan_logical_id')::uuid;
  plan_file := (page_value ->> 'plan_file_id')::uuid;
  plan_generation := page_value ->> 'plan_generation';
  plan_sha := page_value ->> 'plan_content_sha256';
  page_number := (page_value ->> 'page')::numeric::integer;
  intent := (p_command ->> 'intent_key')::uuid;
  seen := (p_command ->> 'seen_revision')::numeric::integer;
  digest := private.takeoff_sha256(pg_catalog.jsonb_build_object('project_id', p_project_id, 'command', p_command));
  select g.view_box, g.rotation, g.user_unit, g.width, g.height
  into given_box, given_rotation, given_user_unit, given_width, given_height
  from private.takeoff_count_page_geometry(page_value -> 'geometry') g;

  -- Locks, in the takeoff order: the affaire (for share: a send, which holds it for no key update, and this command
  -- exclude each other), then the page (plan, digest, page), whose commands follow one another.
  perform 1 from public.estimate_projects p where p.id = p_project_id and p.tenant_id = tenant for share;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(pg_catalog.concat_ws(':', 'takeoff-plan-traces',
    tenant, p_project_id, plan_logical, plan_sha, page_number), 0));
  -- The right once more, after these waits and before anything is answered or written.
  if private.can_access_takeoff_scope(tenant, p_project_id, null, true) is not true then
    raise exception 'TAKEOFF_TRACES_FORBIDDEN' using errcode = '42501';
  end if;

  -- The same intention again: its outcome as its command committed it. Another content (or another member) under the
  -- same key is refused.
  select c.* into existing from public.takeoff_plan_trace_commands c
  where c.tenant_id = tenant and c.project_id = p_project_id and c.intent_key = intent;
  if found then
    if existing.actor_id is distinct from actor or existing.content_sha256 is distinct from digest then
      raise exception 'TAKEOFF_TRACES_INTENT_CONFLICT' using errcode = '23505';
    end if;
    return pg_catalog.jsonb_build_object('outcome', 'replayed', 'revision', existing.revision);
  end if;

  -- The copy named, as a reading of this affaire sealed it, never what the client says. What places something new (an add,
  -- a new page of evidence) needs it; a removal or a cleared scale on a page already registered does not: they stay
  -- possible once the readings that sealed the copy are gone.
  select c.plan_file_id, c.plan_generation into sealed_file, sealed_generation
  from private.takeoff_plan_trace_sealed_copy(tenant, p_project_id, plan_logical, plan_file, plan_generation, plan_sha) c;
  adding := exists (select 1 from pg_catalog.jsonb_array_elements(p_command -> 'gestures') g(value) where g.value ->> 'type' = 'add');
  if adding and sealed_file is null then
    raise exception 'TAKEOFF_TRACES_PLAN_NOT_FOUND' using errcode = 'P0002';
  end if;
  -- The page of evidence, when it exists: the geometry given must be its own. A page the worker attested
  -- (private.takeoff_attested_count_pages) is such a row, with the frame read from the original file.
  select g.* into this_page from public.takeoff_count_pages g
  where g.tenant_id = tenant and g.project_id = p_project_id and g.plan_logical_id = plan_logical
    and g.plan_content_sha256 = plan_sha and g.page = page_number;
  if found and (this_page.view_box is distinct from given_box or this_page.rotation is distinct from given_rotation
      or this_page.user_unit is distinct from given_user_unit or this_page.width is distinct from given_width
      or this_page.height is distinct from given_height) then
    raise exception 'TAKEOFF_TRACES_PAGE_GEOMETRY_CONFLICT' using errcode = '22023';
  end if;
  -- The revision seen: a stale one writes nothing (not even the page) and says the page's.
  current_revision := coalesce((select s.revision from public.takeoff_plan_trace_page_states s where s.page_id = this_page.id), 0);
  if current_revision <> seen then
    return pg_catalog.jsonb_build_object('outcome', 'stale', 'revision', current_revision);
  end if;
  if this_page.id is null then
    -- A new page of evidence: of a sealed copy, a page the plan has, recorded with the copy and the generation the
    -- sealing reading gives (a client that names no generation gets the reading's).
    if sealed_file is null then
      raise exception 'TAKEOFF_TRACES_PLAN_NOT_FOUND' using errcode = 'P0002';
    end if;
    if page_number > coalesce(private.takeoff_plan_trace_last_page(tenant, p_project_id, plan_logical, sealed_file, plan_sha), 0) then
      raise exception 'TAKEOFF_TRACES_INVALID' using errcode = '22023';
    end if;
    insert into public.takeoff_count_pages (tenant_id, project_id, plan_logical_id, plan_file_id, plan_generation,
      plan_content_sha256, page, geometry_version, view_box, rotation, user_unit, width, height)
    values (tenant, p_project_id, plan_logical, sealed_file, sealed_generation, plan_sha, page_number, 1, given_box,
      given_rotation, given_user_unit, given_width, given_height)
    on conflict on constraint takeoff_count_pages_page_key do nothing;
    -- A counted mark's command may have named this page first: its row stands, and the geometry given must be its.
    select g.* into this_page from public.takeoff_count_pages g
    where g.tenant_id = tenant and g.project_id = p_project_id and g.plan_logical_id = plan_logical
      and g.plan_content_sha256 = plan_sha and g.page = page_number;
    if this_page.view_box is distinct from given_box or this_page.rotation is distinct from given_rotation
      or this_page.user_unit is distinct from given_user_unit or this_page.width is distinct from given_width
      or this_page.height is distinct from given_height then
      raise exception 'TAKEOFF_TRACES_PAGE_GEOMETRY_CONFLICT' using errcode = '22023';
    end if;
  end if;

  next_revision := current_revision + 1;
  result := pg_catalog.jsonb_build_object('outcome', 'applied', 'revision', next_revision);
  begin
    insert into public.takeoff_plan_trace_commands (id, tenant_id, project_id, page_id, intent_key, actor_id, content_sha256,
      seen_revision, revision, gesture_count, result)
    values (this_command, tenant, p_project_id, this_page.id, intent, actor, digest, seen, next_revision,
      pg_catalog.jsonb_array_length(p_command -> 'gestures'), result);
  exception when unique_violation then
    -- The same intention key, sent with another content for another page, committed first.
    raise exception 'TAKEOFF_TRACES_INTENT_CONFLICT' using errcode = '23505';
  end;
  -- That insert may have waited for another command under the same intention (which then rolled back): the right once
  -- more, after this last wait.
  if private.can_access_takeoff_scope(tenant, p_project_id, null, true) is not true then
    raise exception 'TAKEOFF_TRACES_FORBIDDEN' using errcode = '42501';
  end if;

  for this_gesture in select g.value from pg_catalog.jsonb_array_elements(p_command -> 'gestures') with ordinality g(value, n)
    order by g.n
  loop
    this_trace := null;
    this_scale := null;
    if this_gesture ->> 'type' = 'add' then
      new_points := private.takeoff_plan_trace_points(this_gesture -> 'points', this_gesture ->> 'kind');
      -- Within this affaire; an identity used elsewhere meets the key below.
      select t.* into this_trace from public.takeoff_plan_traces t
      where t.id = (this_gesture ->> 'id')::uuid and t.tenant_id = tenant and t.project_id = p_project_id;
      if found then
        -- The same tracé again (a resent add): nothing to do. Anything else under its identity is refused.
        if this_trace.page_id = this_page.id and this_trace.item_id = (this_gesture ->> 'item_id')::uuid and this_trace.kind = this_gesture ->> 'kind'
          and this_trace.origin = this_gesture ->> 'origin' and this_trace.points = new_points
          and this_trace.removed_at is null then
          continue;
        end if;
        raise exception 'TAKEOFF_TRACES_TRACE_CONFLICT' using errcode = '23505';
      end if;
      if not exists (select 1 from public.takeoff_list_items i where i.id = (this_gesture ->> 'item_id')::uuid
          and i.tenant_id = tenant and i.project_id = p_project_id) then
        raise exception 'TAKEOFF_TRACES_ITEM_NOT_FOUND' using errcode = 'P0002';
      end if;
      if private.takeoff_plan_trace_item_sent(tenant, p_project_id, (this_gesture ->> 'item_id')::uuid, plan_logical) then
        raise exception 'TAKEOFF_TRACES_PLAN_SENT' using errcode = '55000';
      end if;
      begin
        insert into public.takeoff_plan_traces (id, tenant_id, project_id, page_id, item_id, kind, origin, points, created_by,
          added_command_id)
        values ((this_gesture ->> 'id')::uuid, tenant, p_project_id, this_page.id, (this_gesture ->> 'item_id')::uuid,
          this_gesture ->> 'kind', this_gesture ->> 'origin', new_points, actor, this_command)
        returning * into this_trace;
      exception when unique_violation then
        -- The same identity laid by another command (on another page, in another affaire) committed first.
        raise exception 'TAKEOFF_TRACES_TRACE_CONFLICT' using errcode = '23505';
      end;
      ordinal := ordinal + 1;
      insert into public.takeoff_plan_trace_events (tenant_id, project_id, page_id, command_id, revision, ordinal, event,
        trace_id, item_id, after, actor_id)
      values (tenant, p_project_id, this_page.id, this_command, next_revision, ordinal, 'added', this_trace.id,
        this_trace.item_id, private.takeoff_plan_trace_document(this_trace), actor);

    elsif this_gesture ->> 'type' = 'remove' then
      select t.* into this_trace from public.takeoff_plan_traces t
      where t.id = (this_gesture ->> 'id')::uuid and t.tenant_id = tenant and t.project_id = p_project_id
        and t.page_id = this_page.id;
      if not found then
        raise exception 'TAKEOFF_TRACES_TRACE_NOT_FOUND' using errcode = 'P0002';
      end if;
      if this_trace.removed_at is not null then
        continue;
      end if;
      if private.takeoff_plan_trace_item_sent(tenant, p_project_id, this_trace.item_id, plan_logical) then
        raise exception 'TAKEOFF_TRACES_PLAN_SENT' using errcode = '55000';
      end if;
      removed_now := pg_catalog.clock_timestamp();
      update public.takeoff_plan_traces t set removed_by = actor, removed_at = removed_now, removed_command_id = this_command
      where t.id = this_trace.id;
      ordinal := ordinal + 1;
      insert into public.takeoff_plan_trace_events (tenant_id, project_id, page_id, command_id, revision, ordinal, event,
        trace_id, item_id, before, after, actor_id)
      values (tenant, p_project_id, this_page.id, this_command, next_revision, ordinal, 'removed', this_trace.id,
        this_trace.item_id, private.takeoff_plan_trace_document(this_trace),
        pg_catalog.jsonb_build_object('removed_at', removed_now, 'removed_by', actor), actor);

    else
      -- A hand scale serves every hand measure of the page: it does not change under a tracé that proves a quantity sent.
      select s.* into this_scale from public.takeoff_plan_trace_scales s where s.page_id = this_page.id;
      if this_gesture ->> 'type' = 'clear_scale' and this_scale.page_id is null then
        continue;
      end if;
      if exists (select 1 from (select distinct t.item_id from public.takeoff_plan_traces t
          where t.page_id = this_page.id and t.removed_at is null) live
          where private.takeoff_plan_trace_item_sent(tenant, p_project_id, live.item_id, plan_logical)) then
        raise exception 'TAKEOFF_TRACES_PLAN_SENT' using errcode = '55000';
      end if;
      ordinal := ordinal + 1;
      if this_gesture ->> 'type' = 'set_scale' then
        insert into public.takeoff_plan_trace_scales (page_id, tenant_id, project_id, from_x, from_y, to_x, to_y, length, unit,
          set_by, set_command_id)
        values (this_page.id, tenant, p_project_id, (this_gesture #>> '{from,x}')::numeric, (this_gesture #>> '{from,y}')::numeric,
          (this_gesture #>> '{to,x}')::numeric, (this_gesture #>> '{to,y}')::numeric, (this_gesture ->> 'length')::numeric,
          this_gesture ->> 'unit', actor, this_command)
        on conflict (page_id) do update set from_x = excluded.from_x, from_y = excluded.from_y, to_x = excluded.to_x,
          to_y = excluded.to_y, length = excluded.length, unit = excluded.unit, set_by = excluded.set_by,
          set_at = pg_catalog.clock_timestamp(), set_command_id = excluded.set_command_id;
        insert into public.takeoff_plan_trace_events (tenant_id, project_id, page_id, command_id, revision, ordinal, event,
          before, after, actor_id)
        values (tenant, p_project_id, this_page.id, this_command, next_revision, ordinal, 'scale_set',
          private.takeoff_plan_trace_scale_document(this_scale),
          (select private.takeoff_plan_trace_scale_document(s) from public.takeoff_plan_trace_scales s
            where s.page_id = this_page.id), actor);
      else
        delete from public.takeoff_plan_trace_scales s where s.page_id = this_page.id;
        insert into public.takeoff_plan_trace_events (tenant_id, project_id, page_id, command_id, revision, ordinal, event,
          before, actor_id)
        values (tenant, p_project_id, this_page.id, this_command, next_revision, ordinal, 'scale_cleared',
          private.takeoff_plan_trace_scale_document(this_scale), actor);
      end if;
    end if;
  end loop;

  -- Bounded: 300 live tracés and 20,000 points on a page (PLAN_TRACE_LIMITS, contracts.ts).
  if (select count(*) > 300 or coalesce(sum(pg_catalog.jsonb_array_length(t.points)), 0) > 20000
      from public.takeoff_plan_traces t where t.page_id = this_page.id and t.removed_at is null) then
    raise exception 'TAKEOFF_TRACES_LIMIT_EXCEEDED' using errcode = '22023';
  end if;
  insert into public.takeoff_plan_trace_page_states (page_id, tenant_id, project_id, revision, last_command_id)
  values (this_page.id, tenant, p_project_id, next_revision, this_command)
  on conflict (page_id) do update set revision = excluded.revision, last_command_id = excluded.last_command_id,
    updated_at = pg_catalog.clock_timestamp();
  return result;
end;
$$;

-- 10. The reader, for the readers of the affaire (null for anyone else): every page of one copy of a plan (its logical
--     identity and the digest of its bytes) whose tracés have a state, in page order, with its geometry as registered,
--     its revision, its hand scale and its live tracés (in the order they were laid); and the postes whose tracés on that
--     plan are frozen (sent), among those with a live tracé there and the poste asked.
create function public.read_takeoff_plan_traces(p_project_id uuid, p_plan_logical_id uuid, p_plan_content_sha256 text,
  p_item_id uuid default null)
returns jsonb language sql stable security definer set search_path = '' as $$
  with reader as (
    select public.current_tenant_id() as tenant_id
    where (select private.can_access_takeoff_scope(public.current_tenant_id(), p_project_id, null, false))
  ), pages as materialized (
    select g.id, g.page, g.geometry_version, g.view_box, g.rotation, g.user_unit, g.width, g.height, g.plan_file_id,
      g.plan_generation, s.revision
    from reader r
    join public.takeoff_count_pages g on g.tenant_id = r.tenant_id and g.project_id = p_project_id
      and g.plan_logical_id = p_plan_logical_id and g.plan_content_sha256 = p_plan_content_sha256
    join public.takeoff_plan_trace_page_states s on s.page_id = g.id
  ), postes as (
    select distinct t.item_id from public.takeoff_plan_traces t join pages g on g.id = t.page_id where t.removed_at is null
    union
    select p_item_id where p_item_id is not null
  )
  select pg_catalog.jsonb_build_object('plan_logical_id', p_plan_logical_id, 'plan_content_sha256', p_plan_content_sha256,
    'sent_item_ids', coalesce((select pg_catalog.jsonb_agg(i.item_id order by i.item_id) from postes i
      where private.takeoff_plan_trace_item_sent(r.tenant_id, p_project_id, i.item_id, p_plan_logical_id)), '[]'::jsonb),
    'pages', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('page', g.page, 'revision', g.revision,
        'geometry', pg_catalog.jsonb_build_object('version', g.geometry_version, 'view_box', pg_catalog.to_jsonb(g.view_box),
          'rotation', g.rotation, 'user_unit', g.user_unit, 'width', g.width, 'height', g.height),
        'plan_file_id', g.plan_file_id, 'plan_generation', g.plan_generation,
        'hand_scale', (select private.takeoff_plan_trace_scale_document(s) from public.takeoff_plan_trace_scales s
          where s.page_id = g.id),
        'traces', coalesce((select pg_catalog.jsonb_agg(private.takeoff_plan_trace_document(t) order by t.created_at, t.id)
          from public.takeoff_plan_traces t where t.page_id = g.id and t.removed_at is null), '[]'::jsonb))
      order by g.page) from pages g), '[]'::jsonb))
  from reader r
$$;

do $$
declare
  routine text;
begin
  foreach routine in array array['private.takeoff_plan_trace_precise(jsonb)', 'private.takeoff_plan_trace_point(jsonb)', 'private.takeoff_plan_trace_points(jsonb, text)',
    'private.takeoff_plan_trace_command_well_formed(jsonb)',
    'private.takeoff_plan_trace_sealed_copy(uuid, uuid, uuid, uuid, text, text)',
    'private.takeoff_plan_trace_last_page(uuid, uuid, uuid, uuid, text)',
    'private.takeoff_plan_trace_item_sent(uuid, uuid, uuid, uuid)',
    'private.takeoff_plan_trace_document(public.takeoff_plan_traces)',
    'private.takeoff_plan_trace_scale_document(public.takeoff_plan_trace_scales)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', routine);
  end loop;
  foreach routine in array array['public.edit_takeoff_plan_traces(uuid, jsonb)',
    'public.read_takeoff_plan_traces(uuid, uuid, text, uuid)']
  loop
    execute format('revoke all on function %s from public, anon, service_role', routine);
    execute format('grant execute on function %s to authenticated', routine);
  end loop;
end;
$$;

commit;
