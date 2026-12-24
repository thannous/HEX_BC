-- The pulse of a worker Mac (20261130223249_local_takeoff_host_pulse.sql). For each of its three loops, a fixture in
-- which the loop's own pass acts (the database function it calls, or the read it sends, replayed here) must raise the
-- loop's flag; the states those passes leave alone keep it down, so that an idle Mac sleeps. The pulse records the
-- Mac's activity, and only the server may call it. Time is read one minute ahead (the pulse's margin): what comes due
-- within it raises a flag before the pass acts, what comes due later does not. Fixtures are written with triggers off (session_replication_role):
-- each row is the state under test, whatever path produced it. All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('d5e00000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
-- A Mac's installation id (UUIDv4) and its explicit-payment alias (UUIDv8), as payment-mandate-server.ts derives it.
create function pg_temp.host(n integer) returns text language sql immutable as $$
  select 'urn:uuid:d5e00000-0000-4000-8000-' || lpad(n::text, 12, '0')
$$;
create function pg_temp.payment(n integer) returns text language sql immutable as $$
  select 'urn:uuid:d5e00000-0000-8000-8000-' || lpad(n::text, 12, '0')
$$;
-- The three flags of a Mac, as (takeoff,launch,intake).
create function pg_temp.pulse(n integer) returns text language sql as $$
  select row(p.takeoff_due, p.launch_due, p.intake_due)::text from public.local_takeoff_host_pulse(pg_temp.host(n), pg_temp.payment(n)) p
$$;

-- The former page of the Mac's retry loop (local-retry-recovery.ts), without its narrowing by an admission record.
create function pg_temp.retry_page(n integer) returns bigint language sql as $$
  select count(*) from public.takeoff_jobs j join public.tenants t on t.id = j.tenant_id and t.is_active
  where j.execution_provider = 'chatgpt_local' and j.execution_host_id in (pg_temp.host(n), pg_temp.payment(n))
    and j.analysis_outcome is null
    and (j.status = 'pending' or (j.status = 'failed' and j.retry_count < 3 and j.next_retry_at <= clock_timestamp()))
$$;
-- The paid lane of the Mac's intake loop (intake-launch-recovery.ts).
create function pg_temp.paid_page() returns bigint language sql as $$
  select count(*) from public.affaire_intake_uploads u
  where u.status in ('launch_queued', 'launch_processing') and u.launch_read_scans and u.created_by is not null
    and ((u.status = 'launch_queued' and (u.next_retry_at is null or u.next_retry_at <= clock_timestamp()))
      or (u.status = 'launch_processing' and u.processing_lease_expires_at <= clock_timestamp()))
$$;
create function pg_temp.claim(host text) returns bigint language sql as $$
  select count(*) from public.claim_takeoff_launch_evaluations(host, gen_random_uuid())
$$;

insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
values (pg_temp.f(1), 'host-pulse-1@example.test', '{}'::jsonb, now());
update public.tenant_memberships set is_default = false where user_id = pg_temp.f(1);
insert into public.tenants (id, name, slug) values (pg_temp.f(10), 'Pouls des postes (fictif)', 'host-pulse-test');
update public.feature_flags set enabled = true where tenant_id = pg_temp.f(10) and flag_key = 'TAKEOFF_MODULE_ENABLED';
insert into public.tenant_memberships (tenant_id, user_id, role, is_default) values (pg_temp.f(10), pg_temp.f(1), 'engineer', true);
insert into public.estimate_projects (id, tenant_id, user_id, name)
select pg_temp.f(20 + n), pg_temp.f(10), pg_temp.f(1), 'Affaire du pouls ' || n || ' (fictive)' from generate_series(0, 19) as n;
insert into public.estimate_versions (id, calc_engine_version, tenant_id, project_id, version_number, status)
values (pg_temp.f(40), 1, pg_temp.f(10), pg_temp.f(20), 1, 'draft');

create function pg_temp.job(n integer, host text, status text, retry_at timestamptz default null,
  lease_until timestamptz default null, outcome text default null, retries integer default null) returns void language sql as $$
  set local session_replication_role = replica;
  insert into public.takeoff_jobs (id, tenant_id, project_id, estimate_version_id, level, created_by, execution_provider, execution_host_id,
    status, retry_count, next_retry_at, processing_lease_token, processing_lease_expires_at, started_at, analysis_outcome,
    analysis_finished_at, completed_at, preparation_snapshot)
  values (pg_temp.f(n), pg_temp.f(10), pg_temp.f(20), pg_temp.f(40), 'A', pg_temp.f(1), 'chatgpt_local', host, status::public.takeoff_job_status,
    coalesce(retries, case when status = 'failed' then 1 else 0 end), retry_at,
    case when lease_until is not null then gen_random_uuid() end, lease_until,
    case when status <> 'pending' then clock_timestamp() - interval '1 hour' end, outcome,
    case when outcome is not null then clock_timestamp() - interval '1 hour' end,
    case when status in ('failed', 'completed') then clock_timestamp() - interval '1 hour' end,
    '{"execution_selection":{"source":"chatgpt_plan"}}'::jsonb);
  set local session_replication_role = origin;
$$;
create function pg_temp.request(n integer, project integer, host text, state text, reason text default null,
  evaluated_mark bigint default null, evaluated_at timestamptz default null) returns void language sql as $$
  set local session_replication_role = replica;
  insert into public.takeoff_launch_requests (id, tenant_id, project_id, origin, intent, intent_key, state, reason_code,
    confirmed_by, payer_id, mandate_kind, mandated_at, execution_host_id, mandate_selection, evaluated_mark, evaluated_at)
  values (pg_temp.f(n), pg_temp.f(10), pg_temp.f(project), 'automatic', 'initial', pg_temp.f(n), state, reason,
    pg_temp.f(1), pg_temp.f(1), 'confirmation', now(), host,
    jsonb_build_object('profileId', 'profil-fictif', 'model', 'modele-fictif', 'reasoningEffort', null, 'hostId', host,
      'authorizationId', 'autorisation-fictive'),
    evaluated_mark, evaluated_at);
  set local session_replication_role = origin;
$$;
create function pg_temp.launch(n integer, project integer, status text, paid boolean, retry_at timestamptz default null,
  lease_until timestamptz default null) returns void language sql as $$
  set local session_replication_role = replica;
  insert into public.affaire_intake_uploads (id, project_id, tenant_id, created_by, status, launch_read_scans, next_retry_at,
    processing_lease_token, processing_lease_expires_at)
  values (pg_temp.f(n), pg_temp.f(project), pg_temp.f(10), pg_temp.f(1), status, paid, retry_at,
    case when lease_until is not null then gen_random_uuid() end, lease_until);
  set local session_replication_role = origin;
$$;
create function pg_temp.close_launch(n integer) returns void language sql as $$
  set local session_replication_role = replica;
  update public.affaire_intake_uploads set status = 'ready' where id = pg_temp.f(n);
  set local session_replication_role = origin;
$$;

-- 1. A Mac with nothing open: three false, and its activity recorded as record_local_takeoff_host_activity does.
select is(pg_temp.pulse(1), '(f,f,f)', 'an idle Mac gets three false flags');
select ok((select a.seen_at >= now() and a.live_since <= a.seen_at from private.takeoff_local_host_activity a
  where a.host_id = pg_temp.host(1)), 'the pulse records the Mac''s activity');
select is((select count(*)::integer from private.takeoff_local_host_activity a where a.host_id = pg_temp.payment(1)), 0,
  'the activity is the installation''s, as before');

-- 2. Takeoff: the open jobs of either queue raise the flag; the passes leave the others alone.
select pg_temp.job(100, pg_temp.host(2), 'pending');
select ok(pg_temp.retry_page(2) = 1 and pg_temp.pulse(2) = '(t,f,f)', 'a pending job: the retry page reads it, the flag is up');
select pg_temp.job(101, pg_temp.payment(3), 'failed', clock_timestamp() - interval '1 minute');
select ok(pg_temp.retry_page(3) = 1 and pg_temp.pulse(3) = '(t,f,f)',
  'a retry due on the payment queue: the retry page reads it, the flag is up');
select pg_temp.job(102, pg_temp.payment(4), 'processing', lease_until => clock_timestamp() - interval '1 minute');
select is(pg_temp.pulse(4), '(t,f,f)', 'a payment job past its lease raises the flag');
select public.recover_takeoff_payment_jobs(clock_timestamp(), pg_temp.payment(4));
select is((select status || '/' || error_code from public.takeoff_jobs where id = pg_temp.f(102)),
  'failed/TAKEOFF_WORKER_OUTCOME_UNKNOWN', 'the payment recovery acts on it');
-- Nothing a pass acts on: a job finished, a failure without a retry, a live analysis of the installation's queue, a job
-- of another Mac.
select pg_temp.job(103, pg_temp.host(5), 'completed', outcome => 'success');
select pg_temp.job(104, pg_temp.host(5), 'failed', outcome => 'failure');
select pg_temp.job(105, pg_temp.host(5), 'processing', lease_until => clock_timestamp() + interval '10 minutes');
select pg_temp.job(106, pg_temp.host(6), 'pending');
select public.recover_takeoff_payment_jobs(clock_timestamp(), pg_temp.payment(5));
select ok(pg_temp.retry_page(5) = 0 and pg_temp.pulse(5) = '(f,f,f)'
  and (select status from public.takeoff_jobs where id = pg_temp.f(105)) = 'processing',
  'jobs no pass acts on leave the flag down');
-- A failure left with a retry date after its three attempts: nobody's on the installation id (the dispatcher and the
-- retry page stop at three), the payment recovery's on the alias (it closes it whatever its attempts).
select pg_temp.job(108, pg_temp.host(15), 'failed', clock_timestamp() - interval '25 hours', retries => 3);
select ok(pg_temp.retry_page(15) = 0 and pg_temp.pulse(15) = '(f,f,f)',
  'a failure past its attempts on the installation id leaves the flag down');
select pg_temp.job(109, pg_temp.payment(16), 'failed', clock_timestamp() - interval '25 hours', retries => 3);
select is(pg_temp.pulse(16), '(t,f,f)', 'the same failure on the payment alias raises the flag');
select public.recover_takeoff_payment_jobs(clock_timestamp(), pg_temp.payment(16));
select is((select error_code from public.takeoff_jobs where id = pg_temp.f(109)), 'TAKEOFF_WORKER_QUEUE_EXPIRED',
  'the payment recovery closes it');

-- 3. Launch requests before both cut-offs: nothing is claimed, the flag stays down.
select pg_temp.request(200, 20, pg_temp.host(7), 'evaluating');
select ok(pg_temp.claim(pg_temp.host(7)) = 0 and pg_temp.pulse(7) = '(f,f,f)', 'before the activation nothing is claimed');

-- The cut-offs are read a minute ahead too.
insert into private.takeoff_launch_activation (active_from) values (clock_timestamp() + interval '70 seconds');
insert into private.takeoff_completion_activation (active_from) values (clock_timestamp() + interval '70 seconds');
select is(pg_temp.pulse(7), '(f,f,f)', 'an activation more than a minute ahead leaves the flag down');
update private.takeoff_launch_activation set active_from = clock_timestamp() + interval '50 seconds';
update private.takeoff_completion_activation set active_from = clock_timestamp() + interval '50 seconds';
select ok(pg_temp.pulse(7) = '(f,t,f)' and pg_temp.claim(pg_temp.host(7)) = 0,
  'an activation within the minute raises the flag before the claim hands anything');
update private.takeoff_launch_activation set active_from = now() - interval '1 minute';
update private.takeoff_completion_activation set active_from = now() - interval '1 minute';
insert into private.takeoff_plan_dispatch_activation (active_from) values (now() - interval '1 minute');

-- 4. A retry due later: the dispatcher reports its time, so the flag is up.
select pg_temp.job(107, pg_temp.host(8), 'failed', clock_timestamp() + interval '20 minutes');
select ok((select next_due_at is not null from public.dispatch_next_takeoff_host_job(pg_temp.host(8))) and pg_temp.pulse(8) = '(t,f,f)',
  'a retry due later: the dispatcher reports it, the flag is up');
select ok((select job_id is null and next_due_at is null from public.dispatch_next_takeoff_host_job(pg_temp.host(15))),
  'the dispatcher neither hands nor dates a failure past its attempts');

-- 5. Launch requests once active: what the claim hands raises the flag, for either queue; a claimed request (leased) is
-- no longer due; a request waiting for a dossier change rises with the change; a blocking only a gesture lifts never does.
select ok(pg_temp.pulse(7) = '(f,t,f)' and pg_temp.claim(pg_temp.host(7)) = 1, 'an evaluation waits: the flag is up, the claim hands it');
select is(pg_temp.pulse(7), '(f,f,f)', 'while its evaluation holds the lease, the request is not due');
set local session_replication_role = replica;
update public.takeoff_launch_requests set evaluation_lease_expires_at = clock_timestamp() + interval '70 seconds' where id = pg_temp.f(200);
set local session_replication_role = origin;
select is(pg_temp.pulse(7), '(f,f,f)', 'a lease ending in more than a minute: not due');
set local session_replication_role = replica;
update public.takeoff_launch_requests set evaluation_lease_expires_at = clock_timestamp() + interval '50 seconds' where id = pg_temp.f(200);
set local session_replication_role = origin;
select ok(pg_temp.pulse(7) = '(f,t,f)' and pg_temp.claim(pg_temp.host(7)) = 0,
  'a lease ending within the minute raises the flag before the claim may take it');
select pg_temp.request(201, 21, pg_temp.payment(9), 'evaluating');
select ok(pg_temp.pulse(9) = '(f,t,f)' and pg_temp.claim(pg_temp.payment(9)) = 1, 'the payment queue''s request raises the flag');
select pg_temp.request(202, 22, pg_temp.host(10), 'not_eligible', 'SOURCE_MISSING', 0, now());
select ok(pg_temp.pulse(10) = '(f,f,f)' and pg_temp.claim(pg_temp.host(10)) = 0, 'a request evaluated on this dossier waits');
insert into private.takeoff_launch_marks (tenant_id, project_id, cause) values (pg_temp.f(10), pg_temp.f(22), 'document');
select ok(pg_temp.pulse(10) = '(f,t,f)' and pg_temp.claim(pg_temp.host(10)) = 1, 'the dossier changed: the flag is up, the claim hands it');
select pg_temp.request(203, 23, pg_temp.host(11), 'not_eligible', 'SOURCE_MISSING');
select ok(pg_temp.pulse(11) = '(f,t,f)' and pg_temp.claim(pg_temp.host(11)) = 1, 'a request never evaluated raises the flag');
select pg_temp.request(204, 24, pg_temp.host(12), 'blocked', 'ADMISSION_LIMIT', 0, clock_timestamp() - interval '50 seconds');
select ok(pg_temp.pulse(12) = '(f,f,f)' and pg_temp.claim(pg_temp.host(12)) = 0, 'a passing cause tried 50 s ago waits');
update public.takeoff_launch_requests set evaluated_at = clock_timestamp() - interval '70 seconds' where id = pg_temp.f(204);
select ok(pg_temp.pulse(12) = '(f,t,f)' and pg_temp.claim(pg_temp.host(12)) = 0,
  'tried 70 s ago, it comes due within the minute: the flag is up before the claim hands it');
update public.takeoff_launch_requests set evaluated_at = clock_timestamp() - interval '3 minutes' where id = pg_temp.f(204);
select ok(pg_temp.pulse(12) = '(f,t,f)' and pg_temp.claim(pg_temp.host(12)) = 1, 'two minutes later it is tried again: the flag is up');
select pg_temp.request(205, 25, pg_temp.host(13), 'blocked', 'OPERATOR_REQUIRED');
select ok(pg_temp.pulse(13) = '(f,f,f)' and pg_temp.claim(pg_temp.host(13)) = 0, 'a blocking only a gesture lifts never raises it');

-- 6. Paid intake launches, whichever Mac reads them: due ones raise the flag; a later retry, a live lease or an unpaid
-- launch do not.
select pg_temp.launch(300, 30, 'launch_queued', true, clock_timestamp() + interval '70 seconds');
select pg_temp.launch(301, 31, 'launch_processing', true, lease_until => clock_timestamp() + interval '70 seconds');
select pg_temp.launch(302, 32, 'launch_queued', false);
select ok(pg_temp.paid_page() = 0 and pg_temp.pulse(14) = '(f,f,f)', 'no paid launch due within the minute: the flag is down');
set local session_replication_role = replica;
update public.affaire_intake_uploads set next_retry_at = clock_timestamp() + interval '50 seconds' where id = pg_temp.f(300);
set local session_replication_role = origin;
select ok(pg_temp.paid_page() = 0 and pg_temp.pulse(14) = '(f,f,t)',
  'a paid retry due within the minute raises the flag before the paid page reads it');
set local session_replication_role = replica;
update public.affaire_intake_uploads set next_retry_at = clock_timestamp() + interval '10 minutes' where id = pg_temp.f(300);
update public.affaire_intake_uploads set processing_lease_expires_at = clock_timestamp() + interval '50 seconds' where id = pg_temp.f(301);
set local session_replication_role = origin;
select ok(pg_temp.paid_page() = 0 and pg_temp.pulse(14) = '(f,f,t)', 'a paid lease ending within the minute raises the flag');
set local session_replication_role = replica;
update public.affaire_intake_uploads set processing_lease_expires_at = clock_timestamp() + interval '10 minutes' where id = pg_temp.f(301);
set local session_replication_role = origin;
select pg_temp.launch(303, 33, 'launch_queued', true);
select ok(pg_temp.paid_page() = 1 and pg_temp.pulse(14) = '(f,f,t)', 'a paid launch queued: the paid page reads it, the flag is up');
select pg_temp.close_launch(303);
update public.affaire_intake_uploads set processing_lease_expires_at = clock_timestamp() - interval '1 second' where id = pg_temp.f(301);
select ok(pg_temp.paid_page() = 1 and pg_temp.pulse(14) = '(f,f,t)', 'a paid launch past its lease: the paid page reads it, the flag is up');

-- 7. Only the server calls it.
set local role anon;
select throws_ok($$select * from public.local_takeoff_host_pulse('urn:uuid:d5e00000-0000-4000-8000-000000000001', null)$$,
  '42501', null, 'anon cannot call the pulse');
reset role;
set local role authenticated;
select throws_ok($$select * from public.local_takeoff_host_pulse('urn:uuid:d5e00000-0000-4000-8000-000000000001', null)$$,
  '42501', null, 'a member cannot call the pulse');
reset role;
set local role service_role;
select lives_ok($$select * from public.local_takeoff_host_pulse('urn:uuid:d5e00000-0000-4000-8000-000000000001', null)$$,
  'the server calls the pulse');
reset role;

select * from finish();
rollback;
