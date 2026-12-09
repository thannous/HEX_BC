-- « Tracer puis choisir » (#1198): a poste created at the end of a tracé, measured in a metric length or in m².
--
-- « Nouveau poste » from the plan (20261208234912_takeoff_manual_poste_on_plan.sql) adds a poste to the affaire's list and
-- its manual answer in the plan's current analysis, in one command, for a poste counted in pieces only: its quantity is
-- its count marks'. A member who traces a run or a room the analysis missed, then creates its poste from the tracé, needs
-- the same manual answer for a poste in metres or in m²: a tracé attaches to any poste of the list
-- (public.edit_takeoff_plan_traces), but its total is retained through an entry on the plan, and an entry on a plan is
-- written against the poste's answer there (« Saisir une quantité », scope plan). Without an answer, the tracé is kept
-- and never retained on that plan.
--
-- public.create_takeoff_manual_poste is replaced from its installed definition with this change only: the unit of the
-- poste added may also be a metric length (m, ml, cm, mm, km) or the square metre, the units the hand measures serve
-- (src/lib/takeoff/plan-traces/hand-measures.ts, HAND_UNITS), read by the new private.takeoff_hand_measure_unit with the
-- normalisation of private.takeoff_count_unit_counts. Its manual answer is the same row (uncertain, MANUAL_POSTE, no
-- quantity), whose reason says its quantity comes from its retained tracés or an entry. Nothing gives it a quantity of its
-- own: the count
-- marks' summary gives one to a poste counted in pieces only (its sealed unit, private.takeoff_count_mark_summary); the
-- review retains the entry confirmed on the plan, as for any uncertain reading. Any other unit (Ft, ens counted aside, kg)
-- is still refused with TAKEOFF_MANUAL_POSTE_UNIT. The right, the locks, the replay and every other refusal are unchanged.
--
-- What the previous application version sees while this is applied and after: its screen sends a counted unit only, as
-- before; its readers read a manual answer of a poste in metres as an uncertain answer without a quantity.
--
-- An entry computed from tracés may carry what it saw of them (`traces_seen`, optional, any entry on a plan): the copy and
-- every page of it that has tracés, with its revision (a tracé added or removed, a hand scale set or cleared moves it) and,
-- optionally, the fingerprint of the vector readings its scale is chosen among (`readings_sha256`: SHA-256, in hex, of
-- each reading's vector page and the head of its calibration checks, the only part of a reading written after its
-- publication, as « id:head » sorted and joined by commas; no reading, the SHA-256 of the empty string; whatever their
-- number, the same size). public.review_takeoff_items compares them
-- first, under the affaire's row held for no key update, which every writer of tracés waits for (it holds that row for
-- share): a page moved, added or gone, or a page's readings other (a reading published, its analysis no longer finished,
-- a calibration check added), and the entry is refused with TAKEOFF_ITEM_REVIEW_TRACES_CHANGED, nothing written. The
-- readings are those the member reads (the vector pages' read rule, can_access_takeoff_child: any analysis of the
-- affaire, with or without an estimate version, or one sent to the member). The server, which derived the
-- net of each poste again (its tracés valued under the scales it reads now, less the shared bands' zones the entry names,
-- which live in the member's browser only), says `changed` when it differs from the net announced: refused the same. The
-- receipt of the same command already recorded is answered first, as before. The answers the entry goes to must be of
-- the copy the tracés were read on, or it is refused with TAKEOFF_ITEM_REVIEW_TRACES_OTHER_COPY, nothing written. The
-- precondition is not part of the command's digest. A command without it is unchanged (the lock is taken only with it).
--
-- What the previous application version sees: it never sends `traces_seen`, and nothing it sends changes meaning.
--
-- Objects: private.takeoff_hand_measure_unit and private.takeoff_item_review_traces_seen (new),
-- public.create_takeoff_manual_poste (replaced, same signature, same rights) and public.review_takeoff_items (its installed
-- definition with one call added first, same signature, same rights). No table, column, constraint, policy or grant
-- changes; nothing is copied or backfilled; no table lock is taken.
begin;

set local lock_timeout = '5s';

-- The units the hand measures are retained in: the metric lengths and the square metre (« ft » is how a forfait is often
-- written, never feet).
create function private.takeoff_hand_measure_unit(p_unit text)
returns boolean language sql stable set search_path = '' as $$
  select coalesce(pg_catalog.regexp_replace(pg_catalog.lower(pg_catalog.translate(
      extensions.unaccent('extensions.unaccent'::regdictionary, p_unit), '²³', '23')), '[^a-z0-9]+', '', 'g')
    = any (array['m', 'ml', 'cm', 'mm', 'km', 'm2']), false)
$$;
revoke all on function private.takeoff_hand_measure_unit(text) from public, anon, authenticated, service_role;

-- The command, as installed, with its unit rule widened (above).
create or replace function public.create_takeoff_manual_poste(p_tenant_id uuid, p_project_id uuid, p_actor uuid, p_job_id uuid,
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
  reasons jsonb;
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
  -- Counted in pieces (its marks give its quantity), or measured in a metric length or in m² (its tracés retained as an
  -- entry on this plan, or any entry there); any other unit has nothing on the plan to give its quantity.
  if private.takeoff_count_unit_counts(entry.expected_unit) then
    reasons := pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'MANUAL_POSTE', 'by', 'member',
      'text', 'Poste ajouté à la main sur ce plan : ses repères donnent sa quantité.'));
  elsif private.takeoff_hand_measure_unit(entry.expected_unit) then
    reasons := pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'MANUAL_POSTE', 'by', 'member',
      'text', 'Poste ajouté à la main sur ce plan : sa quantité vient de ses tracés retenus ou d’une saisie.'));
  else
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

-- The tracés an entry was computed from, compared before anything else of the review (see the header). Called by
-- public.review_takeoff_items with its own arguments; nothing without `traces_seen`.
create function private.takeoff_item_review_traces_seen(p_tenant_id uuid, p_project_id uuid, p_command jsonb)
returns void language plpgsql security definer set search_path = '' as $$
declare
  seen jsonb := p_command -> 'traces_seen';
  plan_logical uuid;
begin
  if seen is null then
    return;
  end if;
  if (select auth.uid()) is null or private.can_access_takeoff_scope(p_tenant_id, p_project_id, null, false) is not true then
    raise exception 'TAKEOFF_ITEM_REVIEW_FORBIDDEN' using errcode = '42501';
  end if;
  if (pg_catalog.jsonb_typeof(seen) = 'object'
    and (seen - array['plan_content_sha256', 'pages', 'changed']) = '{}'::jsonb
    and p_command ->> 'gesture' = 'enter_quantity'
    and private.takeoff_item_answer_is_uuid(p_command -> 'intent_key')
    and p_command #>> '{scope,kind}' = 'plan'
    and private.takeoff_item_answer_is_uuid(p_command #> '{scope,plan_logical_id}')
    and pg_catalog.jsonb_typeof(seen -> 'plan_content_sha256') = 'string'
    and seen ->> 'plan_content_sha256' ~ '^[0-9a-f]{64}$'
    and (not seen ? 'changed' or seen -> 'changed' = 'true'::jsonb)
    and pg_catalog.jsonb_typeof(seen -> 'pages') = 'array'
    and pg_catalog.jsonb_array_length(seen -> 'pages') <= 1000
    and not exists (select 1 from pg_catalog.jsonb_array_elements(seen -> 'pages') p(value)
      where pg_catalog.jsonb_typeof(p.value) is distinct from 'object'
        or (p.value - array['page', 'revision', 'readings_sha256']) <> '{}'::jsonb
        or not private.takeoff_item_answer_is_number(p.value -> 'page', 1, 100000, true)
        or not private.takeoff_item_answer_is_number(p.value -> 'revision', 1, 1000000, true)
        or (p.value ? 'readings_sha256' and (pg_catalog.jsonb_typeof(p.value -> 'readings_sha256') is distinct from 'string'
          or p.value ->> 'readings_sha256' !~ '^[0-9a-f]{64}$')))) is not true then
    raise exception 'TAKEOFF_ITEM_REVIEW_INVALID' using errcode = '22023';
  end if;
  -- The same command already recorded: its receipt, whatever the tracés became since.
  if exists (select 1 from public.takeoff_item_review_commands c
      where (c.tenant_id, c.project_id) = (p_tenant_id, p_project_id) and c.intent_key = (p_command ->> 'intent_key')::uuid) then
    return;
  end if;
  -- The affaire first, as every takeoff writer takes it: held for no key update until the commit, every command on tracés
  -- (which holds it for share) waits, and this one reads the tracés they committed.
  perform 1 from public.estimate_projects p where (p.tenant_id, p.id) = (p_tenant_id, p_project_id) for no key update;
  plan_logical := (p_command #>> '{scope,plan_logical_id}')::uuid;
  if seen -> 'changed' = 'true'::jsonb or exists (
    (select c.page, s.revision from public.takeoff_count_pages c
      join public.takeoff_plan_trace_page_states s on s.page_id = c.id
      where (c.tenant_id, c.project_id, c.plan_logical_id, c.plan_content_sha256)
        = (p_tenant_id, p_project_id, plan_logical, seen ->> 'plan_content_sha256'))
    except
    (select (p.value ->> 'page')::numeric::integer, (p.value ->> 'revision')::numeric::integer
      from pg_catalog.jsonb_array_elements(seen -> 'pages') p(value))
  ) or exists (
    (select (p.value ->> 'page')::numeric::integer, (p.value ->> 'revision')::numeric::integer
      from pg_catalog.jsonb_array_elements(seen -> 'pages') p(value))
    except
    (select c.page, s.revision from public.takeoff_count_pages c
      join public.takeoff_plan_trace_page_states s on s.page_id = c.id
      where (c.tenant_id, c.project_id, c.plan_logical_id, c.plan_content_sha256)
        = (p_tenant_id, p_project_id, plan_logical, seen ->> 'plan_content_sha256'))
  ) or exists (
    -- Each page named with its readings' fingerprint: the vector readings of its copy by a finished analysis of the affaire
    -- the member reads (the rules the server read them under), each with the head of its calibration checks, the only part
    -- of a reading written after its publication, hashed as the server hashes them (scaleReadingsSha256). The same
    -- candidates, the same scale chosen among them (readPageScales).
    select 1 from pg_catalog.jsonb_array_elements(seen -> 'pages') p(value)
    join public.takeoff_count_pages c on (c.tenant_id, c.project_id, c.plan_logical_id, c.plan_content_sha256, c.page)
      = (p_tenant_id, p_project_id, plan_logical, seen ->> 'plan_content_sha256', (p.value ->> 'page')::numeric::integer)
    where p.value ? 'readings_sha256' and (
      select pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
        coalesce(pg_catalog.string_agg(r.key, ',' order by r.key collate "C"), ''), 'UTF8')), 'hex') from (
        select pg_catalog.lower(v.id::text) || ':' || coalesce(v.calibration_check_head, '') as key
        from public.takeoff_vector_pages v join public.takeoff_jobs j on j.id = v.job_id
        where v.tenant_id = p_tenant_id and v.plan_file_id = c.plan_file_id and v.source_page = c.page
          and (j.tenant_id, j.project_id) = (p_tenant_id, p_project_id) and j.status in ('completed', 'applied')
          -- The vector pages' read rule (20261120204437, can_access_takeoff_child), which implies the analysis' own
          -- (scope or sent, 20261121050138): an analysis of the affaire with or without an estimate version.
          and private.can_access_takeoff_child(v.tenant_id, v.job_id, v.result_id, false) is true) r
    ) is distinct from p.value ->> 'readings_sha256'
  ) then
    raise exception 'TAKEOFF_ITEM_REVIEW_TRACES_CHANGED' using errcode = '40001';
  end if;
  -- The answers the entry goes to are of the copy the tracés were read on: a total read on one copy is never written on
  -- the answer of another (a newer copy's answer published while the total was offered).
  if exists (
    select 1 from pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(p_command -> 'targets') = 'array'
        then p_command -> 'targets' else '[]'::jsonb end) t(value)
    cross join lateral pg_catalog.jsonb_array_elements(case when pg_catalog.jsonb_typeof(t.value -> 'answers') = 'array'
        then t.value -> 'answers' else '[]'::jsonb end) a(value)
    join public.takeoff_item_answers x on x.id = case when private.takeoff_item_answer_is_uuid(a.value -> 'answer_id')
        then (a.value ->> 'answer_id')::uuid end
    where (x.tenant_id, x.project_id) = (p_tenant_id, p_project_id)
      and x.plan_content_sha256 is distinct from seen ->> 'plan_content_sha256'
  ) then
    raise exception 'TAKEOFF_ITEM_REVIEW_TRACES_OTHER_COPY' using errcode = '40001';
  end if;
end;
$$;
revoke all on function private.takeoff_item_review_traces_seen(uuid, uuid, jsonb) from public, anon, authenticated, service_role;

-- public.review_takeoff_items, as installed, with the comparison first and the precondition left out of what follows (the
-- command's digest included).
do $$
declare
  definition text := pg_catalog.pg_get_functiondef('public.review_takeoff_items(uuid,uuid,jsonb)'::regprocedure);
  anchor constant text := $anchor$begin
  if proposal is null then$anchor$;
begin
  if definition is null or (pg_catalog.length(definition) - pg_catalog.length(pg_catalog.replace(definition, anchor, '')))
    <> pg_catalog.length(anchor) then
    raise exception 'Unexpected takeoff review command at traces seen';
  end if;
  definition := pg_catalog.replace(definition, anchor, $replacement$begin
  perform private.takeoff_item_review_traces_seen(p_tenant_id, p_project_id, p_command);
  p_command := p_command - 'traces_seen';
  if proposal is null then$replacement$);
  execute definition;
end;
$$;

commit;
