begin;

-- One ledger entry charges both the member and the scope of a Decisions call.
create table private.decisions_budget_reservations (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  tenant_id uuid not null,
  user_id uuid not null,
  usage_key text not null check (usage_key ~ '^[a-z][a-z0-9_]{0,62}$'),
  scope_id uuid not null,
  reserved_tokens integer not null check (reserved_tokens > 0),
  consumed_tokens integer check (consumed_tokens >= 0),
  reserved_at timestamptz not null,
  settled_at timestamptz check (settled_at >= reserved_at),
  check (consumed_tokens is null or settled_at is not null),
  constraint decisions_budget_membership_fkey foreign key (tenant_id, user_id)
    references public.tenant_memberships (tenant_id, user_id) on delete cascade
);

create index decisions_budget_member_window_idx
  on private.decisions_budget_reservations (tenant_id, user_id, usage_key, reserved_at);
create index decisions_budget_purge_idx
  on private.decisions_budget_reservations (reserved_at, id);

alter table private.decisions_budget_reservations enable row level security;
revoke all on table private.decisions_budget_reservations from public, anon, authenticated, service_role;

create function private.lock_decisions_budget(p_tenant_id uuid, p_user_id uuid, p_usage_key text)
returns void
language plpgsql volatile security invoker
set search_path = ''
as $$
begin
  -- The statements following the lock in the volatile RPC need a fresh snapshot.
  if pg_catalog.current_setting('transaction_isolation') <> 'read committed' then
    raise exception using errcode = '0A000', message = 'DECISIONS_BUDGET_REQUIRES_READ_COMMITTED';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    pg_catalog.jsonb_build_array('decisions-budget', p_tenant_id, p_user_id, p_usage_key)::text, 0
  ));
end;
$$;

revoke all on function private.lock_decisions_budget(uuid, uuid, text)
  from public, anon, authenticated, service_role;

create function public.reserve_decisions_budget(
  p_tenant_id uuid,
  p_user_id uuid,
  p_usage_key text,
  p_scope_id uuid,
  p_reserved_tokens integer,
  p_scope_limit integer,
  p_member_limit integer
)
returns jsonb
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_active_tenant_id uuid;
  v_now timestamptz;
  v_purge_cutoff timestamptz;
  v_scope_used bigint;
  v_member_used bigint;
  v_reservation_id uuid;
begin
  if p_tenant_id is null or p_user_id is null or p_scope_id is null
    or p_usage_key is null or p_usage_key !~ '^[a-z][a-z0-9_]{0,62}$'
    or p_reserved_tokens is null or p_reserved_tokens <= 0
    or p_scope_limit is null or p_scope_limit <= 0
    or p_member_limit is null or p_member_limit <= 0
  then
    raise exception using errcode = '22023', message = 'DECISIONS_BUDGET_INVALID_RESERVATION';
  end if;

  perform private.lock_decisions_budget(p_tenant_id, p_user_id, p_usage_key);

  -- Use the active membership order of public.current_tenant_id() for the server-verified actor.
  select m.tenant_id into v_active_tenant_id
  from public.tenant_memberships m
  join public.tenants t on t.id = m.tenant_id and t.is_active
  where m.user_id = p_user_id
  order by m.is_default desc, m.created_at asc
  limit 1;

  if v_active_tenant_id is distinct from p_tenant_id then
    raise exception using errcode = '42501', message = 'DECISIONS_BUDGET_TENANT_DENIED';
  end if;

  v_purge_cutoff := pg_catalog.clock_timestamp() - interval '2 hours';

  -- Materialize the batch so a join plan cannot rescan the limited row locks.
  with purge_batch as materialized (
    select expired.id
    from private.decisions_budget_reservations expired
    where expired.reserved_at <= v_purge_cutoff
    order by expired.reserved_at, expired.id
    limit 256
    for update skip locked
  )
  delete from private.decisions_budget_reservations r
  using purge_batch
  where r.id = purge_batch.id;

  -- A purge visible to the sums must precede the inserted time. Sample the
  -- admission clock within the statement that reads both sums.
  with observation as materialized (
    select pg_catalog.clock_timestamp() as observed_at
  )
  select observation.observed_at, totals.scope_used, totals.member_used
  into v_now, v_scope_used, v_member_used
  from observation
  cross join lateral (
    select
      coalesce(sum(coalesce(r.consumed_tokens, r.reserved_tokens)) filter (where r.scope_id = p_scope_id), 0) as scope_used,
      coalesce(sum(coalesce(r.consumed_tokens, r.reserved_tokens)), 0) as member_used
    from private.decisions_budget_reservations r
    where r.tenant_id = p_tenant_id
      and r.user_id = p_user_id
      and r.usage_key = p_usage_key
      and r.reserved_at > observation.observed_at - interval '2 hours'
  ) totals;

  if v_scope_used + p_reserved_tokens > p_scope_limit then
    return pg_catalog.jsonb_build_object('status', 'scope_limit');
  end if;
  if v_member_used + p_reserved_tokens > p_member_limit then
    return pg_catalog.jsonb_build_object('status', 'member_limit');
  end if;

  insert into private.decisions_budget_reservations
    (tenant_id, user_id, usage_key, scope_id, reserved_tokens, reserved_at)
  values (p_tenant_id, p_user_id, p_usage_key, p_scope_id, p_reserved_tokens, v_now)
  returning id into v_reservation_id;

  return pg_catalog.jsonb_build_object('status', 'reserved', 'reservation_id', v_reservation_id);
end;
$$;

create function public.settle_decisions_budget(
  p_reservation_id uuid,
  p_consumed_tokens integer default null
)
returns boolean
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  v_tenant_id uuid;
  v_user_id uuid;
  v_usage_key text;
  v_now timestamptz;
begin
  if p_consumed_tokens < 0 then
    raise exception using errcode = '22023', message = 'DECISIONS_BUDGET_INVALID_USAGE';
  end if;

  select r.tenant_id, r.user_id, r.usage_key into v_tenant_id, v_user_id, v_usage_key
  from private.decisions_budget_reservations r
  where r.id = p_reservation_id and r.settled_at is null;

  if not found then
    return false;
  end if;

  perform private.lock_decisions_budget(v_tenant_id, v_user_id, v_usage_key);
  v_now := pg_catalog.clock_timestamp();

  update private.decisions_budget_reservations r
  set consumed_tokens = p_consumed_tokens, settled_at = greatest(v_now, r.reserved_at)
  where r.id = p_reservation_id and r.settled_at is null
    and r.reserved_at > v_now - interval '2 hours';

  return found;
end;
$$;

revoke all on function
  public.reserve_decisions_budget(uuid, uuid, text, uuid, integer, integer, integer),
  public.settle_decisions_budget(uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function
  public.reserve_decisions_budget(uuid, uuid, text, uuid, integer, integer, integer),
  public.settle_decisions_budget(uuid, integer)
  to service_role;

commit;
