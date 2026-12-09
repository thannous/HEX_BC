-- The vertical part of a poste (lot 2c of the vertical links): the quantity a poste takes from its affaire's rubric
-- « Liaisons verticales » (20261209015642_takeoff_vertical_registers.sql). It belongs to no plan: in the affaire's scope it
-- adds to the plan measures of the poste; a total typed for the whole affaire still replaces both. Its send to an estimate
-- is a later lot: nothing here reaches a devis.
--
-- Objects:
-- - public.takeoff_item_vertical_parts: at most one row per poste, kept when the part is withdrawn (active = false, its
--   last content kept) and reused when the part is added again, so its id stays and its revision only grows. It holds
--   the measure (a length in the poste's length unit, or slabs crossed in a unit of pieces), the quantity, the unit, the
--   selection (the whole rubric, one gaine as read then, or the verticals out of any gaine; the lines by nature and by the
--   spelling keys of their material and diameter, with the spellings shown) and the generations it was computed at
--   (the rubric's, the level stack's, the list's). The figure is computed by the application server from the rubric read
--   at those generations; the writer binds it to them under lock.
-- - public.takeoff_item_vertical_part_events: the journal and the receipt of each command (« ajoutée », « mise à jour »,
--   « retirée »), with its intent key, its digest, its author and the part before and after.
-- - private.takeoff_item_vertical_part_lines_ok(jsonb): the shape of a selection's lines.
-- - private.takeoff_item_actor_writer(uuid, uuid, uuid): the rights of an explicit actor (the server's call), the rule
--   private.can_save_takeoff_symbol_search already states (the company the actor works in now, the affaire not archived,
--   an administrator or the engineer who owns it) and the takeoff operator's rule (private.takeoff_item_list_writer).
-- - public.set_takeoff_item_vertical_part(uuid, uuid, uuid, jsonb): the only writer, service role only.
-- - private.write_takeoff_item_review: one branch added to the DPGF gap check of an acceptance (the part, in the
--   affaire's scope), by replacing one anchor that must occur exactly once (as 20261208100000 does).
-- - public.review_takeoff_items: the automatic DPGF proposal (« poste sans quantité ») is refused when the poste holds an
--   active part, by the same technique.
--
-- What a previous application version sees: nothing it reads or writes changes. It never creates a part, so no part
-- exists while it runs alone; the acceptance's gap check and the DPGF proposal behave as before for a poste without one.
-- Should it run against parts written by the new version, the database counts them at acceptance (a gap it does not
-- show may make its acceptance stale: the safe direction) and its tab shows the poste's total without them.
--
-- Locks of this migration: public.takeoff_list_items (the foreign-key target) in SHARE ROW EXCLUSIVE mode, taken first
-- and without waiting, held for this short transaction: it blocks the creation of a poste for that time, not its reads.
-- Then the two functions are replaced. Nothing is copied or backfilled.
--
-- Locks of the writer, in this order: the affaire's row for share; the advisory key takeoff-item-review:<affaire> (the
-- review command's and the send's); the list's key (private.lock_takeoff_item_list); the level stack's row for share; the
-- rubric's row for share; the part's row for update (always last). The rubric's writer takes the affaire (key share), the
-- stack (share), then the rubric (update), and no key of the list or the review: the two never wait on each other in a
-- cycle. The final rights are decided after membership then tenant are locked for share, the order
-- set_active_tenant_membership_default takes them.
begin;

set local lock_timeout = '5s';

lock table public.takeoff_list_items in share row exclusive mode nowait;

-- The lines of a selection: 1 to 1,200 distinct (nature, material key, diameter key), in their canonical order (the
-- triple compared byte by byte), each with exactly its five keys. A key is the rubric's spelling key ('' when not
-- given); a spelling shown is the rubric's first spelling of its key, null exactly when the key is ''. « Not given » and
-- a text are never the same line, nor « DN 100 », « Ø100 » and « 100 » (the keys keep their families). Never raises.
create function private.takeoff_item_vertical_part_lines_ok(p_lines jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  line jsonb;
  previous text[];
  current_ text[];
begin
  if p_lines is null or pg_catalog.jsonb_typeof(p_lines) <> 'array'
    or pg_catalog.jsonb_array_length(p_lines) not between 1 and 1200 then
    return false;
  end if;
  for line in select value from pg_catalog.jsonb_array_elements(p_lines) loop
    if not coalesce(private.takeoff_item_send_keys(line, array['nature', 'material_key', 'diameter_key', 'material', 'diameter']), false)
      or pg_catalog.jsonb_typeof(line -> 'nature') <> 'string'
      or not coalesce((line ->> 'nature') ~ '^[A-Z][A-Z0-9]{0,7}$', false)
      or pg_catalog.jsonb_typeof(line -> 'material_key') <> 'string'
      or pg_catalog.char_length(line ->> 'material_key') > 120 or (line ->> 'material_key') ~ '[[:cntrl:]]'
      or pg_catalog.jsonb_typeof(line -> 'diameter_key') <> 'string'
      or pg_catalog.char_length(line ->> 'diameter_key') > 40 or (line ->> 'diameter_key') ~ '[[:cntrl:]]'
      or (case when line ->> 'material_key' = '' then line -> 'material' <> 'null'::jsonb
        else private.takeoff_level_json_text(line -> 'material', 1, 60) is null end)
      or (case when line ->> 'diameter_key' = '' then line -> 'diameter' <> 'null'::jsonb
        else private.takeoff_level_json_text(line -> 'diameter', 1, 20) is null end) then
      return false;
    end if;
    current_ := array[line ->> 'nature', line ->> 'material_key', line ->> 'diameter_key'];
    -- Strictly increasing: distinct and in one order, so a selection has one spelling (and one digest).
    if previous is not null and not ((previous[1] collate "C", previous[2] collate "C", previous[3] collate "C")
        < (current_[1] collate "C", current_[2] collate "C", current_[3] collate "C")) then
      return false;
    end if;
    previous := current_;
  end loop;
  return true;
end;
$$;
revoke all on function private.takeoff_item_vertical_part_lines_ok(jsonb) from public, anon, authenticated, service_role;

create table public.takeoff_item_vertical_parts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  project_id uuid not null,
  item_id uuid not null,
  -- Withdrawn: false, the last content kept. Added again: the same row, one revision on.
  active boolean not null,
  revision integer not null check (revision >= 1),
  measure text not null check (measure in ('length', 'slabs')),
  quantity numeric not null check (quantity > 0 and quantity <= 999999999.999 and quantity = pg_catalog.round(quantity, 3)),
  unit text not null check (unit = pg_catalog.btrim(unit) and pg_catalog.char_length(unit) between 1 and 16 and unit !~ '[[:cntrl:]]'),
  scope_kind text not null check (scope_kind in ('all', 'shaft', 'outside')),
  -- The gaine as read when the part was computed: its id (history, no key: the rubric may remove it), its number, its
  -- label (a gaine without label is valid). All three null outside a gaine.
  shaft_id uuid,
  shaft_number integer check (shaft_number between 1 and 999),
  shaft_label text check (shaft_label is null or (shaft_label = pg_catalog.btrim(shaft_label)
    and pg_catalog.char_length(shaft_label) between 1 and 60 and shaft_label !~ '[[:cntrl:]]')),
  lines jsonb not null check (private.takeoff_item_vertical_part_lines_ok(lines) is true),
  verticals_count integer not null check (verticals_count between 1 and 400),
  left_out_count integer not null check (left_out_count between 0 and 1200),
  register_revision integer not null check (register_revision >= 1),
  stack_revision integer not null check (stack_revision >= 0),
  -- The list revision (its number) that gave the poste the unit the part was computed in.
  list_revision integer not null check (list_revision >= 1),
  set_by uuid not null,
  set_at timestamptz not null,
  constraint takeoff_item_vertical_parts_slabs_check check (measure <> 'slabs' or quantity = pg_catalog.trunc(quantity)),
  constraint takeoff_item_vertical_parts_shaft_check check (case when scope_kind = 'shaft'
    then shaft_id is not null and shaft_number is not null
    else shaft_id is null and shaft_number is null and shaft_label is null end),
  constraint takeoff_item_vertical_parts_item_key unique (tenant_id, project_id, item_id),
  constraint takeoff_item_vertical_parts_item_fkey foreign key (item_id, tenant_id, project_id)
    references public.takeoff_list_items (id, tenant_id, project_id) on delete cascade
);

create table public.takeoff_item_vertical_part_events (
  id bigint generated always as identity primary key,
  tenant_id uuid not null,
  project_id uuid not null,
  item_id uuid not null,
  -- The part's id and the revision the command gave it (history: no key to the part).
  part_id uuid not null,
  revision integer not null check (revision >= 1),
  action text not null check (action in ('set', 'updated', 'withdrawn')),
  intent_key uuid not null,
  command_sha256 text not null check (command_sha256 ~ '^[0-9a-f]{64}$'),
  actor_id uuid not null,
  at timestamptz not null,
  -- The part as it was (null before its first addition; at a withdrawal, still its quantity, unit, selection and
  -- generations) and as the command left it.
  before jsonb check (before is null or pg_catalog.jsonb_typeof(before) = 'object'),
  after jsonb not null check (pg_catalog.jsonb_typeof(after) = 'object'),
  constraint takeoff_item_vertical_part_events_revision_key unique (tenant_id, project_id, item_id, revision),
  constraint takeoff_item_vertical_part_events_intent_key unique (tenant_id, project_id, intent_key),
  constraint takeoff_item_vertical_part_events_item_fkey foreign key (item_id, tenant_id, project_id)
    references public.takeoff_list_items (id, tenant_id, project_id) on delete cascade
);
create index takeoff_item_vertical_part_events_history_idx
  on public.takeoff_item_vertical_part_events (tenant_id, project_id, item_id, at desc, id desc);

-- Direct writes. Only the writer below (as the owner) writes these tables. The service role keeps its table rights, as on
-- every public table, but its direct write is refused: it would store a figure under the rubric's name without the
-- writer's checks. A cascade from a poste runs as the owner and passes.
create function private.refuse_takeoff_item_vertical_part_direct_write()
returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  if current_user = 'service_role' then
    raise exception 'TAKEOFF_VERTICAL_PART_WRITER_REQUIRED' using errcode = '42501';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke all on function private.refuse_takeoff_item_vertical_part_direct_write() from public, anon, authenticated, service_role;

do $$
declare
  relation text;
begin
  foreach relation in array array['takeoff_item_vertical_parts', 'takeoff_item_vertical_part_events'] loop
    execute format('alter table public.%I enable row level security', relation);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', relation);
    execute format('grant select on public.%I to authenticated', relation);
    execute format('grant select, insert, update, delete on public.%I to service_role', relation);
    execute format('create trigger %I before insert or update or delete on public.%I for each row execute function '
      || 'private.refuse_takeoff_item_vertical_part_direct_write()', relation || '_writer', relation);
    -- Read as the affaire is read, in the tenant the member works in now.
    execute format('create policy %I on public.%I for select to authenticated using '
      || '((select private.can_access_takeoff_scope(tenant_id, project_id, null, false)))', relation || '_reader_select',
      relation);
  end loop;
end;
$$;

-- The rights of an explicit actor, for a writer the server calls with the actor of the session: the company the actor
-- works in now (the first active one in the product's order), the affaire not archived, an administrator or the engineer
-- who owns it; and the takeoff operator's rule. auth.uid() plays no part: the caller is the service role.
create function private.takeoff_item_actor_writer(p_tenant_id uuid, p_project_id uuid, p_actor uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select p_tenant_id is not null and p_project_id is not null and p_actor is not null
    and coalesce(private.can_save_takeoff_symbol_search(p_tenant_id, p_project_id, p_actor), false)
    and coalesce(private.takeoff_item_list_writer(p_tenant_id, p_project_id, p_actor), false)
$$;
revoke all on function private.takeoff_item_actor_writer(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- A part as the writer returns it and the journal keeps it.
create function private.takeoff_item_vertical_part_json(p public.takeoff_item_vertical_parts)
returns jsonb language sql immutable set search_path = '' as $$
  select pg_catalog.jsonb_build_object('id', p.id, 'item_id', p.item_id, 'active', p.active, 'revision', p.revision,
    'measure', p.measure, 'quantity', p.quantity, 'unit', p.unit, 'scope_kind', p.scope_kind, 'shaft_id', p.shaft_id,
    'shaft_number', p.shaft_number, 'shaft_label', p.shaft_label, 'lines', p.lines, 'verticals_count', p.verticals_count,
    'left_out_count', p.left_out_count, 'register_revision', p.register_revision, 'stack_revision', p.stack_revision,
    'list_revision', p.list_revision, 'set_by', p.set_by, 'set_at', p.set_at)
$$;
revoke all on function private.takeoff_item_vertical_part_json(public.takeoff_item_vertical_parts)
  from public, anon, authenticated, service_role;

-- A command, checked whole before anything is read under a lock. Never raises.
create function private.takeoff_item_vertical_part_command_ok(p_command jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
declare
  part jsonb := p_command -> 'part';
  quantity numeric;
begin
  if p_command is null or pg_catalog.octet_length(p_command::text) > 1000000
    or not coalesce(private.takeoff_item_send_keys(p_command, array['intent_key', 'item_id', 'gesture', 'expected_revision'],
      array['part']), false)
    or private.takeoff_level_json_uuid(p_command -> 'intent_key') is null
    or private.takeoff_level_json_uuid(p_command -> 'item_id') is null
    or pg_catalog.jsonb_typeof(p_command -> 'gesture') <> 'string'
    or (p_command ->> 'gesture') not in ('set', 'withdraw')
    or private.takeoff_level_json_integer(p_command -> 'expected_revision', 0, 2147483647) is null
    or ((p_command ->> 'gesture') = 'withdraw') = (part is not null) then
    return false;
  end if;
  if part is null then
    return true;
  end if;
  if not coalesce(private.takeoff_item_send_keys(part, array['measure', 'quantity', 'unit', 'scope_kind', 'shaft_id',
      'shaft_number', 'shaft_label', 'lines', 'verticals_count', 'left_out_count', 'register_revision', 'stack_revision',
      'list_revision']), false)
    or pg_catalog.jsonb_typeof(part -> 'measure') <> 'string' or (part ->> 'measure') not in ('length', 'slabs')
    or pg_catalog.jsonb_typeof(part -> 'quantity') <> 'number'
    or private.takeoff_level_json_text(part -> 'unit', 1, 16) is null
    or pg_catalog.jsonb_typeof(part -> 'scope_kind') <> 'string' or (part ->> 'scope_kind') not in ('all', 'shaft', 'outside')
    or (case when part ->> 'scope_kind' = 'shaft'
      then private.takeoff_level_json_uuid(part -> 'shaft_id') is null
        or private.takeoff_level_json_integer(part -> 'shaft_number', 1, 999) is null
        or (part -> 'shaft_label' <> 'null'::jsonb and private.takeoff_level_json_text(part -> 'shaft_label', 1, 60) is null)
      else part -> 'shaft_id' <> 'null'::jsonb or part -> 'shaft_number' <> 'null'::jsonb
        or part -> 'shaft_label' <> 'null'::jsonb end)
    or not private.takeoff_item_vertical_part_lines_ok(part -> 'lines')
    or private.takeoff_level_json_integer(part -> 'verticals_count', 1, 400) is null
    or private.takeoff_level_json_integer(part -> 'left_out_count', 0, 1200) is null
    or private.takeoff_level_json_integer(part -> 'register_revision', 1, 2147483647) is null
    or private.takeoff_level_json_integer(part -> 'stack_revision', 0, 2147483647) is null
    or private.takeoff_level_json_integer(part -> 'list_revision', 1, 2147483647) is null then
    return false;
  end if;
  quantity := (part ->> 'quantity')::numeric;
  return quantity > 0 and quantity <= 999999999.999 and quantity = pg_catalog.round(quantity, 3)
    and (part ->> 'measure' <> 'slabs' or quantity = pg_catalog.trunc(quantity));
end;
$$;
revoke all on function private.takeoff_item_vertical_part_command_ok(jsonb) from public, anon, authenticated, service_role;

-- The only writer, called by the application server with the actor of the session: the server read the rubric under the
-- member's session, computed the figure with the application's rule and hands the facts here. Gestures: `set` (add the
-- part, or replace its content) and `withdraw`, each naming the part's revision it saw (0: never created). In this
-- order: the command's form; the actor's rights; the locks (above); a command already received under its intent key
-- answers its first result, whatever changed since, or is a conflict when its content or its author differs; the rights
-- again, membership then tenant locked for share. Then, for `set`: the poste in the affaire's latest list revision, which
-- is the one named, in the unit named; the rubric's and the stack's generations named; the gaine named as the rubric
-- holds it; the part's revision; no total typed for the whole affaire (an hypothesis not included is one too). For
-- `withdraw`: the part active at the revision named (a whole-affaire total or a gaine gone never prevents it). Then the
-- part is written and its event journaled, in one statement each.
create function public.set_takeoff_item_vertical_part(p_tenant_id uuid, p_project_id uuid, p_actor uuid, p_command jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  gesture text := p_command ->> 'gesture';
  item uuid;
  intent uuid;
  expected integer;
  part jsonb := p_command -> 'part';
  digest text;
  receipt public.takeoff_item_vertical_part_events%rowtype;
  stored public.takeoff_item_vertical_parts%rowtype;
  written public.takeoff_item_vertical_parts%rowtype;
  register_revision integer;
  stack_revision integer;
  latest_revision integer;
  latest_revision_id uuid;
  poste_unit text;
  now_ timestamptz := pg_catalog.clock_timestamp();
  action_ text;
  before_ jsonb;
begin
  if p_tenant_id is null or p_project_id is null or p_actor is null
    or not private.takeoff_item_vertical_part_command_ok(p_command) then
    raise exception 'TAKEOFF_VERTICAL_PART_INVALID' using errcode = '22023';
  end if;
  item := (p_command ->> 'item_id')::uuid;
  intent := (p_command ->> 'intent_key')::uuid;
  expected := (p_command ->> 'expected_revision')::integer;
  digest := private.takeoff_sha256(p_command);
  if private.takeoff_item_actor_writer(p_tenant_id, p_project_id, p_actor) is not true then
    raise exception 'TAKEOFF_VERTICAL_PART_FORBIDDEN' using errcode = '42501';
  end if;

  perform 1 from public.estimate_projects p where p.id = p_project_id and p.tenant_id = p_tenant_id for share;
  if not found then
    raise exception 'TAKEOFF_VERTICAL_PART_FORBIDDEN' using errcode = '42501';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('takeoff-item-review:' || p_project_id::text, 0));
  -- The receipt first: a command received answers the same, even when the rubric has changed since.
  select e.* into receipt from public.takeoff_item_vertical_part_events e
  where e.tenant_id = p_tenant_id and e.project_id = p_project_id and e.intent_key = intent;
  if found then
    if receipt.actor_id is distinct from p_actor or receipt.command_sha256 is distinct from digest then
      raise exception 'TAKEOFF_VERTICAL_PART_INTENT_CONFLICT' using errcode = '23505';
    end if;
    return receipt.after || pg_catalog.jsonb_build_object('action', receipt.action, 'replayed', true);
  end if;
  perform private.lock_takeoff_item_list(p_project_id);
  select s.revision into stack_revision from public.takeoff_level_stacks s
  where s.tenant_id = p_tenant_id and s.project_id = p_project_id for share;
  stack_revision := coalesce(stack_revision, 0);
  select r.revision into register_revision from public.takeoff_vertical_registers r
  where r.tenant_id = p_tenant_id and r.project_id = p_project_id for share;
  select v.* into stored from public.takeoff_item_vertical_parts v
  where v.tenant_id = p_tenant_id and v.project_id = p_project_id and v.item_id = item for update;

  -- The final decision on the rights, after the last wait: membership then tenant held as they are.
  perform 1 from public.tenant_memberships m where m.tenant_id = p_tenant_id and m.user_id = p_actor for share;
  perform 1 from public.tenants t where t.id = p_tenant_id for share;
  if private.takeoff_item_actor_writer(p_tenant_id, p_project_id, p_actor) is not true then
    raise exception 'TAKEOFF_VERTICAL_PART_FORBIDDEN' using errcode = '42501';
  end if;

  if gesture = 'withdraw' then
    if stored.id is null or not stored.active or stored.revision <> expected then
      raise exception 'TAKEOFF_VERTICAL_PART_STALE' using errcode = '40001', detail = 'poste';
    end if;
    before_ := private.takeoff_item_vertical_part_json(stored);
    update public.takeoff_item_vertical_parts v set active = false, revision = v.revision + 1, set_by = p_actor, set_at = now_
    where v.id = stored.id
    returning v.* into written;
    action_ := 'withdrawn';
  else
    -- The poste in the latest list revision, which is the one the figure was computed in, in the same unit.
    select r.id, r.revision into latest_revision_id, latest_revision from public.takeoff_list_revisions r
    where r.tenant_id = p_tenant_id and r.project_id = p_project_id order by r.revision desc limit 1;
    select pg_catalog.btrim(e.expected_unit) into poste_unit from public.takeoff_list_revision_entries e
    where e.revision_id = latest_revision_id and e.tenant_id = p_tenant_id and e.project_id = p_project_id and e.item_id = item;
    if not found then
      raise exception 'TAKEOFF_VERTICAL_PART_NOT_FOUND' using errcode = 'P0002';
    end if;
    -- A stale refusal says in its detail what moved, so that the member is told the true cause and the screen reads
    -- again what it needs: the poste (its list revision, its unit, its part's revision), else the rubric.
    if latest_revision is distinct from (part ->> 'list_revision')::integer or poste_unit is distinct from part ->> 'unit'
      or coalesce(stored.revision, 0) <> expected then
      raise exception 'TAKEOFF_VERTICAL_PART_STALE' using errcode = '40001', detail = 'poste';
    end if;
    if register_revision is distinct from (part ->> 'register_revision')::integer
      or stack_revision <> (part ->> 'stack_revision')::integer then
      raise exception 'TAKEOFF_VERTICAL_PART_STALE' using errcode = '40001', detail = 'rubric';
    end if;
    -- The gaine named is this affaire's, as the rubric holds it now (the rubric's row is held: its shafts do not move),
    -- known by its id and number; its label is the snapshot the server read, compared by none (a renaming moves the
    -- rubric's generation, compared above).
    if part ->> 'scope_kind' = 'shaft' and not exists (select 1 from public.takeoff_vertical_shafts s
        where s.id = (part ->> 'shaft_id')::uuid and s.tenant_id = p_tenant_id and s.project_id = p_project_id
          and s.number = (part ->> 'shaft_number')::integer) then
      raise exception 'TAKEOFF_VERTICAL_PART_STALE' using errcode = '40001', detail = 'rubric';
    end if;
    -- A total typed for the whole affaire replaces every part of the poste: adding one under it would count nothing.
    if exists (select 1 from public.takeoff_item_entries e
        where e.tenant_id = p_tenant_id and e.project_id = p_project_id and e.item_id = item and e.plan_logical_id is null) then
      raise exception 'TAKEOFF_VERTICAL_PART_WHOLE_ENTRY' using errcode = '55000';
    end if;
    before_ := case when stored.id is null then null else private.takeoff_item_vertical_part_json(stored) end;
    action_ := case when stored.id is not null and stored.active then 'updated' else 'set' end;
    insert into public.takeoff_item_vertical_parts as v (tenant_id, project_id, item_id, active, revision, measure, quantity, unit,
      scope_kind, shaft_id, shaft_number, shaft_label, lines, verticals_count, left_out_count, register_revision, stack_revision,
      list_revision, set_by, set_at)
    values (p_tenant_id, p_project_id, item, true, 1, part ->> 'measure', (part ->> 'quantity')::numeric, part ->> 'unit',
      part ->> 'scope_kind', (part ->> 'shaft_id')::uuid, (part ->> 'shaft_number')::integer, part ->> 'shaft_label',
      part -> 'lines', (part ->> 'verticals_count')::integer, (part ->> 'left_out_count')::integer,
      (part ->> 'register_revision')::integer, (part ->> 'stack_revision')::integer, (part ->> 'list_revision')::integer,
      p_actor, now_)
    on conflict on constraint takeoff_item_vertical_parts_item_key do update set active = true, revision = v.revision + 1,
      measure = excluded.measure, quantity = excluded.quantity, unit = excluded.unit, scope_kind = excluded.scope_kind,
      shaft_id = excluded.shaft_id, shaft_number = excluded.shaft_number, shaft_label = excluded.shaft_label,
      lines = excluded.lines, verticals_count = excluded.verticals_count, left_out_count = excluded.left_out_count,
      register_revision = excluded.register_revision, stack_revision = excluded.stack_revision,
      list_revision = excluded.list_revision, set_by = excluded.set_by, set_at = excluded.set_at
    returning v.* into written;
  end if;

  insert into public.takeoff_item_vertical_part_events (tenant_id, project_id, item_id, part_id, revision, action, intent_key,
    command_sha256, actor_id, at, before, after)
  values (p_tenant_id, p_project_id, item, written.id, written.revision, action_, intent, digest, p_actor, now_, before_,
    private.takeoff_item_vertical_part_json(written));
  return private.takeoff_item_vertical_part_json(written) || pg_catalog.jsonb_build_object('action', action_, 'replayed', false);
end;
$$;
revoke all on function public.set_takeoff_item_vertical_part(uuid, uuid, uuid, jsonb) from public, anon, authenticated;
grant execute on function public.set_takeoff_item_vertical_part(uuid, uuid, uuid, jsonb) to service_role;

-- The acceptance's DPGF gap check counts the poste's active part in the affaire's scope (rule of the poste's total: plan
-- parts plus vertical part, one unit). One branch on the poste, without a join to the answers; a plan's scope or a chosen
-- source counts plan measures only. A part counts only in the poste's unit as the review reads it (its token, not
-- empty): a part left in an older unit, or on a poste without a unit, counts nothing (TS twin: buildLine, item-table.ts).
do $$
declare
  definition text := pg_catalog.pg_get_functiondef('private.write_takeoff_item_review(uuid,uuid,jsonb)'::regprocedure);
  anchor constant text := $anchor$            where chosen_source = 'verified_count' and p.item_id = x.item_id and p.decision_effective <> 'set_aside'
              and marks is not null
          ) q))$anchor$;
begin
  if definition is null or (pg_catalog.length(definition) - pg_catalog.length(pg_catalog.replace(definition, anchor, '')))
    <> pg_catalog.length(anchor) then
    raise exception 'Unexpected takeoff item review writer at vertical part admission';
  end if;
  definition := pg_catalog.replace(definition, anchor, $replacement$            where chosen_source = 'verified_count' and p.item_id = x.item_id and p.decision_effective <> 'set_aside'
              and marks is not null
            union all
            select v.quantity, v.unit from public.takeoff_item_vertical_parts v
            where scope_plan is null and source_choice is null and v.active
              and (v.tenant_id, v.project_id, v.item_id) = (p_tenant_id, p_project_id, x.item_id)
              and private.takeoff_unit_token(v.unit) <> ''
              and private.takeoff_unit_token(v.unit) = private.takeoff_unit_token(l.expected_unit)
          ) q))$replacement$);
  execute definition;
end;
$$;

-- The selection's compare-and-set names the poste's vertical part in the affaire's scope: a target carries the part's
-- revision it saw (`vertical_revision`, absent: never set, 0), compared under the review's key, which the part's writer
-- takes too. A part set, changed or withdrawn after the server read the poste makes the selection stale. A plan's scope
-- counts no part and compares none.
do $$
declare
  definition text := pg_catalog.pg_get_functiondef('private.write_takeoff_item_review(uuid,uuid,jsonb)'::regprocedure);
  shape constant text := $anchor$        or not private.takeoff_item_answer_is_number(t.value -> 'entry_revision', 0, 2147483647, true)
        or pg_catalog.jsonb_typeof(t.value -> 'answers') is distinct from 'array'$anchor$;
  targets constant text := $anchor$      t.value -> 'answers' as answers
    from pg_catalog.jsonb_array_elements(p_command -> 'targets') t(value)) t$anchor$;
  predicate constant text := $anchor$        <> private.takeoff_count_marks_revision((a.value ->> 'answer_id')::uuid)));$anchor$;
  anchor text;
begin
  foreach anchor in array array[shape, targets, predicate] loop
    if definition is null or (pg_catalog.length(definition) - pg_catalog.length(pg_catalog.replace(definition, anchor, '')))
      <> pg_catalog.length(anchor) then
      raise exception 'Unexpected takeoff item review writer at vertical part revision';
    end if;
  end loop;
  definition := pg_catalog.replace(definition, shape, $replacement$        or not private.takeoff_item_answer_is_number(t.value -> 'entry_revision', 0, 2147483647, true)
        or (t.value ? 'vertical_revision'
          and not private.takeoff_item_answer_is_number(t.value -> 'vertical_revision', 0, 2147483647, true))
        or pg_catalog.jsonb_typeof(t.value -> 'answers') is distinct from 'array'$replacement$);
  definition := pg_catalog.replace(definition, targets, $replacement$      t.value -> 'answers' as answers,
      coalesce((t.value ->> 'vertical_revision')::numeric::integer, 0) as vertical_revision
    from pg_catalog.jsonb_array_elements(p_command -> 'targets') t(value)) t$replacement$);
  definition := pg_catalog.replace(definition, predicate, $replacement$        <> private.takeoff_count_marks_revision((a.value ->> 'answer_id')::uuid)))
    or (scope_plan is null and coalesce((select v.revision from public.takeoff_item_vertical_parts v
        where (v.tenant_id, v.project_id, v.item_id) = (p_tenant_id, p_project_id, t.item_id)), 0) <> t.vertical_revision);$replacement$);
  execute definition;
end;
$$;

-- The automatic DPGF proposal is for a poste without any quantity: a poste holding an active vertical part has one.
do $$
declare
  definition text := pg_catalog.pg_get_functiondef('public.review_takeoff_items(uuid,uuid,jsonb)'::regprocedure);
  anchor constant text := $anchor$    select 1 from public.takeoff_item_entries e
    where (e.tenant_id, e.project_id, e.item_id) = (p_tenant_id, p_project_id, item_id_)
  ) then$anchor$;
begin
  if definition is null or (pg_catalog.length(definition) - pg_catalog.length(pg_catalog.replace(definition, anchor, '')))
    <> pg_catalog.length(anchor) then
    raise exception 'Unexpected takeoff review command at vertical part admission';
  end if;
  definition := pg_catalog.replace(definition, anchor, $replacement$    select 1 from public.takeoff_item_entries e
    where (e.tenant_id, e.project_id, e.item_id) = (p_tenant_id, p_project_id, item_id_)
  ) or exists (
    select 1 from public.takeoff_item_vertical_parts v
    where (v.tenant_id, v.project_id, v.item_id) = (p_tenant_id, p_project_id, item_id_) and v.active
  ) then$replacement$);
  execute definition;
end;
$$;

commit;
