begin;
set local lock_timeout = '5s';

-- « Utiliser » takes any poste of the affaire's list to the plan shown, and opens the reading it already has there.
-- 1. A poste kept from the finds of a reading, or one of the DPGF that no analysis of this plan has read, was refused with
--    a message about its name, while the form refuses to create a second poste of that name: no way was left to measure
--    it. It gets one empty answer, as « Mesurer ce plan à la main » (open_takeoff_hand_analysis) gives every poste.
-- 2. A poste read by another current analysis of the plan was refused as superseded. The re-reading of some postes does
--    not supersede the plan's analysis (private.takeoff_manual_poste_refusal): each holds current readings.
-- A poste whose last reading is of a copy the dossier replaced gets its empty answer on the current copy, as the manual
-- analysis of a new copy gives it: the outdated drawing is never opened to be marked.
-- The list is still never revised, and the rights, the unit, a plan sent and a reading in flight are decided as before.
create or replace function public.use_takeoff_poste_on_plan(p_tenant_id uuid, p_project_id uuid, p_actor uuid,
  p_job_id uuid, p_item_id uuid, p_expected_revision integer)
returns table(item_id uuid, answer_id uuid, revision integer, replayed boolean)
language plpgsql security definer set search_path = '' as $$
declare
  job public.takeoff_jobs%rowtype;
  head public.takeoff_list_revisions%rowtype;
  refusal text;
  plan record;
  entry record;
  previous public.takeoff_item_answers%rowtype;
  reasons jsonb;
  new_answer uuid := pg_catalog.gen_random_uuid();
begin
  -- Same lock order, permissions and current, published, unsent plan as create_takeoff_manual_poste.
  perform 1 from public.estimate_projects p where p.id = p_project_id and p.tenant_id = p_tenant_id for key share;
  if not found or p_actor is null then
    raise exception 'TAKEOFF_ITEM_LIST_FORBIDDEN' using errcode = '42501';
  end if;
  select j.* into job from public.takeoff_jobs j
  where j.id = p_job_id and j.tenant_id = p_tenant_id and j.project_id = p_project_id for share;
  perform private.lock_takeoff_find_writer(p_tenant_id, p_project_id, p_actor);
  refusal := private.takeoff_manual_poste_refusal(job);
  if refusal is not null then
    raise exception '%', refusal using errcode = case when refusal = 'TAKEOFF_MANUAL_POSTE_JOB_NOT_FOUND'
      then 'P0002' else '55000' end;
  end if;
  select r.* into head from public.takeoff_list_revisions r
  where r.tenant_id = p_tenant_id and r.project_id = p_project_id order by r.revision desc limit 1;
  if not found or head.revision is distinct from p_expected_revision then
    raise exception 'TAKEOFF_ITEM_LIST_STALE' using errcode = '40001';
  end if;
  -- Any poste of the list, whatever its origin: this is where to reserve « Utiliser » to some of them.
  select e.expected_unit into entry
  from public.takeoff_list_revision_entries e join public.takeoff_list_items i on i.id = e.item_id
  where e.revision_id = head.id and e.item_id = p_item_id and i.project_id = p_project_id and i.tenant_id = p_tenant_id;
  if not found then
    raise exception 'TAKEOFF_ITEM_LIST_STALE' using errcode = '40001';
  end if;
  if private.takeoff_count_unit_counts(entry.expected_unit) then
    reasons := pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'MANUAL_POSTE', 'by', 'member',
      'text', 'Poste rattaché à ce plan pour y placer ses repères.'));
  elsif private.takeoff_hand_measure_unit(entry.expected_unit) then
    reasons := pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'MANUAL_POSTE', 'by', 'member',
      'text', 'Poste rattaché à ce plan pour y tracer ses mesures.'));
  else
    raise exception 'TAKEOFF_MANUAL_POSTE_UNIT' using errcode = '22023';
  end if;
  select x.logical_id, x.plan_file_id, x.content_sha256, x.generation, pub.pages into strict plan from public.takeoff_launch_requests r
  join public.takeoff_item_answer_publications pub on pub.job_id = job.id
  cross join lateral private.takeoff_item_answer_plans(r.manifest, private.takeoff_launch_unit(r.manifest, job.launch_unit_key)) x
  where r.id = job.launch_request_id and r.tenant_id = job.tenant_id and r.project_id = job.project_id;

  if exists (select 1 from private.takeoff_item_reading_pairs(p_tenant_id, p_project_id, plan.logical_id) pair
      where pair.item_id = p_item_id and pair.reading = 'in_flight') then
    raise exception 'TAKEOFF_MANUAL_POSTE_IN_FLIGHT' using errcode = '55000';
  end if;
  -- Never replace a reading of this copy: it is opened as it is, whichever analysis of the plan it belongs to. The item
  -- and the copy identify the action on retry.
  select a.* into previous from public.takeoff_item_answers a
  where a.tenant_id = p_tenant_id and a.project_id = p_project_id and a.item_id = p_item_id
    and a.plan_logical_id = plan.logical_id and not a.comparison_only order by a.reading_revision desc limit 1;
  if found and (previous.plan_file_id = plan.plan_file_id or previous.plan_content_sha256 = plan.content_sha256) then
    return query select p_item_id, previous.id, head.revision, true;
    return;
  end if;
  insert into public.takeoff_item_answers (id, tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id,
    plan_logical_id, plan_generation, plan_content_sha256, outcome, searched_pages, unreadable_pages, reasons,
    reason_code, observation_count, contribution_count, reading_revision, comparison_only, origin, content_sha256)
  values (new_answer, p_tenant_id, p_project_id, job.id, head.id, p_item_id, plan.plan_file_id,
    plan.logical_id, plan.generation, plan.content_sha256, 'uncertain', plan.pages, '{}'::integer[], reasons,
    'MANUAL_POSTE', 0, 0,
    coalesce((select max(h.reading_revision) from public.takeoff_item_answers h where h.tenant_id = p_tenant_id
      and h.project_id = p_project_id and h.item_id = p_item_id and h.plan_logical_id = plan.logical_id), 0) + 1,
    false, 'manual',
    private.takeoff_sha256(pg_catalog.jsonb_build_object('origin', 'manual', 'actor', p_actor, 'item_id', p_item_id,
      'plan_file_id', plan.plan_file_id, 'plan_logical_id', plan.logical_id, 'plan_generation', plan.generation,
      'plan_content_sha256', plan.content_sha256, 'outcome', 'uncertain', 'searched_pages', plan.pages,
      'reasons', reasons, 'observations', '[]'::jsonb)));
  return query select p_item_id, new_answer, head.revision, false;
end;
$$;
commit;
