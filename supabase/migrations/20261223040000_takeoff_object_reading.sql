-- « Compter les objets »: the book of an affaire, the readings of one sheet, their zones, and the switch.
-- A zone is one paid call. Its reservation goes to the existing ledger (private.takeoff_api_calls) under the member's
-- sealed mandate, with scope_id = job_id = the reading: the readers of that table filter on a launch request or on a
-- job, so they never see it. No existing table, constraint or function changes.
-- Lock order: the affaire, the reading, the affaire's starts (advisory; a start locks no reading but its own), then the
-- zones and the ledger.
begin;
set local lock_timeout = '5s';

-- The switch: a company without a row reads nothing. Not a feature flag, which a company's administrator can turn on.
create table private.takeoff_object_reading_activation (
  tenant_id uuid primary key references public.tenants (id) on delete cascade,
  activated_at timestamptz not null default now(),
  note text
);
alter table private.takeoff_object_reading_activation enable row level security;
revoke all on private.takeoff_object_reading_activation from public, anon, authenticated, service_role;

create function public.takeoff_object_reading_is_active(p_tenant uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.takeoff_object_reading_activation a
    where a.tenant_id = p_tenant and a.activated_at <= pg_catalog.clock_timestamp())
$$;

-- What a person counts in an affaire (the kinds, their rule, their framed examples) and what is never sent (the masks).
-- The server validates the content (object-reading/contracts.ts); the table bounds it.
create table public.takeoff_object_books (
  project_id uuid primary key,
  tenant_id uuid not null,
  revision integer not null check (revision > 0),
  kinds jsonb not null check (jsonb_typeof(kinds) = 'array' and jsonb_array_length(kinds) <= 24 and octet_length(kinds::text) <= 262144),
  masks jsonb not null check (jsonb_typeof(masks) = 'array' and jsonb_array_length(masks) <= 40 and octet_length(masks::text) <= 32768),
  updated_by uuid not null,
  updated_at timestamptz not null default now(),
  foreign key (project_id, tenant_id) references public.estimate_projects (id, tenant_id) on delete cascade
);

create table public.takeoff_object_readings (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  project_id uuid not null,
  plan_file_id uuid not null,
  plan_logical_id uuid not null,
  plan_content_sha256 text not null check (plan_content_sha256 ~ '^[0-9a-f]{64}$'),
  page integer not null check (page between 1 and 100000),
  -- The displayed page, in points: the finds are merged in metres without opening the plan again.
  page_width numeric not null check (page_width > 0),
  page_height numeric not null check (page_height > 0),
  -- { kinds, masks } as they were at the start.
  book jsonb not null check (jsonb_typeof(book) = 'object'),
  book_revision integer not null,
  -- { provider, model, effort, promptVersion }.
  reader jsonb not null check (jsonb_typeof(reader) = 'object'),
  -- The sealed payment its calls are reserved under, and the most the whole reading may cost. A ceiling confirmed anew
  -- (claim) replaces both; the launch's own ceiling stays, to know the launch when it is sent again.
  mandate_id uuid not null references private.takeoff_api_mandates (id),
  launch_ceiling_nano_usd bigint not null,
  ceiling_nano_usd bigint not null check (ceiling_nano_usd > 0),
  estimate_nano_usd bigint not null check (estimate_nano_usd > 0),
  -- The plans of the affaire at the start (private.takeoff_symbol_scope_stamp).
  scope_stamp text not null,
  state text not null default 'reading' check (state in ('reading', 'done', 'stopped')),
  stop_reason text check (stop_reason ~ '^[A-Z][A-Z_]{1,59}$'),
  -- Held by the one process that reads. Null once it has ended.
  lease_token uuid,
  lease_expires_at timestamptz,
  intent_key uuid not null,
  -- Who started it, and whose key pays.
  created_by uuid not null,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (project_id, intent_key),
  foreign key (project_id, tenant_id) references public.estimate_projects (id, tenant_id) on delete cascade,
  check ((state = 'stopped') = (stop_reason is not null)),
  check ((state = 'reading') = (finished_at is null)),
  check ((lease_token is null) = (lease_expires_at is null))
);
create unique index takeoff_object_readings_running_idx on public.takeoff_object_readings (project_id, plan_content_sha256, page)
  where state = 'reading';
create index takeoff_object_readings_mandate_idx on public.takeoff_object_readings (mandate_id);

create table public.takeoff_object_reading_tiles (
  reading_id uuid not null references public.takeoff_object_readings (id) on delete cascade,
  tile integer not null check (tile >= 0),
  -- Its part of the displayed page, 0..1, and the scale it is drawn at.
  frame numeric[] not null check (cardinality(frame) = 4 and array_position(frame, null) is null
    and 0 <= all (frame) and 1 >= all (frame) and frame[1] < frame[3] and frame[2] < frame[4]),
  denominator numeric not null check (denominator > 0),
  -- waiting: to send, or sent and not answered yet. A stopped reading leaves its zones waiting.
  state text not null check (state in ('waiting', 'blank', 'read', 'unread')),
  -- Calls that may have been paid.
  attempts smallint not null default 0 check (attempts between 0 and 2),
  -- The last call's answer as received, with the picture and the code it is checked against. The points are read from it.
  answer jsonb check (jsonb_typeof(answer) = 'object'),
  unread_reason text check (unread_reason in ('truncated', 'invalid', 'contradiction', 'code', 'lost', 'image_missing', 'refused')),
  -- What its calls cost, and what those of unknown cost keep of the ceiling: together, the ledger's own total.
  cost_nano_usd bigint not null default 0 check (cost_nano_usd >= 0),
  held_nano_usd bigint not null default 0 check (held_nano_usd >= 0),
  primary key (reading_id, tile),
  check ((state = 'unread') = (unread_reason is not null)),
  check (state <> 'read' or answer is not null)
);

-- Members read what they read of the affaire's takeoff. Every write goes through the functions below.
alter table public.takeoff_object_books enable row level security;
alter table public.takeoff_object_readings enable row level security;
alter table public.takeoff_object_reading_tiles enable row level security;
revoke all on public.takeoff_object_books, public.takeoff_object_readings, public.takeoff_object_reading_tiles
  from public, anon, authenticated, service_role;
grant select on public.takeoff_object_books, public.takeoff_object_reading_tiles to authenticated, service_role;
-- Never the lease, the payment nor the intent.
grant select (id, tenant_id, project_id, plan_file_id, plan_logical_id, plan_content_sha256, page, page_width, page_height,
  book, book_revision, reader, ceiling_nano_usd, estimate_nano_usd, scope_stamp, state, stop_reason, lease_expires_at,
  created_by, created_at, finished_at)
  on public.takeoff_object_readings to authenticated;
grant select on public.takeoff_object_readings to service_role;
create policy takeoff_object_books_read on public.takeoff_object_books for select to authenticated
  using ((select private.can_access_takeoff_scope(tenant_id, project_id, null, false)));
create policy takeoff_object_readings_read on public.takeoff_object_readings for select to authenticated
  using ((select private.can_access_takeoff_scope(tenant_id, project_id, null, false)));
-- The reading's own policy applies inside.
create policy takeoff_object_reading_tiles_read on public.takeoff_object_reading_tiles for select to authenticated
  using (exists (select 1 from public.takeoff_object_readings r where r.id = reading_id));

-- Longer than a call can last: nobody takes over a process that only waits for its answers.
create function private.takeoff_object_lease_end()
returns timestamptz language sql volatile set search_path = '' as $$
  select pg_catalog.clock_timestamp() + interval '5 minutes'
$$;

-- The affaire first, as its deletion does: a call and a deletion wait for each other in one order.
create function private.lock_takeoff_object_reading(p_reading uuid)
returns public.takeoff_object_readings language plpgsql security definer set search_path = '' as $$
declare
  reading public.takeoff_object_readings;
begin
  perform 1 from public.estimate_projects p
  where p.id = (select r.project_id from public.takeoff_object_readings r where r.id = p_reading) for share;
  select * into reading from public.takeoff_object_readings r where r.id = p_reading for update;
  if not found then
    raise exception 'TAKEOFF_OBJECTS_NOT_FOUND' using errcode = 'P0002';
  end if;
  return reading;
end;
$$;

-- The most a sealed payment allows, when it is this member's, for this affaire and with this model.
create function private.takeoff_object_ceiling(p_mandate uuid, p_tenant uuid, p_project uuid, p_payer uuid, p_reader jsonb)
returns bigint language sql stable security definer set search_path = '' as $$
  select (m.settings ->> 'maxNanoUsd')::bigint from private.takeoff_api_mandates m
  where m.id = p_mandate and m.tenant_id = p_tenant and m.project_id = p_project and m.payer_id = p_payer
    and m.settings -> 'model' = p_reader -> 'model' and m.settings -> 'reasoningEffort' = p_reader -> 'effort'
$$;

-- The process that held the lease has ended: a zone it sent without recording the answer may have been paid. It is not
-- read, and its call keeps what it reserved, unless that process was alive after all and still records it (settle).
create function private.lose_takeoff_object_calls(p_reading uuid, p_lease uuid)
returns void language sql security definer set search_path = '' as $$
  update public.takeoff_object_reading_tiles t set state = 'unread', unread_reason = 'lost', answer = null
  from public.takeoff_object_readings r
  where r.id = p_reading and t.reading_id = r.id and t.state = 'waiting' and exists (
    select 1 from private.takeoff_api_calls c where c.mandate_id = r.mandate_id and c.scope_id = r.id
      and c.lease_token = p_lease and c.settled_at is null
      and pg_catalog.starts_with(c.tile_key, pg_catalog.concat_ws(':', 'objets', r.page, t.tile, '')))
$$;

create function public.save_takeoff_object_book(p_tenant uuid, p_project uuid, p_actor uuid, p_expected_revision integer,
  p_kinds jsonb, p_masks jsonb)
returns integer language plpgsql security definer set search_path = '' as $$
declare
  saved integer;
begin
  perform 1 from public.estimate_projects p where p.id = p_project and p.tenant_id = p_tenant for share;
  if private.takeoff_item_actor_writer(p_tenant, p_project, p_actor) is not true then
    raise exception 'TAKEOFF_OBJECTS_FORBIDDEN' using errcode = '42501';
  end if;
  if public.takeoff_object_reading_is_active(p_tenant) is not true then
    raise exception 'TAKEOFF_OBJECTS_DISABLED' using errcode = '55000';
  end if;
  if p_expected_revision = 0 then
    insert into public.takeoff_object_books (project_id, tenant_id, revision, kinds, masks, updated_by)
    values (p_project, p_tenant, 1, p_kinds, p_masks, p_actor)
    on conflict (project_id) do nothing returning revision into saved;
  else
    update public.takeoff_object_books b set revision = b.revision + 1, kinds = p_kinds, masks = p_masks,
      updated_by = p_actor, updated_at = pg_catalog.now()
    where b.project_id = p_project and b.revision = p_expected_revision returning b.revision into saved;
  end if;
  if saved is null then
    -- The same book sent again after a lost response is already saved.
    select b.revision into saved from public.takeoff_object_books b
    where b.project_id = p_project and b.kinds = p_kinds and b.masks = p_masks;
    if not found then
      raise exception 'TAKEOFF_OBJECTS_BOOK_STALE' using errcode = '40001';
    end if;
  end if;
  return saved;
end;
$$;

-- p_tiles: [{ tile, frame, denominator, state: waiting | blank }]. The same intent gives the same reading, without a lease:
-- whoever started it holds it, or claims it.
create function public.start_takeoff_object_reading(p_tenant uuid, p_project uuid, p_actor uuid, p_intent uuid, p_mandate uuid,
  p_plan_file uuid, p_sha256 text, p_page integer, p_page_width numeric, p_page_height numeric, p_book_revision integer,
  p_reader jsonb, p_tiles jsonb, p_estimate bigint, p_module_default boolean)
returns table (reading_id uuid, lease_token uuid, replayed boolean)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  reading public.takeoff_object_readings;
  source uuid;
  last_page integer;
  sealed jsonb;
  -- The key and the model the person confirmed: the very ones the zones will be read with.
  ceiling bigint := private.takeoff_object_ceiling(p_mandate, p_tenant, p_project, p_actor, p_reader);
begin
  perform 1 from public.estimate_projects p where p.id = p_project and p.tenant_id = p_tenant for share;
  if private.takeoff_item_actor_writer(p_tenant, p_project, p_actor) is not true then
    raise exception 'TAKEOFF_OBJECTS_FORBIDDEN' using errcode = '42501';
  end if;
  if public.takeoff_object_reading_is_active(p_tenant) is not true
    or private.takeoff_module_enabled(p_tenant, p_module_default) is not true then
    raise exception 'TAKEOFF_OBJECTS_DISABLED' using errcode = '55000';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('takeoff-objects:' || p_project::text, 0));

  select * into reading from public.takeoff_object_readings r where r.project_id = p_project and r.intent_key = p_intent;
  if found then
    if (reading.created_by, reading.launch_ceiling_nano_usd, reading.plan_file_id, reading.plan_content_sha256, reading.page, reading.book_revision)
      is distinct from (p_actor, ceiling, p_plan_file, p_sha256, p_page, p_book_revision) then
      raise exception 'TAKEOFF_OBJECTS_INTENT_CONFLICT' using errcode = '23505';
    end if;
    return query select reading.id, null::uuid, true;
    return;
  end if;

  select s.source_id into source from private.resolve_takeoff_plan_location_source(p_tenant, p_project, p_plan_file) s
  where s.current_copy;
  if not found then
    raise exception 'TAKEOFF_OBJECTS_PLAN_REPLACED' using errcode = '55000';
  end if;
  -- Null when no analysis nor hand measure of the affaire has recorded these very bytes.
  last_page := private.takeoff_plan_trace_last_page(p_tenant, p_project, source, p_plan_file, p_sha256);
  if last_page is null then
    raise exception 'TAKEOFF_OBJECTS_PLAN_UNKNOWN' using errcode = '55000';
  end if;
  select pg_catalog.jsonb_build_object('kinds', b.kinds, 'masks', b.masks) into sealed
  from public.takeoff_object_books b where b.project_id = p_project and b.revision = p_book_revision;
  if not found then
    raise exception 'TAKEOFF_OBJECTS_BOOK_CHANGED' using errcode = '40001';
  end if;
  if not exists (select 1 from pg_catalog.jsonb_array_elements(sealed -> 'kinds') k where k -> 'enabled' = 'true'::jsonb) then
    raise exception 'TAKEOFF_OBJECTS_NO_KIND' using errcode = '55000';
  end if;
  if exists (select 1 from public.takeoff_object_readings r where r.project_id = p_project
    and r.plan_content_sha256 = p_sha256 and r.page = p_page and r.state = 'reading') then
    raise exception 'TAKEOFF_OBJECTS_RUNNING' using errcode = '55000';
  end if;
  if p_page not between 1 and last_page or ceiling is null then
    raise exception 'TAKEOFF_OBJECTS_INVALID' using errcode = '22023';
  end if;

  insert into public.takeoff_object_readings (tenant_id, project_id, plan_file_id, plan_logical_id, plan_content_sha256, page,
    page_width, page_height, book, book_revision, reader, mandate_id, launch_ceiling_nano_usd, ceiling_nano_usd, estimate_nano_usd,
    scope_stamp, lease_token, lease_expires_at, intent_key, created_by)
  values (p_tenant, p_project, p_plan_file, source, p_sha256, p_page, p_page_width, p_page_height, sealed, p_book_revision,
    p_reader, p_mandate, ceiling, ceiling, p_estimate, private.takeoff_symbol_scope_stamp(p_tenant, p_project),
    pg_catalog.gen_random_uuid(), private.takeoff_object_lease_end(), p_intent, p_actor)
  returning * into reading;
  insert into public.takeoff_object_reading_tiles (reading_id, tile, frame, denominator, state)
  select reading.id, t.tile, t.frame, t.denominator, t.state
  from pg_catalog.jsonb_to_recordset(p_tiles) as t(tile integer, frame numeric[], denominator numeric, state text);
  if exists (select 1 from public.takeoff_object_reading_tiles t where t.reading_id = reading.id
      and t.state not in ('waiting', 'blank'))
    or not exists (select 1 from public.takeoff_object_reading_tiles t where t.reading_id = reading.id and t.state = 'waiting') then
    raise exception 'TAKEOFF_OBJECTS_INVALID' using errcode = '22023';
  end if;
  return query select reading.id, reading.lease_token, false;
end;
$$;

-- « Reprendre », and « Relire » the zones named: a new lease once the old one has ended. What was read is not asked again.
-- p_mandate: a ceiling confirmed anew, for the whole reading. What it cost and what its lost calls hold count against it.
create function public.claim_takeoff_object_reading(p_reading uuid, p_actor uuid, p_tiles integer[] default '{}', p_mandate uuid default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  reading public.takeoff_object_readings := private.lock_takeoff_object_reading(p_reading);
  token uuid := pg_catalog.gen_random_uuid();
  ceiling bigint := private.takeoff_object_ceiling(p_mandate, reading.tenant_id, reading.project_id, p_actor, reading.reader);
begin
  if private.takeoff_item_actor_writer(reading.tenant_id, reading.project_id, p_actor) is not true then
    raise exception 'TAKEOFF_OBJECTS_FORBIDDEN' using errcode = '42501';
  end if;
  if p_actor <> reading.created_by then
    raise exception 'TAKEOFF_OBJECTS_NOT_PAYER' using errcode = '42501';
  end if;
  if public.takeoff_object_reading_is_active(reading.tenant_id) is not true then
    raise exception 'TAKEOFF_OBJECTS_DISABLED' using errcode = '55000';
  end if;
  if reading.lease_expires_at > pg_catalog.clock_timestamp() then
    raise exception '%', case reading.state when 'reading' then 'TAKEOFF_OBJECTS_RUNNING' else 'TAKEOFF_OBJECTS_HELD' end using errcode = '55000';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('takeoff-objects:' || reading.project_id::text, 0));
  if exists (select 1 from public.takeoff_object_readings r where r.project_id = reading.project_id
    and r.plan_content_sha256 = reading.plan_content_sha256 and r.page = reading.page and r.state = 'reading' and r.id <> reading.id) then
    raise exception 'TAKEOFF_OBJECTS_RUNNING' using errcode = '55000';
  end if;
  if not exists (select 1 from private.resolve_takeoff_plan_location_source(reading.tenant_id, reading.project_id, reading.plan_file_id) s
    where s.current_copy) then
    raise exception 'TAKEOFF_OBJECTS_PLAN_REPLACED' using errcode = '55000';
  end if;
  perform private.lose_takeoff_object_calls(reading.id, reading.lease_token);
  if (p_mandate is not null and ceiling is null) or (reading.state = 'done' and coalesce(pg_catalog.cardinality(p_tiles), 0) = 0)
    or exists (select 1 from pg_catalog.unnest(p_tiles) x(tile) where not exists (select 1 from public.takeoff_object_reading_tiles t
      where t.reading_id = reading.id and t.tile = x.tile and t.state in ('waiting', 'unread'))) then
    raise exception 'TAKEOFF_OBJECTS_INVALID' using errcode = '22023';
  end if;
  if exists (select 1 from public.takeoff_object_reading_tiles t where t.reading_id = reading.id and t.tile = any (p_tiles)
    and t.attempts >= 2) then
    raise exception 'TAKEOFF_OBJECTS_ATTEMPTS_SPENT' using errcode = '55000';
  end if;
  update public.takeoff_object_reading_tiles t set state = 'waiting', unread_reason = null
  where t.reading_id = reading.id and t.tile = any (p_tiles) and t.state = 'unread';
  update public.takeoff_object_readings r set state = 'reading', stop_reason = null, finished_at = null,
    mandate_id = coalesce(p_mandate, r.mandate_id), ceiling_nano_usd = coalesce(ceiling, r.ceiling_nano_usd),
    lease_token = token, lease_expires_at = private.takeoff_object_lease_end()
  where r.id = reading.id;
  return token;
end;
$$;

-- Asked twice for each zone: without a bound before its picture leaves the machine, then with the bound of the prepared
-- call. A null reason means go. The reading's row is locked: two reservations at once see each other.
create function public.reserve_takeoff_object_tile(p_reading uuid, p_lease uuid, p_tile integer, p_module_default boolean,
  p_bound bigint default null, p_tokens bigint default null)
returns table (reason text, remaining_nano_usd bigint, call_id uuid)
language plpgsql security definer set search_path = '' as $$
declare
  reading public.takeoff_object_readings := private.lock_takeoff_object_reading(p_reading);
  zone public.takeoff_object_reading_tiles;
  key_prefix text := pg_catalog.concat_ws(':', 'objets', reading.page, p_tile, '');
  left_nano_usd bigint;
  zone_calls bigint;
  over_bound boolean;
  held boolean;
  in_flight uuid;
  refusal text;
  reserved uuid;
begin
  -- A lease that lapsed but that nobody took is still this process's own.
  if (reading.lease_token = p_lease) is not true then
    return query select 'LEASE_LOST'::text, 0::bigint, null::uuid;
    return;
  end if;
  update public.takeoff_object_readings r set lease_expires_at = private.takeoff_object_lease_end() where r.id = reading.id;
  select * into zone from public.takeoff_object_reading_tiles t where t.reading_id = reading.id and t.tile = p_tile;
  if not found or zone.state = 'blank' then
    raise exception 'TAKEOFF_OBJECTS_INVALID' using errcode = '22023';
  end if;
  -- Every call of the reading, whichever payment it was reserved under. One of unknown cost counts for its whole bound.
  select reading.ceiling_nano_usd - sum(t.cost_nano_usd + t.held_nano_usd) into left_nano_usd
  from public.takeoff_object_reading_tiles t where t.reading_id = reading.id;
  -- A call dearer than its bound stops the process that paid it. The person who reads it may resume.
  select count(*) filter (where pg_catalog.starts_with(c.tile_key, key_prefix)),
    coalesce(bool_or(c.lease_token = p_lease and c.actual_nano_usd > c.bound_nano_usd), false),
    coalesce(bool_or(c.lease_token = p_lease and c.settled_at is null), false),
    (array_agg(c.id) filter (where c.lease_token = p_lease and c.settled_at is null
      and pg_catalog.starts_with(c.tile_key, key_prefix)))[1]
  into zone_calls, over_bound, held, in_flight
  from private.takeoff_api_calls c where c.mandate_id = reading.mandate_id and c.scope_id = reading.id;
  refusal := case
    when reading.state <> 'reading' then 'STOPPED'
    when public.takeoff_object_reading_is_active(reading.tenant_id) is not true
      or private.takeoff_module_enabled(reading.tenant_id, p_module_default) is not true then 'DISABLED'
    when not private.takeoff_launch_payer_eligible(reading.tenant_id, reading.project_id, reading.created_by) then 'PAYER_NOT_ELIGIBLE'
    when not exists (select 1 from private.resolve_takeoff_plan_location_source(reading.tenant_id, reading.project_id, reading.plan_file_id) s
      where s.current_copy) then 'PLAN_REPLACED'
    when zone.state = 'read' then 'ALREADY_READ'
    when in_flight is not null then 'IN_FLIGHT'
    when zone.attempts >= 2 then 'ATTEMPTS_SPENT'
    -- Lost, refused, or without its image: only a person sends it again (claim).
    when zone.state = 'unread' then 'UNREAD'
    when over_bound then 'CALL_OVER_BOUND'
    when left_nano_usd <= 0 or p_bound > left_nano_usd then case when held then 'CAPACITY_HELD' else 'BUDGET_EXHAUSTED' end
  end;
  if refusal is null and (p_bound is not null or p_tokens is not null) then
    insert into private.takeoff_api_calls (mandate_id, scope_id, job_id, lease_token, branch, tile_key, bound_nano_usd, bound_tokens)
    values (reading.mandate_id, reading.id, reading.id, p_lease, 'count_tile', key_prefix || (zone_calls + 1), p_bound, p_tokens)
    returning id into reserved;
    update public.takeoff_object_reading_tiles t set attempts = t.attempts + 1, held_nano_usd = t.held_nano_usd + p_bound
    where t.reading_id = reading.id and t.tile = p_tile;
  end if;
  return query select refusal, greatest(0, left_nano_usd), coalesce(in_flight, reserved);
end;
$$;

-- What a zone gave, with what it cost, in one write. p_call null: nothing was asked nor paid for it (blank, its image is
-- missing, or the provider refuses it).
-- p_cost null: the cost is unknown, the call keeps its bound. Returns the zone's state, 'waiting' when it is to be sent
-- once more, or null when nothing was recorded: the lease was lost, or this call was recorded with another receipt.
-- What was paid is always recorded, once: after a stop, and when the process that sent it was taken over meanwhile. Its
-- answer is then the zone's, unless the zone was read or is being read again.
create function public.settle_takeoff_object_tile(p_reading uuid, p_lease uuid, p_tile integer, p_state text,
  p_call uuid default null, p_cost bigint default null, p_tokens bigint default null, p_answer jsonb default null, p_unread_reason text default null)
returns text language plpgsql security definer set search_path = '' as $$
declare
  reading public.takeoff_object_readings := private.lock_takeoff_object_reading(p_reading);
  zone public.takeoff_object_reading_tiles;
  key_prefix text := pg_catalog.concat_ws(':', 'objets', reading.page, p_tile, '');
  call private.takeoff_api_calls;
  holds_lease boolean := coalesce(reading.lease_token = p_lease, false);
begin
  select * into zone from public.takeoff_object_reading_tiles t where t.reading_id = reading.id and t.tile = p_tile;
  if p_call is null then
    if not holds_lease then return null; end if;
    if zone.state is distinct from 'waiting' then
      if zone.state = p_state and zone.unread_reason is not distinct from p_unread_reason then return zone.state; end if;
      raise exception 'TAKEOFF_OBJECTS_INVALID' using errcode = '22023';
    end if;
    if (p_state = 'blank' or (p_state = 'unread' and p_unread_reason in ('image_missing', 'refused'))) is not true or exists (
      select 1 from private.takeoff_api_calls c where c.mandate_id = reading.mandate_id and c.scope_id = reading.id
        and c.lease_token = p_lease and c.settled_at is null and pg_catalog.starts_with(c.tile_key, key_prefix)) then
      raise exception 'TAKEOFF_OBJECTS_INVALID' using errcode = '22023';
    end if;
  else
    select * into call from private.takeoff_api_calls c where c.id = p_call and c.scope_id = reading.id
      and c.lease_token = p_lease and pg_catalog.starts_with(c.tile_key, key_prefix);
    if not found or p_state not in ('read', 'unread') then
      raise exception 'TAKEOFF_OBJECTS_INVALID' using errcode = '22023';
    end if;
    if call.settled_at is not null then
      return case when call.actual_nano_usd is not distinct from p_cost and call.actual_tokens is not distinct from p_tokens
        then zone.state end;
    end if;
    update private.takeoff_api_calls c set actual_nano_usd = p_cost, actual_tokens = p_tokens, settled_at = pg_catalog.clock_timestamp()
    where c.id = p_call;
    if p_cost is not null then
      zone.held_nano_usd := zone.held_nano_usd - call.bound_nano_usd;
      zone.cost_nano_usd := zone.cost_nano_usd + p_cost;
    end if;
    -- Free: refused by the provider or never sent. It gives its attempt back.
    if p_cost = 0 then zone.attempts := zone.attempts - 1; end if;
  end if;
  if holds_lease or zone.state = 'unread' then
    zone.answer := p_answer;
    -- One automatic second attempt, only after a call whose cost is known. A lost answer waits for a person.
    if holds_lease and p_state = 'unread' and p_cost is not null and zone.attempts < 2 then
      zone.state := 'waiting';
      zone.unread_reason := null;
    else
      zone.state := p_state;
      zone.unread_reason := p_unread_reason;
    end if;
  end if;
  update public.takeoff_object_reading_tiles t set state = zone.state, unread_reason = zone.unread_reason, answer = zone.answer,
    attempts = zone.attempts, cost_nano_usd = zone.cost_nano_usd, held_nano_usd = zone.held_nano_usd
  where t.reading_id = reading.id and t.tile = p_tile;
  update public.takeoff_object_readings r set lease_expires_at = private.takeoff_object_lease_end() where r.id = reading.id and holds_lease;
  return zone.state;
end;
$$;

-- « Arrêter »: nothing more leaves. The process that reads records the answers on their way, then ends the reading.
create function public.stop_takeoff_object_reading(p_reading uuid, p_actor uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare
  reading public.takeoff_object_readings := private.lock_takeoff_object_reading(p_reading);
begin
  if private.takeoff_item_actor_writer(reading.tenant_id, reading.project_id, p_actor) is not true then
    raise exception 'TAKEOFF_OBJECTS_FORBIDDEN' using errcode = '42501';
  end if;
  update public.takeoff_object_readings r set state = 'stopped', stop_reason = 'PERSON', finished_at = pg_catalog.clock_timestamp()
  where r.id = reading.id and r.state = 'reading';
end;
$$;

-- The end of the process that reads: 'done' once no zone waits, else 'stopped' with its reason. A lost lease ends nothing.
create function public.finish_takeoff_object_reading(p_reading uuid, p_lease uuid, p_state text, p_reason text default null)
returns void language plpgsql security definer set search_path = '' as $$
declare
  reading public.takeoff_object_readings := private.lock_takeoff_object_reading(p_reading);
begin
  if (reading.lease_token = p_lease) is not true then return; end if;
  perform private.lose_takeoff_object_calls(reading.id, p_lease);
  if p_state not in ('done', 'stopped') or (p_state = 'done' and exists (select 1 from public.takeoff_object_reading_tiles t
    where t.reading_id = reading.id and t.state = 'waiting')) then
    raise exception 'TAKEOFF_OBJECTS_INVALID' using errcode = '22023';
  end if;
  update public.takeoff_object_readings r set state = p_state,
    stop_reason = case when p_state = 'stopped' then coalesce(r.stop_reason, p_reason) end,
    finished_at = pg_catalog.clock_timestamp(), lease_token = null, lease_expires_at = null
  where r.id = reading.id;
end;
$$;

revoke all on function private.takeoff_object_lease_end(), private.lock_takeoff_object_reading(uuid),
  private.takeoff_object_ceiling(uuid, uuid, uuid, uuid, jsonb), private.lose_takeoff_object_calls(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.takeoff_object_reading_is_active(uuid),
  public.save_takeoff_object_book(uuid, uuid, uuid, integer, jsonb, jsonb),
  public.start_takeoff_object_reading(uuid, uuid, uuid, uuid, uuid, uuid, text, integer, numeric, numeric, integer, jsonb, jsonb, bigint, boolean),
  public.claim_takeoff_object_reading(uuid, uuid, integer[], uuid),
  public.reserve_takeoff_object_tile(uuid, uuid, integer, boolean, bigint, bigint),
  public.settle_takeoff_object_tile(uuid, uuid, integer, text, uuid, bigint, bigint, jsonb, text),
  public.stop_takeoff_object_reading(uuid, uuid),
  public.finish_takeoff_object_reading(uuid, uuid, text, text)
  from public, anon, authenticated;
grant execute on function public.takeoff_object_reading_is_active(uuid),
  public.save_takeoff_object_book(uuid, uuid, uuid, integer, jsonb, jsonb),
  public.start_takeoff_object_reading(uuid, uuid, uuid, uuid, uuid, uuid, text, integer, numeric, numeric, integer, jsonb, jsonb, bigint, boolean),
  public.claim_takeoff_object_reading(uuid, uuid, integer[], uuid),
  public.reserve_takeoff_object_tile(uuid, uuid, integer, boolean, bigint, bigint),
  public.settle_takeoff_object_tile(uuid, uuid, integer, text, uuid, bigint, bigint, jsonb, text),
  public.stop_takeoff_object_reading(uuid, uuid),
  public.finish_takeoff_object_reading(uuid, uuid, text, text)
  to service_role;
commit;
