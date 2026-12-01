begin;
set local lock_timeout = '5s';

-- The pulse of a worker Mac: one call, every 30 seconds, records the Mac's activity exactly as
-- public.record_local_takeoff_host_activity does and says which of its three loops could find work. The Mac's loops sleep
-- while their flag is false and keep their cadence while it is true; each of them still runs every ten minutes whatever
-- the flags say, so a predicate that missed a case costs minutes, never a stuck job.
--
-- Each flag is a superset of what its pass acts on, for the Mac's two queues (its installation id and its explicit-payment
-- alias, src/lib/takeoff/payment-mandate-server.ts), now and for one minute ahead: what comes due before the next pulse
-- (30 s, plus its 15 s deadline) or within 15 s of clock skew between the Mac, which dates its own reads, and the
-- database already raises the flag.
-- * takeoff_due: the open jobs of the Mac. public.recover_takeoff_payment_jobs closes or reschedules payment jobs that
--   are pending, failed with a retry (whatever their retry count), or processing past their lease (it is called with
--   the payment alias); public.dispatch_next_takeoff_host_job (and its payment wrapper) hands pending jobs and due
--   retries under three attempts, closes pending units and reports the next retry due under three attempts; the Mac's
--   former page reads pending jobs and due retries under three attempts (TAKEOFF_RETRY_MAX). A failed job of the
--   installation id with three attempts is therefore nobody's: it does not keep the Mac awake. A job's
--   execution_host_id is only ever set with execution_provider 'chatgpt_local' (takeoff_jobs_execution_owner_check), so
--   that filter narrows nothing and reads takeoff_jobs_local_host_live_idx.
-- * launch_due: public.claim_takeoff_launch_evaluations's own filter, without the module flag (the server's default is
--   not known here).
-- * intake_due: the paid lane of src/lib/workflows/intake-launch-recovery.ts, which is not bound to a Mac.
-- No table, no index, no temporary object: it runs in a pooled connection of a small host.
create function public.local_takeoff_host_pulse(p_host_id text, p_payment_host_id text)
returns table (takeoff_due boolean, launch_due boolean, intake_due boolean)
language sql volatile security definer set search_path = '' as $$
  select public.record_local_takeoff_host_activity(p_host_id);
  with horizon as (select pg_catalog.clock_timestamp() + interval '1 minute' as due_by)
  select
    exists (
      select 1 from public.takeoff_jobs j
      where j.execution_provider = 'chatgpt_local' and j.execution_host_id in (p_host_id, p_payment_host_id)
        and j.analysis_outcome is null and j.status in ('pending', 'processing', 'failed')
        and (j.status = 'pending'
          or (j.status = 'failed' and j.next_retry_at is not null
            and (j.retry_count < 3 or j.execution_host_id = p_payment_host_id))
          or (j.status = 'processing' and j.execution_host_id = p_payment_host_id))
    ),
    private.takeoff_launch_active(h.due_by) and exists (
      select 1 from public.takeoff_launch_requests r
      where r.execution_host_id in (p_host_id, p_payment_host_id) and r.state in ('evaluating', 'not_eligible', 'blocked')
        and r.payer_id is not null
        and not (r.state = 'blocked' and r.reason_code = any (private.takeoff_launch_mandate_reasons()))
        and (r.evaluation_lease_expires_at is null or r.evaluation_lease_expires_at <= h.due_by)
        and (r.state = 'evaluating'
          or (not (r.reason_code = any (private.takeoff_launch_transient_reasons()))
            and (r.evaluated_mark is null or private.takeoff_launch_mark_position(r.tenant_id, r.project_id) > r.evaluated_mark))
          or (r.reason_code = any (private.takeoff_launch_transient_reasons())
            and r.evaluated_at <= h.due_by - interval '2 minutes'))
    ),
    exists (
      select 1 from public.affaire_intake_uploads u
      where u.status in ('launch_queued', 'launch_processing') and u.launch_read_scans and u.created_by is not null
        and ((u.status = 'launch_queued' and (u.next_retry_at is null or u.next_retry_at <= h.due_by))
          or (u.status = 'launch_processing' and u.processing_lease_expires_at <= h.due_by))
    )
  from horizon h;
$$;
revoke all on function public.local_takeoff_host_pulse(text, text) from public, anon, authenticated;
grant execute on function public.local_takeoff_host_pulse(text, text) to service_role;

commit;
