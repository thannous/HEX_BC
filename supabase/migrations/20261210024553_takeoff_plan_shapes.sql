-- Shapes on a plan: a circle, a diamond or a rectangle an estimator poses on a page of a plan to mark what they mean to
-- measure or create as a poste, with a short label, linked to a poste then, later, or never.
--
-- A shape is the estimator's mark, not a measure: it holds no value. It lies on one page of one exact copy of a plan, by
-- its box normalised to [0, 1] on the visible page (after its own /Rotate, from its top-left corner, as a counted mark's
-- box): [x0, y0, x1, y1], x1 > x0 and y1 > y0. A circle and a diamond are drawn inscribed in their box; the screen gives a
-- circle a box square on paper. Its label is optional, at most 80 characters, without surrounding blanks. Its poste is
-- optional: a shape without one is « à rattacher », and linking it to a poste, or to another, or unlinking it, is a
-- gesture of its own, journaled. A poste no longer listed (removed from the list, private.takeoff_list_item_removed, or
-- left out of its latest revision, a revision of the DPGF accepted: private.takeoff_plan_shape_item_listed) takes no new
-- shape and no new link; its shapes stay linked, as its tracés stay, for the journal (the reader names it among the
-- removed postes: the screen shows them « à rattacher »). Counting a shape linked to a poste counted in pieces goes
-- through a counted mark (the screen's), never through this table: nothing here is a quantity.
--
-- The page is the counted marks' and the tracés' page of evidence (public.takeoff_count_pages): the same rules as the
-- tracés' writer decide which copy may receive a shape, in the same order (20261208032108_takeoff_plan_traces.sql,
-- 20261209055226_takeoff_plan_trace_confirmed_copy.sql): the copy a reading of this affaire sealed (an answer names its
-- logical identity, copy, generation and digest), else the copy the affaire's current confirmed preparation names, held
-- for share until the commit; a new page is a page the plan has. Nothing the client says is trusted.
--
-- Objects:
--   - public.takeoff_plan_shape_commands: one row per command applied (its intention key, unique in the affaire, and the
--     digest of its content; a replay answers its stored outcome).
--   - public.takeoff_plan_shapes: the shapes; their kind, box and author never change; their poste and label change by a
--     gesture (who, when, by which command: the last change); a removal is soft and final.
--   - public.takeoff_plan_shape_page_states: the revision of a page's shapes, one more per command applied (the client
--     sends the revision it saw: a stale one answers « stale », nothing written). Apart from the tracés' revision: a
--     shape changes no tracé's value, and a tracé no shape.
--   - public.takeoff_plan_shape_events: the journal, append-only: added, removed, linked (poste changed, or unlinked),
--     labelled, before and after, in the command's order.
--   - public.edit_takeoff_plan_shapes: the one writer, the server's (executable by the service role only, as every takeoff
--     command that takes the server's module default: public.send_takeoff_item_plan): it takes the member the route
--     authenticated and the tenant they work in, and checks the operator rule of the tracés for them, the tenant as the
--     application resolves it, and the takeoff module on for the tenant (its flag, or the server's default it is given).
--   - public.read_takeoff_plan_shapes: the reader of one copy's pages, the server's too (the affaire's read rule for the
--     member given, the module on).
--   Members read none of these relations directly: the module, which the server's default may turn on, is decided by the
--   server's reader only (row level security is on, without any policy).
--
-- Frozen: a shape linked to a poste whose quantity on this plan was sent to an estimate
-- (private.takeoff_plan_trace_item_sent, the tracés' rule) is neither removed, relinked, unlinked nor relabelled, and no
-- shape is linked to such a poste: a shape of a poste counted in pieces will prove its quantity.
--
-- What the previous application version sees while this is applied and after: nothing changes in its writes or answers.
-- Every new relation is written only by the writer above (as its owner); no column, constraint, policy or function of an
-- existing relation changes. The new foreign keys reference takeoff_count_pages and takeoff_list_items: their internal
-- triggers there fire when a row is deleted or rekeyed. A poste deleted (an affaire deleted) unlinks its shapes before
-- its affaire's pages take them away.
--
-- Locks of the writer, in the takeoff order: the affaire's row for share (a send holds it for no key update: the two
-- exclude each other, so « sent » is read committed), then, for a copy no answer names, the affaire's preparation for
-- share, then, for a command that names a poste, the list's key (private.lock_takeoff_item_list: a revision of the list
-- and the poste's check exclude each other, as for the retained counts), then one transaction advisory key per page of
-- evidence (plan, digest, page) for the shapes, then the rows it writes. The right and the module are checked again after
-- the last wait, with the member's membership, their tenant and the tenant's module flag held for share until the commit
-- (private.lock_takeoff_measure_reviewer's order): a switch of the active tenant, a revocation, a suspension or the module
-- turned off waits for the command, or the command sees it.
--
-- Locks of this migration: taken first, in one statement, without waiting (nowait); held for the DDL only. Nothing is
-- copied or backfilled.
begin;

set local lock_timeout = '5s';
-- The bodies are validated when they first run (the database tests run every one), as the tracés' migration does.
set local check_function_bodies = off;

-- The new foreign keys reference takeoff_count_pages and takeoff_list_items only (and the new tables themselves).
lock table public.takeoff_count_pages, public.takeoff_list_items in share row exclusive mode nowait;

-- 1. Direct writes. Only the writer (as the owner) writes these relations; the service role keeps its table rights, as on
--    every public table, but its direct write is refused; a cascade runs as the owner.
create function private.refuse_takeoff_plan_shape_direct_write()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if current_user = 'service_role' then
    raise exception 'TAKEOFF_SHAPES_WRITER_REQUIRED' using errcode = '42501';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke all on function private.refuse_takeoff_plan_shape_direct_write() from public, anon, authenticated, service_role;

-- A command and an event never change. A live shape changes its poste and its label only (with who, when and by which
-- command), or gains its removal; a removed shape never changes again, but for the poste a deleted poste takes away.
create function private.refuse_takeoff_plan_shape_update()
returns trigger language plpgsql set search_path = pg_catalog as $$
declare
  mutable text[] := array['item_id', 'label', 'changed_by', 'changed_at', 'changed_command_id', 'removed_by', 'removed_at',
    'removed_command_id'];
begin
  -- Read as documents: a field of another table's row is never named.
  if tg_table_name = 'takeoff_plan_shapes' and (to_jsonb(new) - mutable) = (to_jsonb(old) - mutable) then
    if to_jsonb(old) -> 'removed_at' = 'null'::jsonb then
      return new;
    end if;
    -- Removed: only a deleted poste's link goes (on delete set null).
    if to_jsonb(new) -> 'item_id' = 'null'::jsonb and (to_jsonb(new) - 'item_id') = (to_jsonb(old) - 'item_id') then
      return new;
    end if;
  end if;
  raise exception 'TAKEOFF_SHAPES_IMMUTABLE' using errcode = '42501';
end;
$$;
revoke all on function private.refuse_takeoff_plan_shape_update() from public, anon, authenticated, service_role;

-- 2. The commands applied: one per intention key in the affaire, with the digest of its content, the revision it saw and
--    the one it gave the page, and its outcome for a replay. Written first by the writer: what it changes names it.
create table public.takeoff_plan_shape_commands (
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
  constraint takeoff_plan_shape_commands_seen_check check (revision = seen_revision + 1),
  constraint takeoff_plan_shape_commands_page_fkey foreign key (page_id, tenant_id, project_id)
    references public.takeoff_count_pages (id, tenant_id, project_id) on delete cascade,
  constraint takeoff_plan_shape_commands_intent_key unique (tenant_id, project_id, intent_key),
  constraint takeoff_plan_shape_commands_scope_key unique (id, tenant_id, project_id, page_id)
);
create index takeoff_plan_shape_commands_page_idx on public.takeoff_plan_shape_commands (page_id);

-- 3. The shapes. The identity is the client's (an add is idempotent: the same identity with another content is refused).
create table public.takeoff_plan_shapes (
  id uuid primary key,
  tenant_id uuid not null,
  project_id uuid not null,
  page_id uuid not null,
  kind text not null check (kind in ('circle', 'diamond', 'rectangle')),
  box numeric[] not null,
  label text check (label is null or (label = pg_catalog.btrim(label) and pg_catalog.char_length(label) between 1 and 80)),
  item_id uuid,
  created_by uuid not null,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  added_command_id uuid not null,
  changed_by uuid,
  changed_at timestamptz,
  changed_command_id uuid,
  removed_by uuid,
  removed_at timestamptz,
  removed_command_id uuid,
  constraint takeoff_plan_shapes_box_check check (pg_catalog.cardinality(box) = 4 and pg_catalog.array_position(box, null) is null
    and box[1] >= 0 and box[2] >= 0 and box[3] <= 1 and box[4] <= 1 and box[3] > box[1] and box[4] > box[2]),
  constraint takeoff_plan_shapes_change_check check ((changed_by is null) = (changed_at is null)
    and (changed_at is null) = (changed_command_id is null)),
  constraint takeoff_plan_shapes_removal_check check ((removed_by is null) = (removed_at is null)
    and (removed_at is null) = (removed_command_id is null)),
  constraint takeoff_plan_shapes_page_fkey foreign key (page_id, tenant_id, project_id)
    references public.takeoff_count_pages (id, tenant_id, project_id) on delete cascade,
  -- A poste deleted (with its affaire) unlinks its shapes: only the poste's column goes.
  constraint takeoff_plan_shapes_item_fkey foreign key (item_id, tenant_id, project_id)
    references public.takeoff_list_items (id, tenant_id, project_id) on delete set null (item_id),
  constraint takeoff_plan_shapes_added_fkey foreign key (added_command_id, tenant_id, project_id, page_id)
    references public.takeoff_plan_shape_commands (id, tenant_id, project_id, page_id) on delete cascade,
  constraint takeoff_plan_shapes_changed_fkey foreign key (changed_command_id, tenant_id, project_id, page_id)
    references public.takeoff_plan_shape_commands (id, tenant_id, project_id, page_id) on delete cascade,
  constraint takeoff_plan_shapes_removed_fkey foreign key (removed_command_id, tenant_id, project_id, page_id)
    references public.takeoff_plan_shape_commands (id, tenant_id, project_id, page_id) on delete cascade
);
-- The page's cascade and the live shapes of a page (the reader, the limit); a poste's shapes; the commands' cascades.
create index takeoff_plan_shapes_page_idx on public.takeoff_plan_shapes (page_id);
create index takeoff_plan_shapes_live_page_idx on public.takeoff_plan_shapes (page_id) where removed_at is null;
create index takeoff_plan_shapes_item_idx on public.takeoff_plan_shapes (item_id) where item_id is not null;
create index takeoff_plan_shapes_added_idx on public.takeoff_plan_shapes (added_command_id);
create index takeoff_plan_shapes_changed_idx on public.takeoff_plan_shapes (changed_command_id) where changed_command_id is not null;
create index takeoff_plan_shapes_removed_idx on public.takeoff_plan_shapes (removed_command_id) where removed_command_id is not null;

-- 4. The revision of a page's shapes: one more per command applied (0, no row, before any).
create table public.takeoff_plan_shape_page_states (
  page_id uuid primary key,
  tenant_id uuid not null,
  project_id uuid not null,
  revision integer not null check (revision between 1 and 1000000),
  last_command_id uuid not null,
  updated_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint takeoff_plan_shape_page_states_page_fkey foreign key (page_id, tenant_id, project_id)
    references public.takeoff_count_pages (id, tenant_id, project_id) on delete cascade,
  constraint takeoff_plan_shape_page_states_command_fkey foreign key (last_command_id, tenant_id, project_id, page_id)
    references public.takeoff_plan_shape_commands (id, tenant_id, project_id, page_id) on delete cascade
);
create index takeoff_plan_shape_page_states_command_idx on public.takeoff_plan_shape_page_states (last_command_id);
create index takeoff_plan_shape_page_states_affaire_idx on public.takeoff_plan_shape_page_states (project_id, tenant_id);

-- 5. The journal: one event per gesture that changed something, in the command's order, with the page revision the
--    command gave, before and after. Append-only; it goes only with its affaire's pages.
create table public.takeoff_plan_shape_events (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  project_id uuid not null,
  page_id uuid not null,
  command_id uuid not null,
  revision integer not null check (revision between 1 and 1000000),
  ordinal integer not null check (ordinal between 1 and 50),
  event text not null check (event in ('added', 'removed', 'linked', 'labelled')),
  shape_id uuid not null,
  before jsonb check (before is null or (pg_catalog.jsonb_typeof(before) = 'object'
    and pg_catalog.octet_length(before::text) <= 8192)),
  after jsonb check (after is null or (pg_catalog.jsonb_typeof(after) = 'object'
    and pg_catalog.octet_length(after::text) <= 8192)),
  actor_id uuid not null,
  occurred_at timestamptz not null default pg_catalog.clock_timestamp(),
  constraint takeoff_plan_shape_events_shape_check check (
    (event <> 'added' or (before is null and after is not null))
    and (event = 'added' or (before is not null and after is not null))),
  constraint takeoff_plan_shape_events_command_fkey foreign key (command_id, tenant_id, project_id, page_id)
    references public.takeoff_plan_shape_commands (id, tenant_id, project_id, page_id) on delete cascade,
  constraint takeoff_plan_shape_events_order_key unique (command_id, ordinal)
);
create index takeoff_plan_shape_events_page_idx on public.takeoff_plan_shape_events (page_id, revision, ordinal);
create index takeoff_plan_shape_events_shape_idx on public.takeoff_plan_shape_events (shape_id);

do $$
declare
  relation text;
begin
  foreach relation in array array['takeoff_plan_shape_commands', 'takeoff_plan_shapes', 'takeoff_plan_shape_page_states',
    'takeoff_plan_shape_events']
  loop
    execute format('alter table public.%I enable row level security', relation);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', relation);
    execute format('grant select, insert, update, delete on public.%I to service_role', relation);
    execute format('create trigger %I before insert or update or delete on public.%I for each row execute function '
      || 'private.refuse_takeoff_plan_shape_direct_write()', relation || '_writer', relation);
    if relation in ('takeoff_plan_shape_commands', 'takeoff_plan_shapes', 'takeoff_plan_shape_events') then
      execute format('create trigger %I before update on public.%I for each row execute function '
        || 'private.refuse_takeoff_plan_shape_update()', relation || '_immutable', relation);
    end if;
    -- No policy and no grant to members: they read the shapes through the server's reader only (section 9), which
    -- decides the module with the server's default.
  end loop;
end;
$$;

-- 6. Checks of a command's input, before anything is read under a lock (the checks of a JSON value of the answers and
--    of the tracés are reused: private.takeoff_item_answer_is_uuid, _is_text, _is_number, private.takeoff_plan_trace_precise,
--    private.takeoff_count_page_geometry).

-- A box [x0, y0, x1, y1]: four numbers within [0, 1] with at most 30 decimal places, x1 > x0 and y1 > y0; typed; null
-- otherwise.
create function private.takeoff_plan_shape_box(p_value jsonb)
returns numeric[] language plpgsql immutable set search_path = '' as $$
declare
  box numeric[];
begin
  if pg_catalog.jsonb_typeof(p_value) is distinct from 'array' or pg_catalog.jsonb_array_length(p_value) <> 4
    or exists (select 1 from pg_catalog.jsonb_array_elements(p_value) v(value)
      where not private.takeoff_item_answer_is_number(v.value, 0, 1, false) or not private.takeoff_plan_trace_precise(v.value)) then
    return null;
  end if;
  box := array(select (v.value #>> '{}')::numeric from pg_catalog.jsonb_array_elements(p_value) with ordinality v(value, n)
    order by v.n);
  if box[3] <= box[1] or box[4] <= box[2] then
    return null;
  end if;
  return box;
end;
$$;

-- A label: JSON null (none), or one line of 1 to 80 characters without surrounding blanks (no line or paragraph break:
-- PLAN_SHAPE_LINE_BREAK, contracts.ts).
create function private.takeoff_plan_shape_label_ok(p_value jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_value = 'null'::jsonb or (private.takeoff_item_answer_is_text(p_value, null, 80)
    and (p_value #>> '{}') = pg_catalog.btrim(p_value #>> '{}')
    and (p_value #>> '{}') !~ '[\n\r\u000b\u000c\u0085\u2028\u2029]'), false)
$$;

-- A poste: JSON null (none) or an identity.
create function private.takeoff_plan_shape_item_ok(p_value jsonb)
returns boolean language sql immutable set search_path = '' as $$
  select coalesce(p_value = 'null'::jsonb or private.takeoff_item_answer_is_uuid(p_value), false)
$$;

-- A command's shape: {command_version: 1, intent_key, page: {plan_logical_id, plan_file_id, plan_generation (text or
-- null), plan_content_sha256, page, geometry}, seen_revision, gestures: 1 to 50 of
-- {type: add, id, kind, box, label, item_id} | {type: remove, id} | {type: link, id, item_id} | {type: label, id, label}},
-- label and item_id null or given, one add per identity, at most 200,000 bytes.
create function private.takeoff_plan_shape_command_well_formed(p_command jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  page_value jsonb;
  gesture jsonb;
  shaped boolean;
begin
  if pg_catalog.jsonb_typeof(p_command) is distinct from 'object' or pg_catalog.jsonb_typeof(p_command -> 'page') is distinct from 'object'
    or pg_catalog.jsonb_typeof(p_command -> 'gestures') is distinct from 'array' then
    return false;
  end if;
  page_value := p_command -> 'page';
  if not coalesce(pg_catalog.octet_length(p_command::text) <= 200000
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
    -- Assigned, not tested in the IF: a CASE inside an IF condition would end the condition at its first THEN.
    shaped := coalesce(case gesture ->> 'type'
        when 'add' then (gesture - array['type', 'id', 'kind', 'box', 'label', 'item_id']) = '{}'::jsonb
          and private.takeoff_item_answer_is_uuid(gesture -> 'id')
          and pg_catalog.jsonb_typeof(gesture -> 'kind') = 'string' and (gesture ->> 'kind') in ('circle', 'diamond', 'rectangle')
          and private.takeoff_plan_shape_box(gesture -> 'box') is not null
          and gesture ? 'label' and private.takeoff_plan_shape_label_ok(gesture -> 'label')
          and gesture ? 'item_id' and private.takeoff_plan_shape_item_ok(gesture -> 'item_id')
        when 'remove' then (gesture - array['type', 'id']) = '{}'::jsonb
          and private.takeoff_item_answer_is_uuid(gesture -> 'id')
        when 'link' then (gesture - array['type', 'id', 'item_id']) = '{}'::jsonb
          and private.takeoff_item_answer_is_uuid(gesture -> 'id')
          and gesture ? 'item_id' and private.takeoff_plan_shape_item_ok(gesture -> 'item_id')
        when 'label' then (gesture - array['type', 'id', 'label']) = '{}'::jsonb
          and private.takeoff_item_answer_is_uuid(gesture -> 'id')
          and gesture ? 'label' and private.takeoff_plan_shape_label_ok(gesture -> 'label')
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

-- 7. A shape as the journal and the reader give it.
create function private.takeoff_plan_shape_document(p_shape public.takeoff_plan_shapes)
returns jsonb language sql stable set search_path = '' as $$
  select pg_catalog.jsonb_build_object('id', p_shape.id, 'kind', p_shape.kind, 'box', pg_catalog.to_jsonb(p_shape.box),
    'label', p_shape.label, 'item_id', p_shape.item_id, 'created_by', p_shape.created_by, 'created_at', p_shape.created_at,
    'changed_by', p_shape.changed_by, 'changed_at', p_shape.changed_at)
$$;

-- Whether a poste of the affaire's list is in its latest revision (what every screen reads): a revision of the DPGF
-- accepted may leave it out, its identity kept. An affaire whose list has no revision recorded keeps its postes.
create function private.takeoff_plan_shape_item_listed(p_tenant_id uuid, p_project_id uuid, p_item_id uuid)
returns boolean language sql stable set search_path = '' as $$
  with latest as (
    select r.id from public.takeoff_list_revisions r where r.tenant_id = p_tenant_id and r.project_id = p_project_id
    order by r.revision desc limit 1
  )
  select not exists (select 1 from latest) or exists (select 1 from latest l join public.takeoff_list_revision_entries e
    on e.revision_id = l.id and e.item_id = p_item_id)
$$;

-- Whether a poste may receive a shape: listed in this affaire, not removed from the list nor left out of its latest
-- revision (read under the list's key, which the writer holds), its plan not sent. Raises the refusal otherwise.
create function private.takeoff_plan_shape_check_item(p_tenant_id uuid, p_project_id uuid, p_item_id uuid,
  p_plan_logical_id uuid)
returns void language plpgsql stable set search_path = '' as $$
begin
  if not exists (select 1 from public.takeoff_list_items i where i.id = p_item_id and i.tenant_id = p_tenant_id
      and i.project_id = p_project_id) then
    raise exception 'TAKEOFF_SHAPES_ITEM_NOT_FOUND' using errcode = 'P0002';
  end if;
  if private.takeoff_list_item_removed(p_tenant_id, p_project_id, p_item_id)
      or not private.takeoff_plan_shape_item_listed(p_tenant_id, p_project_id, p_item_id) then
    raise exception 'TAKEOFF_SHAPES_ITEM_REMOVED' using errcode = '55000';
  end if;
  if private.takeoff_plan_trace_item_sent(p_tenant_id, p_project_id, p_item_id, p_plan_logical_id) then
    raise exception 'TAKEOFF_SHAPES_PLAN_SENT' using errcode = '55000';
  end if;
end;
$$;

-- The rule of the affaire for the member the server gives, in the tenant it gives, as can_access_takeoff_scope decides it
-- for a session (20261121230719): that tenant is the one the member works in now, as the application resolves it
-- (public.current_tenant_id(), readActiveTenantMembership: the default membership first, then the oldest, among active
-- tenants), and the affaire is of that tenant, not archived; to write, its admin or the engineer who owns it; to read, its
-- owner, an admin or a director (public.can_read_affaire_intake_project).
create function private.takeoff_plan_shape_scope(p_tenant_id uuid, p_actor_id uuid, p_project_id uuid, p_write boolean)
returns boolean language sql stable set search_path = '' as $$
  select coalesce(p_tenant_id is not null and p_actor_id is not null
    and (select m.tenant_id from public.tenant_memberships m join public.tenants t on t.id = m.tenant_id and t.is_active
      where m.user_id = p_actor_id order by m.is_default desc, m.created_at asc limit 1) = p_tenant_id
    and exists (select 1 from public.estimate_projects p
      join public.tenant_memberships m on m.tenant_id = p.tenant_id and m.user_id = p_actor_id
      where p.id = p_project_id and p.tenant_id = p_tenant_id and not p.is_archived
        and case when p_write then m.role = 'admin'::public.tenant_role
            or (m.role = 'engineer'::public.tenant_role and p.user_id = p_actor_id)
          else p.user_id = p_actor_id or m.role in ('admin'::public.tenant_role, 'director'::public.tenant_role) end), false)
$$;

-- 8. The writer, the server's: p_command as checked above, for the member and the tenant the route authenticated. Answers {outcome: applied | stale | replayed,
--    revision}: applied (the page's new revision), stale (the revision seen is not the page's: nothing written, its
--    revision), replayed (the same intention key with the same content: the revision it gave, nothing written).
--    The right: an operator of the affaire (its admin, or the engineer who owns it; never on an archived affaire) in the
--    tenant they work in now (private.takeoff_plan_shape_scope), checked again after every wait; the takeoff module on for
--    the tenant (its flag, or p_module_default, the server's own default), checked again after the last wait. Refuses, with nothing written: TAKEOFF_SHAPES_INVALID, _FORBIDDEN, _DISABLED (the module off),
--    _INTENT_CONFLICT, _PLAN_NOT_FOUND (an add, or a new page, on a copy neither a reading of the affaire sealed nor its
--    confirmed preparation names; a gesture on a page registered with another file, or another generation when one is
--    named, than its own, unless the file named is such a sealed or confirmed copy of the same bytes, which is the same
--    plan: a new reading of identical bytes keeps the page's shapes), _PAGE_GEOMETRY_CONFLICT, _ITEM_NOT_FOUND, _ITEM_REMOVED (a new link to a poste
--    removed from the list or left out of its latest revision), _INVALID also for a new page beyond the plan's last page, _SHAPE_CONFLICT (an identity already used with
--    another content, or removed), _SHAPE_NOT_FOUND (on this page; or removed, for a link or a label), _PLAN_SENT (a
--    shape of a sent poste changed, or a shape linked to one), _LIMIT_EXCEEDED (300 live shapes on the page). A removal of
--    a shape already removed, an add of a live shape with the same content, a link to its own poste and a label it
--    already has change nothing (no event) but the revision.
create function public.edit_takeoff_plan_shapes(p_tenant_id uuid, p_actor_id uuid, p_project_id uuid, p_command jsonb,
  p_module_default boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor uuid := p_actor_id;
  tenant uuid := p_tenant_id;
  page_value jsonb;
  plan_logical uuid;
  plan_file uuid;
  plan_generation text;
  plan_sha text;
  page_number integer;
  intent uuid;
  seen integer;
  digest text;
  existing public.takeoff_plan_shape_commands%rowtype;
  given_box numeric[];
  given_rotation integer;
  given_user_unit numeric;
  given_width numeric;
  given_height numeric;
  this_page public.takeoff_count_pages%rowtype;
  sealed_file uuid;
  sealed_generation text;
  sealed_last_page integer;
  held_revision integer;
  adding boolean;
  now_at timestamptz;
  current_revision integer;
  next_revision integer;
  this_command uuid := pg_catalog.gen_random_uuid();
  result jsonb;
  this_gesture jsonb;
  this_shape public.takeoff_plan_shapes%rowtype;
  before_document jsonb;
  new_box numeric[];
  new_item uuid;
  new_label text;
  ordinal integer := 0;
begin
  if actor is null or p_project_id is null or not coalesce(private.takeoff_plan_shape_command_well_formed(p_command), false) then
    raise exception 'TAKEOFF_SHAPES_INVALID' using errcode = '22023';
  end if;
  -- The right proceeds only when it is true: an operator without an active tenant (suspended) is refused.
  if private.takeoff_plan_shape_scope(tenant, actor, p_project_id, true) is not true then
    raise exception 'TAKEOFF_SHAPES_FORBIDDEN' using errcode = '42501';
  end if;
  if coalesce(private.takeoff_module_enabled(tenant, coalesce(p_module_default, false)), false) is not true then
    raise exception 'TAKEOFF_SHAPES_DISABLED' using errcode = '55000';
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
  -- exclude each other), then, for a copy no answer names, the affaire's preparation (for share), then the page's shapes
  -- (plan, digest, page), whose commands follow one another.
  perform 1 from public.estimate_projects p where p.id = p_project_id and p.tenant_id = tenant for share;
  -- A copy no answer of the affaire names can only be the one the affaire's confirmed preparation names: its row is held
  -- until the commit, and only that row, at the revision held, may name the copy (the tracés' rule).
  if not exists (select 1 from public.takeoff_item_answers a where a.tenant_id = tenant and a.project_id = p_project_id
      and a.plan_logical_id = plan_logical and a.plan_file_id = plan_file and a.plan_content_sha256 = plan_sha) then
    select p.revision into held_revision from public.takeoff_preparations p
    where p.tenant_id = tenant and p.project_id = p_project_id for share;
  end if;
  -- A command that names a poste checks it under the list's key: a revision of the list waits for it, or it sees the
  -- revision (a poste left out of it takes no shape).
  if exists (select 1 from pg_catalog.jsonb_array_elements(p_command -> 'gestures') g(value)
      where g.value ->> 'type' in ('add', 'link') and g.value -> 'item_id' <> 'null'::jsonb) then
    perform private.lock_takeoff_item_list(p_project_id);
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(pg_catalog.concat_ws(':', 'takeoff-plan-shapes',
    tenant, p_project_id, plan_logical, plan_sha, page_number), 0));
  -- The right once more, after these waits and before anything is answered or written.
  if private.takeoff_plan_shape_scope(tenant, actor, p_project_id, true) is not true then
    raise exception 'TAKEOFF_SHAPES_FORBIDDEN' using errcode = '42501';
  end if;

  -- The same intention again: its outcome as its command committed it. Another content (or another member) under the
  -- same key is refused.
  select c.* into existing from public.takeoff_plan_shape_commands c
  where c.tenant_id = tenant and c.project_id = p_project_id and c.intent_key = intent;
  if found then
    if existing.actor_id is distinct from actor or existing.content_sha256 is distinct from digest then
      raise exception 'TAKEOFF_SHAPES_INTENT_CONFLICT' using errcode = '23505';
    end if;
    return pg_catalog.jsonb_build_object('outcome', 'replayed', 'revision', existing.revision);
  end if;

  -- The copy named, as a reading of this affaire sealed it (or, when no answer names it, as the preparation row held
  -- names it), never what the client says, with its last page, in one statement: one snapshot. What places something
  -- new (an add, a new page of evidence) needs it; the other gestures on a page already registered do not.
  select x.copy_file, x.copy_generation, x.copy_last_page
  into sealed_file, sealed_generation, sealed_last_page
  from (
    select s.copy_file, s.copy_generation, 1 as preference,
      private.takeoff_plan_trace_last_page(tenant, p_project_id, plan_logical, s.copy_file, plan_sha) as copy_last_page
    from private.takeoff_plan_trace_sealed_copy(tenant, p_project_id, plan_logical, plan_file, plan_generation, plan_sha)
      s(copy_file, copy_generation)
    union all
    select c.copy_file, c.copy_generation, 2, c.copy_last_page
    from private.takeoff_plan_trace_confirmed_copy(tenant, p_project_id, held_revision, plan_logical, plan_file, plan_sha)
      c(copy_file, copy_generation, copy_last_page)
    where (plan_generation is null or c.copy_generation = plan_generation)
      and not exists (select 1 from public.takeoff_item_answers a where a.tenant_id = tenant and a.project_id = p_project_id
        and a.plan_logical_id = plan_logical and a.plan_file_id = plan_file and a.plan_content_sha256 = plan_sha)
  ) x
  order by x.preference
  limit 1;
  adding := exists (select 1 from pg_catalog.jsonb_array_elements(p_command -> 'gestures') g(value) where g.value ->> 'type' = 'add');
  if adding and sealed_file is null then
    raise exception 'TAKEOFF_SHAPES_PLAN_NOT_FOUND' using errcode = 'P0002';
  end if;
  -- The page of evidence, when it exists: the geometry given must be its own.
  select g.* into this_page from public.takeoff_count_pages g
  where g.tenant_id = tenant and g.project_id = p_project_id and g.plan_logical_id = plan_logical
    and g.plan_content_sha256 = plan_sha and g.page = page_number;
  if found and (this_page.view_box is distinct from given_box or this_page.rotation is distinct from given_rotation
      or this_page.user_unit is distinct from given_user_unit or this_page.width is distinct from given_width
      or this_page.height is distinct from given_height) then
    raise exception 'TAKEOFF_SHAPES_PAGE_GEOMETRY_CONFLICT' using errcode = '22023';
  end if;
  -- A page registered names its copy: the file (and generation) it was registered with, or a copy of the same bytes a
  -- reading sealed or the preparation names (found above); never another file.
  if this_page.id is not null and sealed_file is null and (this_page.plan_file_id is distinct from plan_file
      or (plan_generation is not null and this_page.plan_generation is distinct from plan_generation)) then
    raise exception 'TAKEOFF_SHAPES_PLAN_NOT_FOUND' using errcode = 'P0002';
  end if;
  -- The revision seen: a stale one writes nothing (not even the page) and says the page's.
  current_revision := coalesce((select s.revision from public.takeoff_plan_shape_page_states s where s.page_id = this_page.id), 0);
  if current_revision <> seen then
    return pg_catalog.jsonb_build_object('outcome', 'stale', 'revision', current_revision);
  end if;
  if this_page.id is null then
    -- A new page of evidence: of a copy found above, a page the plan has, recorded with that copy and its generation.
    if sealed_file is null then
      raise exception 'TAKEOFF_SHAPES_PLAN_NOT_FOUND' using errcode = 'P0002';
    end if;
    if page_number > coalesce(sealed_last_page, 0) then
      raise exception 'TAKEOFF_SHAPES_INVALID' using errcode = '22023';
    end if;
    insert into public.takeoff_count_pages (tenant_id, project_id, plan_logical_id, plan_file_id, plan_generation,
      plan_content_sha256, page, geometry_version, view_box, rotation, user_unit, width, height)
    values (tenant, p_project_id, plan_logical, sealed_file, sealed_generation, plan_sha, page_number, 1, given_box,
      given_rotation, given_user_unit, given_width, given_height)
    on conflict on constraint takeoff_count_pages_page_key do nothing;
    -- A counted mark's or a tracé's command may have named this page first: its row stands, and the geometry given must
    -- be its.
    select g.* into this_page from public.takeoff_count_pages g
    where g.tenant_id = tenant and g.project_id = p_project_id and g.plan_logical_id = plan_logical
      and g.plan_content_sha256 = plan_sha and g.page = page_number;
    if this_page.view_box is distinct from given_box or this_page.rotation is distinct from given_rotation
      or this_page.user_unit is distinct from given_user_unit or this_page.width is distinct from given_width
      or this_page.height is distinct from given_height then
      raise exception 'TAKEOFF_SHAPES_PAGE_GEOMETRY_CONFLICT' using errcode = '22023';
    end if;
  end if;

  next_revision := current_revision + 1;
  result := pg_catalog.jsonb_build_object('outcome', 'applied', 'revision', next_revision);
  begin
    insert into public.takeoff_plan_shape_commands (id, tenant_id, project_id, page_id, intent_key, actor_id, content_sha256,
      seen_revision, revision, gesture_count, result)
    values (this_command, tenant, p_project_id, this_page.id, intent, actor, digest, seen, next_revision,
      pg_catalog.jsonb_array_length(p_command -> 'gestures'), result);
  exception when unique_violation then
    -- The same intention key, sent with another content for another page, committed first.
    raise exception 'TAKEOFF_SHAPES_INTENT_CONFLICT' using errcode = '23505';
  end;
  -- That insert may have waited for another command under the same intention (which then rolled back): the right and the
  -- module once more, after this last wait, with the member's membership, their tenant and its module flag held until the
  -- commit (a switch of the active tenant, a revocation, a suspension or the module turned off waits for this command, or
  -- this command sees it).
  perform 1 from public.tenant_memberships m where m.user_id = actor order by m.tenant_id for share;
  perform 1 from public.tenants t where t.id = tenant for share;
  perform 1 from public.feature_flags f where f.tenant_id = tenant and f.flag_key = 'TAKEOFF_MODULE_ENABLED' for share;
  if private.takeoff_plan_shape_scope(tenant, actor, p_project_id, true) is not true then
    raise exception 'TAKEOFF_SHAPES_FORBIDDEN' using errcode = '42501';
  end if;
  if coalesce(private.takeoff_module_enabled(tenant, coalesce(p_module_default, false)), false) is not true then
    raise exception 'TAKEOFF_SHAPES_DISABLED' using errcode = '55000';
  end if;

  for this_gesture in select g.value from pg_catalog.jsonb_array_elements(p_command -> 'gestures') with ordinality g(value, n)
    order by g.n
  loop
    this_shape := null;
    if this_gesture ->> 'type' = 'add' then
      new_box := private.takeoff_plan_shape_box(this_gesture -> 'box');
      new_item := case when this_gesture -> 'item_id' = 'null'::jsonb then null else (this_gesture ->> 'item_id')::uuid end;
      new_label := case when this_gesture -> 'label' = 'null'::jsonb then null else this_gesture ->> 'label' end;
      -- Within this affaire; an identity used elsewhere meets the key below.
      select s.* into this_shape from public.takeoff_plan_shapes s
      where s.id = (this_gesture ->> 'id')::uuid and s.tenant_id = tenant and s.project_id = p_project_id;
      if found then
        -- The same shape again (a resent add): nothing to do. Anything else under its identity is refused.
        if this_shape.page_id = this_page.id and this_shape.kind = this_gesture ->> 'kind' and this_shape.box = new_box
          and this_shape.label is not distinct from new_label and this_shape.item_id is not distinct from new_item
          and this_shape.removed_at is null then
          continue;
        end if;
        raise exception 'TAKEOFF_SHAPES_SHAPE_CONFLICT' using errcode = '23505';
      end if;
      if new_item is not null then
        perform private.takeoff_plan_shape_check_item(tenant, p_project_id, new_item, plan_logical);
      end if;
      begin
        insert into public.takeoff_plan_shapes (id, tenant_id, project_id, page_id, kind, box, label, item_id, created_by,
          added_command_id)
        values ((this_gesture ->> 'id')::uuid, tenant, p_project_id, this_page.id, this_gesture ->> 'kind', new_box, new_label,
          new_item, actor, this_command)
        returning * into this_shape;
      exception when unique_violation then
        -- The same identity posed by another command (on another page, in another affaire) committed first.
        raise exception 'TAKEOFF_SHAPES_SHAPE_CONFLICT' using errcode = '23505';
      end;
      ordinal := ordinal + 1;
      insert into public.takeoff_plan_shape_events (tenant_id, project_id, page_id, command_id, revision, ordinal, event,
        shape_id, after, actor_id)
      values (tenant, p_project_id, this_page.id, this_command, next_revision, ordinal, 'added', this_shape.id,
        private.takeoff_plan_shape_document(this_shape), actor);
      continue;
    end if;

    -- The other gestures name a shape of this page.
    select s.* into this_shape from public.takeoff_plan_shapes s
    where s.id = (this_gesture ->> 'id')::uuid and s.tenant_id = tenant and s.project_id = p_project_id
      and s.page_id = this_page.id;
    if not found then
      raise exception 'TAKEOFF_SHAPES_SHAPE_NOT_FOUND' using errcode = 'P0002';
    end if;
    if this_gesture ->> 'type' = 'remove' and this_shape.removed_at is not null then
      continue;
    end if;
    if this_shape.removed_at is not null then
      raise exception 'TAKEOFF_SHAPES_SHAPE_NOT_FOUND' using errcode = 'P0002';
    end if;
    new_item := case when this_gesture ->> 'type' = 'link' then
      case when this_gesture -> 'item_id' = 'null'::jsonb then null else (this_gesture ->> 'item_id')::uuid end
      else this_shape.item_id end;
    new_label := case when this_gesture ->> 'type' = 'label' then
      case when this_gesture -> 'label' = 'null'::jsonb then null else this_gesture ->> 'label' end
      else this_shape.label end;
    if this_gesture ->> 'type' = 'link' and this_shape.item_id is not distinct from new_item then
      continue;
    end if;
    if this_gesture ->> 'type' = 'label' and this_shape.label is not distinct from new_label then
      continue;
    end if;
    -- A shape of a sent poste no longer changes.
    if this_shape.item_id is not null
      and private.takeoff_plan_trace_item_sent(tenant, p_project_id, this_shape.item_id, plan_logical) then
      raise exception 'TAKEOFF_SHAPES_PLAN_SENT' using errcode = '55000';
    end if;
    if this_gesture ->> 'type' = 'link' and new_item is not null then
      perform private.takeoff_plan_shape_check_item(tenant, p_project_id, new_item, plan_logical);
    end if;
    before_document := private.takeoff_plan_shape_document(this_shape);
    now_at := pg_catalog.clock_timestamp();
    ordinal := ordinal + 1;
    if this_gesture ->> 'type' = 'remove' then
      update public.takeoff_plan_shapes s set removed_by = actor, removed_at = now_at, removed_command_id = this_command
      where s.id = this_shape.id;
      insert into public.takeoff_plan_shape_events (tenant_id, project_id, page_id, command_id, revision, ordinal, event,
        shape_id, before, after, actor_id)
      values (tenant, p_project_id, this_page.id, this_command, next_revision, ordinal, 'removed', this_shape.id,
        before_document, pg_catalog.jsonb_build_object('removed_at', now_at, 'removed_by', actor), actor);
    else
      update public.takeoff_plan_shapes s set item_id = new_item, label = new_label, changed_by = actor, changed_at = now_at,
        changed_command_id = this_command
      where s.id = this_shape.id
      returning * into this_shape;
      insert into public.takeoff_plan_shape_events (tenant_id, project_id, page_id, command_id, revision, ordinal, event,
        shape_id, before, after, actor_id)
      values (tenant, p_project_id, this_page.id, this_command, next_revision, ordinal,
        case when this_gesture ->> 'type' = 'link' then 'linked' else 'labelled' end, this_shape.id, before_document,
        private.takeoff_plan_shape_document(this_shape), actor);
    end if;
  end loop;

  -- Bounded: 300 live shapes on a page (PLAN_SHAPE_LIMITS, contracts.ts).
  if (select count(*) > 300 from public.takeoff_plan_shapes s where s.page_id = this_page.id and s.removed_at is null) then
    raise exception 'TAKEOFF_SHAPES_LIMIT_EXCEEDED' using errcode = '22023';
  end if;
  insert into public.takeoff_plan_shape_page_states (page_id, tenant_id, project_id, revision, last_command_id)
  values (this_page.id, tenant, p_project_id, next_revision, this_command)
  on conflict (page_id) do update set revision = excluded.revision, last_command_id = excluded.last_command_id,
    updated_at = pg_catalog.clock_timestamp();
  return result;
end;
$$;

-- 9. The reader, the server's, for the member it gives when they read the affaire in the tenant it gives (null otherwise): every page of one copy of a plan (its logical
--    identity and the digest of its bytes) whose shapes have a state, in page order, with its geometry as registered, its
--    revision and its live shapes (in the order they were posed); the postes among those linked that were removed from
--    the list or left out of its latest revision, and every poste whose quantity on this plan was sent, with or without
--    shapes (their shapes are frozen, and no shape is linked to them: the window that links a shape leaves them out).
--    The takeoff module off for the tenant (its flag, or p_module_default), nothing is read.
create function public.read_takeoff_plan_shapes(p_tenant_id uuid, p_actor_id uuid, p_project_id uuid,
  p_plan_logical_id uuid, p_plan_content_sha256 text, p_module_default boolean)
returns jsonb language sql stable security definer set search_path = '' as $$
  with reader as (
    select p_tenant_id as tenant_id
    where private.takeoff_plan_shape_scope(p_tenant_id, p_actor_id, p_project_id, false)
      and coalesce(private.takeoff_module_enabled(p_tenant_id, coalesce(p_module_default, false)), false)
  ), pages as materialized (
    select g.id, g.page, g.geometry_version, g.view_box, g.rotation, g.user_unit, g.width, g.height, g.plan_file_id,
      g.plan_generation, s.revision
    from reader r
    join public.takeoff_count_pages g on g.tenant_id = r.tenant_id and g.project_id = p_project_id
      and g.plan_logical_id = p_plan_logical_id and g.plan_content_sha256 = p_plan_content_sha256
    join public.takeoff_plan_shape_page_states s on s.page_id = g.id
  ), postes as (
    select distinct s.item_id from public.takeoff_plan_shapes s join pages g on g.id = s.page_id
    where s.removed_at is null and s.item_id is not null
  )
  select pg_catalog.jsonb_build_object('plan_logical_id', p_plan_logical_id, 'plan_content_sha256', p_plan_content_sha256,
    'sent_item_ids', coalesce((select pg_catalog.jsonb_agg(c.item_id order by c.item_id) from (
        select p.item_id from public.takeoff_item_send_parts p where p.tenant_id = r.tenant_id and p.project_id = p_project_id
          and p.plan_logical_id = p_plan_logical_id and p.state = 'live'
        union
        select a.item_id from public.takeoff_item_answers a where a.tenant_id = r.tenant_id and a.project_id = p_project_id
          and a.plan_logical_id = p_plan_logical_id and not a.comparison_only) c
      where private.takeoff_plan_trace_item_sent(r.tenant_id, p_project_id, c.item_id, p_plan_logical_id)), '[]'::jsonb),
    'removed_item_ids', coalesce((select pg_catalog.jsonb_agg(i.item_id order by i.item_id) from postes i
      where private.takeoff_list_item_removed(r.tenant_id, p_project_id, i.item_id)
        or not private.takeoff_plan_shape_item_listed(r.tenant_id, p_project_id, i.item_id)), '[]'::jsonb),
    'pages', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('page', g.page, 'revision', g.revision,
        'geometry', pg_catalog.jsonb_build_object('version', g.geometry_version, 'view_box', pg_catalog.to_jsonb(g.view_box),
          'rotation', g.rotation, 'user_unit', g.user_unit, 'width', g.width, 'height', g.height),
        'plan_file_id', g.plan_file_id, 'plan_generation', g.plan_generation,
        'shapes', coalesce((select pg_catalog.jsonb_agg(private.takeoff_plan_shape_document(s) order by s.created_at, s.id)
          from public.takeoff_plan_shapes s where s.page_id = g.id and s.removed_at is null), '[]'::jsonb))
      order by g.page) from pages g), '[]'::jsonb))
  from reader r
$$;

do $$
declare
  routine text;
begin
  foreach routine in array array['private.takeoff_plan_shape_box(jsonb)', 'private.takeoff_plan_shape_label_ok(jsonb)',
    'private.takeoff_plan_shape_item_ok(jsonb)', 'private.takeoff_plan_shape_command_well_formed(jsonb)',
    'private.takeoff_plan_shape_document(public.takeoff_plan_shapes)',
    'private.takeoff_plan_shape_check_item(uuid, uuid, uuid, uuid)', 'private.takeoff_plan_shape_item_listed(uuid, uuid, uuid)',
    'private.takeoff_plan_shape_scope(uuid, uuid, uuid, boolean)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', routine);
  end loop;
  -- The server's only: it gives the member and the tenant it authenticated, and its module default.
  foreach routine in array array['public.edit_takeoff_plan_shapes(uuid, uuid, uuid, jsonb, boolean)',
    'public.read_takeoff_plan_shapes(uuid, uuid, uuid, uuid, text, boolean)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated', routine);
    execute format('grant execute on function %s to service_role', routine);
  end loop;
end;
$$;

commit;
