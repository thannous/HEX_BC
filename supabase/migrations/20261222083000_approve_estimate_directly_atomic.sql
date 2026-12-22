-- A direct approval used to open the review and decide it in two calls. A failure
-- between them left an open review that blocked every later attempt. Both steps
-- now share one transaction: when the decision is refused, nothing was opened.
-- The two existing functions keep their signatures, ACLs and checks.

-- The submission is dated by statement_timestamp(). now() is the start of the
-- transaction, so a decision taken in the same transaction would come out older
-- than its own submission in the decision journal.
do $migration$
declare
  target regprocedure :=
    'public.decide_estimate_review_cycle(uuid,public.estimate_review_decision,jsonb)'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
  before_date text := '  decision_timestamp timestamptz := now();';
  after_date text := '  decision_timestamp timestamptz := pg_catalog.clock_timestamp();';
begin
  if strpos(definition, after_date) > 0 then
    return;
  end if;
  if array_length(string_to_array(definition, before_date), 1) <> 2 then
    raise exception 'Unexpected review decision function, refusing to modify it';
  end if;
  execute replace(definition, before_date, after_date);
end;
$migration$;

-- The decision function reads its actor from auth.uid(), as do the role policy
-- triggers behind it. The service caller has no subject of its own: bind the
-- requesting admin for this one decision, then restore the previous subject.
-- Only a review that this admin opened for themselves can be approved here.
-- It lives in public because the service role has no access to the private schema.
create function public.approve_own_estimate_review(
  p_actor_user_id uuid,
  p_tenant_id uuid,
  p_cycle_id uuid,
  p_comments jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  previous_sub text := pg_catalog.current_setting('request.jwt.claim.sub', true);
begin
  perform 1 from public.estimate_review_cycles cycle
    where cycle.id = p_cycle_id
      and cycle.tenant_id = p_tenant_id
      and cycle.requested_by = p_actor_user_id
      and cycle.assigned_reviewer_id = p_actor_user_id;
  if not found then
    raise exception using errcode = '42501', message = 'ESTIMATE_REVIEW_OPEN_FORBIDDEN';
  end if;

  perform pg_catalog.set_config('request.jwt.claim.sub', p_actor_user_id::text, true);
  perform public.decide_estimate_review_cycle(
    p_cycle_id, 'approved'::public.estimate_review_decision, p_comments
  );
  perform pg_catalog.set_config('request.jwt.claim.sub', coalesce(previous_sub, ''), true);
end;
$$;
revoke all on function public.approve_own_estimate_review(uuid, uuid, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.approve_own_estimate_review(uuid, uuid, uuid, jsonb)
  to service_role;

-- Invoker, because the submission function accepts only the service role itself.
create function public.approve_estimate_directly(
  p_version_id uuid,
  p_tenant_id uuid,
  p_actor_user_id uuid,
  p_rule_ids uuid[],
  p_expected_revision bigint,
  p_previous_cycle_id uuid,
  p_comments jsonb,
  p_event_metadata jsonb default '{}'::jsonb
)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  submission jsonb;
  opened_cycle_id uuid;
begin
  submission := public.open_estimate_review_cycle(
    p_version_id, p_tenant_id, p_actor_user_id, null, p_rule_ids, null,
    p_event_metadata || jsonb_build_object(
      'source', 'admin_direct',
      'expectedRevision', p_expected_revision::text,
      'previousCycleId', p_previous_cycle_id
    )
  );
  -- Never decide a review that this call did not open.
  if submission -> 'created' is distinct from 'true'::jsonb then
    raise exception using errcode = '40001', message = 'ESTIMATE_DIRECT_REVIEW_CONFLICT';
  end if;

  opened_cycle_id := (submission -> 'cycle' ->> 'id')::uuid;
  perform public.approve_own_estimate_review(
    p_actor_user_id, p_tenant_id, opened_cycle_id, p_comments
  );
  return opened_cycle_id;
end;
$$;
revoke all on function public.approve_estimate_directly(uuid, uuid, uuid, uuid[], bigint, uuid, jsonb, jsonb)
  from public, anon, authenticated;
grant execute on function public.approve_estimate_directly(uuid, uuid, uuid, uuid[], bigint, uuid, jsonb, jsonb)
  to service_role;
