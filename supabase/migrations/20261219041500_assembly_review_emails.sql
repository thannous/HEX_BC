-- A company's ouvrages that wait for a validation (draft or review) stay out of its estimates. Those who may
-- validate them (administrators and engineers) are told by one e-mail per person, at most once a day per company.
-- The recovery sweep finds what waits: nothing is added to the transactions that write an ouvrage.

begin;

-- The index takes a SHARE lock on the ouvrages. Give up instead of queueing their writers behind an open import.
set local lock_timeout = '5s';

-- The review index leads with the tenant; the sweep reads every company's waiting ouvrages.
create index estimate_assemblies_awaiting_review_idx on public.estimate_assemblies (tenant_id)
  where review_state in ('draft', 'review');

-- One row per waiting ouvrage the sweep has seen, until it is validated or deleted. No foreign key: the sweep
-- removes what no longer waits, and never holds a lock on an ouvrage that an import or its undo is writing.
create table private.assembly_review_watch (
  assembly_id uuid primary key,
  tenant_id uuid not null,
  seen_at timestamptz not null,
  notified_at timestamptz
);
create index assembly_review_watch_tenant_idx on private.assembly_review_watch (tenant_id);
alter table private.assembly_review_watch enable row level security;
revoke all on private.assembly_review_watch from public, anon, authenticated, service_role;

-- The e-mails told to the provider under the key 'assembly-review/<id>', which it keeps for 24 hours.
create table private.assembly_review_emails (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references public.tenants(id) on delete cascade,
  recipient_user_id uuid not null references auth.users(id) on delete cascade,
  recipient_email text not null,
  pending_count integer not null check (pending_count > 0),
  created_at timestamptz not null,
  delivery_state text not null default 'pending'
    check (delivery_state in ('pending', 'sending', 'sent', 'failed', 'suppressed')),
  attempt_count integer not null default 0 check (attempt_count >= 0),
  next_attempt_at timestamptz,
  lease_token uuid,
  lease_expires_at timestamptz,
  provider_id text,
  last_delivery_code text check (last_delivery_code ~ '^[A-Z_]{1,64}$'),
  constraint assembly_review_emails_schedule_check check ((delivery_state = 'pending') = (next_attempt_at is not null)),
  constraint assembly_review_emails_lease_check check (
    (delivery_state = 'sending') = (lease_token is not null) and (lease_token is null) = (lease_expires_at is null)
  ),
  constraint assembly_review_emails_sent_check check ((delivery_state = 'sent') = (provider_id is not null))
);
create index assembly_review_emails_tenant_idx on private.assembly_review_emails (tenant_id, created_at desc);
create index assembly_review_emails_recipient_idx on private.assembly_review_emails (recipient_user_id);
create index assembly_review_emails_due_idx on private.assembly_review_emails
  (coalesce(next_attempt_at, lease_expires_at), id) where delivery_state in ('pending', 'sending');
alter table private.assembly_review_emails enable row level security;
revoke all on private.assembly_review_emails from public, anon, authenticated, service_role;

-- Who may validate a company's ouvrages and reads them in the application: an administrator or an engineer of an
-- open company that is their active one (public.current_tenant_id), where the link of the e-mail opens.
create function private.assembly_review_validator(p_tenant_id uuid, p_user_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  -- A member with no open company has no active one: false, never null.
  select exists (
    select from public.tenant_memberships m
    where m.tenant_id = p_tenant_id and m.user_id = p_user_id and m.role in ('admin', 'engineer')
  ) and coalesce(p_tenant_id = (
    select active.tenant_id
    from public.tenant_memberships active
    join public.tenants active_tenant on active_tenant.id = active.tenant_id and active_tenant.is_active
    where active.user_id = p_user_id
    order by active.is_default desc, active.created_at asc
    limit 1
  ), false);
$$;
revoke all on function private.assembly_review_validator(uuid, uuid) from public, anon, authenticated, service_role;

-- One sweep: forget what no longer waits, see what waits now, and queue one e-mail per validator of each company
-- whose newly seen ouvrages have waited p_settle (an import validated at once tells nobody), unless the company was
-- reached within p_quiet (an e-mail that failed or was withdrawn does not count). Ouvrages seen meanwhile are told
-- with the next e-mail. An ouvrage that leaves and re-enters the wait between two sweeps keeps its row and is not
-- told again.
create function public.queue_assembly_review_emails(
  p_settle interval default interval '15 minutes', p_quiet interval default interval '24 hours'
)
returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  run_at timestamptz := clock_timestamp();
  company record;
  added integer;
  queued integer := 0;
begin
  if p_settle is null or p_quiet is null or p_settle < interval '0' or p_quiet < interval '0' then
    raise exception 'ASSEMBLY_REVIEW_EMAIL_ARGUMENT_INVALID' using errcode = '22023';
  end if;
  -- Two sweeps at once would queue the same company twice.
  if not pg_try_advisory_xact_lock(hashtextextended('public.queue_assembly_review_emails', 0)) then
    return 0;
  end if;

  delete from private.assembly_review_emails e where e.created_at < run_at - interval '90 days';

  delete from private.assembly_review_watch w
  where not exists (
    select from public.estimate_assemblies a
    where a.id = w.assembly_id and a.tenant_id = w.tenant_id and a.review_state in ('draft', 'review')
  );

  insert into private.assembly_review_watch (assembly_id, tenant_id, seen_at)
  select a.id, a.tenant_id, run_at
  from public.estimate_assemblies a
  where a.review_state in ('draft', 'review')
    and not exists (select from private.assembly_review_watch w where w.assembly_id = a.id)
  on conflict (assembly_id) do nothing;

  -- An e-mail that has not left yet (a retry can wait for hours) is withdrawn once the company's ouvrages are all
  -- validated, or once its reader may no longer validate them.
  update private.assembly_review_emails e
  set delivery_state = 'suppressed', next_attempt_at = null, lease_token = null, lease_expires_at = null,
    last_delivery_code = case when still.validator then 'NOTHING_TO_VALIDATE' else 'RECIPIENT_UNAVAILABLE' end
  from (
    select due.id, private.assembly_review_validator(due.tenant_id, due.recipient_user_id) as validator,
      exists (select from private.assembly_review_watch w where w.tenant_id = due.tenant_id) as waiting
    from private.assembly_review_emails due
    where due.delivery_state = 'pending' or (due.delivery_state = 'sending' and due.lease_expires_at <= run_at)
  ) still
  where e.id = still.id and not (still.validator and still.waiting)
    and (e.delivery_state = 'pending' or (e.delivery_state = 'sending' and e.lease_expires_at <= run_at));

  for company in
    select w.tenant_id, count(*)::integer as waiting
    from private.assembly_review_watch w
    join public.tenants t on t.id = w.tenant_id and t.is_active
    group by w.tenant_id
    having min(w.seen_at) filter (where w.notified_at is null) <= run_at - p_settle
      and not exists (
        select from private.assembly_review_emails e
        where e.tenant_id = w.tenant_id and e.created_at > run_at - p_quiet
          and e.delivery_state not in ('failed', 'suppressed')
      )
    order by w.tenant_id
  loop
    -- One e-mail per validator with a confirmed address.
    insert into private.assembly_review_emails (
      tenant_id, recipient_user_id, recipient_email, pending_count, created_at, next_attempt_at
    )
    select company.tenant_id, m.user_id, trim(u.email), company.waiting, run_at, run_at
    from public.tenant_memberships m
    join auth.users u on u.id = m.user_id
    where m.tenant_id = company.tenant_id and private.assembly_review_validator(m.tenant_id, m.user_id)
      and u.email_confirmed_at is not null and u.deleted_at is null and nullif(trim(u.email), '') is not null;
    get diagnostics added = row_count;
    queued := queued + added;

    -- With nobody to write to yet, the wait is kept for the sweep that finds a validator.
    if added > 0 then
      update private.assembly_review_watch w set notified_at = run_at
      where w.tenant_id = company.tenant_id and w.notified_at is null;
    end if;
  end loop;
  return queued;
end;
$$;
revoke all on function public.queue_assembly_review_emails(interval, interval) from public, anon, authenticated;
grant execute on function public.queue_assembly_review_emails(interval, interval) to service_role;

create function public.claim_assembly_review_email()
returns table (
  id uuid, lease_token uuid, recipient_email text, pending_count integer, attempt_count integer, created_at timestamptz
)
language sql security definer
set search_path = ''
as $$
  with due as (
    select e.id from private.assembly_review_emails e
    where e.delivery_state in ('pending', 'sending')
      and coalesce(e.next_attempt_at, e.lease_expires_at) <= statement_timestamp()
    order by coalesce(e.next_attempt_at, e.lease_expires_at), e.id
    limit 1 for update skip locked
  )
  update private.assembly_review_emails e
  set delivery_state = 'sending', attempt_count = e.attempt_count + 1, next_attempt_at = null,
    lease_token = gen_random_uuid(), lease_expires_at = statement_timestamp() + interval '2 minutes'
  from due where e.id = due.id
  returning e.id, e.lease_token, e.recipient_email, e.pending_count, e.attempt_count, e.created_at;
$$;
revoke all on function public.claim_assembly_review_email() from public, anon, authenticated;
grant execute on function public.claim_assembly_review_email() to service_role;

-- Only the holder of the lease records the outcome; a sender that lost it leaves the row to the next claim.
create function public.settle_assembly_review_email(
  p_id uuid, p_lease_token uuid, p_state text, p_code text default null,
  p_provider_id text default null, p_retry_at timestamptz default null
)
returns boolean
language plpgsql security definer
set search_path = ''
as $$
begin
  if p_state is null or p_state not in ('pending', 'sent', 'failed')
    or (p_state = 'pending') <> (p_retry_at is not null) or (p_state = 'sent') <> (p_provider_id is not null)
  then
    raise exception 'ASSEMBLY_REVIEW_EMAIL_ARGUMENT_INVALID' using errcode = '22023';
  end if;
  update private.assembly_review_emails e
  set delivery_state = p_state, last_delivery_code = p_code, provider_id = p_provider_id,
    next_attempt_at = p_retry_at, lease_token = null, lease_expires_at = null
  where e.id = p_id and e.delivery_state = 'sending' and e.lease_token = p_lease_token;
  return found;
end;
$$;
revoke all on function public.settle_assembly_review_email(uuid, uuid, text, text, text, timestamptz)
  from public, anon, authenticated;
grant execute on function public.settle_assembly_review_email(uuid, uuid, text, text, text, timestamptz) to service_role;

commit;
