-- « Mesurer ce plan à la main »: a member opens a plan of the dossier for measuring without any automatic reading.
--
-- Every hand tool (count marks, « Tracer une longueur », « Suivre un trait du plan », « Remplir », the hand scale,
-- « Retenir … pour ce poste », the review, the send) works on an answer of a published analysis: a mark is attributed to
-- an answer, a trace to a plan copy an answer sealed (private.takeoff_plan_trace_sealed_copy), the review to the pairs of
-- a job and its request (private.takeoff_item_reading_pairs). Only a worker's reading wrote those. A plan never read had
-- no answer, so nothing could be measured on it by hand. This migration lets a member's command write what a reading
-- publishes, without a reading: a « hand analysis » of one plan.
--
-- What a hand analysis is. One request and one job, as a reading of one plan, so that every reader and writer downstream
-- applies its existing rule:
--   * a request of intent 'hand_measure' (new), origin 'manual', closed with the outcome 'success' in the command's own
--     transaction, without payer, Mac, mandate or budget (the admission check requires them of every other intent and
--     forbids them here), sealing the affaire's current list revision and one plan in a format 2 manifest;
--   * a job of execution_provider 'hand' (new), without Mac, model, token or cost, inserted 'completed' (it is never
--     pending: the daily admission quota, the dispatcher, the recoveries and the Mac's claim read pending, processing or
--     failed jobs only), its snapshot the request's unit projection, attested by the existing preparation trigger (the
--     member's role and affaire, the plan copy's path, page count and stamp);
--   * an empty result, a publication over the plan's retained pages, and one manual answer per item of the sealed list
--     revision: 'uncertain', reason HAND_MEASURE (new, beside MANUAL_POSTE), no quantity, candidate or observation.
-- The copy is sealed by the digest of its bytes, computed by the server from the stored object (never received from the
-- browser), as a launch's manifest seals it; it must be the digest the affaire's confirmed preparation names (3).
--
-- 1. The constraints that named what an analysis is. takeoff_jobs_execution_owner_check admits 'hand' (no Mac, sync,
--    level C, in a request, completed or sent, no model, token, cost, batch or lease).
--    takeoff_launch_requests_intent_check admits 'hand_measure'; takeoff_launch_requests_admission_check requires a
--    payer, a Mac and budgets of every admitted request but a hand one; takeoff_launch_requests_hand_check (new) says
--    what a hand request never has. takeoff_item_answers_manual_rule_check admits the reason HAND_MEASURE.
-- 2. Their writers. A hand request is inserted, and a hand job inserted, only inside the command below (a marker local
--    to its transaction, as the admission's marker of 20261121170448); a request never becomes or stops being a hand
--    one. private.enforce_takeoff_job_preparation, which required every job of an affaire to run on a Mac, admits a
--    hand job without one; every other check of that trigger applies to it unchanged.
-- 3. private.takeoff_hand_analysis_confirmed_plan: the plan as the affaire's confirmed preparation names it, by the rule
--    the hand tracés already follow on a plan no reading answered (private.takeoff_plan_trace_confirmed_copy,
--    20261209055226): a source of kind plan, active and confirmed, of this copy and these bytes, still its piece's
--    current copy. A hand analysis opens only that copy, with those bytes and the pages it retains: the tracés already
--    laid there (keyed by the plan, the copy and the bytes) become the hand analysis's, and can be retained, without
--    being moved or copied.
-- 4. private.takeoff_hand_analysis_refusal: whether a plan may be opened, the rule the screen reads
--    (public.read_takeoff_hand_analysis_plans) and the command applies under its locks. A plan is opened when the
--    company's flag TAKEOFF_HAND_ANALYSIS_ENABLED is on (no row: off), the member is the affaire's operator (an admin of
--    the tenant or the engineer who owns the affaire, in an active tenant: private.takeoff_launch_payer_eligible, the
--    rule of the marks and of the list), the copy is the dossier's current one, no answer of the affaire names that plan
--    on that copy or on those bytes (one hand analysis per plan copy; a plan with an analysis is measured there: the
--    refusal names its job), the confirmed preparation names this copy and these bytes (3), the affaire has a list of
--    items, and no reading runs on the affaire.
-- 5. public.open_takeoff_hand_analysis: the command, called by the server with the member of the session (service role
--    only). Replayed by its intention key: the same gesture answers the analysis it opened, whatever happened since;
--    another gesture under the key is a conflict. The pages sealed are those the confirmed preparation retains, and a last
--    page it knows must be the one the server counted in the bytes. The snapshot names the confirmed preparation's
--    revision, checked under its lock.
--    After the job and its answers, as the launch command, it takes the dossier's key exclusively and checks the copy
--    is still its piece's current one.
-- 6. private.launch_manual_takeoff_command: a hand job is no analysis for the first launch's rule (the affaire's first
--    reading may follow a hand analysis).
--
-- What a later automatic reading does. Nothing here changes it (20261208234912): a reading of the same plan publishes
-- its own answers, which become the current ones; a hand answer stays, its marks read-only, as the history of the poste
-- on that plan, and the reading's document says when the hand measure it replaced was made (replaces_manual_at). A
-- quantity the member retained (public.takeoff_item_entries, keyed by item and plan) is not touched by any publication:
-- it stays and still wins over the reading's rows in the table and the send. Traces and hand scales are keyed by the
-- plan copy's bytes and stay on that copy.
--
-- Concurrency. Locks, in the launch command's order (20261125110250): the affaire's row (for share), the affaire's
-- preparation row (for share, as a hand tracé takes it, 20261209055226: a save of the preparation updates that row and
-- only then takes the affaire for share and its dossier key, so it never holds what this command waits for), the
-- affaire's command key (private.lock_takeoff_launch_commands: commands of one affaire are serialized, so the replay, the
-- one-running rule and « no answer on this plan » read committed rows), the affaire's automatic request (for update),
-- the plan copy's row (for share), then, inside the checks reused as they are, the affaire's list key
-- (private.assert_takeoff_launch_order: no list revision later than the one sealed), the rows of the preparation
-- trigger (memberships, tenant, affaire, plan set, plan copy), then, after the job and its answers, the dossier key
-- exclusively: a dossier writer locks its row before it takes that key shared, so it never holds the key while waiting
-- for a row this command locked before it. The request passes through 'admitted' inside the
-- transaction (the existing job guards read it there); the unique index of the running request therefore refuses a hand
-- analysis while a reading runs on the affaire, which the refusal above says first.
--
-- What the previous application version sees while this is applied and after: nothing changes in its writes; no hand
-- analysis exists until this version opens one, behind a flag that is off.
--
-- Locks of this migration: taken first, in one statement; it waits at most 10 s for the readers under way (a busy table
-- then refuses the migration, nothing applied). Held for the DDL and the validation of the four constraints (one scan of
-- each table, every existing row satisfying them) until the commit. Nothing is copied or backfilled.
begin;

set local lock_timeout = '10s';
-- The bodies are validated when they first run (the database tests run every one), as #447 does.
set local check_function_bodies = off;

lock table public.takeoff_launch_requests, public.takeoff_jobs, public.takeoff_item_answers in access exclusive mode;

-- 1. The constraints.
alter table public.takeoff_item_answers drop constraint takeoff_item_answers_manual_rule_check;
alter table public.takeoff_item_answers
  add constraint takeoff_item_answers_manual_rule_check check (origin = 'reading' or (outcome = 'uncertain'
    and quantity is null and candidate_quantity is null and observation_count = 0 and contribution_count = 0
    and pg_catalog.cardinality(unreadable_pages) = 0 and replaces_answer_id is null and not comparison_only
    and reason_code in ('MANUAL_POSTE', 'HAND_MEASURE')));

alter table public.takeoff_jobs drop constraint takeoff_jobs_execution_owner_check;
alter table public.takeoff_jobs
  add constraint takeoff_jobs_execution_owner_check check (
    (execution_provider = 'gemini' and execution_host_id is null)
    or (execution_provider = 'chatgpt_local' and execution_host_id ~ '^urn:uuid:[0-9a-f-]{36}$'
      and execution_host_id is not null and processing_strategy = 'sync')
    or (execution_provider = 'hand' and execution_host_id is null and processing_strategy = 'sync' and level = 'C'
      and launch_request_id is not null and status in ('completed', 'applied') and model is null
      and token_count is null and cost_cents is null and provider_batch_id is null and processing_lease_token is null));

alter table public.takeoff_launch_requests drop constraint takeoff_launch_requests_intent_check;
alter table public.takeoff_launch_requests
  add constraint takeoff_launch_requests_intent_check
    check (intent in ('initial', 'reread_plans', 'remeasure_items', 'hand_measure'));
alter table public.takeoff_launch_requests drop constraint takeoff_launch_requests_admission_check;
alter table public.takeoff_launch_requests
  add constraint takeoff_launch_requests_admission_check check (
    ((state in ('admitted', 'closed')) = (admitted_at is not null))
    and (admitted_at is null or (manifest is not null and manifest_digest is not null and preparation_snapshot is not null
      and units_expected is not null
      and (intent = 'hand_measure' or (payer_id is not null and execution_host_id is not null and token_budget is not null
        and cost_budget_cents is not null))))),
  add constraint takeoff_launch_requests_hand_check check (intent <> 'hand_measure' or (origin = 'manual'
    and admitted_at is not null and payer_id is null and execution_host_id is null and mandate_selection is null
    and token_budget is null and cost_budget_cents is null and tokens_observed = 0 and cost_cents_observed = 0
    and predecessor_request_id is null and predecessor_job_id is null and selected_plans is null
    and item_list_revision_id is not null and units_expected = 1));

-- 2. The writers.
create function private.takeoff_hand_analysis_enabled(p_tenant_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.feature_flags f
    where f.tenant_id = p_tenant_id and f.flag_key = 'TAKEOFF_HAND_ANALYSIS_ENABLED' and f.enabled)
$$;
revoke all on function private.takeoff_hand_analysis_enabled(uuid) from public, anon, authenticated, service_role;

-- A hand request is written by the command alone, and stays what it is.
create function private.guard_takeoff_hand_request()
returns trigger language plpgsql set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if (old.intent = 'hand_measure') <> (new.intent = 'hand_measure') then
      raise exception 'TAKEOFF_HAND_ANALYSIS_WRITER_REQUIRED' using errcode = '42501';
    end if;
    return new;
  end if;
  if new.intent = 'hand_measure'
    and nullif(pg_catalog.current_setting('mergeone.takeoff_hand_analysis', true), '') is distinct from new.intent_key::text then
    raise exception 'TAKEOFF_HAND_ANALYSIS_WRITER_REQUIRED' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_takeoff_hand_request() from public, anon, authenticated, service_role;
create trigger takeoff_hand_request_writer before insert or update of intent on public.takeoff_launch_requests
  for each row execute function private.guard_takeoff_hand_request();

-- A hand job is its hand request's, and the reverse: inserted completed, by the command alone, never for a version.
create function private.guard_takeoff_hand_job()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  request public.takeoff_launch_requests%rowtype;
begin
  select r.* into request from public.takeoff_launch_requests r where r.id = new.launch_request_id;
  if new.execution_provider is distinct from 'hand' and request.intent is distinct from 'hand_measure' then
    return new;
  end if;
  if new.execution_provider is distinct from 'hand' or request.intent is distinct from 'hand_measure'
    or nullif(pg_catalog.current_setting('mergeone.takeoff_hand_analysis', true), '') is distinct from request.intent_key::text
    or new.status::text <> 'completed' or new.created_by is null or new.estimate_version_id is not null then
    raise exception 'TAKEOFF_HAND_ANALYSIS_WRITER_REQUIRED' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function private.guard_takeoff_hand_job() from public, anon, authenticated, service_role;
create trigger aab_guard_takeoff_hand_job before insert on public.takeoff_jobs
  for each row execute function private.guard_takeoff_hand_job();

-- The preparation trigger required a Mac of every job of an affaire: a hand job has none. Its body is changed in place,
-- each anchor found exactly once on the current catalog, as 20261208234912 does.
do $migration$
declare
  change record;
  body text;
  guard regprocedure := 'private.enforce_takeoff_job_preparation()'::regprocedure;
begin
  body := pg_catalog.pg_get_functiondef(guard);
  for change in select * from (values
    ($a$new.execution_provider <> 'chatgpt_local'$a$, $r$new.execution_provider not in ('chatgpt_local', 'hand')$r$),
    ($a$or new.execution_host_id is null or new.source_file_path is not null$a$,
      $r$or (new.execution_host_id is null) is distinct from (new.execution_provider = 'hand') or new.source_file_path is not null$r$)
  ) as patches(anchor, replacement) loop
    if (pg_catalog.length(body) - pg_catalog.length(pg_catalog.replace(body, change.anchor, ''))) / pg_catalog.length(change.anchor) <> 1 then
      raise exception 'Unexpected preparation guard anchor: %', change.anchor;
    end if;
    body := pg_catalog.replace(body, change.anchor, change.replacement);
  end loop;
  execute body;
end;
$migration$;

-- 3. The plan as the affaire's confirmed preparation names it, by the rule of the hand tracés on a plan no reading
--    answered (private.takeoff_plan_trace_confirmed_copy, 20261209055226, at the preparation's current revision): its
--    logical identity in this affaire, the digest of its bytes the confirmation verified, its retained pages (before the
--    deduplication between plans, ascending; none: the whole plan) and its last page when one is known. No row when the
--    preparation names no such copy (not confirmed, inactive, another copy or other bytes, replaced in the dossier since).
create function private.takeoff_hand_analysis_confirmed_plan(p_tenant_id uuid, p_project_id uuid, p_plan_file_id uuid)
returns table (plan_logical_id uuid, content_sha256 text, pages integer[], page_count integer)
language sql stable security definer set search_path = '' as $$
  select l.source_id, c.sha,
    array(select distinct x.page::numeric::integer from pg_catalog.jsonb_array_elements_text(
      case when pg_catalog.jsonb_typeof(s.value -> 'pages_before_deduplication') = 'array' then s.value -> 'pages_before_deduplication'
        when pg_catalog.jsonb_typeof(s.value -> 'pages') = 'array' then s.value -> 'pages' else '[]'::jsonb end) x(page)
      order by 1),
    copy.page_count
  from public.takeoff_preparations p
  cross join lateral pg_catalog.jsonb_array_elements(
    case when pg_catalog.jsonb_typeof(p.confirmed_snapshot #> '{preparation,sources}') = 'array'
      then p.confirmed_snapshot #> '{preparation,sources}' else '[]'::jsonb end) s(value)
  cross join lateral (select pg_catalog.lower(s.value ->> 'content_hash') as sha) c
  join public.takeoff_plan_location_sources l on l.plan_file_id = p_plan_file_id and l.tenant_id = p.tenant_id
    and l.project_id = p.project_id
  cross join lateral private.takeoff_plan_trace_confirmed_copy(p.tenant_id, p.project_id, p.revision, l.source_id,
    p_plan_file_id, c.sha) copy
  where p.tenant_id = p_tenant_id and p.project_id = p_project_id and p.confirmed_snapshot is not null
    and s.value ->> 'kind' = 'plan' and pg_catalog.lower(s.value ->> 'document_id') = p_plan_file_id::text
    and c.sha ~ '^[0-9a-f]{64}$'
  limit 1
$$;
revoke all on function private.takeoff_hand_analysis_confirmed_plan(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

-- 4. Whether a plan copy may be opened for a hand analysis by this member: no row when it may, else the refusal's code
--    and, for a plan already analysed, the job that holds its latest answers. p_content_sha256 is the digest of the
--    copy's bytes when the caller holds it (the command), null otherwise (the screen: the confirmed digest is compared).
create function private.takeoff_hand_analysis_refusal(p_tenant_id uuid, p_project_id uuid, p_actor uuid,
  p_plan_file_id uuid, p_content_sha256 text)
returns table (code text, job_id uuid) language plpgsql stable security definer set search_path = '' as $$
declare
  source record;
  analysed uuid;
  confirmed_logical uuid;
  confirmed_sha text;
begin
  if not private.takeoff_hand_analysis_enabled(p_tenant_id) then
    return query select 'TAKEOFF_HAND_ANALYSIS_DISABLED'::text, null::uuid;
    return;
  end if;
  if not private.takeoff_launch_payer_eligible(p_tenant_id, p_project_id, p_actor) then
    return query select 'TAKEOFF_HAND_ANALYSIS_FORBIDDEN'::text, null::uuid;
    return;
  end if;
  select s.* into source from private.resolve_takeoff_plan_location_source(p_tenant_id, p_project_id, p_plan_file_id) s
  order by s.current_copy desc limit 1;
  if not found then
    return query select 'TAKEOFF_HAND_ANALYSIS_PLAN_NOT_FOUND'::text, null::uuid;
    return;
  end if;
  -- The dossier's current copy, in a plan set of the affaire that no estimate version owns.
  if not source.current_copy or source.source_id is null or not exists (select 1 from public.plan_files f
      join public.plan_sets s on s.id = f.plan_set_id and s.tenant_id = f.tenant_id
      where f.id = p_plan_file_id and f.tenant_id = p_tenant_id and s.project_id = p_project_id
        and s.estimate_version_id is null) then
    return query select 'TAKEOFF_HAND_ANALYSIS_PLAN_REPLACED'::text, null::uuid;
    return;
  end if;
  select c.plan_logical_id, c.content_sha256 into confirmed_logical, confirmed_sha
  from private.takeoff_hand_analysis_confirmed_plan(p_tenant_id, p_project_id, p_plan_file_id) c;
  -- A plan with an analysis is measured there, confirmed or not: the screen sends the member to it.
  select a.job_id into analysed from public.takeoff_item_answers a
  where a.tenant_id = p_tenant_id and a.project_id = p_project_id and a.plan_logical_id = source.source_id
    and not a.comparison_only
    and (a.plan_file_id = p_plan_file_id or a.plan_content_sha256 = coalesce(p_content_sha256, confirmed_sha))
  order by a.published_at desc, a.id desc limit 1;
  if found then
    return query select 'TAKEOFF_HAND_ANALYSIS_ALREADY_ANALYSED'::text, analysed;
    return;
  end if;
  -- The copy and the bytes the affaire's confirmed preparation names, as a hand tracé requires them.
  if confirmed_logical is distinct from source.source_id
    or (p_content_sha256 is not null and confirmed_sha is distinct from p_content_sha256) then
    return query select 'TAKEOFF_HAND_ANALYSIS_NOT_CONFIRMED'::text, null::uuid;
    return;
  end if;
  if not private.takeoff_item_list_order_active() or not exists (select 1 from public.takeoff_list_revisions r
      where r.tenant_id = p_tenant_id and r.project_id = p_project_id and r.item_count > 0
        and not exists (select 1 from public.takeoff_list_revisions later where later.tenant_id = r.tenant_id
          and later.project_id = r.project_id and later.revision > r.revision)) then
    return query select 'TAKEOFF_HAND_ANALYSIS_NO_LIST'::text, null::uuid;
    return;
  end if;
  if exists (select 1 from public.takeoff_launch_requests r
      where r.tenant_id = p_tenant_id and r.project_id = p_project_id and r.state = 'admitted')
    or private.takeoff_unrequested_analysis_running(p_tenant_id, p_project_id) is not null then
    return query select 'TAKEOFF_HAND_ANALYSIS_READING_RUNNING'::text, null::uuid;
    return;
  end if;
end;
$$;
revoke all on function private.takeoff_hand_analysis_refusal(uuid, uuid, uuid, uuid, text)
  from public, anon, authenticated, service_role;

-- What the screen reads: each plan copy of the affaire's own plan sets, the plan it is a copy of (its dossier piece, or
-- itself), the command's refusal for this member, and what the confirmed preparation names of it (digest, retained
-- pages, last page known), which the confirmation shows and the command seals.
create function public.read_takeoff_hand_analysis_plans(p_tenant_id uuid, p_project_id uuid, p_actor uuid)
returns table (plan_file_id uuid, plan_logical_id uuid, refusal text, job_id uuid, content_sha256 text, pages integer[],
  page_count integer)
language sql stable security definer set search_path = '' as $$
  select f.id, (select x.source_id from private.resolve_takeoff_plan_location_source(p_tenant_id, p_project_id, f.id) x
      order by x.current_copy desc limit 1), r.code, r.job_id, c.content_sha256, c.pages, c.page_count
  from public.plan_files f
  join public.plan_sets s on s.id = f.plan_set_id and s.tenant_id = f.tenant_id
  left join lateral private.takeoff_hand_analysis_refusal(p_tenant_id, p_project_id, p_actor, f.id, null) r on true
  left join lateral private.takeoff_hand_analysis_confirmed_plan(p_tenant_id, p_project_id, f.id) c on true
  where f.tenant_id = p_tenant_id and s.project_id = p_project_id and s.estimate_version_id is null
$$;
revoke all on function public.read_takeoff_hand_analysis_plans(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.read_takeoff_hand_analysis_plans(uuid, uuid, uuid) to service_role;

-- 5. The command.
create function public.open_takeoff_hand_analysis(p_tenant_id uuid, p_project_id uuid, p_actor uuid, p_intent_key uuid,
  p_plan_file_id uuid, p_content_sha256 text, p_page_count integer, p_pages integer[], p_snapshot jsonb)
returns table (job_id uuid, request_id uuid, plan_logical_id uuid, answer_count integer, replayed boolean)
language plpgsql security definer set search_path = '' as $$
declare
  pages integer[] := coalesce(p_pages, '{}'::integer[]);
  gesture text;
  existing public.takeoff_launch_requests%rowtype;
  request public.takeoff_launch_requests%rowtype;
  refusal record;
  plan_file public.plan_files%rowtype;
  source record;
  confirmed record;
  confirmed_revision integer;
  list public.takeoff_list_revisions%rowtype;
  sealed_source jsonb := p_snapshot #> '{preparation,sources,0}';
  manifest jsonb;
  unit_key text := 'plan:' || p_plan_file_id::text;
  read_pages integer[];
  new_job uuid := pg_catalog.gen_random_uuid();
  new_result uuid;
  written integer;
  opened_at timestamptz := pg_catalog.clock_timestamp();
  reasons jsonb := pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'HAND_MEASURE', 'by', 'member',
    'text', 'Plan ouvert pour une mesure à la main, sans lecture automatique : les repères et les tracés du poste donnent sa quantité.'));
begin
  if p_tenant_id is null or p_project_id is null or p_actor is null or p_intent_key is null or p_plan_file_id is null
    or coalesce(p_content_sha256, '') !~ '^[0-9a-f]{64}$' or p_page_count is null or p_page_count not between 1 and 2000
    or pg_catalog.array_ndims(pages) > 1
    or exists (select 1 from pg_catalog.unnest(pages) x(page) where x.page is null or x.page not between 1 and p_page_count)
    or pages is distinct from array(select distinct x.page from pg_catalog.unnest(pages) x(page) order by 1)
    or pg_catalog.jsonb_typeof(p_snapshot) is distinct from 'object' then
    raise exception 'TAKEOFF_HAND_ANALYSIS_INVALID' using errcode = '22023';
  end if;
  gesture := private.takeoff_sha256(pg_catalog.jsonb_build_object('kind', 'hand_analysis', 'plan_file_id', p_plan_file_id,
    'content_sha256', p_content_sha256, 'page_count', p_page_count, 'pages', pg_catalog.to_jsonb(pages)));

  perform 1 from public.estimate_projects project_row
  where project_row.id = p_project_id and project_row.tenant_id = p_tenant_id for share;
  -- The affaire's preparation, held (for share) until the commit, after the affaire and before the affaire's key, as a
  -- hand tracé holds it (20261209055226): the copy it names stays the one sealed; a save waits for the command, or the
  -- command waits for the save and reads it.
  select p.revision into confirmed_revision from public.takeoff_preparations p
  where p.tenant_id = p_tenant_id and p.project_id = p_project_id for share;
  perform private.lock_takeoff_launch_commands(p_project_id);
  if not private.takeoff_hand_analysis_enabled(p_tenant_id) then
    raise exception 'TAKEOFF_HAND_ANALYSIS_DISABLED' using errcode = '55000';
  end if;
  if not private.takeoff_launch_payer_eligible(p_tenant_id, p_project_id, p_actor) then
    raise exception 'TAKEOFF_HAND_ANALYSIS_FORBIDDEN' using errcode = '42501';
  end if;
  -- The same gesture under its key answers what it opened; another one is a conflict.
  select r.* into existing from public.takeoff_launch_requests r
  where r.tenant_id = p_tenant_id and r.project_id = p_project_id and r.origin = 'manual' and r.intent_key = p_intent_key;
  if found then
    if existing.intent is distinct from 'hand_measure' or existing.command_digest is distinct from gesture then
      raise exception 'TAKEOFF_HAND_ANALYSIS_INTENT_REUSED' using errcode = '23505';
    end if;
    return query select j.id, existing.id, (existing.manifest #>> '{plans,0,logical_id}')::uuid, p.answer_count, true
      from public.takeoff_jobs j join public.takeoff_item_answer_publications p on p.job_id = j.id
      where j.launch_request_id = existing.id and j.tenant_id = p_tenant_id and j.project_id = p_project_id;
    return;
  end if;
  -- The affaire's automatic request, held before the one-running rule is read (as the launch command holds it).
  perform 1 from public.takeoff_launch_requests r
  where r.tenant_id = p_tenant_id and r.project_id = p_project_id and r.origin = 'automatic' for update;
  select f.* into plan_file from public.plan_files f
  where f.id = p_plan_file_id and f.tenant_id = p_tenant_id for share;

  select x.* into refusal from private.takeoff_hand_analysis_refusal(p_tenant_id, p_project_id, p_actor, p_plan_file_id,
    p_content_sha256) x limit 1;
  if found then
    raise exception '%', refusal.code using errcode = case refusal.code
        when 'TAKEOFF_HAND_ANALYSIS_FORBIDDEN' then '42501' when 'TAKEOFF_HAND_ANALYSIS_PLAN_NOT_FOUND' then 'P0002'
        else '55000' end,
      detail = coalesce(refusal.job_id::text, '');
  end if;
  select s.* into source from private.resolve_takeoff_plan_location_source(p_tenant_id, p_project_id, p_plan_file_id) s
  where s.current_copy limit 1;
  -- The pages the confirmed preparation retains are the ones sealed, and the last page it knows is the copy's.
  select c.* into confirmed from private.takeoff_hand_analysis_confirmed_plan(p_tenant_id, p_project_id, p_plan_file_id) c;
  if confirmed.pages is distinct from pages then
    raise exception 'TAKEOFF_HAND_ANALYSIS_PAGES_CHANGED' using errcode = '40001';
  end if;
  if confirmed.page_count is not null and confirmed.page_count <> p_page_count then
    raise exception 'TAKEOFF_HAND_ANALYSIS_PLAN_CHANGED' using errcode = '40001';
  end if;

  -- The snapshot the server sealed for this plan alone: this member's, of this copy and these bytes, without an engine.
  if p_snapshot -> 'schema_version' is distinct from '1'::jsonb
    or p_snapshot ->> 'confirmed_by' is distinct from p_actor::text or p_snapshot ? 'execution_selection'
    or p_snapshot #> '{readiness,can_launch}' is distinct from 'true'::jsonb
    or p_snapshot #>> '{preparation,destination,kind}' is distinct from 'analysis_only'
    or p_snapshot #>> '{preparation,destination,estimate_version_id}' is not null
    or p_snapshot #>> '{preparation,processing,provider}' is distinct from 'auto'
    or p_snapshot #>> '{preparation,processing,level}' is not null
    or pg_catalog.jsonb_typeof(p_snapshot #> '{preparation,sources}') is distinct from 'array'
    or pg_catalog.jsonb_array_length(p_snapshot #> '{preparation,sources}') <> 1
    or sealed_source -> 'active' is distinct from 'true'::jsonb or sealed_source ->> 'kind' is distinct from 'plan'
    or sealed_source ->> 'document_id' is distinct from p_plan_file_id::text
    or sealed_source ->> 'content_hash' is distinct from p_content_sha256
    or sealed_source -> 'pages' is distinct from pg_catalog.to_jsonb(pages)
    or not private.takeoff_item_answer_is_text(sealed_source -> 'document_name', null, 500) then
    raise exception 'TAKEOFF_HAND_ANALYSIS_INVALID' using errcode = '22023';
  end if;
  -- The copy as the server read it: a copy changed since is read again by the member.
  if sealed_source ->> 'plan_set_id' is distinct from plan_file.plan_set_id::text
    or sealed_source ->> 'file_path' is distinct from plan_file.file_path
    or (sealed_source ->> 'page_count')::integer is distinct from plan_file.page_count
    or (sealed_source ->> 'source_updated_at')::timestamptz is distinct from plan_file.updated_at
    -- The confirmed preparation the server read: one saved since is read again by the member.
    or p_snapshot -> 'preparation_revision' is distinct from pg_catalog.to_jsonb(confirmed_revision) then
    raise exception 'TAKEOFF_HAND_ANALYSIS_PLAN_CHANGED' using errcode = '40001';
  end if;

  select r.* into list from public.takeoff_list_revisions r
  where r.tenant_id = p_tenant_id and r.project_id = p_project_id order by r.revision desc limit 1;
  manifest := pg_catalog.jsonb_build_object('format_version', 2, 'intent', 'hand_measure',
    'order', pg_catalog.jsonb_build_object('kind', 'item_list', 'version', 2, 'list', pg_catalog.jsonb_build_object(
      'revision_id', list.id, 'revision', list.revision, 'content_sha256', list.content_sha256, 'item_count', list.item_count)),
    'plans', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('entry_key', p_plan_file_id,
      'plan_file_id', p_plan_file_id, 'name', sealed_source ->> 'document_name', 'logical_id', source.source_id,
      'intake_document_id', case when source.source_kind = 'intake_document' then source.source_id end,
      'generation', case when source.source_kind = 'intake_document' then plan_file.metadata ->> 'intake_generation' end,
      'content_sha256', p_content_sha256, 'pages', pg_catalog.to_jsonb(pages), 'page_count', p_page_count)),
    'units', pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('key', unit_key, 'ordinal', 1,
      'plans', pg_catalog.jsonb_build_array(p_plan_file_id), 'pages', pg_catalog.to_jsonb(pages),
      'page_count', p_page_count, 'vector_pages', 0)),
    'coverage', pg_catalog.jsonb_build_object('plans_retained', 1, 'plans_omitted', '[]'::jsonb,
      'references_omitted', '[]'::jsonb),
    'dispatch', pg_catalog.jsonb_build_object('order', 'display_name', 'version', 1), 'references', '[]'::jsonb,
    'preparation', pg_catalog.jsonb_build_object('revision', p_snapshot -> 'preparation_revision', 'rule_version', 1),
    'budget', pg_catalog.jsonb_build_object('tokens', 0, 'cost_cents', 0));
  select x.pages into read_pages from private.takeoff_item_answer_plans(manifest, private.takeoff_launch_unit(manifest, unit_key)) x;
  if read_pages is null then
    raise exception 'TAKEOFF_HAND_ANALYSIS_INVALID' using errcode = '22023';
  end if;

  perform pg_catalog.set_config('mergeone.takeoff_hand_analysis', p_intent_key::text, true);
  begin
    insert into public.takeoff_launch_requests (tenant_id, project_id, origin, intent, intent_key, command_digest, state,
      manifest, manifest_digest, preparation_snapshot, units_expected, evaluated_at, admitted_at, item_list_revision_id)
    values (p_tenant_id, p_project_id, 'manual', 'hand_measure', p_intent_key, gesture, 'admitted', manifest,
      private.takeoff_sha256(manifest), p_snapshot, 1, opened_at, opened_at, list.id)
    returning * into request;
  exception when unique_violation then
    -- The index of the affaire's running request: a reading admitted since the refusal above was read.
    raise exception 'TAKEOFF_HAND_ANALYSIS_READING_RUNNING' using errcode = '55000', detail = '';
  end;
  -- The list sealed is the affaire's latest, under the list's key: the check of every admission.
  perform private.assert_takeoff_launch_order(request, manifest);

  -- The job, attested by the triggers of every job of a request (its unit, its snapshot, its member, its plan copy).
  perform pg_catalog.set_config('mergeone.takeoff_request_admission', request.id::text, true);
  insert into public.takeoff_jobs (id, tenant_id, project_id, estimate_version_id, plan_set_id, level, status,
    processing_strategy, source_file_name, source_file_path, source_file_type, source_file_size_bytes, prompt_version,
    created_by, preparation_snapshot, execution_provider, execution_host_id, launch_request_id, launch_unit_key,
    started_at, completed_at)
  values (new_job, p_tenant_id, p_project_id, null, plan_file.plan_set_id, 'C', 'completed', 'sync', plan_file.file_name,
    null, plan_file.file_type, plan_file.file_size_bytes, 'hand-measure-v1', p_actor,
    private.takeoff_launch_unit_snapshot(request, unit_key), 'hand', null, request.id, unit_key, opened_at, opened_at);
  perform pg_catalog.set_config('mergeone.takeoff_request_admission', '', true);

  insert into public.takeoff_results (tenant_id, job_id, extracted_json, warnings, tables, provider_meta)
  values (p_tenant_id, new_job, '{}'::jsonb, '[]'::jsonb, '[]'::jsonb, pg_catalog.jsonb_build_object('origin', 'hand'))
  returning id into new_result;
  insert into public.takeoff_item_answer_publications (job_id, tenant_id, project_id, launch_request_id, launch_unit_key,
    list_revision_id, result_id, exchange_version, prompt_version, pages, answer_count, unlisted_findings, content_sha256,
    attempt_sha256)
  values (new_job, p_tenant_id, p_project_id, request.id, unit_key, list.id, new_result, 'hand-v1', 'hand-measure-v1',
    read_pages, list.item_count, '[]'::jsonb,
    private.takeoff_sha256(pg_catalog.jsonb_build_object('origin', 'hand', 'plan_file_id', p_plan_file_id,
      'plan_logical_id', source.source_id, 'plan_content_sha256', p_content_sha256, 'pages', pg_catalog.to_jsonb(read_pages),
      'list_revision_id', list.id, 'item_count', list.item_count)),
    private.takeoff_sha256(pg_catalog.jsonb_build_object('origin', 'hand', 'intent_key', p_intent_key, 'gesture', gesture)));

  -- One manual answer per item of the sealed revision, on this plan, over its retained pages.
  insert into public.takeoff_item_answers (id, tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id,
    plan_logical_id, plan_generation, plan_content_sha256, outcome, quantity, unit, candidate_quantity, candidate_unit,
    searched_pages, unreadable_pages, reasons, reason_code, observation_count, contribution_count, replaces_answer_id,
    reading_revision, comparison_only, origin, content_sha256)
  select pg_catalog.gen_random_uuid(), p_tenant_id, p_project_id, new_job, list.id, e.item_id, p_plan_file_id,
    source.source_id, manifest #>> '{plans,0,generation}', p_content_sha256, 'uncertain', null, null, null, null,
    read_pages, '{}'::integer[], reasons, 'HAND_MEASURE', 0, 0, null,
    coalesce((select max(h.reading_revision) from public.takeoff_item_answers h where h.tenant_id = p_tenant_id
      and h.project_id = p_project_id and h.item_id = e.item_id and h.plan_logical_id = source.source_id), 0) + 1,
    false, 'manual',
    private.takeoff_sha256(pg_catalog.jsonb_build_object('origin', 'manual', 'actor', p_actor, 'item_id', e.item_id,
      'plan_file_id', p_plan_file_id, 'plan_logical_id', source.source_id,
      'plan_generation', manifest #>> '{plans,0,generation}', 'plan_content_sha256', p_content_sha256,
      'outcome', 'uncertain', 'searched_pages', read_pages, 'reasons', reasons, 'observations', '[]'::jsonb))
  from public.takeoff_list_revision_entries e
  where e.revision_id = list.id;
  get diagnostics written = row_count;
  if written <> list.item_count then
    raise exception 'TAKEOFF_HAND_ANALYSIS_INVALID' using errcode = '22023';
  end if;

  -- The dossier's key exclusively, after the job and its answers (the job's preparation trigger locks the plan set for
  -- update first), as the launch command takes it: a piece deleted, reclassified or replaced meanwhile (its change
  -- holds the key shared until it commits) is read here, and a copy no longer current is not opened.
  perform pg_catalog.pg_advisory_xact_lock(private.takeoff_dossier_lock_key(p_project_id));
  if not exists (select 1 from private.resolve_takeoff_plan_location_source(p_tenant_id, p_project_id, p_plan_file_id) s
      where s.current_copy and s.source_id is not distinct from source.source_id) then
    raise exception 'TAKEOFF_HAND_ANALYSIS_PLAN_CHANGED' using errcode = '40001';
  end if;

  -- Closed in the same transaction: nothing is ever dispatched, claimed, paid or notified for it.
  update public.takeoff_launch_requests r set state = 'closed', outcome = 'success', units_succeeded = 1,
    closed_at = pg_catalog.clock_timestamp(), completion_event_id = pg_catalog.gen_random_uuid()
  where r.id = request.id;
  perform pg_catalog.set_config('mergeone.takeoff_hand_analysis', '', true);
  return query select new_job, request.id, source.source_id, written, false;
end;
$$;
revoke all on function public.open_takeoff_hand_analysis(uuid, uuid, uuid, uuid, uuid, text, integer, integer[], jsonb)
  from public, anon, authenticated;
grant execute on function public.open_takeoff_hand_analysis(uuid, uuid, uuid, uuid, uuid, text, integer, integer[], jsonb)
  to service_role;


-- 6. A hand analysis is no reading: the launch command of 20261125110250, unchanged but for its first-analysis rule,
-- which no longer counts a hand job. An affaire whose plans were opened by hand still gets its first full reading.
create or replace function private.launch_manual_takeoff_command(
  p_tenant_id uuid, p_project_id uuid, p_actor uuid, p_intent_key uuid, p_intent text, p_predecessor_job_id uuid,
  p_host text, p_selection jsonb, p_manifest jsonb, p_snapshot jsonb, p_job jsonb, p_plan_set_id uuid,
  p_preparation_revision integer, p_module_default boolean, p_digest text, p_named_plans boolean
) returns table (outcome text, request_id uuid, job_id uuid)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  request public.takeoff_launch_requests%rowtype;
  running record;
  answer record;
  predecessor_request uuid;
  admitted_jobs uuid[];
  violated text;
  running_unrequested uuid;
  decided_mark bigint;
begin
  if p_intent not in ('initial', 'reread_plans') or p_intent_key is null or p_actor is null or p_plan_set_id is null
    or p_preparation_revision is null then
    raise exception 'TAKEOFF_LAUNCH_COMMAND_INVALID' using errcode = '22023';
  end if;
  if p_intent <> 'initial' and p_predecessor_job_id is null then
    raise exception 'TAKEOFF_LAUNCH_PREDECESSOR_REQUIRED' using errcode = '22023';
  end if;
  if p_intent = 'initial' and p_predecessor_job_id is not null then
    raise exception 'TAKEOFF_LAUNCH_PREDECESSOR_INVALID' using errcode = '22023';
  end if;
  perform private.assert_takeoff_launch_selection(p_host, p_selection);
  if not private.takeoff_launch_active() then
    raise exception 'TAKEOFF_LAUNCH_INACTIVE' using errcode = '55000';
  end if;
  if not private.takeoff_module_enabled(p_tenant_id, p_module_default) then
    raise exception 'TAKEOFF_LAUNCH_MODULE_DISABLED' using errcode = '55000';
  end if;
  -- The affaire, shared, first (20261122030312): a send holds the affaire before its job and its request's row; this
  -- command's rows (its record, its request, its jobs) lock the affaire too. Taken first, the command waits for such a send
  -- holding nothing it needs. A Mac's claim of a retry takes nothing of the affaire (its job, then the affaire's key and
  -- its automatic request, 20261121193413): it never waits for this lock.
  perform 1 from public.estimate_projects as project_row
  where project_row.id = p_project_id and project_row.tenant_id = p_tenant_id for share;
  -- The analysis it replaces, before the affaire's key and its automatic request, when it was launched outside any request
  -- (its Mac's claim of a retry holds that row and then waits for the key: the restart guard of 20261121193413) or when it
  -- has ended (completed, sent or canceled: no worker holds it). A send or a preview of it holds that row, then a key share
  -- of its request's row; this command's request names it (a key share), and it holds the affaire's automatic request
  -- (FOR UPDATE), which that request may be: taken here, the key share waits for such a send or preview holding nothing it
  -- needs (20261122030312). A running analysis is not locked early: its worker holds its row, and a refused relaunch never
  -- waits for it (20261121193413).
  if p_predecessor_job_id is not null then
    perform 1 from public.takeoff_jobs j where j.id = p_predecessor_job_id and j.tenant_id = p_tenant_id
      and j.project_id = p_project_id
      and (j.launch_request_id is null
        or j.status in ('completed'::public.takeoff_job_status, 'applied'::public.takeoff_job_status,
          'canceled'::public.takeoff_job_status))
    for key share;
  end if;
  -- Commands and reservations of one affaire are serialized on its key: the replay and the one-running rule read
  -- committed rows, and the automatic request a confirmation reserved is always found.
  perform private.lock_takeoff_launch_commands(p_project_id);
  for answer in select * from private.replay_takeoff_launch_command(p_tenant_id, p_project_id, p_intent_key, p_digest) loop
    return query select answer.outcome, answer.request_id, answer.job_id;
    return;
  end loop;
  if p_predecessor_job_id is not null then
    select j.launch_request_id into predecessor_request from public.takeoff_jobs j
    where j.id = p_predecessor_job_id and j.tenant_id = p_tenant_id and j.project_id = p_project_id;
    if not found then
      raise exception 'TAKEOFF_LAUNCH_PREDECESSOR_INVALID' using errcode = '22023';
    end if;
  end if;
  -- The affaire's automatic request is held before the one-running rule is read: its own admission either committed
  -- (it runs, the command is refused) or waits for this command, which then sets it aside.
  perform 1 from public.takeoff_launch_requests r
  where r.tenant_id = p_tenant_id and r.project_id = p_project_id and r.origin = 'automatic' for update;
  -- An automatic start that can still begin without a new dossier change (its eligible payer's Mac, or a gesture this
  -- member may make) is taken on from the affaire's takeoff zone: refused, nothing is recorded. One that waits for a
  -- dossier change or for nobody is set aside below by this explicit analysis.
  decided_mark := private.takeoff_launch_mark_position(p_tenant_id, p_project_id);
  if exists (select 1 from public.takeoff_launch_requests r where r.tenant_id = p_tenant_id and r.project_id = p_project_id
      and private.takeoff_automatic_request_can_start(r, p_actor)) then
    raise exception 'TAKEOFF_LAUNCH_AUTOMATIC_PENDING' using errcode = '55000';
  end if;
  -- The first analysis only on an affaire that has none, whatever launched it: any other command names the analysis it
  -- replaces or extends.
  -- A hand analysis (« Mesurer ce plan à la main ») read nothing: the affaire's first reading stays its first one.
  if p_intent = 'initial' and exists (select 1 from public.takeoff_jobs j
      where j.tenant_id = p_tenant_id and j.project_id = p_project_id and j.execution_provider <> 'hand') then
    raise exception 'TAKEOFF_LAUNCH_ANALYSIS_EXISTS' using errcode = '22023';
  end if;
  select r.id, private.takeoff_launch_first_job(r.id) as job
  into running from public.takeoff_launch_requests r
  where r.tenant_id = p_tenant_id and r.project_id = p_project_id and r.state = 'admitted';
  if found then
    insert into private.takeoff_launch_commands (tenant_id, project_id, intent_key, command_digest, answer, request_id, job_id, created_by)
    values (p_tenant_id, p_project_id, p_intent_key, p_digest, 'already_running', running.id, running.job, p_actor);
    return query select 'already_running'::text, running.id, running.job;
    return;
  end if;
  -- An analysis launched outside any request (the dialogue's launch on a version, before the activation) that has not
  -- ended runs too: the command is recorded with it, as with a running request, and no request is created.
  running_unrequested := private.takeoff_unrequested_analysis_running(p_tenant_id, p_project_id);
  if running_unrequested is not null then
    insert into private.takeoff_launch_commands (tenant_id, project_id, intent_key, command_digest, answer, request_id, job_id, created_by)
    values (p_tenant_id, p_project_id, p_intent_key, p_digest, 'already_running', null, running_unrequested, p_actor);
    return query select 'already_running'::text, null::uuid, running_unrequested;
    return;
  end if;
  if not private.takeoff_launch_payer_eligible(p_tenant_id, p_project_id, p_actor) then
    raise exception 'TAKEOFF_LAUNCH_PAYER_NOT_ELIGIBLE' using errcode = '42501';
  end if;
  if p_manifest -> 'format_version' = '2'::jsonb then
    perform private.assert_takeoff_command_plans(p_tenant_id, p_project_id, p_preparation_revision, p_snapshot, p_named_plans);
  end if;
  begin
    insert into public.takeoff_launch_requests (tenant_id, project_id, origin, intent, intent_key, command_digest,
      predecessor_request_id, predecessor_job_id, state, payer_id, mandate_kind, mandated_at,
      execution_host_id, mandate_selection, mandate_revision)
    values (p_tenant_id, p_project_id, 'manual', p_intent, p_intent_key, p_digest, predecessor_request, p_predecessor_job_id,
      'evaluating', p_actor, 'command', pg_catalog.clock_timestamp(), p_host, p_selection, 1)
    returning * into request;
    request := private.seal_takeoff_launch_request(request, p_manifest, p_snapshot,
      private.takeoff_launch_mark_position(p_tenant_id, p_project_id));
    admitted_jobs := private.insert_takeoff_launch_jobs(request, p_job);
    perform private.record_takeoff_launch_audit(request, p_actor, 'takeoff.request.admitted', jsonb_build_object(
      'job_ids', to_jsonb(admitted_jobs), 'manifest_digest', request.manifest_digest, 'intent', p_intent,
      'predecessor_job_id', p_predecessor_job_id, 'execution_host_id', p_host, 'mandate_kind', 'command')
      || case when request.manifest -> 'format_version' = '2'::jsonb then jsonb_build_object('format_version', 2) else '{}'::jsonb end);
    -- Before setting an automatic start aside: the dossier key exclusively, last of everything this command locks, as the
    -- automatic admission takes it. A dossier change committed since the decision above is counted, and a start it lets
    -- begin again is decided again, under the same lock: refused, nothing is recorded.
    perform pg_catalog.pg_advisory_xact_lock(private.takeoff_dossier_lock_key(p_project_id));
    if exists (select 1 from public.takeoff_launch_requests r where r.tenant_id = p_tenant_id and r.project_id = p_project_id
        and r.origin = 'automatic' and private.takeoff_launch_request_open(r)) then
      if private.takeoff_launch_mark_position(p_tenant_id, p_project_id) <> decided_mark and exists (
          select 1 from public.takeoff_launch_requests r where r.tenant_id = p_tenant_id and r.project_id = p_project_id
            and private.takeoff_automatic_request_can_start(r, p_actor)) then
        raise exception 'TAKEOFF_LAUNCH_AUTOMATIC_PENDING' using errcode = '55000';
      end if;
    end if;
    -- The final dossier lock also serializes manual admission with a change of
    -- the selected copy or its piece, even on an affaire without an automatic
    -- request. Check the actual sealed plans for both command identities.
    if exists (
      select 1 from jsonb_array_elements(request.manifest -> 'plans') plan
      where not exists (
        select 1 from private.resolve_takeoff_plan_location_source(
          p_tenant_id, p_project_id, (plan ->> 'plan_file_id')::uuid
        ) source where source.current_copy
      )
    ) then
      raise exception 'TAKEOFF_LAUNCH_PLAN_COPY_STALE' using errcode = '40001';
    end if;
    -- An automatic start that had not begun is set aside by this explicit analysis, for good: it never spends later.
    update public.takeoff_launch_requests r set state = 'superseded', reason_code = null,
      reason_details = jsonb_build_object('request_id', request.id), evaluation_lease_token = null, evaluation_lease_expires_at = null,
      mandate_revision = r.mandate_revision + 1
    where r.tenant_id = p_tenant_id and r.project_id = p_project_id and r.origin = 'automatic'
      and r.state in ('evaluating', 'not_eligible', 'blocked');
    insert into private.takeoff_launch_commands (tenant_id, project_id, intent_key, command_digest, answer, request_id, job_id, created_by)
    values (p_tenant_id, p_project_id, p_intent_key, p_digest, 'admitted', request.id, admitted_jobs[1], p_actor);
  exception when unique_violation then
    -- Another request of the affaire was admitted meanwhile (an automatic admission that did not wait): the command's
    -- receipt records that one.
    get stacked diagnostics violated = constraint_name;
    if violated is distinct from 'takeoff_launch_requests_running_uidx' then raise; end if;
    select r.id, private.takeoff_launch_first_job(r.id) as job
    into running from public.takeoff_launch_requests r
    where r.tenant_id = p_tenant_id and r.project_id = p_project_id and r.state = 'admitted';
    insert into private.takeoff_launch_commands (tenant_id, project_id, intent_key, command_digest, answer, request_id, job_id, created_by)
    values (p_tenant_id, p_project_id, p_intent_key, p_digest, 'already_running', running.id, running.job, p_actor);
    return query select 'already_running'::text, running.id, running.job;
    return;
  end;
  return query select 'admitted'::text, request.id, admitted_jobs[1];
end;
$$;

commit;
