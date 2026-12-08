-- A member cancels a takeoff launch that was launched and has not started, then launches again with the current
-- preparation (« Annuler ce lancement »).
--
-- Until now a request waiting for its Mac, its dossier or a gesture (evaluating, not_eligible, blocked) could only be
-- taken on or wait; public.stop_takeoff_launch_request acts on an admitted request alone. While it waited, the takeoff's
-- options only saved: the affaire had no way back to « Lancer le métré ».
--
-- 1. The terminal representation reuses the final state `superseded` (set aside, never claimed, evaluated, mandated or
--    admitted again; the trigger takeoff_launch_request_final already freezes it). A canceled request carries the reason
--    CANCELED_BY_MEMBER, its stop recorded in the existing stop_requested_at / stop_requested_by, and who canceled it in
--    reason_details.canceled_by (a member's identifier, as payer_id; never a host or an account). Two checks widen:
--    reason_check lets a set-aside request carry that one reason; superseded_check lets a request of either origin be set
--    aside that way. An automatic start set aside by a relaunch keeps exactly its former shape. Every existing row
--    satisfies both new checks (they only widen).
-- 2. audit_logs_action_check widens with takeoff.request.canceled, added not valid as before (20261121170448).
-- 3. public.cancel_takeoff_launch_request (service role only): the member must be a payer of the affaire
--    (private.takeoff_launch_payer_eligible, the rule of the stop and of a relaunch: an administrator, or the engineer
--    who owns the affaire). It takes the affaire's command key, then the request's row, as a gesture (take_on) and a
--    command do. Under that lock: an admitted or closed request is refused (outcome started), a request that no longer
--    waits is refused (not_open), a replay of the cancel answers canceled again. The cancel wins over a live evaluation
--    lease: it clears the lease under the row's lock, and an admission (admit_takeoff_launch_request) takes the same row
--    FOR UPDATE before anything else and compares that lease, so it answers lost and writes nothing; an admission that
--    holds the row first commits (or rolls back) before the cancel reads it, which then sees admitted and refuses.
-- 4. public.takeoff_launch_request_can_cancel: whether a member may cancel a request now, for the screens' button.
--
-- Nothing is backfilled; no column or table is dropped.
begin;

set local lock_timeout = '5s';

-- 1. A request canceled by a member is a set-aside request naming its reason and who canceled it.
alter table public.takeoff_launch_requests drop constraint takeoff_launch_requests_reason_check;
alter table public.takeoff_launch_requests add constraint takeoff_launch_requests_reason_check check (
  (state in ('not_eligible', 'blocked') and reason_code is not null)
  or (state in ('evaluating', 'admitted') and reason_code is null)
  or (state = 'superseded' and (reason_code is null or reason_code = 'CANCELED_BY_MEMBER'))
  or state = 'closed'
);
alter table public.takeoff_launch_requests drop constraint takeoff_launch_requests_superseded_check;
alter table public.takeoff_launch_requests add constraint takeoff_launch_requests_superseded_check check (
  state <> 'superseded' or (admitted_at is null and evaluation_lease_token is null and (
    (origin = 'automatic' and reason_code is null and reason_details ? 'request_id')
    or (reason_code = 'CANCELED_BY_MEMBER' and stop_requested_by is not null and reason_details ? 'canceled_by')))
);

-- 2. The cancel leaves its trace, as the mandate and the admission do.
alter table public.audit_logs drop constraint audit_logs_action_check;
alter table public.audit_logs add constraint audit_logs_action_check check (
  action in (
    'INSERT', 'UPDATE', 'DELETE', 'invariant_violation', 'seal',
    'takeoff.job.created', 'takeoff.job.processing', 'takeoff.job.completed',
    'takeoff.job.failed', 'takeoff.job.retried', 'takeoff.job.resubmitted', 'takeoff.job.canceled',
    'takeoff.item.excluded', 'takeoff.item.modified', 'takeoff.dpgf.review_decision',
    'takeoff.apply.started', 'takeoff.apply.override', 'takeoff.apply.completed',
    'takeoff.apply.failed', 'takeoff.mapping.applied',
    'takeoff.preparation.version_created',
    'takeoff.request.mandated', 'takeoff.request.admitted', 'takeoff.request.canceled'
  )
) not valid;

-- 3. The cancel. Outcomes: canceled (now, or a replay), started (admitted or closed: stop it from its follow-up),
-- not_open (set aside by a relaunch, or no analysis was asked for).
create function public.cancel_takeoff_launch_request(p_tenant_id uuid, p_project_id uuid, p_actor uuid, p_request_id uuid)
returns table (outcome text, request_state text)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  request public.takeoff_launch_requests%rowtype;
  before_state text;
  before_reason text;
  lease_live boolean;
begin
  if p_tenant_id is null or p_project_id is null or p_actor is null or p_request_id is null then
    raise exception 'TAKEOFF_LAUNCH_CANCEL_INVALID' using errcode = '22023';
  end if;
  if not private.takeoff_launch_payer_eligible(p_tenant_id, p_project_id, p_actor) then
    raise exception 'TAKEOFF_LAUNCH_PAYER_NOT_ELIGIBLE' using errcode = '42501';
  end if;
  -- The affaire's command key, then the request's row: the order of a gesture and of a command.
  perform private.lock_takeoff_launch_commands(p_project_id);
  select * into request from public.takeoff_launch_requests r
  where r.id = p_request_id and r.tenant_id = p_tenant_id and r.project_id = p_project_id for update;
  if not found then
    raise exception 'TAKEOFF_LAUNCH_REQUEST_NOT_FOUND' using errcode = 'P0002';
  end if;
  if request.state = 'superseded' and request.reason_code = 'CANCELED_BY_MEMBER' then
    return query select 'canceled'::text, request.state;
    return;
  end if;
  if request.state in ('admitted', 'closed') then
    return query select 'started'::text, request.state;
    return;
  end if;
  if not private.takeoff_launch_request_open(request) then
    return query select 'not_open'::text, request.state;
    return;
  end if;
  before_state := request.state;
  before_reason := request.reason_code;
  lease_live := request.evaluation_lease_expires_at > pg_catalog.clock_timestamp();
  -- Final from here: never claimed (its state), never admitted (its lease is gone: an admission answers lost), never
  -- mandated or evaluated again (open states only), and the state is frozen by takeoff_launch_request_final.
  update public.takeoff_launch_requests r set state = 'superseded', reason_code = 'CANCELED_BY_MEMBER',
    reason_details = jsonb_build_object('canceled_by', p_actor),
    evaluation_lease_token = null, evaluation_lease_expires_at = null,
    stop_requested_at = pg_catalog.clock_timestamp(), stop_requested_by = p_actor,
    mandate_revision = r.mandate_revision + 1
  where r.id = request.id
  returning * into request;
  perform private.record_takeoff_launch_audit(request, p_actor, 'takeoff.request.canceled', jsonb_build_object(
    'state_before', before_state, 'reason_before', before_reason, 'evaluation_lease_live', coalesce(lease_live, false),
    'mandate_revision', request.mandate_revision));
  return query select 'canceled'::text, request.state;
end;
$$;
revoke all on function public.cancel_takeoff_launch_request(uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.cancel_takeoff_launch_request(uuid, uuid, uuid, uuid) to service_role;

-- 4. Whether this member may cancel this request now: it waits, and they may pay on its affaire.
create function public.takeoff_launch_request_can_cancel(p_request_id uuid, p_actor uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select coalesce((select private.takeoff_launch_request_open(r)
      and private.takeoff_launch_payer_eligible(r.tenant_id, r.project_id, p_actor)
    from public.takeoff_launch_requests r where r.id = p_request_id), false)
$$;
revoke all on function public.takeoff_launch_request_can_cancel(uuid, uuid) from public, anon, authenticated;
grant execute on function public.takeoff_launch_request_can_cancel(uuid, uuid) to service_role;

commit;
