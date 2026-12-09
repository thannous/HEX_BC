-- Hand measures on a plan no reading answered: the copy the affaire's takeoff preparation confirmed.
--
-- A tracé is laid on one exact copy of a plan (its logical identity, copy, generation and the digest of its bytes). Until
-- now that copy had to be one a reading of the affaire sealed (an answer of public.takeoff_item_answers names it,
-- 20261208032108_takeoff_plan_traces.sql). A plan whose every analysis failed has no answer: the estimator could not
-- measure it by hand, although it is the plan the affaire's preparation confirmed, with its file and its digest.
--
-- Now, when no answer names the copy, the copy the affaire's current confirmed preparation names serves instead
-- (public.takeoff_preparations.confirmed_snapshot, written by the server after it verified the bytes and the member
-- confirmed): a source of kind « plan », active and confirmed, whose document is this copy (plan_files.id), whose plan set
-- is the copy's, and whose content digest is the one named. The copy must belong to the affaire and its tenant (its plan
-- set's affaire), and the logical identity named must be the one recorded for the copy in this affaire
-- (public.takeoff_plan_location_sources): its piece for a copy of a dossier piece, or the copy itself for an upload to the
-- plan set, as the detail of an item names the plan (src/lib/takeoff/item-detail-plan-server.ts). The copy must still be
-- its piece's current copy, as the plan-location resolver decides it with that same source
-- (private.resolve_takeoff_plan_location_source, the detail's own rule): a copy the dossier replaced since (a new
-- generation of the piece) no longer takes a tracé, though the preparation still names it. Its generation is the
-- copy's own (plan_files.metadata.intake_generation, none for an upload); a generation named must be that one. Its last
-- page is the page count the preparation gives, else the one a launch of the affaire sealed for these bytes (its
-- manifest), else the copy's row's.
--
-- Unchanged: the operator rule and the active tenant (the writer's own checks), the units, the reader, and every copy an
-- answer names (that answer's copy, generation and last page stay the ones given, first). Only a command the writer
-- refused with TAKEOFF_TRACES_PLAN_NOT_FOUND (or, for a page beyond a last page it did not know, TAKEOFF_TRACES_INVALID)
-- may now be applied.
--
-- The writer, public.edit_takeoff_plan_traces, is replaced from its installed definition with these changes only. For a
-- copy no answer of the affaire names, it holds the affaire's preparation row for share, after the affaire and before
-- the page's key (the order of the other readers of a confirmed preparation, 20261204020858), and keeps its revision: a
-- save of the preparation (an update of that row, which takes the affaire for share after it, compatible) waits for the
-- command, or the command waits for the save and reads it; no cycle. Only that row, at that revision, may name the copy:
-- a command that held none (no preparation yet, or an answer named the copy when it looked) has no copy but the answers',
-- and a preparation confirmed while it runs serves the next command. It resolves the copy and its last page in one
-- statement, one snapshot: the answers' (private.takeoff_plan_trace_sealed_copy and private.takeoff_plan_trace_last_page,
-- unchanged) first, else the preparation's.
--
-- What the previous application version sees while this is applied and after: the same writer and reader; a copy
-- confirmed in the preparation but never read is still offered by no screen of that version.
--
-- Objects: private.takeoff_plan_trace_confirmed_copy (new) and public.edit_takeoff_plan_traces (replaced, same signature,
-- same rights). No table, column, constraint, policy or grant changes; nothing is copied or backfilled; no table lock is
-- taken.
begin;

set local lock_timeout = '5s';

-- The copy of a plan the affaire's preparation names at this revision (the one the writer holds), confirmed, still its
-- piece's current copy, as described above: its copy, its generation and its last page (null when none is known), or no
-- row. No revision, no row.
create function private.takeoff_plan_trace_confirmed_copy(p_tenant_id uuid, p_project_id uuid, p_preparation_revision integer,
  p_plan_logical_id uuid, p_plan_file_id uuid, p_plan_content_sha256 text)
returns table (plan_file_id uuid, plan_generation text, page_count integer)
language sql stable security definer set search_path = '' as $$
  select f.id,
    case when l.source_kind = 'intake_document' then f.metadata ->> 'intake_generation' end,
    coalesce(
      case when private.takeoff_item_answer_is_number(s.value -> 'page_count', 1, 100000, true)
        then (s.value ->> 'page_count')::numeric::integer end,
      (select max((m.value ->> 'page_count')::numeric::integer)
        from public.takeoff_launch_requests r
        cross join lateral pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(r.manifest -> 'plans') = 'array'
          then r.manifest -> 'plans' else '[]'::jsonb end) m(value)
        where r.tenant_id = p_tenant_id and r.project_id = p_project_id
          and pg_catalog.lower(m.value ->> 'plan_file_id') = f.id::text
          and m.value ->> 'content_sha256' = p_plan_content_sha256
          and private.takeoff_item_answer_is_number(m.value -> 'page_count', 1, 100000, true)),
      case when f.page_count between 1 and 100000 then f.page_count end)
  from public.takeoff_preparations p
  cross join lateral pg_catalog.jsonb_array_elements(
    case when pg_catalog.jsonb_typeof(p.confirmed_snapshot #> '{preparation,sources}') = 'array'
      then p.confirmed_snapshot #> '{preparation,sources}' else '[]'::jsonb end) s(value)
  join public.plan_files f on f.id = p_plan_file_id and f.tenant_id = p.tenant_id
  join public.plan_sets ps on ps.id = f.plan_set_id and ps.tenant_id = p.tenant_id and ps.project_id = p.project_id
  join public.takeoff_plan_location_sources l on l.plan_file_id = f.id and l.tenant_id = p.tenant_id
    and l.project_id = p.project_id
  -- Still the current copy of its piece (or an upload), under the same source as recorded.
  cross join lateral private.resolve_takeoff_plan_location_source(p.tenant_id, p.project_id, f.id) r
  where p.tenant_id = p_tenant_id and p.project_id = p_project_id and p.revision = p_preparation_revision
    and p.confirmed_snapshot is not null
    and r.current_copy is true and r.source_kind = l.source_kind and r.source_id = l.source_id
    and s.value ->> 'kind' = 'plan' and s.value -> 'active' = 'true'::jsonb and s.value -> 'confirmed' = 'true'::jsonb
    and pg_catalog.lower(s.value ->> 'document_id') = f.id::text
    and pg_catalog.lower(s.value ->> 'plan_set_id') = f.plan_set_id::text
    and pg_catalog.lower(s.value ->> 'content_hash') = p_plan_content_sha256
    and ((l.source_kind = 'intake_document' and l.source_id = p_plan_logical_id
        and f.metadata ->> 'source' = 'affaire-intake')
      or (l.source_kind = 'plan_file' and l.source_id = f.id and f.id = p_plan_logical_id
        and (f.metadata ->> 'source') is distinct from 'affaire-intake'))
  limit 1
$$;

-- The writer, replaced as described above (its installed definition, 20261208032108_takeoff_plan_traces.sql).
create or replace function public.edit_takeoff_plan_traces(p_project_id uuid, p_command jsonb)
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
  sealed_last_page integer;
  held_revision integer;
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
  -- exclude each other), then, for a copy no answer names, the affaire's preparation (for share), then the page (plan,
  -- digest, page), whose commands follow one another.
  perform 1 from public.estimate_projects p where p.id = p_project_id and p.tenant_id = tenant for share;
  -- A copy no answer of the affaire names can only be the one the affaire's confirmed preparation names: its row is held
  -- (for share, as the other readers of a confirmed preparation do, before their own keys) until the commit, and only
  -- that row, at the revision held, may name the copy. A save of the preparation updates that row: it waits for this
  -- command, or this command waits for it and reads what it saved. No row held (none yet, or an answer named the copy),
  -- no copy but the answers'.
  if not exists (select 1 from public.takeoff_item_answers a where a.tenant_id = tenant and a.project_id = p_project_id
      and a.plan_logical_id = plan_logical and a.plan_file_id = plan_file and a.plan_content_sha256 = plan_sha) then
    select p.revision into held_revision from public.takeoff_preparations p
    where p.tenant_id = tenant and p.project_id = p_project_id for share;
  end if;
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

  -- The copy named, as a reading of this affaire sealed it (or, when no answer names it, as the preparation row held
  -- names it), never what the client says, with its last page, in one statement: one snapshot. What places something
  -- new (an add, a new page of evidence) needs it; a removal or a cleared scale on a page already registered does not:
  -- they stay possible once the readings that sealed the copy are gone.
  select x.copy_file, x.copy_generation, x.copy_last_page
  into sealed_file, sealed_generation, sealed_last_page
  from (
    select s.copy_file, s.copy_generation, 1 as preference,
      private.takeoff_plan_trace_last_page(tenant, p_project_id, plan_logical, s.copy_file, plan_sha) as copy_last_page
    from private.takeoff_plan_trace_sealed_copy(tenant, p_project_id, plan_logical, plan_file, plan_generation, plan_sha)
      s(copy_file, copy_generation)
    union all
    -- No answer names this copy and these bytes, whatever their generation: the copy the preparation row held names,
    -- with its own generation, which a generation named must be.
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
    if page_number > coalesce(sealed_last_page, 0) then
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

revoke all on function private.takeoff_plan_trace_confirmed_copy(uuid, uuid, integer, uuid, uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function public.edit_takeoff_plan_traces(uuid, jsonb) from public, anon, service_role;
grant execute on function public.edit_takeoff_plan_traces(uuid, jsonb) to authenticated;

commit;
