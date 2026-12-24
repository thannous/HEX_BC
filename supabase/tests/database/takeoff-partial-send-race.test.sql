-- Lot 3, migration C (…_takeoff_partial_send.sql): the send of one plan while the affaire's other plans are read, across
-- sessions. Each case holds the first transaction open at a named point, proves what the second one waits for (its
-- blocking process) or that it waits for nothing, lets the first one go, then reads what the second one did. Isolation
-- justified: two confirmations, an import and a worker's end interleave only across sessions, which no journey drives
-- deterministically. Each command is previewed first (its dry run) and confirmed with the outcome that preview showed.
-- 1. Plans A and B of one request both previewed a first draft; their confirmations cross: one V1, the second asked again
--    (the second link to the same first draft is never made from a stale preview).
-- 2. An import creates V1 while A's and B's first drafts are confirmed: both wait for it on the affaire, then both are
--    asked again on the real destination.
-- 3. B's reading ends while A's confirmation, previewed while B was read, is in flight: the send locks no other plan, so
--    B's end takes B's row; it waits for A on the affaire's send context (its lines are a peer's: fix round 1, point 1),
--    then is written once A commits. A commits on the context it checked (B not read yet): its receipt names no peer.
--    Each takes its job, then the context, then the request: no cycle.
-- 4. A's confirmation while B's end is in flight (uncommitted): A holds its job, then waits for B's end on the affaire's
--    send context (B's end holds it shared), then reads its context with B read and is refused (« peers_changed »),
--    nothing written. Red before the request's row was locked (first round): the send read its context at once (B not
--    read), and its second update of its job ran its foreign-key check on the request's row until B committed, a busy
--    backend with no lock wait, then sent A on a context B's end had changed. A sibling's end and a send never cross.
-- 5. B's end committed before A's confirmation reads its context: A is refused (« peers_changed »), nothing written.
-- 6.–8. (fix round 2, point 3) What the send does not lock, detected: a location saved through its command, an edit of a
--    peer's line, and a peer's end in another request (an empty reading), each committed after A's send read its context
--    and before it commits (the send waits, to create its first draft, for a session holding the affaire). A is sent on
--    what it read; its lines read afterwards are flagged by public.read_takeoff_send_drift. Neither waits for the other
--    beyond the affaire's row.
-- 9. (fix round 1, point 3) A reread naming A while A's send is in flight: it waits for the send on the affaire, holding
--    nothing the send needs.
-- 10. (fix round 1, point 3) The same with A in the affaire's automatic request, closed, and the send holding A while it
--    waits for the context: the reread waits on the affaire before it locks that request, the send then takes it: no
--    deadlock.
-- 11. (fix round 2, point 4) A reread naming an analysis launched outside any request while that analysis's send holds
--    the affaire: the reread waits on the affaire before the analysis's key share, so the send takes the analysis.
-- 12. (fix round 3, point 1) A preview on an existing draft of a unit of the affaire's closed automatic request, while a
--    reread names that unit: the reread takes the unit's key share (it has ended) before the automatic request.
-- 13. (fix round 3, point 2) A plan with no peer sent while another plan's first reading ends (with lines, or none): the
--    plan read during the send is named; one read after the send is not.
-- Written before the migration: red on 2c5424215 (public.read_takeoff_send_context does not exist). All values are
-- fictional.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('d5c60000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.host() returns text language sql immutable as $$ select 'urn:uuid:d5c60000-0000-4000-8000-000000000099' $$;
create function pg_temp.selection() returns jsonb language sql immutable as $$
  select jsonb_build_object('profileId', 'profil-fictif', 'model', 'modele-fictif', 'reasoningEffort', null, 'hostId', pg_temp.host(),
    'authorizationId', 'autorisation-fictive')
$$;
create temp table race_connection as select format('host=%s port=%s dbname=%s user=postgres password=postgres',
  trim(split_part(current_setting('unix_socket_directories'), ',', 1)), current_setting('port'), current_database()) as connection;
-- race_setup writes and commits the fixtures; race_stage stages commands as the server's service does; race_a, race_b and
-- race_c are the members' sessions (or the import's service, or the worker).
select is(extensions.dblink_connect(session.name, (select connection from race_connection)), 'OK', format('%s connected', session.name))
from (values ('race_setup'), ('race_stage'), ('race_a'), ('race_b'), ('race_c')) as session(name);

-- One engineer; affaires 20 to 30, each with three plans (A, B, C) of one plan set.
select is(extensions.dblink_exec('race_setup', $setup$
begin;
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
  created_at, updated_at, confirmation_token, email_change, email_change_token_new, recovery_token)
values ('00000000-0000-0000-0000-000000000000', 'd5c60000-0000-4000-8000-000000000001', 'authenticated', 'authenticated',
  'partial-send-race@example.test', '', now(), '{}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', '');
update public.tenant_memberships set role = 'engineer' where user_id = 'd5c60000-0000-4000-8000-000000000001';
insert into public.estimate_projects (id, tenant_id, user_id, name, is_archived)
select ('d5c60000-0000-4000-8000-0000000000' || (20 + n))::uuid, m.tenant_id, m.user_id, 'Envoi par plan en concurrence ' || n || ' (fictive)', false
from public.tenant_memberships m cross join generate_series(0, 10) as n
where m.user_id = 'd5c60000-0000-4000-8000-000000000001' and m.is_default;
insert into public.affaire_intake_uploads (id, project_id, created_by, status)
select ('d5c60000-0000-4000-8000-0000000000' || (30 + n))::uuid, ('d5c60000-0000-4000-8000-0000000000' || (20 + n))::uuid,
  'd5c60000-0000-4000-8000-000000000001', 'ready' from generate_series(0, 10) as n;
insert into public.affaire_briefs (id, project_id, upload_id, status, summary, project_object, confirmed_at, confirmed_by)
select ('d5c60000-0000-4000-8000-0000000000' || (60 + n))::uuid, ('d5c60000-0000-4000-8000-0000000000' || (20 + n))::uuid,
  ('d5c60000-0000-4000-8000-0000000000' || (30 + n))::uuid, 'confirme', 'Résumé fictif', 'Objet fictif', now(),
  'd5c60000-0000-4000-8000-000000000001' from generate_series(0, 10) as n;
-- The module last: a brief confirmed while it is on reserves the affaire's automatic start, which refuses a command.
update public.feature_flags set enabled = true where flag_key = 'TAKEOFF_MODULE_ENABLED' and tenant_id = (select m.tenant_id
  from public.tenant_memberships m where m.user_id = 'd5c60000-0000-4000-8000-000000000001' and m.is_default);
insert into public.plan_sets (id, tenant_id, project_id, name)
select ('d5c60000-0000-4000-8000-0000000000' || (40 + n))::uuid, p.tenant_id, p.id, 'Plans du dossier'
from generate_series(0, 10) as n join public.estimate_projects p on p.id = ('d5c60000-0000-4000-8000-0000000000' || (20 + n))::uuid;
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
select ('d5c60000-0000-4000-8000-000000000' || (100 + 10 * n + k))::uuid, s.tenant_id, s.id, 'plan-' || chr(96 + k) || '.pdf',
  concat_ws('/', s.tenant_id, s.id, ('d5c60000-0000-4000-8000-000000000' || (100 + 10 * n + k))::uuid, 'plan-' || chr(96 + k) || '.pdf'),
  'application/pdf', 8, 1
from generate_series(0, 10) as n cross join generate_series(1, 3) as k
join public.plan_sets s on s.id = ('d5c60000-0000-4000-8000-0000000000' || (40 + n))::uuid;
-- The import of affaire 21's DPGF, finished and not yet linked to an affaire.
insert into public.dpgf_imports (id, tenant_id, user_id, filename, source_format, status, row_count, parse_mode)
select 'd5c60000-0000-4000-8000-000000000071', m.tenant_id, m.user_id, 'dpgf-fictif.csv', 'csv', 'completed', 0, 'server'
from public.tenant_memberships m where m.user_id = 'd5c60000-0000-4000-8000-000000000001' and m.is_default;
commit;
$setup$), 'COMMIT', 'eleven affaires of three plans each');

create function pg_temp.tenant() returns uuid language sql stable as $$
  select tenant_id from public.estimate_projects where id = pg_temp.f(20)
$$;
-- The job of plan k (1 A, 2 B, 3 C) of affaire `project`.
create function pg_temp.unit(project integer, k integer) returns uuid language sql immutable as $$
  select pg_temp.f(1000 + 10 * project + k)
$$;
create function pg_temp.snapshot(project integer) returns jsonb language sql stable as $$
  select jsonb_build_object('schema_version', 1, 'preparation_revision', 1, 'confirmed_by', pg_temp.f(1),
    'confirmed_at', '2026-11-22T08:00:00Z', 'execution_selection', pg_temp.selection(),
    'readiness', jsonb_build_object('status', 'ready', 'can_launch', true, 'blockers', '[]'::jsonb, 'reservations', '[]'::jsonb),
    'preparation', jsonb_build_object('schema_version', 1,
      'destination', '{"kind":"analysis_only","estimate_version_id":null}'::jsonb,
      'processing', '{"level":"C","provider":"chatgpt"}'::jsonb,
      'sources', (select jsonb_agg(jsonb_build_object('document_id', p.id, 'document_name', p.file_name, 'kind', 'plan', 'active', true,
        'confirmed', true, 'plan_set_id', pg_temp.f(project + 20), 'file_path', p.file_path, 'page_count', p.page_count,
        'source_updated_at', p.updated_at, 'pages', '[]'::jsonb, 'content_hash', encode(sha256(convert_to(p.id::text, 'UTF8')), 'hex'))
        order by p.id) from public.plan_files p where p.plan_set_id = pg_temp.f(project + 20))))
$$;
-- A command of one analysis per plan of the affaire: its first (`p_predecessor` null), or a reread of its three plans
-- naming the analysis it replaces, with its own key and job identifiers.
create function pg_temp.launch_sql(project integer, p_predecessor uuid default null, p_key integer default null,
  p_jobs integer default null) returns text language sql stable as $$
  with plans as (
    select f.id, f.file_name, row_number() over (order by f.file_name, f.id) as ordinal
    from public.plan_files f where f.plan_set_id = pg_temp.f(project + 20)
  )
  select format($launch$select outcome from public.launch_manual_takeoff_plan_request(%L, %L, %L, %L, %L, %L, %L, %L::jsonb,
    %L::jsonb, %L::jsonb, %L::jsonb, %L, 1, %L::uuid[])$launch$,
    pg_temp.tenant(), pg_temp.f(project), pg_temp.f(1), pg_temp.f(coalesce(p_key, 500 + project)),
    case when p_predecessor is null then 'initial' else 'reread_plans' end, p_predecessor, pg_temp.host(), pg_temp.selection(),
    jsonb_build_object('format_version', 2, 'intent', 'initial',
      'order', jsonb_build_object('kind', 'free_extraction', 'version', 1, 'list', null),
      'dispatch', jsonb_build_object('order', 'display_name', 'version', 1),
      'units', (select jsonb_agg(jsonb_build_object('key', 'plan:' || p.id, 'ordinal', p.ordinal, 'plans', jsonb_build_array(p.id),
        'pages', '[]'::jsonb, 'page_count', 1, 'vector_pages', 0, 'budget', jsonb_build_object('tokens', 133334, 'cost_cents', 834))
        order by p.ordinal) from plans p),
      'plans', (select jsonb_agg(jsonb_build_object('entry_key', p.id, 'plan_file_id', p.id, 'name', p.file_name, 'pages', '[]'::jsonb,
        'page_count', 1, 'content_sha256', encode(sha256(convert_to(p.id::text, 'UTF8')), 'hex')) order by p.ordinal) from plans p),
      'coverage', jsonb_build_object('plans_retained', 3, 'plans_omitted', '[]'::jsonb), 'references', '[]'::jsonb,
      'budget', jsonb_build_object('tokens', 400000, 'cost_cents', 2500)),
    pg_temp.snapshot(project),
    (select jsonb_agg(jsonb_build_object('id', case when p_jobs is null then pg_temp.unit(project, p.ordinal::integer)
        else pg_temp.f(p_jobs + p.ordinal::integer) end, 'plan_set_id', pg_temp.f(project + 20),
      'launch_unit_key', 'plan:' || p.id, 'source_file_name', p.file_name, 'source_file_type', 'application/pdf',
      'source_file_size_bytes', 8, 'prompt_version', 'fixture', 'execution_host_id', pg_temp.host()) order by p.ordinal) from plans p),
    pg_temp.f(project + 20), (select array_agg(p.id) from plans p))
$$;
select is(extensions.dblink_exec('race_setup', (select format($prep$begin;
  set local session_replication_role = replica;
  insert into public.takeoff_preparations (tenant_id, project_id, revision, draft, confirmed_snapshot, confirmed_at, confirmed_by,
    updated_by) values %s;
  commit;$prep$, string_agg(format('(%L, %L, 1, %L::jsonb, %L::jsonb, now(), %L, %L)', pg_temp.tenant(), pg_temp.f(project),
    pg_temp.snapshot(project) -> 'preparation', pg_temp.snapshot(project), pg_temp.f(1), pg_temp.f(1)), ', '))
  from generate_series(20, 30) as project)), 'COMMIT', 'each affaire''s preparation confirmed');
select is((select x.outcome from extensions.dblink('race_setup', pg_temp.launch_sql(project)) as x(outcome text)), 'admitted',
  format('affaire %s: a request of three plans, one analysis per plan', project))
from generate_series(20, 23) as project;


-- A plan read (committed): its reading ended with one valve line on its page 1.
create function pg_temp.read_sql(p_job uuid, p_quantity integer) returns text language sql immutable as $$
  select format($read$begin;
    set local session_replication_role = replica;
    update public.takeoff_jobs set status = 'completed', started_at = now() - interval '1 minute', completed_at = now(),
      analysis_outcome = 'success', analysis_finished_at = now() where id = %1$L;
    set local session_replication_role = origin;
    insert into public.takeoff_results (id, tenant_id, job_id) select gen_random_uuid(), tenant_id, id from public.takeoff_jobs where id = %1$L;
    insert into public.takeoff_items (id, tenant_id, job_id, result_id, designation, quantity, unit, evidence, source_file_name,
      source_page, confidence, metadata)
    select gen_random_uuid(), j.tenant_id, j.id, r.id, 'Vanne d''arrêt DN20', %2$s, 'u', 'Repère fictif', f.file_name, 1, 0.95,
      jsonb_build_object('source_document', jsonb_build_object('kind', 'plan_file', 'plan_file_id', f.id))
    from public.takeoff_jobs j join public.takeoff_results r on r.job_id = j.id
    join public.plan_files f on 'plan:' || f.id = j.launch_unit_key where j.id = %1$L;
    commit;$read$, p_job, p_quantity)
$$;
-- A plan being read: claimed by the Mac (a lease the worker's end checks), without the claim's triggers.
create function pg_temp.reading_sql(p_job uuid, p_token integer) returns text language sql immutable as $$
  select format($claimed$begin;
    set local session_replication_role = replica;
    update public.takeoff_jobs set status = 'processing', started_at = now(), processing_lease_token = %2$L,
      processing_lease_expires_at = now() + interval '30 minutes' where id = %1$L;
    commit;$claimed$, p_job, pg_temp.f(p_token))
$$;
-- The worker's end of that reading (finalize_local_takeoff_result under its lease), one valve line of `p_quantity`.
create function pg_temp.end_sql(p_job uuid, p_token integer, p_quantity integer) returns text language sql stable as $$
  select format($end$select public.finalize_local_takeoff_result(%1$L, %2$L, %3$L, clock_timestamp(), 'modele-fictif', 'fixture',
    '{"extracted_json": {}, "warnings": [], "tables": [], "provider_meta": {}, "confidence": 0.95, "token_count": 1000,
      "cost_cents": 0, "duration_ms": 10}'::jsonb, %4$L::jsonb) is not null$end$, p_job, pg_temp.tenant(), pg_temp.f(p_token),
    jsonb_build_array(jsonb_build_object('designation', 'Vanne d''arrêt DN20', 'quantity', p_quantity, 'unit', 'u', 'confidence', 0.95,
      'evidence', 'Repère fictif', 'source_file_name', 'plan-b.pdf', 'source_page', 1,
      'metadata', jsonb_build_object('source_document', jsonb_build_object('kind', 'plan_file', 'plan_file_id',
        (select f.id from public.takeoff_jobs j join public.plan_files f on 'plan:' || f.id = j.launch_unit_key where j.id = p_job))))))
$$;

-- Affaires 20, 21: A and B read. Affaires 22, 23: A read, B being read.
select is(extensions.dblink_exec('race_setup', pg_temp.read_sql(pg_temp.unit(project, k), 4 - k)), 'COMMIT',
  format('affaire %s: plan %s read', project, k))
from (values (20, 1), (20, 2), (21, 1), (21, 2), (22, 1), (23, 1)) as read(project, k);
select is(extensions.dblink_exec('race_setup', pg_temp.reading_sql(pg_temp.unit(project, 2), 900 + project)), 'COMMIT',
  format('affaire %s: plan B being read', project))
from generate_series(22, 23) as project;
-- The member's admission limit counts the requests with a job at work (six): those of affaires 20 and 21, read and whose
-- plan C no case reads, are closed (their C cancelled, without their triggers) before the next ones are admitted.
select is(extensions.dblink_exec('race_setup', format($close$begin;
  set local session_replication_role = replica;
  update public.takeoff_jobs set status = 'canceled', analysis_outcome = 'canceled', analysis_finished_at = now()
  where id in (%1$L, %2$L);
  update public.takeoff_launch_requests set state = 'closed', outcome = 'partial', closed_at = now(), completion_event_id = gen_random_uuid(),
    units_canceled = 1 where project_id in (%3$L, %4$L);
  commit;$close$, pg_temp.unit(20, 3), pg_temp.unit(21, 3), pg_temp.f(20), pg_temp.f(21))), 'COMMIT', 'affaires 20 and 21: requests closed');
select is((select x.outcome from extensions.dblink('race_setup', pg_temp.launch_sql(project)) as x(outcome text)), 'admitted',
  format('affaire %s: a request of three plans, one analysis per plan', project))
from generate_series(24, 26) as project;
-- Affaires 24, 25: A and B read. Affaire 26: A read.
select is(extensions.dblink_exec('race_setup', pg_temp.read_sql(pg_temp.unit(project, k), 4 - k)), 'COMMIT',
  format('affaire %s: plan %s read', project, k))
from (values (24, 1), (24, 2), (25, 1), (25, 2), (26, 1)) as read(project, k);

-- Each session acts as the engineer: its role and its claims (race_stage stays the database owner, as the service).
create function pg_temp.act_as(p_session text) returns text language sql as $$
  select claims.sub from extensions.dblink(p_session, format($claims$select set_config('request.jwt.claims',
    %L, false), set_config('request.jwt.claim.sub', %L, false)$claims$,
    jsonb_build_object('role', 'authenticated', 'sub', pg_temp.f(1))::text, pg_temp.f(1))) as claims(full_claims text, sub text)
$$;
select is(extensions.dblink_exec(session.name, 'set role authenticated'), 'SET', format('%s acts as the engineer', session.name))
from (values ('race_a'), ('race_b'), ('race_c')) as session(name);
select is(pg_temp.act_as(session.name), pg_temp.f(1)::text, format('%s carries the engineer''s claims', session.name))
from (values ('race_a'), ('race_b'), ('race_c')) as session(name);

-- The command as send-server.ts builds it after its preview, from the committed state: the context's stamps as the
-- database computed them for a first draft.
create function pg_temp.command(p_request integer, p_job uuid, p_version integer, p_section integer, p_draft uuid default null)
returns jsonb language sql as $$
  select jsonb_build_object('format_version', 2, 'mode', 'dry_run', 'request_id', pg_temp.f(p_request), 'job_id', j.id,
    'fingerprint', repeat('d', 64),
    'destination', case when p_draft is not null then jsonb_build_object('kind', 'existing_draft', 'version_id', p_draft)
      else jsonb_build_object('kind', 'first_draft', 'version_payload', jsonb_build_object(
      'id', pg_temp.f(p_version), 'title', null, 'date_devis', '2026-11-22', 'validite_jours', 30, 'margin_multiplier', 1,
      'margin_mode', 'fixed', 'currency', 'EUR', 'margin_bp', 0, 'discount_bp', 0, 'discount_amount_cents', null,
      'discount_mode', 'simple', 'discount_steps', '[]'::jsonb, 'global_coefficient', 1, 'tax_rate_bp', 2000,
      'rounding_mode', 'none', 'rounding_step_cents', 1, 'max_section_depth', 3, 'contractor_role', 'principal',
      'calc_engine_version', 3, 'gross_ht_cents', 0, 'discount_applied_cents', 0, 'commercial_rounding_cents', 0,
      'total_ht_cents', 0, 'total_tax_cents', 0, 'total_ttc_cents', 0)) end,
    'section', jsonb_build_object('kind', 'new', 'id', pg_temp.f(p_section), 'title', 'Métré fictif'),
    'client', jsonb_build_object('fingerprint', repeat('d', 64), 'destination', case when p_draft is not null
        then jsonb_build_object('kind', 'existing_draft', 'version_id', p_draft) else jsonb_build_object('kind', 'first_draft') end,
      'section', jsonb_build_object('kind', 'new', 'title', 'Métré fictif'), 'page_decisions', '[]'::jsonb, 'override', false),
    'expected', jsonb_build_object(
      'versions', (select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'status', v.status, 'updated_at', v.updated_at)
        order by v.id), '[]'::jsonb) from public.estimate_versions v where v.project_id = j.project_id),
      'job_stamp', public.takeoff_rule_job_stamp(j.tenant_id, j.project_id, j.id),
      'peers_stamp', case when p_draft is not null then public.takeoff_send_peers_stamp(j.tenant_id, p_draft) end,
      'mapping_stamp', public.takeoff_mapping_rules_stamp(j.tenant_id),
      'context', public.read_takeoff_send_context(j.tenant_id, j.project_id, j.id, p_draft) -> 'stamps'),
    'mapping_plan', (select jsonb_agg(jsonb_build_object('item_id', i.id, 'source_order', 0, 'rule_id', null, 'action', 'none',
      'designation', i.designation, 'unit_price_cents', null, 'category_id', null, 'assembly_id', null))
      from public.takeoff_items i where i.job_id = j.id),
    'page_decisions', '[]'::jsonb, 'rule_results', '[]'::jsonb, 'rule_transforms', '[]'::jsonb, 'accumulations', '[]'::jsonb,
    'override', null, 'price_rules_ignored', '[]'::jsonb, 'expected_outcome', null)
  from public.takeoff_jobs j where j.id = p_job
$$;
create function pg_temp.request(p_command jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object('request_id', p_command -> 'request_id', 'job_id', p_command -> 'job_id', 'fingerprint', p_command -> 'fingerprint')
$$;
create function pg_temp.stage(p_command jsonb) returns void language sql as $$
  select null::void from extensions.dblink('race_stage', format('select public.stage_takeoff_send(%L, %L::jsonb)::text',
    pg_temp.f(1), p_command)) as staged(result text);
$$;
-- The preview (its dry run, in session C), then the command confirmed with the outcome it showed.
create function pg_temp.confirmed(p_command jsonb) returns jsonb language plpgsql as $$
declare
  previewed jsonb := p_command || jsonb_build_object('request_id', gen_random_uuid());
  shown text;
begin
  perform pg_temp.stage(previewed);
  select preview.outcome into shown from extensions.dblink('race_c', format(
    'select (public.send_takeoff_job(%L::jsonb) -> ''outcome'')::text', pg_temp.request(previewed)), false) as preview(outcome text);
  if shown is null then
    raise exception 'the preview of % showed no outcome: %', p_command ->> 'job_id', extensions.dblink_error_message('race_c');
  end if;
  return p_command || jsonb_build_object('mode', 'send', 'expected_outcome', shown::jsonb);
end;
$$;
create function pg_temp.send_sql(p_command jsonb) returns text language plpgsql as $$
begin
  perform pg_temp.stage(p_command);
  return format('select (public.send_takeoff_job(%L::jsonb) ->> ''replayed'')', pg_temp.request(p_command));
end;
$$;

create temp table race_pids(label text primary key, pid integer);
insert into race_pids
select session.name, (select backend.pid from extensions.dblink(session.name, 'select pg_backend_pid()') as backend(pid integer))
from (values ('race_a'), ('race_b'), ('race_c')) as session(name);
-- Wait for the holder to block this session directly or, when named, through the other queued session.
create function pg_temp.waits_for(p_waiting text, p_holding text, p_via text default null) returns boolean language plpgsql as $$
declare
  waiting integer := (select pid from race_pids where label = p_waiting);
  holding integer := (select pid from race_pids where label = p_holding);
  via integer := (select pid from race_pids where label = p_via);
  blockers integer[];
begin
  for attempt in 1..400 loop
    blockers := pg_catalog.pg_blocking_pids(waiting);
    if holding = any(blockers) or (via = any(blockers) and holding = any(pg_catalog.pg_blocking_pids(via))) then
      return true;
    end if;
    perform pg_catalog.pg_sleep(0.025);
  end loop;
  return false;
end;
$$;
-- Whether a session sent a query that has answered (bounded wait): it waited for nothing it could not get. Otherwise the
-- lock it waits for is said, and its query cancelled, so that the file fails instead of waiting for ever.
create function pg_temp.answered(p_session text) returns boolean language plpgsql as $$
declare
  waiting integer := (select pid from race_pids where label = p_session);
begin
  for attempt in 1..400 loop
    if extensions.dblink_is_busy(p_session) = 0 then return true; end if;
    perform pg_catalog.pg_sleep(0.025);
  end loop;
  raise warning '% still waits: %', p_session, (select string_agg(format('%s %s %s (held by %s)', lock_row.locktype, lock_row.mode,
      coalesce(lock_row.relation::regclass::text, lock_row.transactionid::text, lock_row.objid::text, ''),
      pg_catalog.pg_blocking_pids(waiting)), '; ')
    from pg_catalog.pg_locks as lock_row where lock_row.pid = waiting and not lock_row.granted);
  perform extensions.dblink_cancel_query(p_session);
  return false;
end;
$$;
create function pg_temp.versions(p_project integer) returns bigint language sql as $$
  select count(*) from public.estimate_versions where project_id = pg_temp.f(p_project)
$$;
create temp table commands (name text primary key, body jsonb);

-- 1. Affaire 20: A and B both previewed a first draft; their confirmations cross.
insert into commands values
  ('20A', pg_temp.confirmed(pg_temp.command(611, pg_temp.unit(20, 1), 711, 811))),
  ('20B', pg_temp.confirmed(pg_temp.command(612, pg_temp.unit(20, 2), 712, 812)));
select is(extensions.dblink_exec('race_a', 'begin'), 'BEGIN', 'A''s confirmation starts');
select is((select x.replayed from extensions.dblink('race_a', pg_temp.send_sql((select body from commands where name = '20A')))
  as x(replayed text)), 'false', 'A creates V1 and is sent, not yet committed');
select is(extensions.dblink_send_query('race_b', pg_temp.send_sql((select body from commands where name = '20B'))), 1,
  'B''s confirmation is sent');
select ok(pg_temp.waits_for('race_b', 'race_a'), 'B waits for A, on the affaire');
select is(extensions.dblink_exec('race_a', 'commit'), 'COMMIT', 'A commits');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(replayed text)), 0, 'B writes nothing');
select ok(extensions.dblink_error_message('race_b') like '%TAKEOFF_SEND_PREVIEW_STALE%destination_changed%',
  'B is asked to confirm again on the real destination: no second link to a first draft from a stale preview');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(replayed text)), 0, 'B is done');
select results_eq($$select (select count(*) from public.estimate_versions where project_id = pg_temp.f(20)),
    (select count(*) from public.takeoff_jobs where project_id = pg_temp.f(20) and estimate_version_id is not null),
    (select count(*) from private.takeoff_plan_send_checks)$$,
  $$values (1::bigint, 1::bigint, 0::bigint)$$, 'one V1, A alone on it, no check left behind');

-- 2. Affaire 21: an import creates V1 (holding its import row and the affaire) while A's and B's first drafts are confirmed.
insert into commands values
  ('21A', pg_temp.confirmed(pg_temp.command(621, pg_temp.unit(21, 1), 721, 821))),
  ('21B', pg_temp.confirmed(pg_temp.command(622, pg_temp.unit(21, 2), 722, 822)));
select is(extensions.dblink_exec('race_a', 'reset role'), 'RESET', 'session A acts as the import''s service');
select is(extensions.dblink_exec('race_a', 'begin'), 'BEGIN', 'the import starts');
select is(extensions.dblink_exec('race_a', 'set local role service_role'), 'SET', 'as the service role');
select is((select x.created from extensions.dblink('race_a', format($import$select (public.persist_estimate_creation_atomic(
    %1$L, 'd5c60000-0000-4000-8000-000000000001', %2$L, null, (%3$L::jsonb -> 'version_payload'), '[]'::jsonb, %4$L)
    #>> '{version,id}')$import$, pg_temp.tenant(), pg_temp.f(21),
    (select body -> 'destination' from commands where name = '21A') || jsonb_build_object('version_payload',
      ((select body #> '{destination,version_payload}' from commands where name = '21A') || jsonb_build_object('id', pg_temp.f(720)))),
    pg_temp.f(71))) as x(created text)), pg_temp.f(720)::text, 'the import creates V1 from its import row, not yet committed');
select is(extensions.dblink_send_query('race_b', pg_temp.send_sql((select body from commands where name = '21A'))), 1,
  'A''s first draft is confirmed');
select is(extensions.dblink_send_query('race_c', pg_temp.send_sql((select body from commands where name = '21B'))), 1,
  'B''s first draft is confirmed');
select ok(pg_temp.waits_for('race_b', 'race_a', 'race_c'), 'A''s send waits for the import, directly or behind B');
select ok(pg_temp.waits_for('race_c', 'race_a', 'race_b'), 'B''s send waits for the import, directly or behind A');
select is(extensions.dblink_exec('race_a', 'commit'), 'COMMIT', 'the import commits');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(replayed text)), 0, 'A writes nothing');
select ok(extensions.dblink_error_message('race_b') like '%TAKEOFF_SEND_PREVIEW_STALE%destination_changed%',
  'A is asked again on the version the import created');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(replayed text)), 0, 'A is done');
select is((select count(*)::integer from extensions.dblink_get_result('race_c', false) as x(replayed text)), 0, 'B writes nothing');
select ok(extensions.dblink_error_message('race_c') like '%TAKEOFF_SEND_PREVIEW_STALE%destination_changed%',
  'B is asked again on the version the import created');
select is((select count(*)::integer from extensions.dblink_get_result('race_c', false) as x(replayed text)), 0, 'B is done');
select results_eq($$select (select count(*) from public.estimate_versions where project_id = pg_temp.f(21)),
    (select count(*) from public.takeoff_jobs where project_id = pg_temp.f(21) and estimate_version_id is not null),
    (select project_id from public.dpgf_imports where id = pg_temp.f(71))$$,
  $$values (1::bigint, 0::bigint, pg_temp.f(21))$$, 'the affaire has the import''s V1 only, no plan on it');
select is(extensions.dblink_exec('race_a', 'set role authenticated'), 'SET', 'session A acts as the engineer again');

-- 3. Affaire 22: A previewed while B is read; A's confirmation in flight; B's reading ends meanwhile.
insert into commands values ('22A', pg_temp.confirmed(pg_temp.command(631, pg_temp.unit(22, 1), 731, 831)));
select is(extensions.dblink_exec('race_a', 'begin'), 'BEGIN', 'A''s confirmation starts');
select is((select x.replayed from extensions.dblink('race_a', pg_temp.send_sql((select body from commands where name = '22A')))
  as x(replayed text)), 'false', 'A is sent on the context it checked (B not read), not yet committed');
select is(extensions.dblink_exec('race_b', 'reset role'), 'RESET', 'session B acts as the worker');
select is(extensions.dblink_send_query('race_b', pg_temp.end_sql(pg_temp.unit(22, 2), 922, 2)), 1, 'B''s reading ends');
select ok(pg_temp.waits_for('race_b', 'race_a'), 'B''s end waits for A''s send, on their request''s row');
select is((select count(*)::integer from pg_catalog.pg_locks as lock_row join race_pids on race_pids.pid = lock_row.pid
  where race_pids.label = 'race_b' and lock_row.locktype = 'tuple' and lock_row.relation = 'public.takeoff_launch_requests'::regclass),
  1, 'the row B''s end waits for is the request''s, not a plan''s');
select is(extensions.dblink_exec('race_a', 'commit'), 'COMMIT', 'A commits');
select ok(pg_temp.answered('race_b'), 'B''s end goes on');
select is((select x.ended from extensions.dblink_get_result('race_b') as x(ended boolean)), true, 'B''s end is written');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(ended boolean)), 0, 'and done');
select results_eq($$select (select status::text from public.takeoff_jobs where id = pg_temp.unit(22, 2)),
    (select estimate_version_id from public.takeoff_jobs where id = pg_temp.unit(22, 1)),
    (select write_plan #> '{context,peers}' from public.takeoff_send_receipts where job_id = pg_temp.unit(22, 1))$$,
  $$values ('completed'::text, pg_temp.f(731), '[]'::jsonb)$$,
  'B is read, A is on its first draft, and A''s receipt names the context it checked: no plan read beside it');

-- 4. Affaire 23: B's end in flight (uncommitted) while A is confirmed.
insert into commands values ('23A', pg_temp.confirmed(pg_temp.command(641, pg_temp.unit(23, 1), 741, 841)));
select is(extensions.dblink_exec('race_b', 'begin'), 'BEGIN', 'the worker''s end of B starts');
select is((select x.ended from extensions.dblink('race_b', pg_temp.end_sql(pg_temp.unit(23, 2), 923, 2)) as x(ended boolean)), true,
  'B''s end is written, not yet committed');
select is(extensions.dblink_send_query('race_a', pg_temp.send_sql((select body from commands where name = '23A'))), 1,
  'A is confirmed');
select ok(pg_temp.waits_for('race_a', 'race_b'), 'A''s send waits for B''s end, on their request''s row, before it reads its context');
select is((select count(*)::integer from pg_catalog.pg_locks as lock_row join race_pids on race_pids.pid = lock_row.pid
  where race_pids.label = 'race_a' and lock_row.locktype = 'tuple' and lock_row.relation = 'public.takeoff_launch_requests'::regclass),
  1, 'a wait for a lock, on the request''s row, never a check that runs until the other commits');
select is(extensions.dblink_exec('race_b', 'commit'), 'COMMIT', 'B''s end commits');
select ok(pg_temp.answered('race_a'), 'A''s send goes on');
select is((select count(*)::integer from extensions.dblink_get_result('race_a', false) as x(replayed text)), 0, 'A writes nothing');
select ok(extensions.dblink_error_message('race_a') like '%TAKEOFF_SEND_PREVIEW_STALE%peers_changed%',
  'A is asked again: B was read before A read its context');
select is((select count(*)::integer from extensions.dblink_get_result('race_a', false) as x(replayed text)), 0, 'A is done');
select results_eq($$select (select status::text from public.takeoff_jobs where id = pg_temp.unit(23, 2)),
    (select count(*) from public.estimate_versions where project_id = pg_temp.f(23)),
    (select estimate_version_id from public.takeoff_jobs where id = pg_temp.unit(23, 1))$$,
  $$values ('completed'::text, 0::bigint, null::uuid)$$, 'B is read; no version, A still to send');
-- Previewed again, with B among the plans it is compared with, A is sent.
insert into commands values ('23A-again', pg_temp.confirmed(pg_temp.command(642, pg_temp.unit(23, 1), 742, 842)));
select is((select x.replayed from extensions.dblink('race_a', pg_temp.send_sql((select body from commands where name = '23A-again')))
  as x(replayed text)), 'false', 'A is sent');
select is((select write_plan #> '{context,peers}' from public.takeoff_send_receipts where job_id = pg_temp.unit(23, 1)),
  jsonb_build_array(pg_temp.unit(23, 2)), 'its receipt names B, the plan it was compared with');

-- 5. Affaire 22 again: C is read after B; C's preview names B as its peer; B's lines change and commit before C's
-- confirmation reads its context: refused, nothing written.
select is(extensions.dblink_exec('race_setup', pg_temp.read_sql(pg_temp.unit(22, 3), 6)), 'COMMIT', 'C is read');
select is((select jsonb_agg(peer -> 'job_id') from jsonb_array_elements(public.read_takeoff_send_context(pg_temp.tenant(), pg_temp.f(22),
    pg_temp.unit(22, 3), pg_temp.f(731)) -> 'peers') as peer), jsonb_build_array(pg_temp.unit(22, 2)),
  'C''s controls compare it with B, read and not sent');
select is(extensions.dblink_exec('race_setup', format($lock$begin; insert into public.draft_locks (version_id, user_id, tenant_id,
  expires_at, session_id) values (%L, %L, %L, now() + interval '30 minutes', gen_random_uuid()); commit;$lock$,
  pg_temp.f(731), pg_temp.f(1), pg_temp.tenant())), 'COMMIT', 'the engineer holds V1''s draft lock');
insert into commands values ('22C', pg_temp.confirmed(pg_temp.command(651, pg_temp.unit(22, 3), 751, 851, pg_temp.f(731))));
select is(extensions.dblink_exec('race_setup', format($edit$begin;
  update public.takeoff_items set is_excluded = true, exclusion_reason = 'Doublon fictif' where job_id = %L; commit;$edit$,
  pg_temp.unit(22, 2))), 'COMMIT', 'B''s line is set aside and committed, after C''s preview');
select is((select count(*)::integer from extensions.dblink('race_a', pg_temp.send_sql((select body from commands where name = '22C')), false)
  as x(replayed text)), 0, 'C''s confirmation writes nothing');
select ok(extensions.dblink_error_message('race_a') like '%TAKEOFF_SEND_PREVIEW_STALE%peers_changed%',
  'C is asked again: a plan it was compared with changed');
select is((select estimate_version_id from public.takeoff_jobs where id = pg_temp.unit(22, 3)), null::uuid, 'C is still to send');

-- Fix round 2, point 3: a writer of what the send's context reads is not serialised with the send. One that commits after
-- the send read its context and before the send commits is not seen by it: the send writes what it read, and the plan's
-- lines read afterwards are flagged (public.read_takeoff_send_drift). Each case holds the send there: a first draft's
-- creation takes the affaire FOR UPDATE, after the context is read, and waits for any session holding the affaire.
create function pg_temp.plan_file(p_project integer, p_k integer) returns uuid language sql stable as $$
  select f.id from public.takeoff_jobs j join public.plan_files f on 'plan:' || f.id = j.launch_unit_key where j.id = pg_temp.unit(p_project, p_k)
$$;
create function pg_temp.drift(p_project integer, p_k integer) returns jsonb language sql stable as $$
  select public.read_takeoff_send_drift(pg_temp.tenant(), pg_temp.f(p_project), pg_temp.unit(p_project, p_k))
$$;
create function pg_temp.sent_lines(p_project integer, p_k integer) returns jsonb language sql stable as $$
  select jsonb_agg(to_jsonb(i.id) order by i.id) from public.takeoff_items i where i.job_id = pg_temp.unit(p_project, p_k)
$$;
-- The worker's end of a reading that found nothing (finalize_local_takeoff_result under its lease, no line).
create function pg_temp.empty_end_sql(p_job uuid, p_token integer) returns text language sql stable as $$
  select format($end$select public.finalize_local_takeoff_result(%1$L, %2$L, %3$L, clock_timestamp(), 'modele-fictif', 'fixture',
    '{"extracted_json": {}, "warnings": [], "tables": [], "provider_meta": {}, "confidence": 0.95, "token_count": 1000,
      "cost_cents": 0, "duration_ms": 10}'::jsonb, '[]'::jsonb) is not null$end$, p_job, pg_temp.tenant(), pg_temp.f(p_token))
$$;
insert into race_pids
select 'race_setup', backend.pid from extensions.dblink('race_setup', 'select pg_backend_pid()') as backend(pid integer);

-- 6. Affaire 24: A's first draft is confirmed while an operator saves B's location through its command
-- (public.set_takeoff_plan_location), started at the worst moment: A's send holds the affaire and A and is held before it
-- reads its context (a third session holds A's request's row). The save waits for nothing the send holds and is not
-- committed when the send reads its context (B without a location); the send then creates the first draft and waits for
-- the save's hold on the affaire; the save commits, then the send: no deadlock. A is sent on what it read, and its lines
-- read afterwards are flagged: B's location changed after the send read it. Red before (the send context key): the save
-- waited for the key the send held, while holding the affaire the send's first draft waited for — a deadlock.
insert into commands values ('24A', pg_temp.confirmed(pg_temp.command(661, pg_temp.unit(24, 1), 761, 861)));
create temp table attested as select x.id::uuid as id from extensions.dblink('race_stage', format(
  'select public.attest_takeoff_plan_revision(%L, %L, %L, %L, %L, %L, null, null)::text', pg_temp.tenant(), pg_temp.f(1),
  pg_temp.f(24), pg_temp.plan_file(24, 2), encode(sha256(convert_to(pg_temp.plan_file(24, 2)::text, 'UTF8')), 'hex'), 'plan-b.pdf'))
  as x(id text);
select is(extensions.dblink_exec('race_setup', 'begin'), 'BEGIN', 'a third session starts');
select is((select x.held from extensions.dblink('race_setup', format('select id::text from public.takeoff_launch_requests where id = %L for share',
    (select launch_request_id from public.takeoff_jobs where id = pg_temp.unit(24, 1)))) as x(held text)),
  (select launch_request_id::text from public.takeoff_jobs where id = pg_temp.unit(24, 1)), 'and holds A''s request''s row');
select is(extensions.dblink_send_query('race_a', pg_temp.send_sql((select body from commands where name = '24A'))), 1,
  'A''s first draft is confirmed');
select ok(pg_temp.waits_for('race_a', 'race_setup'), 'A''s send holds the affaire and A, and waits for its request''s row');
select is(extensions.dblink_exec('race_b', 'set role authenticated'), 'SET', 'session B acts as the engineer again');
select is(extensions.dblink_exec('race_b', 'begin'), 'BEGIN', 'the location save starts');
select is(extensions.dblink_send_query('race_b', format($save$select (public.set_takeoff_plan_location(%L, 0, 'reading', null,
    'value', 'R+1', '{}'::text[])).revision::text$save$, (select id from attested))), 1, 'B''s location is saved through its command');
select ok(pg_temp.answered('race_b'), 'the save waits for nothing the send holds');
select is((select x.revision from extensions.dblink_get_result('race_b', false) as x(revision text)), '1', 'B''s location is written');
select is(extensions.dblink_error_message('race_b'), 'OK', 'without error, not committed');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(revision text)), 0, 'its statement is done');
select is(extensions.dblink_exec('race_setup', 'commit'), 'COMMIT', 'the request''s row is let go');
select ok(pg_temp.waits_for('race_a', 'race_b'),
  'A''s send read its context (the save not committed), and waits for the save''s hold on the affaire to create the draft');
select is(extensions.dblink_exec('race_b', 'commit'), 'COMMIT', 'the save commits');
select ok(pg_temp.answered('race_a'), 'A''s send goes on: no deadlock');
select is((select x.replayed from extensions.dblink_get_result('race_a', false) as x(replayed text)), 'false', 'A is sent');
select is(extensions.dblink_error_message('race_a'), 'OK', 'A''s send without error');
select is((select count(*)::integer from extensions.dblink_get_result('race_a', false) as x(replayed text)), 0, 'A''s send is done');
select is((select write_plan #> '{context,checked,plans}' @> jsonb_build_array(jsonb_build_object('job_id', pg_temp.unit(24, 2),
    'plan_file_id', pg_temp.plan_file(24, 2), 'location', null)) from public.takeoff_send_receipts where job_id = pg_temp.unit(24, 1)),
  true, 'its receipt records what it read: B without a location');
select is(pg_temp.drift(24, 1) -> 'changes', jsonb_build_array(jsonb_build_object('reason', 'location_changed', 'plan_name', 'plan-b.pdf')),
  'read afterwards, A''s lines are flagged: B''s location changed after the send read it');
select is(pg_temp.drift(24, 1) -> 'item_ids', pg_temp.sent_lines(24, 1), 'the flag names the lines A sent');
select is(extensions.dblink_exec('race_b', 'reset role'), 'RESET', 'session B acts as the owner again');

-- 7. Affaire 28: one of B's lines is set aside after A's send read its context and before it commits (a session holds the
-- affaire, as a location save in flight does: the send waits for it to create its first draft). The edit waits for
-- nothing and commits; A is sent on the lines it read; read afterwards, A's lines are flagged. Red before: the edit took
-- the send context key, which the send held.
select is((select x.outcome from extensions.dblink('race_setup', pg_temp.launch_sql(28)) as x(outcome text)), 'admitted',
  'affaire 28: a request of three plans, one analysis per plan');
select is(extensions.dblink_exec('race_setup', pg_temp.read_sql(pg_temp.unit(28, k), 4 - k)), 'COMMIT',
  format('affaire 28: plan %s read', k))
from generate_series(1, 2) as k;
select is(extensions.dblink_exec('race_setup', format($close$begin;
  set local session_replication_role = replica;
  update public.takeoff_jobs set status = 'canceled', analysis_outcome = 'canceled', analysis_finished_at = now() where id = %1$L;
  update public.takeoff_launch_requests set state = 'closed', outcome = 'partial', closed_at = now(), completion_event_id = gen_random_uuid(),
    units_succeeded = 2, units_canceled = 1 where project_id = %2$L;
  commit;$close$, pg_temp.unit(28, 3), pg_temp.f(28))), 'COMMIT', 'its request closed (its C set aside, without its triggers)');
insert into commands values ('28A', pg_temp.confirmed(pg_temp.command(695, pg_temp.unit(28, 1), 795, 895)));
select is(extensions.dblink_exec('race_setup', 'begin'), 'BEGIN', 'a session starts');
select is((select x.held from extensions.dblink('race_setup', format('select id::text from public.estimate_projects where id = %L for key share',
    pg_temp.f(28))) as x(held text)), pg_temp.f(28)::text, 'and holds the affaire, as a location save in flight does');
select is(extensions.dblink_send_query('race_a', pg_temp.send_sql((select body from commands where name = '28A'))), 1,
  'A''s first draft is confirmed');
select ok(pg_temp.waits_for('race_a', 'race_setup'), 'A''s send read its context, and waits to create its first draft');
select is(extensions.dblink_send_query('race_b', format($edit$update public.takeoff_items set is_excluded = true,
    exclusion_reason = 'Doublon fictif' where job_id = %L$edit$, pg_temp.unit(28, 2))), 1, 'one of B''s lines is set aside');
select ok(pg_temp.answered('race_b'), 'the edit waits for nothing the send holds');
select is((select x.status from extensions.dblink_get_result('race_b', false) as x(status text)), 'UPDATE 1', 'and is committed');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(status text)), 0, 'the edit is done');
select is(extensions.dblink_exec('race_setup', 'commit'), 'COMMIT', 'the affaire is let go');
select ok(pg_temp.answered('race_a'), 'A''s send goes on');
select is((select x.replayed from extensions.dblink_get_result('race_a', false) as x(replayed text)), 'false', 'A is sent');
select is(extensions.dblink_error_message('race_a'), 'OK', 'A''s send without error');
select is((select count(*)::integer from extensions.dblink_get_result('race_a', false) as x(replayed text)), 0, 'A''s send is done');
select is(pg_temp.drift(28, 1) -> 'changes', jsonb_build_array(jsonb_build_object('reason', 'peer_changed', 'plan_name', 'plan-b.pdf')),
  'read afterwards, A''s lines are flagged: B''s lines changed after the send compared them');
select is(pg_temp.drift(28, 1) -> 'item_ids', pg_temp.sent_lines(28, 1), 'the flag names the lines A sent');
-- B's copy reserved for deletion afterwards (B still a peer in A's receipt, not sent): the flag names B's copy, and never
-- says B was read again, for no reading happened (fix round 3, point 5; red before: « peer_replaced » beside it).
select is(extensions.dblink_exec('race_setup', format($reserved$begin;
  set local session_replication_role = replica;
  update public.plan_files set metadata = metadata || '{"intake_cleanup_pending": "true"}'::jsonb where id = %L;
  commit;$reserved$, pg_temp.plan_file(28, 2))), 'COMMIT', 'B''s plan file is reserved for deletion');
select is(pg_temp.drift(28, 1) -> 'changes', jsonb_build_array(
    jsonb_build_object('reason', 'peer_changed', 'plan_name', 'plan-b.pdf'),
    jsonb_build_object('reason', 'copy_changed', 'plan_name', 'plan-b.pdf')),
  'A''s lines name B''s lines changed and B''s copy no longer current, nothing else');

-- 8. Affaire 26: B, read (a peer of A), is read again by another request (B2, its own request, outside A's); B2's reading
-- ends with no line after A's send read its context and before it commits. The end waits for nothing the send holds
-- (another request's row); A is sent; read afterwards, A's lines are flagged: B, the plan it was compared with, was read
-- again. Only the job end changes what A compared (no line is written). Red before: the end took the send context key,
-- which the send held.
select is(extensions.dblink_exec('race_setup', pg_temp.read_sql(pg_temp.unit(26, 2), 2)), 'COMMIT', 'affaire 26: plan B read');
select is(extensions.dblink_exec('race_setup', format($rereading$begin;
  set local session_replication_role = replica;
  insert into public.takeoff_launch_requests
  select (jsonb_populate_record(null::public.takeoff_launch_requests, to_jsonb(r) || jsonb_build_object('id', %1$L, 'intent_key', %2$L,
    'state', 'closed', 'outcome', 'success', 'closed_at', now(), 'completion_event_id', gen_random_uuid()))).*
  from public.takeoff_launch_requests r where r.project_id = %3$L and r.origin = 'manual';
  insert into public.takeoff_jobs
  select (jsonb_populate_record(null::public.takeoff_jobs, to_jsonb(j) || jsonb_build_object('id', %4$L, 'launch_request_id', %1$L,
    'status', 'processing', 'started_at', now(), 'processing_lease_token', %5$L, 'processing_lease_expires_at', now() + interval '30 minutes',
    'completed_at', null, 'analysis_outcome', null, 'analysis_finished_at', null, 'analysis_completion_event_id', null,
    'created_at', now() + interval '1 minute'))).*
  from public.takeoff_jobs j where j.id = %6$L;
  commit;$rereading$, pg_temp.f(5262), pg_temp.f(5263), pg_temp.f(26), pg_temp.f(5264), pg_temp.f(926), pg_temp.unit(26, 2))),
  'COMMIT', 'B is being read again, by another request');
insert into commands values ('26A', pg_temp.confirmed(pg_temp.command(681, pg_temp.unit(26, 1), 781, 881)));
select is((pg_temp.drift(26, 1)), null::jsonb, 'A, not sent, has nothing to compare');
select is(extensions.dblink_exec('race_setup', 'begin'), 'BEGIN', 'a session starts');
select is((select x.held from extensions.dblink('race_setup', format('select id::text from public.estimate_projects where id = %L for key share',
    pg_temp.f(26))) as x(held text)), pg_temp.f(26)::text, 'and holds the affaire');
select is(extensions.dblink_send_query('race_a', pg_temp.send_sql((select body from commands where name = '26A'))), 1,
  'A''s first draft is confirmed');
select ok(pg_temp.waits_for('race_a', 'race_setup'), 'A''s send read its context (B''s first reading a peer), and waits to create its first draft');
select is(extensions.dblink_send_query('race_b', pg_temp.empty_end_sql(pg_temp.f(5264), 926)), 1, 'B''s reread ends, with no line');
select ok(pg_temp.answered('race_b'), 'the end waits for nothing the send holds');
select is((select x.ended from extensions.dblink_get_result('race_b', false) as x(ended boolean)), true, 'and is committed');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(ended boolean)), 0, 'the end is done');
select is((select (status::text, (select count(*) from public.takeoff_items where job_id = pg_temp.f(5264)))::text
  from public.takeoff_jobs where id = pg_temp.f(5264)), '(completed,0)', 'B2 is read, without a line');
select is(extensions.dblink_exec('race_setup', 'commit'), 'COMMIT', 'the affaire is let go');
select ok(pg_temp.answered('race_a'), 'A''s send goes on');
select is((select x.replayed from extensions.dblink_get_result('race_a', false) as x(replayed text)), 'false', 'A is sent');
select is(extensions.dblink_error_message('race_a'), 'OK', 'A''s send without error');
select is((select count(*)::integer from extensions.dblink_get_result('race_a', false) as x(replayed text)), 0, 'A''s send is done');
select is(pg_temp.drift(26, 1) -> 'changes', jsonb_build_array(jsonb_build_object('reason', 'peer_read_again', 'plan_name', 'plan-b.pdf')),
  'read afterwards, A''s lines are flagged: B was read again after the send compared it');
select is(pg_temp.drift(26, 1) -> 'item_ids', pg_temp.sent_lines(26, 1), 'the flag names the lines A sent (fix round 3, point 6)');

-- 9. Fix round 1, point 3: a reread naming A while A's send is in flight. The send holds the affaire, A, the affaire's
-- context, then A's request (and the affaire FOR UPDATE once it created the first draft); the reread takes the affaire,
-- shared, before anything else, so it waits for the send holding nothing the send needs (not the affaire's command key,
-- not the automatic request), and goes on once A is sent. Red before: the reread held the command key when its record's
-- foreign key waited for the affaire.
insert into commands values ('25A2', pg_temp.confirmed(pg_temp.command(672, pg_temp.unit(25, 1), 772, 872)));
select is(extensions.dblink_exec('race_a', 'begin'), 'BEGIN', 'A''s send starts');
select is((select x.replayed from extensions.dblink('race_a', pg_temp.send_sql((select body from commands where name = '25A2')))
  as x(replayed text)), 'false', 'A is sent, not yet committed');
select is(extensions.dblink_send_query('race_b', format($reread$select outcome from public.launch_manual_takeoff_plan_request(%L, %L, %L, %L,
    'reread_plans', %L, %L, %L::jsonb, %L::jsonb, %L::jsonb, '[]'::jsonb, %L, 1, array[%L]::uuid[])$reread$,
    pg_temp.tenant(), pg_temp.f(25), pg_temp.f(1), pg_temp.f(5251), pg_temp.unit(25, 1), pg_temp.host(), pg_temp.selection(),
    jsonb_build_object('format_version', 2, 'plans', jsonb_build_array(jsonb_build_object('entry_key', pg_temp.plan_file(25, 1)))),
    pg_temp.snapshot(25), pg_temp.f(45), pg_temp.plan_file(25, 1))), 1, 'a reread naming A is commanded');
select ok(pg_temp.waits_for('race_b', 'race_a'), 'the reread waits for A''s send, on the affaire');
select ok((select pg_catalog.pg_try_advisory_lock(pg_catalog.hashtextextended('takeoff-launch:' || pg_temp.f(25)::text, 0))),
  'holding nothing else: the affaire''s command key is free');
select ok((select pg_catalog.pg_advisory_unlock(pg_catalog.hashtextextended('takeoff-launch:' || pg_temp.f(25)::text, 0))), 'given back');
select is(extensions.dblink_exec('race_a', 'commit'), 'COMMIT', 'A commits');
select ok(pg_temp.answered('race_b'), 'the reread goes on: no deadlock');
select is((select x.outcome from extensions.dblink_get_result('race_b', false) as x(outcome text)), 'already_running',
  'and is answered as a command beside A''s running request (no deadlock, nothing refused)');
select is(extensions.dblink_error_message('race_b'), 'OK', 'without error');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(outcome text)), 0, 'the reread is done');
select is((select estimate_version_id is not null from public.takeoff_jobs where id = pg_temp.unit(25, 1)), true, 'A is sent');

-- 10. Fix round 1, point 3, the order the review named: A belongs to the affaire's automatic request (closed: A and B
-- read, C set aside). A's send holds the affaire, then waits for A's job key, which an edit of A's lines holds (a
-- session here); a reread naming A is commanded meanwhile. It takes the affaire, shared, before the affaire's command key
-- and its automatic request, so it waits for the send holding neither; the edit ends, the send takes A and the request,
-- commits, then the reread is admitted. Red before: the reread locked the automatic
-- request (FOR UPDATE), then the checks of its rows waited for the send (A's row, the affaire's), and the send, asking for
-- that request, deadlocked with it (« deadlock detected »).
select is((select x.outcome from extensions.dblink('race_setup', pg_temp.launch_sql(27)) as x(outcome text)), 'admitted',
  'affaire 27: a request of three plans, one analysis per plan');
select is(extensions.dblink_exec('race_setup', pg_temp.read_sql(pg_temp.unit(27, k), 4 - k)), 'COMMIT',
  format('affaire 27: plan %s read', k))
from generate_series(1, 2) as k;
select is(extensions.dblink_exec('race_setup', format($automatic$begin;
  set local session_replication_role = replica;
  update public.takeoff_jobs set status = 'canceled', analysis_outcome = 'canceled', analysis_finished_at = now() where id = %1$L;
  update public.takeoff_launch_requests set origin = 'automatic', intent_key = id, command_digest = null, mandate_kind = 'confirmation',
    confirmed_by = %3$L, state = 'closed', outcome = 'partial', closed_at = now(), completion_event_id = gen_random_uuid(),
    units_succeeded = 2, units_canceled = 1 where project_id = %2$L;
  commit;$automatic$, pg_temp.unit(27, 3), pg_temp.f(27), pg_temp.f(1))), 'COMMIT',
  'the request is the affaire''s automatic one, closed (its C set aside, without its triggers)');
insert into commands values ('27A', pg_temp.confirmed(pg_temp.command(691, pg_temp.unit(27, 1), 791, 891)));
select is(extensions.dblink_exec('race_setup', 'begin'), 'BEGIN', 'an edit of A''s lines starts');
select is((select x.held from extensions.dblink('race_setup', format($held$select 'held'::text from
    (select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(%L, 0))) as locked$held$,
    'takeoff-job:' || pg_temp.unit(27, 1))) as x(held text)), 'held', 'and holds A''s job key');
select is(extensions.dblink_send_query('race_a', pg_temp.send_sql((select body from commands where name = '27A'))), 1, 'A is confirmed');
select ok(pg_temp.waits_for('race_a', 'race_setup'), 'A''s send holds the affaire and waits for A''s job key');
select is(extensions.dblink_send_query('race_b', pg_temp.launch_sql(27, pg_temp.unit(27, 1), 5270, 5280)), 1,
  'a reread naming A is commanded');
select ok(pg_temp.waits_for('race_b', 'race_a'), 'the reread waits for A''s send, on the affaire');
select is((select x.free from extensions.dblink('race_stage', format($free$select count(*)::integer from (select 1
    from public.takeoff_launch_requests r where r.project_id = %L and r.origin = 'automatic' for update skip locked) as free_row$free$,
    pg_temp.f(27))) as x(free integer)), 1, 'holding nothing else: the automatic request is free');
select ok((select pg_catalog.pg_try_advisory_lock(pg_catalog.hashtextextended('takeoff-launch:' || pg_temp.f(27)::text, 0))),
  'holding nothing else: the affaire''s command key is free');
select ok((select pg_catalog.pg_advisory_unlock(pg_catalog.hashtextextended('takeoff-launch:' || pg_temp.f(27)::text, 0))), 'given back');
select is(extensions.dblink_exec('race_setup', 'commit'), 'COMMIT', 'the edit ends');
select ok(pg_temp.answered('race_a'), 'A''s send goes on');
select is((select x.replayed from extensions.dblink_get_result('race_a', false) as x(replayed text)), 'false',
  'and sends A: it took the request, no deadlock');
select is(extensions.dblink_error_message('race_a'), 'OK', 'A''s send without error');
select is((select count(*)::integer from extensions.dblink_get_result('race_a', false) as x(replayed text)), 0, 'A''s send is done');
select ok(pg_temp.answered('race_b'), 'the reread goes on');
select is((select x.outcome from extensions.dblink_get_result('race_b', false) as x(outcome text)), 'admitted',
  'and is admitted once A is sent: a request naming A');
select is(extensions.dblink_error_message('race_b'), 'OK', 'the reread without error');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(outcome text)), 0, 'the reread is done');
select is((select estimate_version_id is not null from public.takeoff_jobs where id = pg_temp.unit(27, 1)), true, 'A is sent');
select is((select predecessor_job_id from public.takeoff_launch_requests where intent_key = pg_temp.f(5270)), pg_temp.unit(27, 1),
  'the reread''s request names A');

-- 11. Fix round 2, point 4: affaire 23, an analysis launched outside any request (read, not sent) is sent onto V1 while a
-- reread names it. Its send holds the affaire, then waits for V1's rules key (held by a session), before it takes the
-- analysis's row: the worst moment. The reread takes the affaire, shared, before the analysis's key share, so it waits
-- for the send holding neither that key share nor the command key; the session lets go, the send takes the analysis and
-- commits, then the reread is answered. Red before: the reread took the analysis's key share first, then waited for the
-- affaire the send held, while the send waited for that key share to take the analysis — a deadlock.
select is(extensions.dblink_exec('race_setup', format($standalone$begin;
  set local session_replication_role = replica;
  insert into public.takeoff_jobs
  select (jsonb_populate_record(null::public.takeoff_jobs, to_jsonb(j) || jsonb_build_object('id', %1$L, 'launch_request_id', null,
    'launch_unit_key', null, 'status', 'completed', 'estimate_version_id', null, 'created_at', now() + interval '2 minutes',
    'completed_at', now() + interval '2 minutes', 'analysis_finished_at', now() + interval '2 minutes',
    'analysis_completion_event_id', null, 'processing_lease_token', null, 'processing_lease_expires_at', null))).*
  from public.takeoff_jobs j where j.id = %2$L;
  insert into public.takeoff_results (id, tenant_id, job_id) values (gen_random_uuid(), %3$L, %1$L);
  insert into public.takeoff_items (id, tenant_id, job_id, result_id, designation, quantity, unit, evidence, source_file_name,
    source_page, confidence, metadata)
  select gen_random_uuid(), r.tenant_id, r.job_id, r.id, 'Réseau EF fictif', 7, 'ml', 'Repère fictif', 'plan-hors-demande.pdf', 3, 0.95,
    '{}'::jsonb
  from public.takeoff_results r where r.job_id = %1$L;
  insert into public.draft_locks (version_id, user_id, tenant_id, expires_at, session_id)
  values (%4$L, %5$L, %3$L, now() + interval '30 minutes', gen_random_uuid());
  commit;$standalone$, pg_temp.f(5239), pg_temp.unit(23, 1), pg_temp.tenant(), pg_temp.f(742), pg_temp.f(1))), 'COMMIT',
  'affaire 23: an analysis launched outside any request, read; the engineer holds V1''s draft lock');
insert into commands values ('23X', pg_temp.confirmed(pg_temp.command(696, pg_temp.f(5239), 796, 896, pg_temp.f(742))));
select is(extensions.dblink_exec('race_setup', 'begin'), 'BEGIN', 'a session starts');
select is((select x.held from extensions.dblink('race_setup', format($held$select 'held'::text from
    (select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(%L, 0))) as locked$held$, 'takeoff-rules:' || pg_temp.f(742)))
    as x(held text)), 'held', 'and holds V1''s rules key, which a send to V1 takes after the affaire');
select is(extensions.dblink_send_query('race_a', pg_temp.send_sql((select body from commands where name = '23X'))), 1,
  'the analysis is confirmed onto V1');
select ok(pg_temp.waits_for('race_a', 'race_setup'), 'its send holds the affaire and waits for V1''s rules key, before the analysis''s row');
select is(extensions.dblink_send_query('race_b', pg_temp.launch_sql(23, pg_temp.f(5239), 5230, 5240)), 1,
  'a reread naming that analysis is commanded');
select ok(pg_temp.waits_for('race_b', 'race_a'), 'the reread waits for the send, on the affaire');
select is((select x.free from extensions.dblink('race_stage', format($free$select count(*)::integer from (select 1
    from public.takeoff_jobs j where j.id = %L for update skip locked) as free_row$free$, pg_temp.f(5239))) as x(free integer)), 1,
  'holding no key share of the analysis: the send can take it');
select ok((select pg_catalog.pg_try_advisory_lock(pg_catalog.hashtextextended('takeoff-launch:' || pg_temp.f(23)::text, 0))),
  'nor the affaire''s command key');
select ok((select pg_catalog.pg_advisory_unlock(pg_catalog.hashtextextended('takeoff-launch:' || pg_temp.f(23)::text, 0))), 'given back');
select is(extensions.dblink_exec('race_setup', 'commit'), 'COMMIT', 'V1''s rules key is let go');
select ok(pg_temp.answered('race_a'), 'the send goes on and takes the analysis');
select is((select x.replayed from extensions.dblink_get_result('race_a', false) as x(replayed text)), 'false', 'the analysis is sent');
select is(extensions.dblink_error_message('race_a'), 'OK', 'the send without error');
select is((select count(*)::integer from extensions.dblink_get_result('race_a', false) as x(replayed text)), 0, 'the send is done');
select ok(pg_temp.answered('race_b'), 'the reread goes on');
select is((select x.outcome from extensions.dblink_get_result('race_b', false) as x(outcome text)), 'already_running',
  'and is answered beside the affaire''s running request: no deadlock');
select is(extensions.dblink_error_message('race_b'), 'OK', 'the reread without error');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(outcome text)), 0, 'the reread is done');
select is((select estimate_version_id from public.takeoff_jobs where id = pg_temp.f(5239)), pg_temp.f(742), 'the analysis is on V1');

-- 12. Fix round 3, point 1: affaire 27, B — a unit of the affaire's closed automatic request (case 10), read, not sent — is
-- previewed onto V1 (an existing draft: the preview takes the affaire shared) while a reread names B. The preview holds
-- B's row, then waits (a session holds a mapping rule, which the preview reads after B's row): the worst moment. The
-- reread takes the affaire shared too, then B's key share (B has ended), before the affaire's command key and its
-- automatic request: it waits for the preview holding neither. The session lets go; the preview links and applies B (its
-- second update's foreign-key check takes a key share of the automatic request's row, free) and rolls back; the reread
-- is admitted. Red before: the reread skipped B's key share (B belongs to a request), held the automatic request (FOR
-- UPDATE) when its request's foreign key waited for B, and the preview, asking for that request's row, deadlocked with it.
select is(extensions.dblink_exec('race_setup', format($prepare$begin;
  set local session_replication_role = replica;
  update public.takeoff_jobs set status = 'canceled', analysis_outcome = 'canceled', analysis_finished_at = now()
  where launch_request_id = (select id from public.takeoff_launch_requests where intent_key = %1$L);
  update public.takeoff_launch_requests set state = 'closed', outcome = 'canceled', closed_at = now(),
    completion_event_id = gen_random_uuid(), units_canceled = 3 where intent_key = %1$L;
  insert into public.draft_locks (version_id, user_id, tenant_id, expires_at, session_id)
  values (%2$L, %3$L, %4$L, now() + interval '30 minutes', gen_random_uuid());
  insert into public.takeoff_mapping_rules (id, tenant_id, name, match_pattern, match_type, action, action_params, priority, is_active)
  values (%5$L, %4$L, 'Règle fictive inactive', 'zzz fictif', 'exact', 'rename', '{"designation":"zzz"}', 999, false);
  -- A new day for the member: the admission ledgers of the launches above are set aside (their limit is not this file's).
  delete from public.takeoff_job_admissions where tenant_id = %4$L;
  delete from public.takeoff_processing_admissions where tenant_id = %4$L;
  commit;$prepare$, pg_temp.f(5270), pg_temp.f(791), pg_temp.f(1), pg_temp.tenant(), pg_temp.f(5299))), 'COMMIT',
  'affaire 27: case 10''s reread closed, V1''s draft lock held, an inactive mapping rule of the tenant');
create temp table preview_27b as select pg_temp.command(697, pg_temp.unit(27, 2), 797, 897, pg_temp.f(791))
  || jsonb_build_object('request_id', gen_random_uuid()) as body;
select pg_temp.stage((select body from preview_27b));
select is(extensions.dblink_exec('race_setup', 'begin'), 'BEGIN', 'a session starts');
select is((select x.held from extensions.dblink('race_setup', format('select id::text from public.takeoff_mapping_rules where id = %L for update',
    pg_temp.f(5299))) as x(held text)), pg_temp.f(5299)::text, 'and holds the mapping rule, which a preview reads after its takeoff''s row');
select is(extensions.dblink_send_query('race_a', format('select (public.send_takeoff_job(%L::jsonb) -> ''outcome'')::text',
    pg_temp.request((select body from preview_27b)))), 1, 'B is previewed onto V1');
select ok(pg_temp.waits_for('race_a', 'race_setup'), 'the preview holds B''s row, and waits for the mapping rule');
select is(extensions.dblink_send_query('race_b', pg_temp.launch_sql(27, pg_temp.unit(27, 2), 5290, 5300)), 1, 'a reread naming B is commanded');
select ok(pg_temp.waits_for('race_b', 'race_a'), 'the reread waits for the preview, on B''s row');
select is((select x.free from extensions.dblink('race_stage', format($free$select count(*)::integer from (select 1
    from public.takeoff_launch_requests r where r.project_id = %L and r.origin = 'automatic' for update skip locked) as free_row$free$,
    pg_temp.f(27))) as x(free integer)), 1, 'holding no automatic request: the preview can take its key share');
select ok((select pg_catalog.pg_try_advisory_lock(pg_catalog.hashtextextended('takeoff-launch:' || pg_temp.f(27)::text, 0))),
  'nor the affaire''s command key');
select ok((select pg_catalog.pg_advisory_unlock(pg_catalog.hashtextextended('takeoff-launch:' || pg_temp.f(27)::text, 0))), 'given back');
select is(extensions.dblink_exec('race_setup', 'commit'), 'COMMIT', 'the mapping rule is let go');
select ok(pg_temp.answered('race_a'), 'the preview goes on: it links and applies B, then rolls back');
select ok((select x.outcome from extensions.dblink_get_result('race_a', false) as x(outcome text)) is not null,
  'and shows its outcome: no deadlock');
select is(extensions.dblink_error_message('race_a'), 'OK', 'the preview without error');
select is((select count(*)::integer from extensions.dblink_get_result('race_a', false) as x(outcome text)), 0, 'the preview is done');
select ok(pg_temp.answered('race_b'), 'the reread goes on');
select is((select x.outcome from extensions.dblink_get_result('race_b', false) as x(outcome text)), 'admitted',
  'and is admitted: a request naming B');
select is(extensions.dblink_error_message('race_b'), 'OK', 'the reread without error');
select is((select count(*)::integer from extensions.dblink_get_result('race_b', false) as x(outcome text)), 0, 'the reread is done');
select is((select estimate_version_id from public.takeoff_jobs where id = pg_temp.unit(27, 2)), null::uuid,
  'B is not sent: a preview writes nothing');
select is(extensions.dblink_exec('race_setup', format($close$begin;
  set local session_replication_role = replica;
  update public.takeoff_jobs set status = 'canceled', analysis_outcome = 'canceled', analysis_finished_at = now()
  where launch_request_id = (select id from public.takeoff_launch_requests where intent_key = %1$L);
  update public.takeoff_launch_requests set state = 'closed', outcome = 'canceled', closed_at = now(),
    completion_event_id = gen_random_uuid(), units_canceled = 3 where intent_key = %1$L;
  commit;$close$, pg_temp.f(5290))), 'COMMIT', 'that reread closed (the member''s admission limit)');

-- 13. Fix round 3, point 2: affaires 29 (with lines) and 30 (none): A read, its request closed (B and C set aside): A has
-- no peer. C is read by another request (C2, its first successful reading) and ends after A's send read its context and
-- before A commits (a session holds the affaire: the send waits to create its first draft). A is sent; read afterwards,
-- its lines are flagged: C became a peer during the send. A plan read after A's commit (B2) is not flagged: its own send
-- compares it with A. Red before: the flag walked only the peers recorded, none here.
create function pg_temp.lone_plan(p_project integer) returns void language plpgsql as $$
begin
  perform extensions.dblink_exec('race_setup', format($day$begin; delete from public.takeoff_job_admissions where tenant_id = %1$L;
    delete from public.takeoff_processing_admissions where tenant_id = %1$L; commit;$day$, pg_temp.tenant()));
  perform x.outcome from extensions.dblink('race_setup', pg_temp.launch_sql(p_project)) as x(outcome text);
  perform extensions.dblink_exec('race_setup', pg_temp.read_sql(pg_temp.unit(p_project, 1), 3));
  perform extensions.dblink_exec('race_setup', format($close$begin;
    set local session_replication_role = replica;
    update public.takeoff_jobs set status = 'canceled', analysis_outcome = 'canceled', analysis_finished_at = now()
    where id in (%1$L, %2$L);
    update public.takeoff_launch_requests set state = 'closed', outcome = 'partial', closed_at = now(),
      completion_event_id = gen_random_uuid(), units_succeeded = 1, units_canceled = 2 where project_id = %3$L;
    commit;$close$, pg_temp.unit(p_project, 2), pg_temp.unit(p_project, 3), pg_temp.f(p_project)));
end;
$$;
-- Another request reading plan k of the affaire again (its own, closed), its job processing under a lease.
create function pg_temp.rereading_sql(p_project integer, p_k integer, p_request integer, p_job integer, p_token integer)
returns text language sql stable as $$
  select format($rereading$begin;
  set local session_replication_role = replica;
  insert into public.takeoff_launch_requests
  select (jsonb_populate_record(null::public.takeoff_launch_requests, to_jsonb(r) || jsonb_build_object('id', %1$L, 'intent_key', %2$L,
    'state', 'closed', 'outcome', 'success', 'closed_at', now(), 'completion_event_id', gen_random_uuid()))).*
  from public.takeoff_launch_requests r where r.id = (select first.id from public.takeoff_launch_requests first
    where first.project_id = %3$L and first.origin = 'manual' order by first.created_at, first.id limit 1);
  insert into public.takeoff_jobs
  select (jsonb_populate_record(null::public.takeoff_jobs, to_jsonb(j) || jsonb_build_object('id', %4$L, 'launch_request_id', %1$L,
    'status', 'processing', 'started_at', now(), 'processing_lease_token', %5$L, 'processing_lease_expires_at', now() + interval '30 minutes',
    'completed_at', null, 'analysis_outcome', null, 'analysis_finished_at', null, 'analysis_completion_event_id', null,
    'created_at', now() + interval '1 minute'))).*
  from public.takeoff_jobs j where j.id = %6$L;
  commit;$rereading$, pg_temp.f(p_request), pg_temp.f(p_request + 1), pg_temp.f(p_project), pg_temp.f(p_job), pg_temp.f(p_token),
    pg_temp.unit(p_project, p_k))
$$;
create function pg_temp.peer_appears(p_project integer, p_command integer, p_with_lines boolean) returns setof text language plpgsql as $$
declare
  ended boolean;
begin
  perform pg_temp.lone_plan(p_project);
  perform extensions.dblink_exec('race_setup', pg_temp.rereading_sql(p_project, 3, 6000 + 10 * p_project, 6003 + 10 * p_project,
    900 + p_project));
  insert into commands values (p_project || 'A', pg_temp.confirmed(pg_temp.command(p_command, pg_temp.unit(p_project, 1),
    p_command + 100, p_command + 200)));
  return next format('A''s context, before: %s', pg_temp.context_peers(p_project));
  perform extensions.dblink_exec('race_setup', 'begin');
  perform x.held from extensions.dblink('race_setup', format('select id::text from public.estimate_projects where id = %L for key share',
    pg_temp.f(p_project))) as x(held text);
  perform extensions.dblink_send_query('race_a', pg_temp.send_sql((select body from commands where name = p_project || 'A')));
  return next format('the send waits to create its first draft: %s', pg_temp.waits_for('race_a', 'race_setup')::text);
  perform extensions.dblink_send_query('race_b', case when p_with_lines
    then pg_temp.end_sql(pg_temp.f(6003 + 10 * p_project), 900 + p_project, 1)
    else pg_temp.empty_end_sql(pg_temp.f(6003 + 10 * p_project), 900 + p_project) end);
  return next format('C2''s end waits for nothing the send holds: %s', pg_temp.answered('race_b')::text);
  select x.ended into ended from extensions.dblink_get_result('race_b', false) as x(ended boolean);
  return next format('C2 read: %s, %s', ended::text, extensions.dblink_error_message('race_b'));
  perform x.ended from extensions.dblink_get_result('race_b', false) as x(ended boolean);
  perform extensions.dblink_exec('race_setup', 'commit');
  return next format('the send goes on: %s', pg_temp.answered('race_a')::text);
  return next format('A sent: %s, %s', (select x.replayed from extensions.dblink_get_result('race_a', false) as x(replayed text)),
    extensions.dblink_error_message('race_a'));
  perform x.replayed from extensions.dblink_get_result('race_a', false) as x(replayed text);
end;
$$;
create function pg_temp.context_peers(p_project integer) returns jsonb language sql stable as $$
  select public.read_takeoff_send_context(pg_temp.tenant(), pg_temp.f(p_project), pg_temp.unit(p_project, 1), null) -> 'peers'
$$;
select results_eq($$select * from pg_temp.peer_appears(29, 698, true)$$, $$values
  ('A''s context, before: []'::text), ('the send waits to create its first draft: true'), ('C2''s end waits for nothing the send holds: true'),
  ('C2 read: true, OK'), ('the send goes on: true'), ('A sent: false, OK')$$,
  'affaire 29: A, with no peer, is sent while C''s first reading ends with a line');
select is(pg_temp.drift(29, 1) -> 'changes', jsonb_build_array(jsonb_build_object('reason', 'peer_appeared', 'plan_name', 'plan-c.pdf')),
  'read afterwards, A''s lines are flagged: C became a peer during the send');
select is(pg_temp.drift(29, 1) -> 'item_ids', pg_temp.sent_lines(29, 1), 'the flag names the lines A sent');
select results_eq($$select * from pg_temp.peer_appears(30, 699, false)$$, $$values
  ('A''s context, before: []'::text), ('the send waits to create its first draft: true'), ('C2''s end waits for nothing the send holds: true'),
  ('C2 read: true, OK'), ('the send goes on: true'), ('A sent: false, OK')$$,
  'affaire 30: A, with no peer, is sent while C''s first reading ends with no line');
select is(pg_temp.drift(30, 1) -> 'changes', jsonb_build_array(jsonb_build_object('reason', 'peer_appeared', 'plan_name', 'plan-c.pdf')),
  'read afterwards, A''s lines are flagged: C, read without a line, became a peer during the send');
select is(pg_temp.drift(30, 1) -> 'item_ids', pg_temp.sent_lines(30, 1), 'the flag names the lines A sent');
-- After A's commit, B is read for the first time (B2, another request): not a change of what A's send could compare.
select is(extensions.dblink_exec('race_setup', pg_temp.rereading_sql(30, 2, 6320, 6323, 940)), 'COMMIT', 'B is being read, after A''s send');
select is((select x.ended from extensions.dblink('race_setup', pg_temp.end_sql(pg_temp.f(6323), 940, 2)) as x(ended boolean)), true,
  'and its reading ends');
select is((select jsonb_agg(peer -> 'job_id') from jsonb_array_elements(public.read_takeoff_send_context(pg_temp.tenant(), pg_temp.f(30),
    pg_temp.unit(30, 1), (select estimate_version_id from public.takeoff_jobs where id = pg_temp.unit(30, 1))) -> 'peers') as peer)
    @> to_jsonb(pg_temp.f(6323)::text), true, 'B2 is a peer of A now');
select is(pg_temp.drift(30, 1) -> 'changes', jsonb_build_array(jsonb_build_object('reason', 'peer_appeared', 'plan_name', 'plan-c.pdf')),
  'A''s flag is unchanged: a plan read after A''s send is its own send''s business');

-- Clean the committed synthetic fixtures of this disposable database, as the other race files do.
select is(extensions.dblink_exec('race_setup', $cleanup$
begin;
set local session_replication_role = replica;
do $clean$
declare
  target uuid;
  entry record;
begin
  for target in select distinct m.tenant_id from public.tenant_memberships m where m.user_id = 'd5c60000-0000-4000-8000-000000000001'
  loop
  delete from private.takeoff_launch_usage u using public.takeoff_launch_requests r where r.id = u.request_id and r.tenant_id = target;
  for entry in
    select columns.table_schema, columns.table_name
    from information_schema.columns as columns
    join information_schema.tables as tables
      on tables.table_schema = columns.table_schema and tables.table_name = columns.table_name
    where columns.table_schema in ('public', 'private') and columns.column_name = 'tenant_id'
      and tables.table_type = 'BASE TABLE' and not (columns.table_schema = 'public' and columns.table_name = 'tenants')
      and not (columns.table_schema = 'public' and columns.table_name = 'audit_logs')
  loop
    execute format('delete from %I.%I where tenant_id = $1', entry.table_schema, entry.table_name) using target;
  end loop;
  -- Tenant data deletes can write audit entries, so clear them after the loop.
  delete from public.audit_logs where tenant_id = target;
  delete from public.tenants where id = target;
  end loop;
end
$clean$;
delete from private.takeoff_host_slots where host_id = 'urn:uuid:d5c60000-0000-4000-8000-000000000099';
delete from private.takeoff_local_job_work where host_id = 'urn:uuid:d5c60000-0000-4000-8000-000000000099';
delete from public.profiles where id = 'd5c60000-0000-4000-8000-000000000001';
delete from auth.users where id = 'd5c60000-0000-4000-8000-000000000001';
commit;
$cleanup$), 'COMMIT', 'synthetic fixtures cleaned');
select is((select count(*)::integer from public.takeoff_jobs where id::text like 'd5c60000-%'), 0, 'no fixture job is left');
select is(extensions.dblink_disconnect(session.name), 'OK', format('%s disconnected', session.name))
from (values ('race_setup'), ('race_stage'), ('race_a'), ('race_b'), ('race_c')) as session(name);
select * from finish();
rollback;
