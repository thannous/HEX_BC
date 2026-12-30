-- One look of Claude at a whole sheet, asked by a member and paid with their own key: the sheet's card (kind 'card'), and
-- later the check of the counted drawing (kind 'check'). The table, its functions and the switch, off for everyone.
-- A look is one call: its row is its own ledger. It has no sealed mandate and no line in private.takeoff_api_calls, so no
-- reader of the takeoff ledger can meet it. No existing table, constraint or function changes.
-- Lock order: the affaire, its starts (advisory), then the look.
begin;
set local lock_timeout = '5s';

-- The switch: a company without a row, or without the date of a step, asks Claude nothing. Not a feature flag, which a
-- company's administrator can turn on.
create table private.takeoff_sheet_look_activation (
  tenant_id uuid primary key references public.tenants (id) on delete cascade,
  card_from timestamptz,
  check_from timestamptz,
  note text
);
alter table private.takeoff_sheet_look_activation enable row level security;
revoke all on private.takeoff_sheet_look_activation from public, anon, authenticated, service_role;

create function public.takeoff_sheet_look_is_active(p_tenant uuid, p_kind text)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from private.takeoff_sheet_look_activation a where a.tenant_id = p_tenant
    and case p_kind when 'card' then a.card_from when 'check' then a.check_from end <= pg_catalog.clock_timestamp())
$$;

-- One request to Claude on one sheet, under the ceiling its payer confirmed. Sent once, ever.
create table public.takeoff_sheet_looks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null,
  project_id uuid not null,
  kind text not null check (kind in ('card', 'check')),
  plan_file_id uuid not null,
  plan_content_sha256 text not null check (plan_content_sha256 ~ '^[0-9a-f]{64}$'),
  page integer not null check (page between 1 and 100000),
  -- { provider, model, effort, promptVersion }.
  reader jsonb not null check (jsonb_typeof(reader) = 'object' and octet_length(reader::text) <= 2048),
  ceiling_nano_usd bigint not null check (ceiling_nano_usd > 0),
  -- preparing: its pictures are being drawn, nothing has left. sent: it has left, or was about to.
  state text not null default 'preparing' check (state in ('preparing', 'sent', 'done', 'failed')),
  failure text check (failure ~ '^[A-Z][A-Z_]{1,59}$'),
  -- The most the prepared request can cost, recorded when it leaves.
  bound_nano_usd bigint check (bound_nano_usd > 0 and bound_nano_usd <= ceiling_nano_usd),
  -- What it cost, even above the bound. Null once sent: unknown, the bound may have been billed.
  cost_nano_usd bigint check (cost_nano_usd >= 0),
  tokens bigint check (tokens >= 0),
  -- As received, the key masked. For the server only.
  answer jsonb check (jsonb_typeof(answer) = 'object' and octet_length(answer::text) <= 262144),
  -- What MergeOne kept of it.
  result jsonb check (jsonb_typeof(result) = 'object' and octet_length(result::text) <= 262144),
  -- Held by the one process that asks, which made it.
  run_token uuid not null,
  expires_at timestamptz not null,
  intent_key uuid not null,
  -- Who asked, and whose key pays.
  created_by uuid not null,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  finished_at timestamptz,
  unique (project_id, intent_key),
  foreign key (project_id, tenant_id) references public.estimate_projects (id, tenant_id) on delete cascade,
  check ((state = 'failed') = (failure is not null)),
  check ((state in ('done', 'failed')) = (finished_at is not null)),
  check ((bound_nano_usd is null) = (sent_at is null)),
  check (state not in ('sent', 'done') or sent_at is not null),
  check ((state = 'done') = (result is not null))
);
create unique index takeoff_sheet_looks_running_idx on public.takeoff_sheet_looks (project_id, kind, plan_content_sha256, page)
  where state in ('preparing', 'sent');
create index takeoff_sheet_looks_kept_idx on public.takeoff_sheet_looks (tenant_id, plan_file_id, page, kind, finished_at desc)
  where state = 'done';

-- Members read the looks of the affaires they read. Every write goes through the functions below.
alter table public.takeoff_sheet_looks enable row level security;
revoke all on public.takeoff_sheet_looks from public, anon, authenticated, service_role;
-- Never the run token, the intent nor the raw answer.
grant select (id, tenant_id, project_id, kind, plan_file_id, plan_content_sha256, page, reader, ceiling_nano_usd, state, failure,
  bound_nano_usd, cost_nano_usd, tokens, result, expires_at, created_by, created_at, sent_at, finished_at)
  on public.takeoff_sheet_looks to authenticated;
grant select on public.takeoff_sheet_looks to service_role;
create policy takeoff_sheet_looks_read on public.takeoff_sheet_looks for select to authenticated
  using ((select private.can_access_takeoff_scope(tenant_id, project_id, null, false)));

-- Longer than a call can last (12 minutes), and longer than the drawing: nobody closes a process that only waits.
create function private.takeoff_sheet_look_end()
returns timestamptz language sql volatile set search_path = '' as $$
  select pg_catalog.clock_timestamp() + interval '20 minutes'
$$;

-- p_run: a token the calling process has just drawn. The same intent gives the same look, replayed for every process but
-- the one that started it: that one asks again after a lost response, and runs it.
create function public.start_takeoff_sheet_look(p_tenant uuid, p_project uuid, p_actor uuid, p_intent uuid, p_run uuid, p_kind text,
  p_plan_file uuid, p_sha256 text, p_page integer, p_reader jsonb, p_ceiling bigint, p_module_default boolean)
returns table (look_id uuid, replayed boolean)
language plpgsql security definer set search_path = '' as $$
declare
  look public.takeoff_sheet_looks;
begin
  -- The affaire first, as its deletion does.
  perform 1 from public.estimate_projects p where p.id = p_project and p.tenant_id = p_tenant for share;
  if private.takeoff_item_actor_writer(p_tenant, p_project, p_actor) is not true then
    raise exception 'TAKEOFF_LOOKS_FORBIDDEN' using errcode = '42501';
  end if;
  if public.takeoff_sheet_look_is_active(p_tenant, p_kind) is not true
    or private.takeoff_module_enabled(p_tenant, p_module_default) is not true then
    raise exception 'TAKEOFF_LOOKS_DISABLED' using errcode = '55000';
  end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('takeoff-sheet-looks:' || p_project::text, 0));

  select * into look from public.takeoff_sheet_looks l where l.project_id = p_project and l.intent_key = p_intent;
  if found then
    if (look.created_by, look.kind, look.plan_file_id, look.plan_content_sha256, look.page, look.reader, look.ceiling_nano_usd)
      is distinct from (p_actor, p_kind, p_plan_file, p_sha256, p_page, p_reader, p_ceiling) then
      raise exception 'TAKEOFF_LOOKS_INTENT_CONFLICT' using errcode = '23505';
    end if;
    return query select look.id, look.run_token is distinct from p_run;
    return;
  end if;

  if not exists (select 1 from private.resolve_takeoff_plan_location_source(p_tenant, p_project, p_plan_file) s where s.current_copy) then
    raise exception 'TAKEOFF_LOOKS_PLAN_REPLACED' using errcode = '55000';
  end if;
  -- What a person hid once never leaves: a look draws the whole sheet, and a mask may belong to an earlier version of the plan.
  if exists (select 1 from public.takeoff_object_books b where b.project_id = p_project and pg_catalog.jsonb_array_length(b.masks) > 0) then
    raise exception 'TAKEOFF_LOOKS_MASKED' using errcode = '55000';
  end if;
  -- The looks whose process has ended without a word.
  update public.takeoff_sheet_looks l set state = 'failed', failure = case l.state when 'sent' then 'LOST' else 'LAPSED' end,
    finished_at = pg_catalog.clock_timestamp()
  where l.project_id = p_project and l.state in ('preparing', 'sent') and l.expires_at <= pg_catalog.clock_timestamp();
  if exists (select 1 from public.takeoff_sheet_looks l where l.project_id = p_project and l.kind = p_kind
    and l.plan_content_sha256 = p_sha256 and l.page = p_page and l.state in ('preparing', 'sent')) then
    raise exception 'TAKEOFF_LOOKS_RUNNING' using errcode = '55000';
  end if;

  -- The server hashed the bytes and read the page itself: before a first analysis the database knows neither.
  insert into public.takeoff_sheet_looks (tenant_id, project_id, kind, plan_file_id, plan_content_sha256, page, reader,
    ceiling_nano_usd, run_token, expires_at, intent_key, created_by)
  values (p_tenant, p_project, p_kind, p_plan_file, p_sha256, p_page, p_reader,
    p_ceiling, p_run, private.takeoff_sheet_look_end(), p_intent, p_actor)
  returning * into look;
  return query select look.id, false;
end;
$$;

-- Asked just before the request leaves, and again if the response is lost: each time, everything is checked anew and the
-- look has its whole time again. 'send', which no failure can spell: it leaves now. Any other answer is why it does not,
-- and the look is closed.
create function public.send_takeoff_sheet_look(p_look uuid, p_run uuid, p_bound bigint, p_module_default boolean)
returns text language plpgsql security definer set search_path = '' as $$
declare
  look public.takeoff_sheet_looks;
  reason text;
begin
  perform 1 from public.estimate_projects p
  where p.id = (select l.project_id from public.takeoff_sheet_looks l where l.id = p_look) for share;
  select * into look from public.takeoff_sheet_looks l where l.id = p_look and l.run_token = p_run for update;
  if not found then return 'LAPSED'; end if;
  if look.state in ('done', 'failed') then return coalesce(look.failure, 'LAPSED'); end if;
  reason := case
    when look.expires_at <= pg_catalog.clock_timestamp() then 'LAPSED'
    when public.takeoff_sheet_look_is_active(look.tenant_id, look.kind) is not true
      or private.takeoff_module_enabled(look.tenant_id, p_module_default) is not true then 'DISABLED'
    when private.takeoff_launch_payer_eligible(look.tenant_id, look.project_id, look.created_by) is not true then 'PAYER_NOT_ELIGIBLE'
    when not exists (select 1 from private.resolve_takeoff_plan_location_source(look.tenant_id, look.project_id, look.plan_file_id) s
      where s.current_copy) then 'PLAN_REPLACED'
    when exists (select 1 from public.takeoff_object_books b where b.project_id = look.project_id
      and pg_catalog.jsonb_array_length(b.masks) > 0) then 'MASKED'
    when (p_bound between 1 and look.ceiling_nano_usd) is not true then 'OVER_CEILING'
    -- Another request than the one recorded.
    when look.bound_nano_usd <> p_bound then 'LOST'
  end;
  -- It was told to leave once: closed as lost, an answer that comes after all is still recorded.
  if reason is not null and look.state = 'sent' then reason := 'LOST'; end if;
  if reason is null then
    update public.takeoff_sheet_looks l set state = 'sent', bound_nano_usd = p_bound, sent_at = pg_catalog.clock_timestamp(),
      expires_at = private.takeoff_sheet_look_end()
    where l.id = look.id;
  else
    update public.takeoff_sheet_looks l set state = 'failed', failure = reason, finished_at = pg_catalog.clock_timestamp()
    where l.id = look.id;
  end if;
  return coalesce(reason, 'send');
end;
$$;

-- The end of a look, once: its result, or why it has none, with what it cost. An answer that arrives after the look was
-- closed as lost is still recorded: it was paid. Without p_cost, the cost is unknown. False: this process has no such look.
create function public.finish_takeoff_sheet_look(p_look uuid, p_run uuid, p_failure text default null, p_cost bigint default null,
  p_tokens bigint default null, p_answer jsonb default null, p_result jsonb default null)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  look public.takeoff_sheet_looks;
begin
  perform 1 from public.estimate_projects p
  where p.id = (select l.project_id from public.takeoff_sheet_looks l where l.id = p_look) for share;
  select * into look from public.takeoff_sheet_looks l where l.id = p_look and l.run_token = p_run for update;
  if not found then return false; end if;
  if look.state = 'done' or look.failure <> 'LOST' then return true; end if;
  if (p_failure is null) <> (p_result is not null) or (p_failure is null and look.sent_at is null) then
    raise exception 'TAKEOFF_LOOKS_INVALID' using errcode = '22023';
  end if;
  update public.takeoff_sheet_looks l set state = case when p_failure is null then 'done' else 'failed' end, failure = p_failure,
    cost_nano_usd = p_cost, tokens = p_tokens, answer = p_answer, result = p_result, finished_at = pg_catalog.clock_timestamp()
  where l.id = look.id;
  return true;
end;
$$;

revoke all on function private.takeoff_sheet_look_end() from public, anon, authenticated, service_role;
revoke all on function public.takeoff_sheet_look_is_active(uuid, text),
  public.start_takeoff_sheet_look(uuid, uuid, uuid, uuid, uuid, text, uuid, text, integer, jsonb, bigint, boolean),
  public.send_takeoff_sheet_look(uuid, uuid, bigint, boolean),
  public.finish_takeoff_sheet_look(uuid, uuid, text, bigint, bigint, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.takeoff_sheet_look_is_active(uuid, text),
  public.start_takeoff_sheet_look(uuid, uuid, uuid, uuid, uuid, text, uuid, text, integer, jsonb, bigint, boolean),
  public.send_takeoff_sheet_look(uuid, uuid, bigint, boolean),
  public.finish_takeoff_sheet_look(uuid, uuid, text, bigint, bigint, jsonb, jsonb)
  to service_role;
commit;
