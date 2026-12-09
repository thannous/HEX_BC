-- « Nouveau poste » from the plan: a member adds to the affaire's list an article that no poste of the list names and
-- counts it on the plan of the analysis being reviewed, in one command.
--
-- An analysis reads its plan against the list its request sealed. An article seen on the plan that no poste of that list
-- names (the list of 144 postes was frozen when the analysis started) could not be counted there: a mark is always
-- attributed to an answer of the analysis (takeoff_count_mark_attributions.answer_id), and only the worker's publication
-- wrote answers. This migration adds the member's own answer.
--
-- 1. public.takeoff_item_answers.origin: 'reading' (every existing row, the worker's publications) or 'manual' (the
--    member's answer below). A manual answer is « uncertain » with the reason MANUAL_POSTE, without observation, quantity
--    or candidate value, its scope the pages of its plan its analysis read (the publication's pages, exactly the scope of
--    every reading of that analysis). Its quantity is its count marks' (private.takeoff_count_mark_summary): the marks
--    retained once its pages are verified, retained in the review like any verified count (the review's
--    quantity_source 'verified_count', 20261204020858), never sent before the member's decision. Adding the column with a
--    constant default rewrites no row.
-- 2. Its link to its analysis. An answer named its publication by (job, tenant, affaire, list revision): the publication
--    of the job's sealed list. A manual answer names the list revision that created its poste (the readers find the
--    poste's unit and sections through the answer's list revision: the marks' summary, the review, the send), which is
--    not the one the job sealed. The publication key becomes (job, tenant, affaire), under the same constraint name
--    (the application's readers embed the publication by that name), still deleted with its publication. A reading keeps
--    the guarantee the dropped columns gave: a trigger before insert refuses a reading whose list revision is not its
--    publication's (TAKEOFF_ANSWERS_ORDER_INVALID), as the key refused it; a manual answer's revision holds its item
--    (the entry key, unchanged). Publications and answers are immutable (their triggers), so a check at insert holds.
--    A new unique key (job, tenant, affaire) on the publications is what the new key references; the job is already
--    their primary key.
-- 3. private.takeoff_item_reading_pairs: an item a member added by hand on a job's plan is asked of that job on that
--    plan, as the items of its sealed order are. Every reader of the pairs (the table, its facets, « À décider », the
--    review) then sees the poste on that plan with its manual answer; the send by item reads the poste from the
--    revision its answer names (section 5). A later request that seals a list holding the poste reads it again on that
--    plan: its reading is then the current one, as for any item (the manual answer and its marks stay, as the history
--    of the poste on that plan), and its document says when the hand count it replaced was made (replaces_manual_at).
--    A poste is added only in the plan's current analysis: published, not sent, its copy current, no later analysis.
-- 4. public.create_takeoff_manual_poste: the command, called by the server with the member of the session (service
--    role only). In one transaction: the list revision that adds the poste (public.record_takeoff_list_revision, under
--    the payload the server built, as the « Ajouter un poste » and « Ouvrages repérés » commands do), then its manual
--    answer in the job on the job's plan. Its right is the marks' and the list's writer rule (the affaire's admin or its
--    engineer, in an active tenant: private.takeoff_item_list_writer, the rule edit_takeoff_count_marks applies to the
--    member of the session), read again after its locks. Replayed by its intention key: the same gesture answers the
--    poste and the answer it created, whatever happened since; another gesture under the key is a conflict.
--
-- Concurrency. The worker publishes a job's answers once, in the job's end, under its lease, and a replay compares the
-- arguments it received (never the stored answers): a manual answer is written only in a job whose publication exists,
-- never before it, so it never changes a publication, its replay or its coverage. The worker publishes an item of its
-- sealed list only: the poste, created by this command, is in no list sealed before it, so no publication of a job
-- under way names it (a replay or a later unit of the same request included). Locks, in the takeoff order: the
-- affaire's row (for key share, rank 2, as the marks' edit), the job's row (for share, rank 5, as the marks' edit: the
-- send of its plan, which updates the job, waits for it, or it waits for the send and refuses a plan sent), then the
-- affaire's list key (as every list writer; a launch takes the jobs it names before that key too), then the rows it
-- writes. A worker's end on that job takes the job for update: it never coexists with a manual answer (the job is
-- published); its replay waits for this command's commit, a few milliseconds, and answers what it published.
--
-- What the previous application version sees while this is applied and after: nothing changes in its writes; its
-- readers read the manual answers only once this version creates them.
--
-- Locks of this migration: taken first, in one statement; it waits at most 10 s for the readers under way (a busy table
-- then refuses the migration, nothing applied). Held for the DDL and the key's validation (an index probe per answer)
-- until the commit. Nothing is copied or backfilled.
begin;

-- The answers are read all the time: the lock waits for the readers under way (at most 10 s), then is held for the DDL.
set local lock_timeout = '10s';
-- The bodies are validated when they first run (the database tests run every one), as #447 does.
set local check_function_bodies = off;

lock table public.takeoff_item_answer_publications, public.takeoff_item_answers in access exclusive mode;

-- 1. The origin of an answer, and what a manual answer is.
alter table public.takeoff_item_answers
  add column origin text not null default 'reading' check (origin in ('reading', 'manual')),
  add constraint takeoff_item_answers_manual_rule_check check (origin = 'reading' or (outcome = 'uncertain'
    and quantity is null and candidate_quantity is null and observation_count = 0 and contribution_count = 0
    and pg_catalog.cardinality(unreadable_pages) = 0 and replaces_answer_id is null and not comparison_only
    and reason_code = 'MANUAL_POSTE'));
create index takeoff_item_answers_manual_idx on public.takeoff_item_answers (job_id, plan_logical_id)
  where origin = 'manual';

-- 2. The publication of an answer: its job's.
alter table public.takeoff_item_answer_publications
  add constraint takeoff_item_answer_publications_job_scope_key unique (job_id, tenant_id, project_id);
alter table public.takeoff_item_answers drop constraint takeoff_item_answers_publication_fkey;
alter table public.takeoff_item_answers
  add constraint takeoff_item_answers_publication_fkey foreign key (job_id, tenant_id, project_id)
    references public.takeoff_item_answer_publications (job_id, tenant_id, project_id) on delete cascade;

-- A reading is of the list its publication sealed (the guarantee of the key's former columns).
create function private.check_takeoff_item_answer_revision()
returns trigger language plpgsql set search_path = '' as $$
begin
  if new.origin = 'reading' and not exists (select 1 from public.takeoff_item_answer_publications p
      where p.job_id = new.job_id and p.tenant_id = new.tenant_id and p.project_id = new.project_id
        and p.list_revision_id = new.list_revision_id) then
    raise exception 'TAKEOFF_ANSWERS_ORDER_INVALID' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function private.check_takeoff_item_answer_revision() from public, anon, authenticated, service_role;
create trigger takeoff_item_answers_revision before insert on public.takeoff_item_answers
  for each row execute function private.check_takeoff_item_answer_revision();

-- The document of an answer says a manual one (a reading's is unchanged, its digests and stamps with it).
create or replace function private.takeoff_item_answer_document(p_answer public.takeoff_item_answers)
returns jsonb language sql stable security definer set search_path = '' as $$
  select pg_catalog.jsonb_build_object('answer_id', p_answer.id, 'job_id', p_answer.job_id, 'item_id', p_answer.item_id,
    'list_revision_id', p_answer.list_revision_id, 'plan_file_id', p_answer.plan_file_id,
    'plan_logical_id', p_answer.plan_logical_id, 'plan_generation', p_answer.plan_generation, 'outcome', p_answer.outcome,
    'quantity', p_answer.quantity, 'unit', p_answer.unit, 'candidate_quantity', p_answer.candidate_quantity,
    'candidate_unit', p_answer.candidate_unit, 'searched_pages', p_answer.searched_pages,
    'unreadable_pages', p_answer.unreadable_pages, 'reasons', p_answer.reasons, 'reason_code', p_answer.reason_code,
    'reason_text', p_answer.reasons #>> '{0,text}', 'revision', p_answer.content_sha256,
    'reading_revision', p_answer.reading_revision, 'replaces_answer_id', p_answer.replaces_answer_id,
    'published_at', p_answer.published_at,
    'observations', coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('observation_id', o.id,
        'ordinal', o.ordinal, 'role', o.role, 'source', o.source, 'page', o.page, 'quantity', o.quantity, 'unit', o.unit,
        'measurement_basis', o.measurement_basis, 'evidence', o.evidence, 'confidence', o.confidence, 'method', o.method,
        'chunk_id', o.chunk_id, 'vector_item_id', o.vector_item_id, 'takeoff_item_id', o.takeoff_item_id,
        'occurrence_coverage', o.occurrence_coverage) order by o.ordinal)
      from public.takeoff_item_answer_observations o where o.answer_id = p_answer.id), '[]'::jsonb))
    || case when p_answer.origin = 'manual' then pg_catalog.jsonb_build_object('origin', 'manual') else '{}'::jsonb end
    -- A reading that replaced a member's hand count says when that count was made: the screen tells it, never silently.
    || coalesce((select pg_catalog.jsonb_build_object('replaces_manual_at', replaced.published_at)
      from public.takeoff_item_answers replaced where replaced.id = p_answer.replaces_answer_id and replaced.origin = 'manual'),
      '{}'::jsonb)
$$;

-- 3. The pairs: an item added by hand on a job's plan is asked of that job there.
create or replace function private.takeoff_item_reading_pairs(p_tenant_id uuid, p_project_id uuid, p_plan_logical_id uuid)
returns table (item_id uuid, plan_logical_id uuid, plan_file_id uuid, plan_name text, plan_generation text, job_id uuid,
  unit_state text, reading text, answer_id uuid, outcome text)
language sql stable security definer set search_path = '' as $$
  with asked as (
    select distinct on (e.item_id, p.logical_id) e.item_id, p.logical_id, p.plan_file_id, p.name, p.generation, j.id as job_id,
      private.takeoff_unit_state(j.status::text, j.analysis_outcome, j.error_code, j.started_at) as unit_state
    from public.takeoff_jobs j
    join public.takeoff_launch_requests r on r.id = j.launch_request_id and r.tenant_id = j.tenant_id
      and r.project_id = j.project_id
    cross join lateral private.takeoff_item_answer_plans(r.manifest, private.takeoff_launch_unit(r.manifest, j.launch_unit_key)) p
    cross join lateral (
      select every.item_id from public.takeoff_list_revision_entries every
      where every.revision_id = r.item_list_revision_id
        and not coalesce(r.manifest #> '{order,list}' ? 'asked_item_ids', false)
      union all
      select named.item_id from private.takeoff_request_asked_items(r) named
      where coalesce(r.manifest #> '{order,list}' ? 'asked_item_ids', false)
      union all
      select manual.item_id from public.takeoff_item_answers manual
      where manual.job_id = j.id and manual.origin = 'manual' and manual.plan_logical_id = p.logical_id) e
    where j.tenant_id = p_tenant_id and j.project_id = p_project_id and r.item_list_revision_id is not null
      and p.logical_id is not null and (p_plan_logical_id is null or p.logical_id = p_plan_logical_id)
      and not exists (select 1 from public.takeoff_item_answers comparison
        where comparison.job_id = j.id and comparison.comparison_only)
    order by e.item_id, p.logical_id, j.created_at desc, j.id desc
  )
  select a.item_id, a.logical_id, a.plan_file_id, a.name, a.generation, a.job_id, a.unit_state,
    case when a.unit_state in ('queued', 'running') then 'in_flight' when head.id is not null then 'answered' else 'ended' end,
    head.id, head.outcome
  from asked a
  left join lateral (select h.id, h.outcome from public.takeoff_item_answers h
    where h.tenant_id = p_tenant_id and h.project_id = p_project_id and h.item_id = a.item_id
      and h.plan_logical_id = a.logical_id and not h.comparison_only
    order by h.reading_revision desc limit 1) head on true
$$;

-- Whether an analysis may take a poste added by hand: null when it may, else the refusal's code. It is the plan's current
-- analysis: published, not sent (its job applied or bound to an estimate version, the send's own rule), a reading of the
-- list on one plan (not a comparison reading), its copy of the plan still the current one, and no later analysis of that
-- plan published since, but a re-reading of some items (its order names the items it asks): an analysis queued, running,
-- failed, stopped or ended without publishing never supersedes it. The command applies it under its locks; the screen
-- reads it (public.read_takeoff_manual_poste_allowed) to offer « Nouveau poste » only where the command accepts it.
create function private.takeoff_manual_poste_refusal(p_job public.takeoff_jobs)
returns text language plpgsql stable set search_path = '' as $$
declare
  request public.takeoff_launch_requests%rowtype;
  plan record;
begin
  if p_job.id is null then
    return 'TAKEOFF_MANUAL_POSTE_JOB_NOT_FOUND';
  end if;
  if p_job.status::text = 'applied' or p_job.estimate_version_id is not null then
    return 'TAKEOFF_MANUAL_POSTE_PLAN_SENT';
  end if;
  if not exists (select 1 from public.takeoff_item_answer_publications p where p.job_id = p_job.id) then
    return 'TAKEOFF_MANUAL_POSTE_NOT_PUBLISHED';
  end if;
  if exists (select 1 from public.takeoff_item_answers c where c.job_id = p_job.id and c.comparison_only) then
    return 'TAKEOFF_MANUAL_POSTE_JOB_NOT_FOUND';
  end if;
  select r.* into request from public.takeoff_launch_requests r
  where r.id = p_job.launch_request_id and r.tenant_id = p_job.tenant_id and r.project_id = p_job.project_id;
  select x.* into plan from private.takeoff_item_answer_plans(request.manifest,
    private.takeoff_launch_unit(request.manifest, p_job.launch_unit_key)) x
  where x.logical_id is not null order by x.logical_id limit 1;
  if plan.logical_id is null or (select count(*) from private.takeoff_item_answer_plans(request.manifest,
      private.takeoff_launch_unit(request.manifest, p_job.launch_unit_key))) <> 1 then
    return 'TAKEOFF_MANUAL_POSTE_JOB_NOT_FOUND';
  end if;
  if not exists (select 1 from private.resolve_takeoff_plan_location_source(p_job.tenant_id, p_job.project_id, plan.plan_file_id) f
      where f.current_copy and f.source_id = plan.logical_id)
    or exists (select 1 from public.takeoff_jobs later
      join public.takeoff_item_answer_publications published on published.job_id = later.id
      join public.takeoff_launch_requests r on r.id = later.launch_request_id and r.tenant_id = later.tenant_id
        and r.project_id = later.project_id
      cross join lateral private.takeoff_item_answer_plans(r.manifest, private.takeoff_launch_unit(r.manifest, later.launch_unit_key)) p
      where later.tenant_id = p_job.tenant_id and later.project_id = p_job.project_id and later.id <> p_job.id
        and p.logical_id = plan.logical_id
        and not coalesce(r.manifest #> '{order,list}' ? 'asked_item_ids', false)
        and (later.created_at, later.id) > (p_job.created_at, p_job.id)
        and not exists (select 1 from public.takeoff_item_answers c where c.job_id = later.id and c.comparison_only)) then
    return 'TAKEOFF_MANUAL_POSTE_SUPERSEDED';
  end if;
  return null;
end;
$$;
revoke all on function private.takeoff_manual_poste_refusal(public.takeoff_jobs) from public, anon, authenticated, service_role;

-- For the screen: whether the member of the session may add a poste on this analysis now (the command's own right,
-- private.takeoff_item_list_writer, and the rule above). Nothing is written; the command checks both again under its locks.
create function public.read_takeoff_manual_poste_allowed(p_tenant_id uuid, p_project_id uuid, p_job_id uuid)
returns boolean language sql stable security definer set search_path = '' as $$
  select (select auth.uid()) is not null and p_tenant_id = (select public.current_tenant_id())
    and coalesce(private.takeoff_item_list_writer(p_tenant_id, p_project_id, (select auth.uid())), false)
    and private.takeoff_manual_poste_refusal((select j from public.takeoff_jobs j
      where j.id = p_job_id and j.tenant_id = p_tenant_id and j.project_id = p_project_id)) is null
$$;
revoke all on function public.read_takeoff_manual_poste_allowed(uuid, uuid, uuid) from public, anon, service_role;
grant execute on function public.read_takeoff_manual_poste_allowed(uuid, uuid, uuid) to authenticated;

-- 4. The command. p_entries: the revision that adds the poste, as the server built it (every entry of the latest
--    revision kept whole, the poste's entry added: origin manual, a count unit, no reference quantity); p_item_id: the
--    poste's identity in it; p_gesture_sha256: the digest of the member's gesture (designation, unit, section, plan).
--    Answers the poste, its manual answer, the list revision and whether it is a replay.
--    Refuses: TAKEOFF_ITEM_LIST_FORBIDDEN (not a writer of the affaire's list and marks), TAKEOFF_MANUAL_POSTE_INVALID
--    (a malformed command or payload), TAKEOFF_MANUAL_POSTE_JOB_NOT_FOUND (no such analysis in the affaire, or one that
--    reads no list on a plan), TAKEOFF_MANUAL_POSTE_NOT_PUBLISHED (the analysis has not published its postes yet),
--    TAKEOFF_MANUAL_POSTE_PLAN_SENT (the plan is already sent to an estimate), TAKEOFF_MANUAL_POSTE_SUPERSEDED (not the
--    plan's current analysis: a later one, or a copy replaced), TAKEOFF_MANUAL_POSTE_UNIT (not a count
--    unit), TAKEOFF_ITEM_LIST_STALE (the list moved since it was read), TAKEOFF_ITEM_LIST_INTENT_CONFLICT (another
--    gesture under the key).
create function public.create_takeoff_manual_poste(p_tenant_id uuid, p_project_id uuid, p_actor uuid, p_job_id uuid,
  p_expected_revision integer, p_intent_key uuid, p_gesture_sha256 text, p_item_id uuid, p_entries jsonb)
returns table (item_id uuid, answer_id uuid, revision_id uuid, revision integer, replayed boolean)
language plpgsql security definer set search_path = '' as $$
#variable_conflict use_column
declare
  gesture text;
  job public.takeoff_jobs%rowtype;
  publication public.takeoff_item_answer_publications%rowtype;
  request public.takeoff_launch_requests%rowtype;
  previous public.takeoff_list_revisions%rowtype;
  existing public.takeoff_list_revisions%rowtype;
  plan record;
  receipt record;
  entry public.takeoff_list_revision_entries%rowtype;
  stored public.takeoff_item_answers%rowtype;
  new_answer uuid := pg_catalog.gen_random_uuid();
  reasons jsonb := pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'MANUAL_POSTE', 'by', 'member',
    'text', 'Poste ajouté à la main sur ce plan : ses repères donnent sa quantité.'));
begin
  if p_tenant_id is null or p_project_id is null or p_actor is null or p_job_id is null or p_intent_key is null
    or p_item_id is null or p_expected_revision is null or p_expected_revision < 1
    or coalesce(p_gesture_sha256, '') !~ '^[0-9a-f]{64}$' or pg_catalog.jsonb_typeof(p_entries) is distinct from 'array' then
    raise exception 'TAKEOFF_MANUAL_POSTE_INVALID' using errcode = '22023';
  end if;
  -- The gesture as recorded: the member's, on this analysis.
  gesture := private.takeoff_sha256(pg_catalog.jsonb_build_array('manual_poste', p_actor, p_job_id, p_gesture_sha256));

  -- Locks, in the takeoff order: the affaire (key share), the job (share), the list's key; the right after the waits.
  perform 1 from public.estimate_projects p where p.id = p_project_id and p.tenant_id = p_tenant_id for key share;
  if not found then
    raise exception 'TAKEOFF_ITEM_LIST_FORBIDDEN' using errcode = '42501';
  end if;
  select j.* into job from public.takeoff_jobs j
  where j.id = p_job_id and j.tenant_id = p_tenant_id and j.project_id = p_project_id for share;
  perform private.lock_takeoff_find_writer(p_tenant_id, p_project_id, p_actor);

  -- The same intention again: the poste and the answer it created, whatever happened since.
  select r.* into existing from public.takeoff_list_revisions r
  where r.tenant_id = p_tenant_id and r.project_id = p_project_id and r.intent_key = p_intent_key;
  if found then
    select a.* into stored from public.takeoff_item_answers a
    join public.takeoff_list_items i on i.id = a.item_id and i.tenant_id = a.tenant_id and i.project_id = a.project_id
    where a.tenant_id = p_tenant_id and a.project_id = p_project_id and a.job_id = p_job_id and a.origin = 'manual'
      and i.created_in_revision = existing.revision;
    if existing.gesture_sha256 is distinct from gesture or stored.id is null then
      raise exception 'TAKEOFF_ITEM_LIST_INTENT_CONFLICT' using errcode = '23505';
    end if;
    return query select stored.item_id, stored.id, existing.id, existing.revision, true;
    return;
  end if;

  -- The plan's current analysis only (private.takeoff_manual_poste_refusal, the rule the screen reads too).
  case private.takeoff_manual_poste_refusal(job)
    when 'TAKEOFF_MANUAL_POSTE_JOB_NOT_FOUND' then
      raise exception 'TAKEOFF_MANUAL_POSTE_JOB_NOT_FOUND' using errcode = 'P0002';
    when 'TAKEOFF_MANUAL_POSTE_PLAN_SENT' then
      raise exception 'TAKEOFF_MANUAL_POSTE_PLAN_SENT' using errcode = '55000';
    when 'TAKEOFF_MANUAL_POSTE_NOT_PUBLISHED' then
      raise exception 'TAKEOFF_MANUAL_POSTE_NOT_PUBLISHED' using errcode = '55000';
    when 'TAKEOFF_MANUAL_POSTE_SUPERSEDED' then
      raise exception 'TAKEOFF_MANUAL_POSTE_SUPERSEDED' using errcode = '55000';
    else null;
  end case;
  select p.* into publication from public.takeoff_item_answer_publications p where p.job_id = job.id;
  select r.* into request from public.takeoff_launch_requests r
  where r.id = job.launch_request_id and r.tenant_id = job.tenant_id and r.project_id = job.project_id;
  select x.* into plan from private.takeoff_item_answer_plans(request.manifest,
    private.takeoff_launch_unit(request.manifest, job.launch_unit_key)) x
  where x.logical_id is not null order by x.logical_id limit 1;

  -- The revision that adds the poste, on the revision the server read.
  select r.* into previous from public.takeoff_list_revisions r
  where r.tenant_id = p_tenant_id and r.project_id = p_project_id and r.revision = p_expected_revision;
  if not found then
    raise exception 'TAKEOFF_ITEM_LIST_STALE' using errcode = '40001';
  end if;
  select * into receipt from public.record_takeoff_list_revision(p_tenant_id, p_project_id, p_actor, p_expected_revision,
    p_intent_key, gesture, 'item_added', previous.sources, p_entries);
  -- Exactly one poste added, the one named, by hand; every entry of the revision read kept whole.
  select e.* into entry from public.takeoff_list_revision_entries e
  where e.revision_id = receipt.revision_id and e.item_id = p_item_id;
  if receipt.replayed or entry.item_id is null
    or (select count(*) from public.takeoff_list_items i where i.tenant_id = p_tenant_id and i.project_id = p_project_id
        and i.created_in_revision = receipt.revision) <> 1
    or not exists (select 1 from public.takeoff_list_items i where i.id = p_item_id and i.tenant_id = p_tenant_id
        and i.project_id = p_project_id and i.created_in_revision = receipt.revision and i.origin_kind = 'manual')
    or pg_catalog.jsonb_array_length(p_entries) <> previous.item_count + 1
    or exists (select 1 from public.takeoff_list_revision_entries old where old.revision_id = previous.id
      and not exists (select 1 from public.takeoff_list_revision_entries e where e.revision_id = receipt.revision_id
        and e.item_id = old.item_id and (to_jsonb(e) - array['revision_id', 'position'])
          = (to_jsonb(old) - array['revision_id', 'position'])))
    or entry.reference_quantity is not null then
    raise exception 'TAKEOFF_MANUAL_POSTE_INVALID' using errcode = '22023';
  end if;
  if not private.takeoff_count_unit_counts(entry.expected_unit) then
    raise exception 'TAKEOFF_MANUAL_POSTE_UNIT' using errcode = '22023';
  end if;

  -- Its answer in the job, on the job's plan, over the pages the analysis read there.
  insert into public.takeoff_item_answers (id, tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id,
    plan_logical_id, plan_generation, plan_content_sha256, outcome, quantity, unit, candidate_quantity, candidate_unit,
    searched_pages, unreadable_pages, reasons, reason_code, observation_count, contribution_count, replaces_answer_id,
    reading_revision, comparison_only, origin, content_sha256)
  select new_answer, p_tenant_id, p_project_id, job.id, receipt.revision_id, p_item_id, plan.plan_file_id, plan.logical_id,
    plan.generation, plan.content_sha256, 'uncertain', null, null, null, null, publication.pages, '{}'::integer[], reasons,
    'MANUAL_POSTE', 0, 0, null,
    coalesce((select max(h.reading_revision) from public.takeoff_item_answers h where h.tenant_id = p_tenant_id
      and h.project_id = p_project_id and h.item_id = p_item_id and h.plan_logical_id = plan.logical_id), 0) + 1,
    false, 'manual',
    private.takeoff_sha256(pg_catalog.jsonb_build_object('origin', 'manual', 'actor', p_actor, 'item_id', p_item_id,
      'plan_file_id', plan.plan_file_id, 'plan_logical_id', plan.logical_id, 'plan_generation', plan.generation,
      'plan_content_sha256', plan.content_sha256, 'outcome', 'uncertain', 'searched_pages', publication.pages,
      'reasons', reasons, 'observations', '[]'::jsonb));
  return query select p_item_id, new_answer, receipt.revision_id, receipt.revision, false;
end;
$$;
revoke all on function public.create_takeoff_manual_poste(uuid, uuid, uuid, uuid, integer, uuid, text, uuid, jsonb)
  from public, anon, authenticated;
grant execute on function public.create_takeoff_manual_poste(uuid, uuid, uuid, uuid, integer, uuid, text, uuid, jsonb)
  to service_role;

-- 5. The send by item of a plan whose analysis holds a manual answer. The send reads each item of the plan from the
--    list revision its answer names: the sealed one for a reading, the one that created the poste for a manual answer
--    (the server's facts and preview do the same). The writer, private.apply_takeoff_item_send_plan, read a target's
--    entry, a part left out and a section's title in the sealed revision only: a manual poste sent or left out was then
--    refused as an item changed. Its four lookups now go through the two functions below (a section title: the
--    sealed list's, or a manual poste's own entry's); for a plan without a manual
--    answer they give the sealed revision, as before. Its body is changed in place, each anchor found exactly once on
--    the current catalog, as 20261206201400 does.
create function private.takeoff_item_send_entry_revision(p_job_id uuid, p_item_id uuid, p_sealed uuid)
returns uuid language sql stable set search_path = '' as $$
  select coalesce((select a.list_revision_id from public.takeoff_item_answers a
    where a.job_id = p_job_id and a.item_id = p_item_id and a.origin = 'manual' limit 1), p_sealed)
$$;
revoke all on function private.takeoff_item_send_entry_revision(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- A section title the plan names is one of the sealed list's, or of a manual poste's own entry (never another entry of
-- the revision that created it).
create function private.takeoff_item_send_section_listed(p_job_id uuid, p_sealed uuid, p_title text)
returns boolean language sql stable set search_path = '' as $$
  select exists (select 1 from public.takeoff_list_revision_entries entry
      cross join lateral pg_catalog.jsonb_array_elements(entry.sections) listed(value)
      where entry.revision_id = p_sealed and listed.value ->> 'title' = p_title)
    or exists (select 1 from public.takeoff_item_answers a
      join public.takeoff_list_revision_entries entry on entry.revision_id = a.list_revision_id and entry.item_id = a.item_id
      cross join lateral pg_catalog.jsonb_array_elements(entry.sections) listed(value)
      where a.job_id = p_job_id and a.origin = 'manual' and listed.value ->> 'title' = p_title)
$$;
revoke all on function private.takeoff_item_send_section_listed(uuid, uuid, text) from public, anon, authenticated, service_role;

do $migration$
declare
  change record;
  body text;
  writer regprocedure := 'private.apply_takeoff_item_send_plan(uuid,uuid,boolean,jsonb,uuid,jsonb,boolean)'::regprocedure;
begin
  body := pg_catalog.pg_get_functiondef(writer);
  for change in select * from (values
    ($a$li.revision_id=launch.item_list_revision_id and li.item_id=items.id$a$,
      $r$li.revision_id=private.takeoff_item_send_entry_revision(target_job_id,items.id,launch.item_list_revision_id) and li.item_id=items.id$r$),
    ($a$li.revision_id = launch.item_list_revision_id$a$,
      $r$li.revision_id = private.takeoff_item_send_entry_revision(target_job_id, (o.part ->> 'item_id')::uuid, launch.item_list_revision_id)$r$),
    ($a$where entry.revision_id = launch.item_list_revision_id and entry.item_id = (target ->> 'item_id')::uuid;$a$,
      $r$where entry.revision_id = private.takeoff_item_send_entry_revision(target_job_id, (target ->> 'item_id')::uuid, launch.item_list_revision_id) and entry.item_id = (target ->> 'item_id')::uuid;$r$),
    ($a$not exists (select 1 from public.takeoff_list_revision_entries as entry
          cross join lateral pg_catalog.jsonb_array_elements(entry.sections) as listed(value)
          where entry.revision_id = launch.item_list_revision_id and listed.value ->> 'title' = section ->> 'title')$a$,
      $r$not private.takeoff_item_send_section_listed(target_job_id, launch.item_list_revision_id, section ->> 'title')$r$)
  ) as patches(anchor, replacement) loop
    if (pg_catalog.length(body) - pg_catalog.length(pg_catalog.replace(body, change.anchor, ''))) / pg_catalog.length(change.anchor) <> 1 then
      raise exception 'Unexpected send writer anchor: %', change.anchor;
    end if;
    body := pg_catalog.replace(body, change.anchor, change.replacement);
  end loop;
  execute body;
end;
$migration$;

commit;
