-- Where a counted reading found what it counted (owner decision of 2026-12-08): the free label locator's proposals.
--
-- The worker locates, on the observation's own page of a vector PDF, the text an observation of a counted poste cites
-- (« WC », « LAVABO »), without any model call (src/lib/takeoff/count-mark-labels.ts). Each occurrence is a machine mark
-- proposal of method label_text, state proposed, linked to its observation. Nothing here gives a quantity: a proposal
-- feeds the marks' summary only once a member retains it, and an answer's own quantity is the reading's.
--
-- 1. private.takeoff_count_mark_labels_only: whether a generation holds only such proposals (method label_text, state
--    proposed, each with its observation's ordinal), within the publication's bounds.
-- 2. public.publish_takeoff_item_answers: a job without a confirmed count-mark schedule may now carry a generation made
--    only of label proposals (no paid reader ran, so no coverage). Anything else without the schedule is still refused
--    (TAKEOFF_MARKS_NOT_REQUESTED), and a job with the schedule is checked as before (its tiles, its frames). A label-only
--    generation never refuses the answers: a page of evidence already recorded keeps its frame, and what the marks'
--    command refuses as malformed or foreign is left out, the result saying so in its warnings; label proposals sent
--    with a paid generation are retried without it the same way. Published by the existing command (generation 1): an answer
--    no gesture touched takes the proposals as proposed marks; an answer already changed keeps its marks and the
--    proposals wait unattributed.
-- 3. public.locate_takeoff_answer_count_marks: the same proposals for an answer read before this change, asked by an
--    operator of the affaire (an administrator, or the engineer who owns it) through the server: once per answer (an
--    answer that already has label proposals is answered as it is, nothing written), on a current, measured answer of a
--    poste counted in pieces whose plan is not sent, with the same rule for an answer already changed or decided: its
--    marks revision never moves, so an acceptance taken at it stands (private.takeoff_item_decision_effective). The
--    publication's answers are new rows, with no decision yet: the rule there is the existing one.
--
-- Locks: the affaire for key share, then the answer for key share, then its marks state for update, then its pages of
-- evidence, as the marks' commands take them. Nothing is backfilled.
begin;

set local lock_timeout = '5s';

create function private.takeoff_count_mark_labels_only(p_generation jsonb)
returns boolean language plpgsql immutable set search_path = '' as $$
begin
  if pg_catalog.jsonb_typeof(p_generation) is distinct from 'object'
    or (p_generation - array['pages', 'marks']) <> '{}'::jsonb
    or pg_catalog.jsonb_typeof(p_generation -> 'pages') is distinct from 'array'
    or pg_catalog.jsonb_typeof(p_generation -> 'marks') is distinct from 'array'
    or pg_catalog.jsonb_array_length(p_generation -> 'pages') > 2000
    or pg_catalog.jsonb_array_length(p_generation -> 'marks') > 20000
    or pg_catalog.octet_length(p_generation::text) > 16777216
    or exists (select 1 from pg_catalog.jsonb_array_elements(p_generation -> 'marks') m(value)
      where case when pg_catalog.jsonb_typeof(m.value) = 'object' and pg_catalog.jsonb_typeof(m.value -> 'proposals') = 'array'
        then pg_catalog.jsonb_array_length(m.value -> 'proposals') = 0 else true end) then
    return false;
  end if;
  return not exists (select 1 from pg_catalog.jsonb_array_elements(p_generation -> 'marks') m(value)
      cross join lateral pg_catalog.jsonb_array_elements(m.value -> 'proposals') p(value)
      where pg_catalog.jsonb_typeof(p.value) is distinct from 'object'
        or p.value ->> 'method' is distinct from 'label_text'
        or p.value ->> 'state' is distinct from 'proposed'
        or pg_catalog.jsonb_typeof(p.value -> 'observation_ordinal') is distinct from 'number')
    and not exists (select 1 from pg_catalog.jsonb_array_elements(p_generation -> 'marks') m(value)
      group by m.value -> 'page' having count(*) > 5000);
end;
$$;
revoke all on function private.takeoff_count_mark_labels_only(jsonb) from public, anon, authenticated, service_role;

create or replace function public.publish_takeoff_item_answers(
  p_job_id uuid, p_lease_token uuid, p_completed_at timestamptz, p_model text, p_prompt_version text, p_exchange jsonb,
  p_unit_pages integer[], p_answers jsonb, p_findings jsonb, p_result jsonb, p_items jsonb, p_vector jsonb default null
)
returns table (result_id uuid, replayed boolean, answer_count integer)
language plpgsql security definer set search_path = '' as $$
declare
  job public.takeoff_jobs%rowtype;
  request public.takeoff_launch_requests%rowtype;
  published public.takeoff_item_answer_publications%rowtype;
  plan record;
  unit jsonb;
  digest text;
  attempt text;
  refusal text;
  new_result uuid;
  written integer;
  linked integer;
  kept public.takeoff_item_answers%rowtype;
  beside boolean := false;
  generation jsonb := p_result -> 'count_mark_generation';
  coverage jsonb := p_result #> '{provider_meta,count_marks}';
  schedule jsonb;
  labels_only boolean := false;
  label_pages jsonb;
  labels_left_out boolean := false;
  paid_marks jsonb;
begin
  if p_job_id is null or p_lease_token is null or p_completed_at is null
    or pg_catalog.jsonb_typeof(p_exchange) is distinct from 'object'
    or (p_exchange - array['schema_version', 'prompt_version']) <> '{}'::jsonb
    or coalesce(p_exchange ->> 'schema_version', '') !~ '^[a-z0-9][a-z0-9._-]{0,31}$'
    or coalesce(pg_catalog.char_length(p_prompt_version), 0) not between 1 and 64
    or p_exchange ->> 'prompt_version' is distinct from p_prompt_version
    or pg_catalog.jsonb_typeof(p_answers) is distinct from 'array' or pg_catalog.jsonb_typeof(p_items) is distinct from 'array'
    or pg_catalog.jsonb_typeof(p_findings) is distinct from 'array' or pg_catalog.jsonb_typeof(p_result) is distinct from 'object'
    or pg_catalog.jsonb_typeof(coalesce(p_result -> 'warnings', '[]'::jsonb)) is distinct from 'array'
    or (p_vector is not null and pg_catalog.jsonb_typeof(p_vector) is distinct from 'object')
    or pg_catalog.octet_length(p_answers::text) > 8388608 then
    raise exception 'TAKEOFF_ANSWERS_INVALID' using errcode = '22023';
  end if;
  -- The marks publisher locks the affaire before the job. Take that same lock first when
  -- the two publications share a transaction. A legacy completion takes no extra lock.
  if generation is not null then
    perform 1 from public.estimate_projects p join public.takeoff_jobs j
      on j.project_id = p.id and j.tenant_id = p.tenant_id where j.id = p_job_id for key share of p;
  end if;
  -- Every argument, as the database received it (a replay sends the same values); the completion time as an instant.
  digest := private.takeoff_sha256(pg_catalog.jsonb_build_object('completed_at', extract(epoch from p_completed_at),
    'model', p_model, 'prompt_version', p_prompt_version, 'exchange', p_exchange, 'unit_pages', p_unit_pages,
    'answers', p_answers, 'findings', p_findings, 'result', p_result, 'items', p_items, 'vector', p_vector));
  attempt := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_lease_token::text, 'UTF8')), 'hex');

  select j.* into job from public.takeoff_jobs j where j.id = p_job_id for update;
  if not found then
    raise exception 'TAKEOFF_ANSWERS_LEASE_INVALID' using errcode = '55000';
  end if;
  select p.* into published from public.takeoff_item_answer_publications p where p.job_id = p_job_id;
  if found then
    if published.attempt_sha256 is distinct from attempt then
      raise exception 'TAKEOFF_ANSWERS_LEASE_INVALID' using errcode = '55000';
    end if;
    if published.content_sha256 is distinct from digest then
      raise exception 'TAKEOFF_ANSWERS_ALREADY_PUBLISHED' using errcode = '23505';
    end if;
    return query select published.result_id, true, published.answer_count;
    return;
  end if;
  if job.status is distinct from 'processing' or job.execution_provider is distinct from 'chatgpt_local'
    or job.processing_lease_token is distinct from p_lease_token
    or not (job.processing_lease_expires_at > pg_catalog.clock_timestamp()) then
    raise exception 'TAKEOFF_ANSWERS_LEASE_INVALID' using errcode = '55000';
  end if;

  schedule := private.takeoff_confirmed_count_mark_schedule(job);
  if schedule is not null then
    if jsonb_typeof(generation) is distinct from 'object'
      or generation - array['pages','marks'] <> '{}'::jsonb
      or jsonb_typeof(generation -> 'marks') is distinct from 'array'
      or jsonb_typeof(generation -> 'pages') is distinct from 'array'
      or jsonb_array_length(generation -> 'pages') > 6
      or exists (select 1 from jsonb_array_elements(generation -> 'pages') f
        where not coalesce((job.preparation_snapshot -> 'remeasure_count_mark_frames') @> jsonb_build_array(f),false))
      or jsonb_array_length(generation -> 'marks') > 20000
      or octet_length(generation::text) > 16777216
      or exists (select 1 from jsonb_array_elements(generation -> 'marks') m group by m -> 'page' having count(*) > 5000)
      or jsonb_typeof(coverage) is distinct from 'array'
      or jsonb_array_length(coverage) <> jsonb_array_length(schedule -> 'pages')
      or exists (select 1 from jsonb_array_elements(coverage) with ordinality c(sheet,n)
        join jsonb_array_elements(schedule -> 'pages') with ordinality s(sheet,n) using (n)
        where jsonb_typeof(c.sheet) is distinct from 'object'
          or c.sheet - array['page','vector_state','tiles','limited'] <> '{}'::jsonb
          or c.sheet -> 'page' is distinct from s.sheet -> 'page'
          or coalesce(c.sheet ->> 'vector_state','') not in ('read','no_layer','failed','not_read')
          or jsonb_typeof(c.sheet -> 'limited') is distinct from 'boolean'
          or case when jsonb_typeof(c.sheet -> 'tiles') = 'array' then
            jsonb_array_length(c.sheet -> 'tiles') <> case when (s.sheet ->> 'width_points')::numeric > 700 then 6 else 4 end
            or exists (select 1 from jsonb_array_elements_text(c.sheet -> 'tiles') t(status)
              where coalesce(t.status,'') not in ('read','truncated','failed','not_read','unknown'))
          else true end) then
      raise exception 'TAKEOFF_MARKS_COVERAGE_INVALID' using errcode = '22023';
    end if;
    if exists (
      select 1 from jsonb_array_elements(coverage) c(sheet)
      cross join lateral jsonb_array_elements_text(c.sheet -> 'tiles') with ordinality t(status,ordinal)
      left join private.takeoff_count_mark_tile_attempts(job, p_lease_token) u
        on u.call_key = 'tile:' || (c.sheet ->> 'page') || ':' || t.ordinal::text
      where t.status is distinct from private.takeoff_count_mark_tile_status(u.state,t.status)
        -- A recovery can stop before reaching an earlier tile, but cannot publish it as newly read.
        and not (u.state is not distinct from 'previous' and t.status = 'not_read')
    ) or exists (
      select 1 from jsonb_array_elements(generation -> 'marks') m(mark)
      cross join lateral jsonb_array_elements(m.mark -> 'proposals') p(source)
      where p.source ->> 'method' = 'tile' and not exists (
        select 1 from jsonb_array_elements(coverage) c(sheet)
        cross join lateral jsonb_array_elements_text(c.sheet -> 'tiles') with ordinality t(status,ordinal)
        where c.sheet -> 'page' = m.mark -> 'page' and t.status = 'read'
          and p.source ->> 'source_ref' = 'tile:' || t.ordinal::text)
    ) then
      raise exception 'TAKEOFF_MARKS_COVERAGE_INVALID' using errcode = '22023';
    end if;
  elsif coverage is not null
    or (generation is not null and not coalesce(private.takeoff_count_mark_labels_only(generation), false)) then
    -- Without the member's confirmed schedule, only the free label proposals may be published (no paid reader ran).
    raise exception 'TAKEOFF_MARKS_NOT_REQUESTED' using errcode = '22023';
  else
    labels_only := generation is not null;
  end if;
  -- The request's manifest and sealed list are written once, at its admission: read without a lock for the checks, which
  -- then do not hold the request's row.
  select r.* into request from public.takeoff_launch_requests r
  where r.id = job.launch_request_id and r.tenant_id = job.tenant_id and r.project_id = job.project_id;
  unit := case when found then private.takeoff_launch_unit(request.manifest, job.launch_unit_key) end;
  if request.item_list_revision_id is null or unit is null then
    raise exception 'TAKEOFF_ANSWERS_ORDER_INVALID' using errcode = '22023';
  end if;
  refusal := private.takeoff_item_answers_refusal(request, unit, p_unit_pages, p_items, p_answers, p_findings, p_vector);
  if refusal is not null then
    raise exception '%', refusal using errcode = '22023';
  end if;
  -- The request's row, as the job's end takes it anyway (its settlement), before anything is written.
  perform 1 from public.takeoff_launch_requests r where r.id = request.id for update;
  select * into plan from private.takeoff_item_answer_plans(request.manifest, unit);

  new_result := public.finalize_local_takeoff_result(p_job_id, job.tenant_id, p_lease_token, p_completed_at, p_model,
    p_prompt_version, p_result, p_items, p_vector);
  if new_result is null then
    raise exception 'TAKEOFF_ANSWERS_LEASE_INVALID' using errcode = '55000';
  end if;
  if job.preparation_snapshot ? 'remeasure_page' then
    -- Once the job, request and settlement locks are held, lock the earlier
    -- answer’s marks revision. An edit that committed while the worker read is kept.
    select a.* into kept from public.takeoff_item_answers a
      where a.tenant_id = job.tenant_id and a.project_id = job.project_id and a.item_id = (p_answers #>> '{0,item_id}')::uuid
        and a.plan_logical_id = (request.manifest #>> '{plans,0,logical_id}')::uuid and not a.comparison_only
      order by a.reading_revision desc limit 1;
    if found then
      beside := private.lock_takeoff_count_marks_revision(kept.id) is distinct from
          (job.preparation_snapshot ->> 'remeasure_marks_revision')::integer
        or (job.preparation_snapshot ->> 'remeasure_page' is not null and
          (private.takeoff_count_answer_scope(kept) is distinct from p_unit_pages
            or kept.plan_content_sha256 is distinct from request.manifest #>> '{plans,0,content_sha256}'));
    end if;
  end if;
  -- That end keeps a failed vector reading to itself: an observation never names a row it did not write.
  if exists (select 1 from private.takeoff_item_answers_parsed(p_answers) a
      cross join lateral pg_catalog.jsonb_array_elements(a.observations) o(value)
      where o.value ->> 'source' = 'vector' and not exists (select 1 from public.takeoff_items i
        where i.id = (o.value ->> 'vector_key')::uuid and i.job_id = p_job_id and i.result_id = new_result and i.is_excluded)) then
    raise exception 'TAKEOFF_ANSWERS_VECTOR_ROWS_INVALID' using errcode = '22023';
  end if;
  -- A contribution is counted only if its row is: read as that end stored it (its typed columns, its insert triggers,
  -- the hypothesis rule among them), never as the worker sent it. A row stored excluded is a measure nobody counts.
  if exists (select 1 from private.takeoff_item_answers_parsed(p_answers) a
      cross join lateral pg_catalog.jsonb_array_elements(a.observations) o(value)
      where o.value ->> 'role' = 'contribution' and not exists (select 1 from public.takeoff_items i
        where i.id = (o.value ->> 'takeoff_item_id')::uuid and i.job_id = p_job_id and i.result_id = new_result
          and not i.is_excluded)) then
    raise exception 'TAKEOFF_ANSWERS_OBSERVATION_INVALID' using errcode = '22023';
  end if;

  insert into public.takeoff_item_answer_publications (job_id, tenant_id, project_id, launch_request_id, launch_unit_key,
    list_revision_id, result_id, exchange_version, prompt_version, pages, answer_count, unlisted_findings, content_sha256,
    attempt_sha256)
  values (job.id, job.tenant_id, job.project_id, request.id, job.launch_unit_key, request.item_list_revision_id, new_result,
    p_exchange ->> 'schema_version', p_prompt_version, plan.pages, pg_catalog.jsonb_array_length(p_answers),
    coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('page', (f.value ->> 'page')::numeric::integer,
        'designation', f.value ->> 'designation', 'evidence', f.value ->> 'evidence', 'chunk_id', f.value ->> 'chunk_id')
        order by f.position)
      from pg_catalog.jsonb_array_elements(p_findings) with ordinality f(value, position)), '[]'::jsonb),
    digest, attempt);

  -- Each answer with its observations as given (a contribution names the row the result just wrote, a vector one the
  -- vector reading's row), its digest, and the latest earlier reading of its item on its plan in the affaire, which it
  -- replaces.
  with parsed as materialized (
    select a.*, pg_catalog.gen_random_uuid() as answer_id from private.takeoff_item_answers_parsed(p_answers) a
  ), observations as materialized (
    select a.answer_id, o.position::integer as ordinal, o.value ->> 'role' as role, o.value ->> 'source' as source,
      (o.value ->> 'page')::numeric::integer as page, (o.value ->> 'quantity')::numeric as quantity, o.value ->> 'unit' as unit,
      o.value ->> 'measurement_basis' as measurement_basis, o.value ->> 'evidence' as evidence,
      (o.value ->> 'confidence')::numeric as confidence, o.value ->> 'method' as method, o.value ->> 'chunk_id' as chunk_id,
      (o.value ->> 'vector_key')::uuid as vector_item_id, (o.value ->> 'takeoff_item_id')::uuid as takeoff_item_id
    from parsed a
    cross join lateral pg_catalog.jsonb_array_elements(a.observations) with ordinality o(value, position)
  ), answers as materialized (
    select a.*, case when beside then null when previous.comparison_only then
        (select h.id from public.takeoff_item_answers h where h.tenant_id = job.tenant_id and h.project_id = job.project_id
          and h.item_id = a.item_id and h.plan_logical_id = plan.logical_id and not h.comparison_only
          order by h.reading_revision desc limit 1) else previous.id end as replaces_answer_id, coalesce(previous.reading_revision, 0) + 1 as reading_revision,
      (select count(*) from observations o where o.answer_id = a.answer_id)::integer as observation_count,
      (select count(*) from observations o where o.answer_id = a.answer_id and o.role = 'contribution')::integer
        as contribution_count,
      coalesce((select pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('ordinal', o.ordinal, 'role', o.role,
          'source', o.source, 'page', o.page, 'quantity', o.quantity, 'unit', o.unit, 'measurement_basis', o.measurement_basis,
          'evidence', o.evidence, 'confidence', o.confidence, 'method', o.method, 'chunk_id', o.chunk_id,
          'vector_item_id', o.vector_item_id, 'takeoff_item_id', o.takeoff_item_id, 'occurrence_coverage', 'page_total')
          order by o.ordinal)
        from observations o where o.answer_id = a.answer_id), '[]'::jsonb) as observation_document
    from parsed a
    left join lateral (select h.id, h.reading_revision, h.comparison_only from public.takeoff_item_answers h
      where h.tenant_id = job.tenant_id and h.project_id = job.project_id and h.item_id = a.item_id
        and h.plan_logical_id = plan.logical_id
      order by h.reading_revision desc limit 1) previous on true
  ), inserted as (
    insert into public.takeoff_item_answers (id, tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id,
      plan_logical_id, plan_generation, plan_content_sha256, outcome, quantity, unit, candidate_quantity, candidate_unit,
      searched_pages, unreadable_pages, reasons, reason_code, observation_count, contribution_count, replaces_answer_id,
      reading_revision, comparison_only, content_sha256)
    select a.answer_id, job.tenant_id, job.project_id, job.id, request.item_list_revision_id, a.item_id, plan.plan_file_id,
      plan.logical_id, plan.generation, plan.content_sha256, a.outcome, a.quantity, a.unit, a.candidate_quantity,
      a.candidate_unit, a.searched_pages, a.unreadable_pages, a.reasons, a.reasons #>> '{0,code}', a.observation_count,
      a.contribution_count, a.replaces_answer_id, a.reading_revision, beside,
      private.takeoff_sha256(pg_catalog.jsonb_build_object('item_id', a.item_id, 'plan_file_id', plan.plan_file_id,
        'plan_logical_id', plan.logical_id, 'plan_generation', plan.generation, 'plan_content_sha256', plan.content_sha256,
        'outcome', a.outcome, 'quantity', a.quantity, 'unit', a.unit, 'candidate_quantity', a.candidate_quantity,
        'candidate_unit', a.candidate_unit, 'searched_pages', a.searched_pages, 'unreadable_pages', a.unreadable_pages,
        'reasons', a.reasons, 'observations', a.observation_document))
    from answers a
    order by a.ordinal
    returning 1
  ), observations_inserted as (
    insert into public.takeoff_item_answer_observations (answer_id, tenant_id, project_id, job_id, ordinal, role, source, page,
      quantity, unit, measurement_basis, evidence, confidence, method, chunk_id, vector_item_id, takeoff_item_id,
      occurrence_coverage)
    select o.answer_id, job.tenant_id, job.project_id, job.id, o.ordinal, o.role, o.source, o.page, o.quantity, o.unit,
      o.measurement_basis, o.evidence, o.confidence, o.method, o.chunk_id, o.vector_item_id, o.takeoff_item_id, 'page_total'
    from observations o
    returning takeoff_item_id
  )
  select (select count(*) from inserted), (select count(*) from observations_inserted where takeoff_item_id is not null)
  into written, linked;
  -- Each answer and each row of the result was written with its observation (the checks above proved it; this states it).
  if written <> pg_catalog.jsonb_array_length(p_answers) or linked <> pg_catalog.jsonb_array_length(p_items) then
    raise exception 'TAKEOFF_ANSWERS_OBSERVATION_INVALID' using errcode = '22023';
  end if;
  if generation is not null and jsonb_array_length(generation -> 'marks') > 0 and labels_only then
    -- A page of evidence already recorded for these bytes keeps its own frame: the worker's frame of it is left out when it
    -- is the same page (its visible size to a thousandth, as the screen compares a drawn page), and a different one stays
    -- for the command to refuse. Free proposals never cost the paid answers: whatever the marks' command refuses as
    -- malformed or foreign (22023, or a value that is not a number: 22P02) is left out, the answers and the result
    -- published without them.
    begin
      label_pages := coalesce((select jsonb_agg(f.value order by f.position)
        from jsonb_array_elements(case when jsonb_typeof(generation -> 'pages') = 'array' then generation -> 'pages' else '[]' end)
          with ordinality f(value, position)
        where not exists (select 1 from public.takeoff_count_pages g
          where g.tenant_id = job.tenant_id and g.project_id = job.project_id and g.plan_logical_id = plan.logical_id
            and g.plan_content_sha256 = plan.content_sha256 and jsonb_typeof(f.value -> 'page') = 'number'
            and g.page::numeric = (f.value ->> 'page')::numeric
            and jsonb_typeof(f.value #> '{geometry,width}') = 'number' and jsonb_typeof(f.value #> '{geometry,height}') = 'number'
            and abs(g.width - (f.value #>> '{geometry,width}')::numeric) <= 0.001 * g.width
            and abs(g.height - (f.value #>> '{geometry,height}')::numeric) <= 0.001 * g.height)), '[]'::jsonb);
      perform public.publish_takeoff_count_marks(p_job_id, p_lease_token, 1, label_pages, generation -> 'marks');
    exception when sqlstate '22023' or sqlstate '22P02' then
      labels_left_out := true;
    end;
  elsif generation is not null and jsonb_array_length(generation -> 'marks') > 0 and exists (
      select 1 from jsonb_array_elements(generation -> 'marks') m(value)
      cross join lateral jsonb_array_elements(m.value -> 'proposals') p(value) where p.value ->> 'method' = 'label_text') then
    -- A paid generation that carries label proposals: published whole, and if the marks' command refuses it as malformed
    -- or foreign, published again without its label proposals, exactly as the paid readers gave it (whose own refusal then
    -- refuses the publication, as before). The labels never cost the paid reading.
    begin
      perform public.publish_takeoff_count_marks(p_job_id, p_lease_token, 1, generation -> 'pages', generation -> 'marks');
    exception when sqlstate '22023' or sqlstate '22P02' then
      labels_left_out := true;
      paid_marks := coalesce((select jsonb_agg(jsonb_set(m.value, '{proposals}', remaining.proposals) order by m.position)
        from jsonb_array_elements(generation -> 'marks') with ordinality m(value, position)
        cross join lateral (select jsonb_agg(p.value order by p.position) as proposals
          from jsonb_array_elements(m.value -> 'proposals') with ordinality p(value, position)
          where p.value ->> 'method' is distinct from 'label_text') remaining
        where remaining.proposals is not null), '[]'::jsonb);
      if jsonb_array_length(paid_marks) > 0 then
        perform public.publish_takeoff_count_marks(p_job_id, p_lease_token, 1, generation -> 'pages', paid_marks);
      end if;
    end;
  elsif generation is not null and jsonb_array_length(generation -> 'marks') > 0 then
    perform public.publish_takeoff_count_marks(p_job_id,p_lease_token,1,generation -> 'pages',generation -> 'marks');
  end if;
  -- What the result says when the labels were left out: « Situer sur le plan » can propose them again.
  if labels_left_out then
    update public.takeoff_results r set warnings = r.warnings || jsonb_build_array(jsonb_build_object(
      'code', 'POSTE_REPERES_LIBELLES_ECARTES', 'severity', 'info',
      'message', 'Les éléments situés par les libellés cités n’ont pas pu être enregistrés avec cette lecture : '
        || '« Situer sur le plan » peut les proposer de nouveau.'))
    where r.id = new_result;
  end if;
  return query select new_result, false, written;
end;
$$;


-- 3. The label proposals of an answer read before this change. p_pages and p_marks as the marks' publication takes them
--    (public.publish_takeoff_count_marks), every proposal a label one of this answer's item. Answers {already, effective,
--    marks, located}: already when the answer had label proposals (nothing written), effective when the proposals were
--    attributed (the answer's marks untouched until now), the answer's label marks and the observations they locate. Refuses with the marks'
--    codes: the right (TAKEOFF_MARKS_FORBIDDEN), an unknown answer (_ANSWER_NOT_FOUND), a replaced or comparison reading
--    (_ANSWER_REPLACED), a plan sent (_PLAN_SENT), another item (_ITEM_FOREIGN), a page outside the answer
--    (_PAGE_OUTSIDE), an observation that is not the answer's on that page (_OBSERVATION_FOREIGN), another frame of a
--    recorded page (_PAGE_GEOMETRY_CONFLICT), anything else (_INVALID: an answer not measured, a poste not counted in
--    pieces, a reading not completed, a proposal that is not a label one).
create function public.locate_takeoff_answer_count_marks(p_tenant_id uuid, p_project_id uuid, p_actor_id uuid,
  p_answer_id uuid, p_pages jsonb, p_marks jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  answer public.takeoff_item_answers%rowtype;
  answer_state public.takeoff_count_answer_states%rowtype;
  recorded public.takeoff_count_pages%rowtype;
  job_status text;
  this_command uuid := pg_catalog.gen_random_uuid();
  digest text;
  effective boolean;
  known uuid[];
  page_ids jsonb := '{}'::jsonb;
  page_number integer;
  given jsonb;
  mark jsonb;
  target_page uuid;
  new_mark uuid;
  written integer := 0;
  per_page jsonb := '{}'::jsonb;
  last_event uuid;
  result jsonb;
begin
  if p_tenant_id is null or p_project_id is null or p_actor_id is null or p_answer_id is null
    or pg_catalog.octet_length(coalesce(p_marks, 'null'::jsonb)::text) > 16777216
    or not coalesce(private.takeoff_count_mark_publication_well_formed(p_pages, p_marks), false)
    or not coalesce(private.takeoff_count_mark_labels_only(pg_catalog.jsonb_build_object('pages', p_pages, 'marks', p_marks)), false) then
    raise exception 'TAKEOFF_MARKS_INVALID' using errcode = '22023';
  end if;
  if private.can_save_takeoff_symbol_search(p_tenant_id, p_project_id, p_actor_id) is not true then
    raise exception 'TAKEOFF_MARKS_FORBIDDEN' using errcode = '42501';
  end if;
  digest := private.takeoff_sha256(pg_catalog.jsonb_build_object('answer_id', p_answer_id, 'pages', p_pages, 'marks', p_marks));

  perform 1 from public.estimate_projects p where p.id = p_project_id and p.tenant_id = p_tenant_id for key share;
  -- The answer's job for share (rank 5, as the marks' edit takes it), then the answer: a send of its plan updates the job's
  -- row, so it waits for this command, or this command waits for the send and then reads its plan sent.
  perform 1 from public.takeoff_jobs j where j.tenant_id = p_tenant_id and j.id = (select a.job_id
    from public.takeoff_item_answers a where a.id = p_answer_id and a.tenant_id = p_tenant_id and a.project_id = p_project_id)
  for share;
  select a.* into answer from public.takeoff_item_answers a
  where a.id = p_answer_id and a.tenant_id = p_tenant_id and a.project_id = p_project_id for key share;
  if not found then
    raise exception 'TAKEOFF_MARKS_ANSWER_NOT_FOUND' using errcode = 'P0002';
  end if;
  if answer.comparison_only or not private.takeoff_count_answer_is_current(answer) then
    raise exception 'TAKEOFF_MARKS_ANSWER_REPLACED' using errcode = '22023';
  end if;
  select j.status into job_status from public.takeoff_jobs j where j.id = answer.job_id;
  if job_status = 'applied' then
    raise exception 'TAKEOFF_MARKS_PLAN_SENT' using errcode = '55000';
  end if;
  if job_status is distinct from 'completed' or answer.outcome is distinct from 'measured'
    or not exists (select 1 from public.takeoff_list_revision_entries e where e.revision_id = answer.list_revision_id
      and e.item_id = answer.item_id and private.takeoff_count_unit_counts(e.expected_unit)) then
    raise exception 'TAKEOFF_MARKS_INVALID' using errcode = '22023';
  end if;
  if exists (select 1 from pg_catalog.jsonb_array_elements(p_marks) m(value)
      cross join lateral pg_catalog.jsonb_array_elements(m.value -> 'proposals') p(value)
      where pg_catalog.lower(p.value ->> 'item_id') is distinct from answer.item_id::text) then
    raise exception 'TAKEOFF_MARKS_ITEM_FOREIGN' using errcode = '22023';
  end if;
  if exists (select 1 from pg_catalog.jsonb_array_elements(p_marks) m(value)
      where not ((m.value ->> 'page')::numeric::integer = any (private.takeoff_count_answer_scope(answer)))) then
    raise exception 'TAKEOFF_MARKS_PAGE_OUTSIDE' using errcode = '22023';
  end if;
  if exists (select 1 from pg_catalog.jsonb_array_elements(p_marks) m(value)
      cross join lateral pg_catalog.jsonb_array_elements(m.value -> 'proposals') p(value)
      where not exists (select 1 from public.takeoff_item_answer_observations o where o.answer_id = answer.id
        and o.ordinal = (p.value ->> 'observation_ordinal')::numeric::integer
        and o.page = (m.value ->> 'page')::numeric::integer)) then
    raise exception 'TAKEOFF_MARKS_OBSERVATION_FOREIGN' using errcode = '22023';
  end if;

  insert into public.takeoff_count_answer_states (answer_id, tenant_id, project_id, revision, member_edited)
  values (answer.id, answer.tenant_id, answer.project_id, 0, false) on conflict (answer_id) do nothing;
  select s.* into answer_state from public.takeoff_count_answer_states s where s.answer_id = answer.id for update;
  -- Once per answer: a second request (a double click, another member) answers what the first located.
  if exists (select 1 from public.takeoff_count_mark_proposals q where q.answer_id = answer.id and q.method = 'label_text') then
    return (select pg_catalog.jsonb_build_object('already', true, 'effective', false, 'marks', count(distinct q.mark_id),
        'located', count(distinct q.observation_id))
      from public.takeoff_count_mark_proposals q where q.answer_id = answer.id and q.method = 'label_text');
  end if;
  -- As a later machine generation: an answer whose marks were never changed takes the proposals; any other keeps its marks
  -- and the proposals wait there, unattributed, for a member to retain them one by one. An answer with a decision (an
  -- acceptance stands only at the marks revision it was taken on, private.takeoff_item_decision_effective) keeps its
  -- revision too: locating never changes what was decided. Its proposals wait the same way.
  effective := answer_state.revision = 0
    and not exists (select 1 from public.takeoff_item_answer_decisions d where d.answer_id = answer.id);
  known := array(select t.mark_id from public.takeoff_count_mark_attributions t where t.answer_id = answer.id
    union select q.mark_id from public.takeoff_count_mark_proposals q where q.answer_id = answer.id);

  -- The pages of evidence, in page order: a recorded page keeps its frame (the one given must be the same page, its
  -- visible size to a thousandth), a new one takes the frame given.
  for page_number in select distinct (m.value ->> 'page')::numeric::integer from pg_catalog.jsonb_array_elements(p_marks) m(value)
    order by 1
  loop
    given := (select g.value -> 'geometry' from pg_catalog.jsonb_array_elements(p_pages) g(value)
      where (g.value ->> 'page')::numeric::integer = page_number);
    select g.* into recorded from public.takeoff_count_pages g
    where g.tenant_id = answer.tenant_id and g.project_id = answer.project_id and g.plan_logical_id = answer.plan_logical_id
      and g.plan_content_sha256 = answer.plan_content_sha256 and g.page = page_number;
    if found then
      if given is not null and (pg_catalog.abs(recorded.width - (given ->> 'width')::numeric) > 0.001 * recorded.width
          or pg_catalog.abs(recorded.height - (given ->> 'height')::numeric) > 0.001 * recorded.height) then
        raise exception 'TAKEOFF_MARKS_PAGE_GEOMETRY_CONFLICT' using errcode = '22023';
      end if;
      page_ids := page_ids || pg_catalog.jsonb_build_object(page_number::text, recorded.id);
    else
      page_ids := page_ids || pg_catalog.jsonb_build_object(page_number::text,
        private.takeoff_count_page_for(answer, page_number, given));
    end if;
  end loop;

  for mark in select m.value from pg_catalog.jsonb_array_elements(p_marks) with ordinality m(value, position) order by m.position loop
    page_number := (mark ->> 'page')::numeric::integer;
    target_page := (page_ids ->> page_number::text)::uuid;
    insert into public.takeoff_count_marks (tenant_id, project_id, page_id, origin, x, y, box, position_revision, created_job_id)
    values (answer.tenant_id, answer.project_id, target_page, 'machine', (mark ->> 'x')::numeric, (mark ->> 'y')::numeric,
      case when pg_catalog.jsonb_typeof(mark -> 'box') = 'array' then private.takeoff_count_mark_box(mark -> 'box') end, 1,
      answer.job_id)
    returning id into new_mark;
    insert into public.takeoff_count_mark_proposals (tenant_id, project_id, mark_id, page_id, answer_id, job_id,
      observation_id, generation, source_key, method, method_version, proposed_state, x, y, box, raw_centre, raw_box,
      raw_frame, source_ref, confidence)
    select answer.tenant_id, answer.project_id, new_mark, target_page, answer.id, answer.job_id,
      (select o.id from public.takeoff_item_answer_observations o where o.answer_id = answer.id
        and o.ordinal = (p.value ->> 'observation_ordinal')::numeric::integer),
      1, p.value ->> 'source_key', p.value ->> 'method', p.value ->> 'method_version', 'proposed',
      coalesce((p.value ->> 'x')::numeric, (mark ->> 'x')::numeric), coalesce((p.value ->> 'y')::numeric, (mark ->> 'y')::numeric),
      case when pg_catalog.jsonb_typeof(p.value -> 'box') = 'array' then private.takeoff_count_mark_box(p.value -> 'box')
        when pg_catalog.jsonb_typeof(mark -> 'box') = 'array' then private.takeoff_count_mark_box(mark -> 'box') end,
      case when p.value ? 'raw_centre' then private.takeoff_count_mark_numbers(p.value -> 'raw_centre', 2, -10000000, 10000000) end,
      case when p.value ? 'raw_box' then private.takeoff_count_mark_numbers(p.value -> 'raw_box', 4, -10000000, 10000000) end,
      p.value ->> 'raw_frame', p.value ->> 'source_ref', (p.value ->> 'confidence')::numeric
    from pg_catalog.jsonb_array_elements(mark -> 'proposals') p(value);
    if effective then
      insert into public.takeoff_count_mark_attributions (mark_id, answer_id, tenant_id, project_id, page_id, state)
      values (new_mark, answer.id, answer.tenant_id, answer.project_id, target_page, 'proposed');
    end if;
    -- A possible duplicate of a mark already known for the answer within 4 points: recorded both ways, never merged.
    insert into public.takeoff_count_mark_twins (answer_id, mark_id, twin_mark_id, tenant_id, project_id, generation)
    select answer.id, pair.mark_id, pair.twin_mark_id, answer.tenant_id, answer.project_id, 1
    from public.takeoff_count_marks k
    cross join lateral (values (new_mark, k.id), (k.id, new_mark)) pair(mark_id, twin_mark_id)
    where k.id = any (known) and k.page_id = target_page
      and private.takeoff_count_same_object(target_page, k.x, k.y, (mark ->> 'x')::numeric, (mark ->> 'y')::numeric)
    on conflict do nothing;
    written := written + 1;
    per_page := per_page || pg_catalog.jsonb_build_object(page_number::text, coalesce((per_page ->> page_number::text)::integer, 0) + 1);
  end loop;

  if effective then
    for page_number in select k::integer from pg_catalog.jsonb_object_keys(per_page) k order by k::integer loop
      last_event := private.takeoff_count_mark_event(this_command, answer.tenant_id, answer.project_id, answer.id, 1, 'proposed',
        null, page_number, null, pg_catalog.jsonb_build_object('generation', 1, 'proposed', (per_page ->> page_number::text)::integer,
          'to_attribute', 0, 'label_text', true), null, null, p_actor_id);
      insert into public.takeoff_count_answer_pages (answer_id, page, tenant_id, project_id, changed_revision)
      values (answer.id, page_number, answer.tenant_id, answer.project_id, 1)
      on conflict (answer_id, page) do update set changed_revision = excluded.changed_revision;
    end loop;
    update public.takeoff_count_answer_states s set revision = 1, last_event_id = last_event,
      updated_at = pg_catalog.clock_timestamp()
    where s.answer_id = answer.id;
  end if;
  if (select count(*) from public.takeoff_count_mark_attributions t where t.answer_id = answer.id) > 20000 then
    raise exception 'TAKEOFF_MARKS_LIMIT_EXCEEDED' using errcode = '22023';
  end if;

  result := pg_catalog.jsonb_build_object('already', false, 'effective', effective, 'marks', written,
    'located', (select count(distinct q.observation_id) from public.takeoff_count_mark_proposals q
      where q.answer_id = answer.id and q.method = 'label_text'));
  insert into public.takeoff_count_mark_commands (id, tenant_id, project_id, kind, intent_key, actor_id, content_sha256,
    revisions, result)
  values (this_command, answer.tenant_id, answer.project_id, 'edit', this_command, p_actor_id, digest,
    case when effective then pg_catalog.jsonb_build_object(answer.id::text, pg_catalog.jsonb_build_object('expected', 0, 'new', 1))
      else '{}'::jsonb end, result || pg_catalog.jsonb_build_object('label_answer_id', answer.id));
  -- The right, again after every wait.
  if private.can_save_takeoff_symbol_search(p_tenant_id, p_project_id, p_actor_id) is not true then
    raise exception 'TAKEOFF_MARKS_FORBIDDEN' using errcode = '42501';
  end if;
  return result;
end;
$$;
revoke all on function public.locate_takeoff_answer_count_marks(uuid, uuid, uuid, uuid, jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.locate_takeoff_answer_count_marks(uuid, uuid, uuid, uuid, jsonb, jsonb) to service_role;

commit;
