-- 20261208222200_takeoff_launch_request_cancel.sql: a member who may pay on the affaire cancels a launch that has not
-- started (« Annuler ce lancement »). The request is set aside for good, with who canceled it and an audit trace; it is
-- never claimed, evaluated, mandated or admitted afterwards, even by the Mac that held its evaluation lease; a started
-- request is refused. All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('d4710000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.host() returns text language sql immutable as $$ select 'urn:uuid:d4710000-0000-4000-8000-000000000099' $$;
create function pg_temp.selection() returns jsonb language sql immutable as $$
  select jsonb_build_object('profileId', 'profil-fictif', 'model', 'modele-fictif', 'reasoningEffort', null, 'hostId', pg_temp.host(),
    'authorizationId', 'autorisation-fictive')
$$;
create function pg_temp.confirm(project integer, member integer)
returns table (outcome text, request_id uuid, state text, reason_code text, payer_id uuid) language sql as $$
  select c.outcome, c.request_id, c.state, c.reason_code, c.payer_id from public.confirm_affaire_brief_takeoff(pg_temp.f(10),
    pg_temp.f(project), pg_temp.f(member), (select b.updated_at from public.affaire_briefs b where b.project_id = pg_temp.f(project)),
    public.takeoff_payer_notice(pg_temp.f(10), pg_temp.f(project), pg_temp.f(member), pg_temp.selection()),
    pg_temp.host(), pg_temp.selection(), null,
  p_actor_claims => jsonb_build_object('sub', pg_temp.f(member), 'role', 'authenticated')) c
$$;
create function pg_temp.cancel(project integer, member integer, request uuid, tenant integer default 10)
returns table (outcome text, request_state text) language sql as $$
  select c.outcome, c.request_state from public.cancel_takeoff_launch_request(pg_temp.f(tenant), pg_temp.f(project),
    pg_temp.f(member), request) c
$$;
create function pg_temp.request(project integer) returns uuid language sql as $$
  select id from public.takeoff_launch_requests where project_id = pg_temp.f(project) and origin = 'automatic'
$$;

-- Engineer 1 owns the affaires; engineer 2 does not; 3 is a director; 4 an administrator of another tenant; 5 an
-- administrator of the affaires' tenant.
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select pg_temp.f(n), 'launch-cancel-' || n || '@example.test', '{}'::jsonb, now() from generate_series(1, 5) as n;
update public.tenant_memberships set is_default = false where user_id::text like 'd4710000-%';
insert into public.tenants (id, name, slug) values
  (pg_temp.f(10), 'Annulation de lancement (fictif)', 'launch-cancel-test'),
  (pg_temp.f(11), 'Autre entreprise (fictive)', 'launch-cancel-other-test');
update public.feature_flags set enabled = true where tenant_id = pg_temp.f(10) and flag_key = 'TAKEOFF_MODULE_ENABLED';
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  (pg_temp.f(10), pg_temp.f(1), 'engineer', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(2), 'engineer', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(3), 'director', true, '2020-01-01'),
  (pg_temp.f(11), pg_temp.f(4), 'admin', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(5), 'admin', true, '2020-01-01');
insert into public.estimate_projects (id, tenant_id, user_id, name) values
  (pg_temp.f(20), pg_temp.f(10), pg_temp.f(1), 'Affaire au lancement annulé (fictive)'),
  (pg_temp.f(21), pg_temp.f(10), pg_temp.f(1), 'Affaire à la commande en attente (fictive)'),
  (pg_temp.f(22), pg_temp.f(10), pg_temp.f(1), 'Affaire au métré démarré (fictive)');
insert into public.affaire_intake_uploads (id, project_id, created_by, status) values
  (pg_temp.f(30), pg_temp.f(20), pg_temp.f(1), 'ready');
insert into public.affaire_briefs (id, project_id, upload_id, status, summary, project_object, confirmed_at, confirmed_by) values
  (pg_temp.f(35), pg_temp.f(20), pg_temp.f(30), 'a_confirmer', 'Résumé fictif', 'Objet fictif', null, null);
insert into public.plan_sets (id, tenant_id, project_id, name) values (pg_temp.f(40), pg_temp.f(10), pg_temp.f(20), 'Plans du dossier');
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count) values
  (pg_temp.f(50), pg_temp.f(10), pg_temp.f(40), 'plan-rdc.pdf',
    concat_ws('/', pg_temp.f(10), pg_temp.f(40), pg_temp.f(50), 'plan-rdc.pdf'), 'application/pdf', 8, 1);
insert into private.takeoff_launch_activation (active_from) values (now() - interval '1 minute') on conflict do nothing;
insert into private.takeoff_completion_activation (active_from) values (now() - interval '1 minute') on conflict do nothing;

-- The owner confirms the brief: the automatic start is mandated on their Mac, and that Mac holds its evaluation lease.
select results_eq($$select state, payer_id from pg_temp.confirm(20, 1)$$, $$values ('evaluating'::text, pg_temp.f(1))$$,
  'the confirmation launches the automatic start, not started yet');
create temp table claimed as select * from public.claim_takeoff_launch_evaluations(pg_temp.host(), pg_temp.f(90))
  where project_id = pg_temp.f(20);
select is((select count(*)::integer from claimed), 1, 'the Mac holds a live evaluation lease on it');
create temp table seen as select mandate_revision from public.takeoff_launch_requests where id = pg_temp.request(20);

-- 1. Who may cancel: the members who may pay on the affaire (as the stop and a relaunch), nobody else.
select is(public.takeoff_launch_request_can_cancel(pg_temp.request(20), pg_temp.f(1)), true, 'its owner may cancel it');
select is(public.takeoff_launch_request_can_cancel(pg_temp.request(20), pg_temp.f(5)), true, 'an administrator may cancel it');
select is(public.takeoff_launch_request_can_cancel(pg_temp.request(20), pg_temp.f(2)), false, 'an engineer who does not own it may not');
select throws_ok($$select * from pg_temp.cancel(20, 2, pg_temp.request(20))$$, '42501', 'TAKEOFF_LAUNCH_PAYER_NOT_ELIGIBLE',
  'an engineer who does not own the affaire cannot cancel its launch');
select throws_ok($$select * from pg_temp.cancel(20, 3, pg_temp.request(20))$$, '42501', 'TAKEOFF_LAUNCH_PAYER_NOT_ELIGIBLE',
  'a director cannot cancel it');
select throws_ok($$select * from pg_temp.cancel(20, 4, pg_temp.request(20))$$, '42501', 'TAKEOFF_LAUNCH_PAYER_NOT_ELIGIBLE',
  'an administrator of another tenant cannot cancel it');
select throws_ok($$select * from pg_temp.cancel(20, 4, pg_temp.request(20), 11)$$, '42501', 'TAKEOFF_LAUNCH_PAYER_NOT_ELIGIBLE',
  'nor through their own tenant');
select throws_ok($$select * from pg_temp.cancel(21, 1, pg_temp.request(20))$$, 'P0002', 'TAKEOFF_LAUNCH_REQUEST_NOT_FOUND',
  'a request is canceled only through its own affaire');
select throws_ok($$select * from public.cancel_takeoff_launch_request(pg_temp.f(10), pg_temp.f(20), null, pg_temp.request(20))$$,
  '22023', 'TAKEOFF_LAUNCH_CANCEL_INVALID', 'a cancel names its member');
select is((select state from public.takeoff_launch_requests where id = pg_temp.request(20)), 'evaluating', 'every refusal left it waiting');
set local role authenticated;
select throws_ok($$select * from public.cancel_takeoff_launch_request(gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
  gen_random_uuid())$$, '42501', null, 'a member session never calls the cancel itself');
reset role;

-- 2. The owner cancels while the Mac holds its lease: the cancel wins.
select results_eq($$select * from pg_temp.cancel(20, 1, pg_temp.request(20))$$, $$values ('canceled'::text, 'superseded'::text)$$,
  'a launch not started is canceled');
select results_eq($$select state, reason_code, reason_details, stop_requested_by, stop_requested_at is not null,
    evaluation_lease_token is null, admitted_at is null, mandate_revision
  from public.takeoff_launch_requests where id = pg_temp.request(20)$$,
  $$values ('superseded'::text, 'CANCELED_BY_MEMBER'::text, jsonb_build_object('canceled_by', pg_temp.f(1)), pg_temp.f(1), true, true,
    true, (select mandate_revision + 1 from seen))$$,
  'it is set aside for good, naming who canceled it, its lease withdrawn and its mandate revision moved');
select results_eq($$select user_id, after_data -> 'metadata' ->> 'state_before', (after_data -> 'metadata' ->> 'evaluation_lease_live')::boolean
  from public.audit_logs where action = 'takeoff.request.canceled' and record_id = pg_temp.request(20)$$,
  $$values (pg_temp.f(1), 'evaluating'::text, true)$$, 'the cancel leaves one trace, with the state and lease it found');
select results_eq($$select * from pg_temp.cancel(20, 5, pg_temp.request(20))$$, $$values ('canceled'::text, 'superseded'::text)$$,
  'a replay answers canceled again');
select is((select count(*)::integer from public.audit_logs where action = 'takeoff.request.canceled'
  and record_id = pg_temp.request(20)), 1, 'and leaves no second trace');
select is(public.takeoff_launch_request_can_cancel(pg_temp.request(20), pg_temp.f(1)), false, 'a canceled launch offers no cancel');

-- 3. Never claimed, evaluated, mandated or admitted afterwards.
select results_eq($$select outcome, job_id from public.admit_takeoff_launch_request(pg_temp.request(20), pg_temp.f(90),
  (select mark from claimed), '{}'::jsonb, '{}'::jsonb, '{}'::jsonb)$$, $$values ('lost'::text, null::uuid)$$,
  'the Mac that held the lease cannot admit it any more');
select is((select count(*)::integer from public.takeoff_jobs where project_id = pg_temp.f(20)), 0, 'no analysis was created');
select is(public.record_takeoff_launch_evaluation(pg_temp.request(20), pg_temp.f(90), (select mark from claimed), 'evaluating'),
  'superseded', 'its evaluation records nothing');
select is(public.record_takeoff_launch_evaluation_failure(pg_temp.request(20), pg_temp.f(90)), 'superseded',
  'nor its failure');
select is((select count(*)::integer from public.claim_takeoff_launch_evaluations(pg_temp.host(), pg_temp.f(91))
  where request_id = pg_temp.request(20)), 0, 'no Mac claims it again');
select is((select t.outcome from public.takeoff_launch_requests r
  cross join lateral public.take_on_takeoff_launch_request(r.tenant_id, r.project_id, pg_temp.f(1), r.id, r.mandate_revision,
    'take_on', pg_temp.host(), pg_temp.selection(), null) t where r.id = pg_temp.request(20)), 'moved',
  'nobody takes it on');
select throws_ok($$update public.takeoff_launch_requests set state = 'evaluating', reason_code = null, reason_details = '{}'
  where id = pg_temp.request(20)$$, '23514', 'TAKEOFF_LAUNCH_REQUEST_FINAL', 'its state is frozen whoever writes');
select results_eq($$select state, reason_code from public.takeoff_launch_requests where id = pg_temp.request(20)$$,
  $$values ('superseded'::text, 'CANCELED_BY_MEMBER'::text)$$, 'it stays canceled');
select throws_ok($$update public.takeoff_launch_requests set reason_details = '{}' where id = pg_temp.request(20)$$,
  '23514', null, 'a set-aside request without its relaunch or its canceler is refused');

-- 4. Either origin: a manual request that waits is canceled the same way (by an administrator here).
insert into public.takeoff_launch_requests (id, tenant_id, project_id, origin, intent, intent_key, command_digest, state, reason_code)
values (pg_temp.f(60), pg_temp.f(10), pg_temp.f(21), 'manual', 'initial', pg_temp.f(61), repeat('a', 64), 'blocked', 'MANDATE_REQUIRED');
select results_eq($$select * from pg_temp.cancel(21, 5, pg_temp.f(60))$$, $$values ('canceled'::text, 'superseded'::text)$$,
  'a manual launch not started is canceled too');
select results_eq($$select origin, reason_code, stop_requested_by from public.takeoff_launch_requests where id = pg_temp.f(60)$$,
  $$values ('manual'::text, 'CANCELED_BY_MEMBER'::text, pg_temp.f(5))$$, 'it records its canceler');

-- 5. A started request is refused: its stop is the follow-up's (stop_takeoff_launch_request).
insert into public.takeoff_launch_requests (id, tenant_id, project_id, origin, intent, intent_key, command_digest, state,
  payer_id, mandate_kind, mandated_at, execution_host_id, mandate_selection, manifest, manifest_digest, preparation_snapshot,
  units_expected, token_budget, cost_budget_cents, admitted_at)
values (pg_temp.f(62), pg_temp.f(10), pg_temp.f(22), 'manual', 'initial', pg_temp.f(63), repeat('b', 64), 'admitted',
  pg_temp.f(1), 'command', now(), pg_temp.host(), pg_temp.selection(), '{}'::jsonb, repeat('c', 64), '{}'::jsonb, 1, 1, 1, now());
select is(public.takeoff_launch_request_can_cancel(pg_temp.f(62), pg_temp.f(1)), false, 'a started launch offers no cancel');
select results_eq($$select * from pg_temp.cancel(22, 1, pg_temp.f(62))$$, $$values ('started'::text, 'admitted'::text)$$,
  'a started launch is refused');
select results_eq($$select state, reason_code, stop_requested_by from public.takeoff_launch_requests where id = pg_temp.f(62)$$,
  $$values ('admitted'::text, null::text, null::uuid)$$, 'and runs on untouched');

-- 6. The audit check accepts the new action and still refuses an invented one.
select lives_ok($$insert into public.audit_logs (tenant_id, user_id, table_name, record_id, action, after_data)
  values (pg_temp.f(10), pg_temp.f(1), 'takeoff_launch_requests', gen_random_uuid(), 'takeoff.request.canceled', '{}'::jsonb)$$,
  'the audit check accepts takeoff.request.canceled');
select throws_ok($$insert into public.audit_logs (tenant_id, user_id, table_name, record_id, action, after_data)
  values (pg_temp.f(10), pg_temp.f(1), 'takeoff_launch_requests', gen_random_uuid(), 'takeoff.request.invented', '{}'::jsonb)$$,
  '23514', null, 'an action outside the catalogue is still refused');

select * from finish();
rollback;
