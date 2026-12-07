-- A repérage may produce several articles in one list revision. Keep a source row for
-- every item so its proof, history and eligibility for remeasurement still use its item id.
-- Add and dismiss both hold the list lock and reject a coordinate settled by an earlier command.
drop index public.takeoff_find_active_decision;
create index takeoff_find_active_coordinates on public.takeoff_find_decisions
  (tenant_id, project_id, job_id, finding_index) where undone_at is null;
create unique index takeoff_find_active_dismissal on public.takeoff_find_decisions
  (job_id, finding_index) where item_id is null and undone_at is null;

create or replace function public.dismiss_takeoff_find(p_tenant_id uuid, p_project_id uuid, p_actor uuid,
  p_job_id uuid, p_finding_index integer, p_intent_key uuid, p_reason text, p_detail text default null)
returns uuid language plpgsql security definer set search_path = '' as $$
declare
  prior public.takeoff_find_decisions%rowtype;
  detail_text text := btrim(p_detail);
begin
  perform private.lock_takeoff_find_writer(p_tenant_id, p_project_id, p_actor);
  if p_reason is null or p_reason not in ('outside_scope', 'retained_existing', 'already_counted', 'other')
    or (p_reason = 'other' and (coalesce(detail_text, '') !~ '[^[:space:]]' or char_length(detail_text) > 300))
    or (p_reason <> 'other' and p_detail is not null) then
    raise exception 'TAKEOFF_FIND_REASON_INVALID' using errcode = '22023';
  end if;
  select * into prior from public.takeoff_find_decisions where id = p_intent_key
    and tenant_id = p_tenant_id and project_id = p_project_id;
  if found then
    if (prior.decided_by, prior.job_id, prior.finding_index, prior.reason, prior.detail)
      is distinct from (p_actor, p_job_id, p_finding_index, p_reason, detail_text) then
      raise exception 'TAKEOFF_ITEM_LIST_INTENT_CONFLICT' using errcode = '23505';
    end if;
    return prior.id;
  end if;
  if exists (
    select 1 from public.takeoff_find_decisions d where d.tenant_id = p_tenant_id and d.project_id = p_project_id
      and d.job_id = p_job_id and d.finding_index = p_finding_index and d.undone_at is null
  ) then
    raise exception 'TAKEOFF_FIND_ALREADY_DECIDED' using errcode = '23505';
  end if;
  insert into public.takeoff_find_decisions(id, tenant_id, project_id, job_id, finding_index,
    decided_by, reason, detail, plan_logical_id, plan_file_id, intake_document_id, plan_name, page, designation, evidence)
  select p_intent_key, p_tenant_id, p_project_id, p_job_id, p_finding_index, p_actor, p_reason, detail_text, f.*
  from private.takeoff_find_source(p_tenant_id,p_project_id,p_job_id,p_finding_index) f
  on conflict do nothing;
  if not found then
    if exists(select 1 from private.takeoff_find_source(p_tenant_id,p_project_id,p_job_id,p_finding_index)) then
      raise exception 'TAKEOFF_FIND_ALREADY_DECIDED' using errcode = '23505';
    end if;
    raise exception 'TAKEOFF_FIND_INVALID' using errcode = '22023';
  end if;
  return p_intent_key;
end;
$$;

create or replace function public.add_takeoff_finds_to_list(p_tenant_id uuid, p_project_id uuid, p_actor uuid,
  p_expected_revision integer, p_intent_key uuid, p_gesture_sha256 text, p_entries jsonb, p_finds jsonb)
returns table(revision_id uuid, revision integer, content_sha256 text, replayed boolean)
language plpgsql security definer set search_path = '' as $$
declare
  previous public.takeoff_list_revisions%rowtype;
  receipt record;
  added integer;
begin
  perform private.lock_takeoff_find_writer(p_tenant_id,p_project_id,p_actor);
  if jsonb_typeof(p_finds) is distinct from 'array' or jsonb_array_length(p_finds) not between 1 and 10000 then
    raise exception 'TAKEOFF_FIND_INVALID' using errcode = '22023';
  end if;
  select * into previous from public.takeoff_list_revisions r where r.tenant_id = p_tenant_id
    and r.project_id = p_project_id and r.revision = p_expected_revision;
  if not found then raise exception 'TAKEOFF_ITEM_LIST_STALE' using errcode = '40001'; end if;
  select * into receipt from public.record_takeoff_list_revision(p_tenant_id,p_project_id,p_actor,p_expected_revision,
    p_intent_key,private.takeoff_sha256(jsonb_build_array('add_finds',p_actor,p_gesture_sha256,p_finds)),
    'item_added',previous.sources,p_entries);
  if not receipt.replayed then
    -- Check prior decisions once, before inserting any of this revision's articles. The list lock
    -- is shared with dismissal and rereading decisions. Replays return the original receipt.
    if exists (
      select 1 from jsonb_to_recordset(p_finds) ref(job_id uuid, finding_index integer)
      join public.takeoff_find_decisions d on d.job_id = ref.job_id and d.finding_index = ref.finding_index
        and d.tenant_id = p_tenant_id and d.project_id = p_project_id and d.undone_at is null
    ) then
      raise exception 'TAKEOFF_FIND_ALREADY_DECIDED' using errcode = '23505';
    end if;
    if (select count(*) from public.takeoff_list_items i where i.tenant_id = p_tenant_id and i.project_id = p_project_id
        and i.created_in_revision = receipt.revision) <> jsonb_array_length(p_finds)
      or jsonb_array_length(p_entries) <> previous.item_count + jsonb_array_length(p_finds)
      or exists (select 1 from public.takeoff_list_revision_entries old where old.revision_id = previous.id
        and not exists (select 1 from public.takeoff_list_revision_entries e where e.revision_id = receipt.revision_id
          and e.item_id = old.item_id and (to_jsonb(e) - array['revision_id','position']) = (to_jsonb(old) - array['revision_id','position']))) then
      raise exception 'TAKEOFF_FIND_INVALID' using errcode = '22023';
    end if;
    insert into public.takeoff_find_decisions(tenant_id, project_id, job_id, finding_index, decided_by, item_id,
      plan_logical_id, plan_file_id, intake_document_id, plan_name, page, designation, evidence)
    select p_tenant_id, p_project_id, ref.job_id, ref.finding_index, p_actor, i.id, f.*
    from jsonb_to_recordset(p_finds) ref(job_id uuid, finding_index integer, item_id uuid)
    join public.takeoff_list_items i on i.id = ref.item_id and i.tenant_id = p_tenant_id and i.project_id = p_project_id
      and i.created_in_revision = receipt.revision and i.origin_kind = 'manual'
    cross join lateral private.takeoff_find_source(p_tenant_id,p_project_id,ref.job_id,ref.finding_index) f
    join public.takeoff_list_revision_entries e on e.revision_id = receipt.revision_id and e.item_id = i.id
      and e.reference_quantity is null and e.expected_unit is not null;
    get diagnostics added = row_count;
    if added <> jsonb_array_length(p_finds) then
      raise exception 'TAKEOFF_FIND_INVALID' using errcode = '22023';
    end if;
  end if;
  return query select receipt.revision_id, receipt.revision, receipt.content_sha256, receipt.replayed;
end;
$$;
