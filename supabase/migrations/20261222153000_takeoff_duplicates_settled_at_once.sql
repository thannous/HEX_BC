-- Two sheets of one level are two plans, each read by its own takeoff: the band both draw is compared with the estimate
-- when the second one is sent. Added to this trigger, for the gesture made at that moment only (« Compter une seule
-- fois », settle_takeoff_duplicates_for_review below, `at_send`):
-- - a line of a takeoff not sent yet may give way to a line of a takeoff applied to an estimate of the affaire, not only
--   to a line of its own takeoff. Whether the estimate chosen still holds that line is read by the application
--   (send-duplicates.ts), at the gesture and again at each preview and at the send;
-- - a line drawn whole on the other sheet is set aside with its quantity as it is, checked as a reduction is, and names
--   the line it gave way to;
-- - what the gesture took is put back apart: the exact length, or the line set aside, takes back its own entries only.
create or replace function private.apply_takeoff_quantity_reduction()
returns trigger language plpgsql security invoker set search_path = pg_catalog, pg_temp as $$
declare
  request jsonb := new.quantity_reductions;
  target jsonb := request -> 'target';
  reason text := target ->> 'reason';
  target_id_text text;
  target_id uuid;
  removed_mm bigint;
  version_id uuid;
  dossier_id uuid;
  at_send text := request ->> 'at_send';
  aside boolean := coalesce(request ->> 'at_send' = 'set_aside', false);
begin
  if tg_op = 'INSERT' then
    if request is distinct from '[]'::jsonb then
      raise exception 'TAKEOFF_REDUCTION_INVALID' using errcode = '22023';
    end if;
    return new;
  end if;
  if request is not distinct from old.quantity_reductions then
    if new.unit is distinct from old.unit or new.source_page is distinct from old.source_page then
      new.quantity_reductions := '[]'::jsonb;
    elsif new.quantity is distinct from old.quantity then
      new.quantity_reductions := (select case when new.quantity = old.quantity
          + sum((entry ->> 'removed_mm')::numeric) filter (where entry ->> 'at_send' = 'reduced') / 1000
        then coalesce(jsonb_agg(entry order by place) filter (where entry ->> 'at_send' is distinct from 'reduced'), '[]'::jsonb)
        else '[]'::jsonb end
        from jsonb_array_elements(old.quantity_reductions) with ordinality as reductions(entry, place));
    elsif (new.is_excluded, new.exclusion_reason) is distinct from (old.is_excluded, old.exclusion_reason) then
      -- Included again, or set aside for another reason: the exclusion is no longer the gesture's.
      new.quantity_reductions := (select coalesce(jsonb_agg(entry order by place), '[]'::jsonb)
        from jsonb_array_elements(old.quantity_reductions) with ordinality as reductions(entry, place)
        where entry ->> 'at_send' is distinct from 'set_aside');
    end if;
    return new;
  end if;

  if current_user <> 'authenticated' or jsonb_typeof(request) is distinct from 'object'
    or request - array['target', 'expected_updated_at', 'expected_rules_evaluated_at', 'at_send'] <> '{}'::jsonb
    or (request ? 'at_send' and (at_send is null or at_send not in ('reduced', 'set_aside') or reason is distinct from 'duplicate'))
    or (request ->> 'expected_updated_at')::timestamptz is distinct from old.updated_at
    or (request ->> 'expected_rules_evaluated_at')::timestamptz is distinct from old.rules_evaluated_at
    or jsonb_typeof(target) is distinct from 'object'
    or reason is null or reason not in ('duplicate', 'coverage')
    or coalesce(target ->> 'geometry_key', '') !~ '^[0-9a-f]{64}$'
    or old.rules_stale or old.rules_evaluated_at is null or old.is_excluded or new.is_excluded is distinct from aside
    or new.quantity is null or (aside and new.quantity <> old.quantity)
    or (not aside and (new.quantity <= 0 or new.quantity >= old.quantity))
    or new.unit is distinct from old.unit or new.source_page is distinct from old.source_page
    or jsonb_array_length(old.quantity_reductions) >= 64 then
    raise exception 'TAKEOFF_REDUCTION_INVALID' using errcode = '22023';
  end if;

  select job.estimate_version_id, job.project_id into version_id, dossier_id from public.takeoff_jobs job
  where job.id = old.job_id and job.tenant_id = old.tenant_id and job.status = 'completed';
  if not found then
    raise exception 'TAKEOFF_REDUCTION_INVALID' using errcode = '22023';
  end if;
  -- The RPC takes these locks before the row. A direct update already holds the row, so it must
  -- fail immediately if another transaction owns either lock, to avoid reversing lock order.
  if not pg_try_advisory_xact_lock(hashtextextended(case when version_id is null then 'takeoff-job-rules:' || old.job_id::text
    else 'takeoff-rules:' || version_id::text end, 0))
    or (version_id is null and not pg_try_advisory_xact_lock(hashtextextended('takeoff-job:' || old.job_id::text, 0))) then
    raise exception 'TAKEOFF_REDUCTION_INVALID' using errcode = '22023';
  end if;

  target_id_text := target ->> (case reason when 'duplicate' then 'partner_item_id' else 'detail_page_id' end);
  if coalesce(target_id_text, '') !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then
    raise exception 'TAKEOFF_REDUCTION_INVALID' using errcode = '22023';
  end if;
  target_id := target_id_text::uuid;
  if reason = 'duplicate' then
    if target - array['reason', 'geometry_key', 'partner_item_id'] <> '{}'::jsonb
      or not exists (select 1 from public.takeoff_items partner join public.takeoff_jobs partner_job
        on partner_job.id = partner.job_id and partner_job.tenant_id = partner.tenant_id
        where partner.tenant_id = old.tenant_id and partner_job.project_id = dossier_id
          and (version_id is not null or partner.job_id = old.job_id
            or (request ? 'at_send' and partner_job.status = 'applied'))
          and partner.id = target_id and partner.id <> old.id and not partner.is_excluded) then
      raise exception 'TAKEOFF_REDUCTION_INVALID' using errcode = '22023';
    end if;
  elsif target - array['reason', 'geometry_key', 'detail_page_id'] <> '{}'::jsonb
    or not exists (select 1 from public.takeoff_vector_pages detail join public.takeoff_jobs detail_job
      on detail_job.id = detail.job_id and detail_job.tenant_id = detail.tenant_id
      where detail.tenant_id = old.tenant_id and detail_job.project_id = dossier_id and detail.id = target_id
        and (version_id is not null or detail.job_id = old.job_id)) then
    raise exception 'TAKEOFF_REDUCTION_INVALID' using errcode = '22023';
  end if;

  select round((entry #>> (case reason when 'duplicate' then '{details,overlap_m}'::text[]
    else '{details,uncovered_m}'::text[] end))::numeric * 1000)::bigint
  into removed_mm
  from jsonb_array_elements(old.rule_results) as result(entry)
  where entry ->> 'status' = 'fail'
    and entry ->> 'code' = case reason when 'duplicate' then 'ZONE_OVERLAP_DUPLICATE' else 'ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN' end
    and entry #> '{details,reduction_target}' = target;
  -- A line is set aside when nothing would be left of it, to the centimetre the controls settle by.
  if removed_mm is null or removed_mm <= 0 or (aside and removed_mm < old.quantity * 1000 - 10)
    or (not aside and new.quantity <> old.quantity - removed_mm::numeric / 1000) then
    raise exception 'TAKEOFF_REDUCTION_INVALID' using errcode = '22023';
  end if;

  new.quantity_reductions := old.quantity_reductions || jsonb_build_array(target || jsonb_build_object('removed_mm', removed_mm)
    || case when request ? 'at_send' then jsonb_build_object('at_send', at_send) else '{}'::jsonb end);
  return new;
end;
$$;

-- The proof of a reduction is read by its target: the mark of the gesture is no part of it. Nothing else changes.
create or replace function private.check_takeoff_reduction_revision()
returns trigger language plpgsql volatile security definer set search_path = pg_catalog as $$
declare
  target jsonb := (new.quantity_reductions -> -1) - array['removed_mm', 'at_send'];
  proof jsonb;
  stamp text;
begin
  select entry -> 'details' into proof
  from jsonb_array_elements(old.rule_results) as result(entry)
  where entry ->> 'status' = 'fail'
    and entry ->> 'code' = case target ->> 'reason'
      when 'duplicate' then 'ZONE_OVERLAP_DUPLICATE' else 'ZONE_COVERAGE_NOT_ON_ENLARGED_PLAN' end
    and entry #> '{details,reduction_target}' = target;
  stamp := proof ->> 'reduction_revision_stamp';
  if stamp is not null and stamp ~ '^[0-9a-f]{64}$' then
    if target ->> 'reason' = 'duplicate' and proof -> 'duplicate_revision_independent' = 'true'::jsonb then
      return new;
    end if;
    if exists (select 1 from public.takeoff_jobs job
      where job.id = old.job_id and job.tenant_id = old.tenant_id
        and stamp = private.takeoff_reduction_revision_stamp(job.tenant_id, job.project_id)) then
      return new;
    end if;
  end if;
  raise exception 'TAKEOFF_REDUCTION_REVISION_CONFLICT' using errcode = 'PT409';
end;
$$;

-- Every duplicate shown for a takeoff settled by one gesture, or none: a single statement, as each save makes the
-- other lines wait for a new evaluation. Each line keeps its own checks and its own journal entry (the triggers above).
-- A line drawn whole on the other sheet gives no quantity: it is set aside, with its reason. Both keep the line they gave
-- way to, and the mark of this gesture.
create function public.settle_takeoff_duplicates_for_review(p_tenant_id uuid, p_job_id uuid, p_lines jsonb)
returns integer
language plpgsql security invoker set search_path = pg_catalog, pg_temp as $$
declare
  version_id uuid;
  settled integer;
begin
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines) not between 1 and 1000 then
    raise exception 'TAKEOFF_ITEM_PATCH_INVALID' using errcode = '22023';
  end if;
  select job.estimate_version_id into version_id from public.takeoff_jobs job
  where job.id = p_job_id and job.tenant_id = p_tenant_id;
  if not found then
    raise exception 'TAKEOFF_REDUCTION_REVISION_CONFLICT' using errcode = 'PT409';
  end if;

  -- The locks of update_takeoff_item_for_review, in its order.
  perform pg_advisory_xact_lock(hashtextextended(case when version_id is null then 'takeoff-job-rules:' || p_job_id::text
    else 'takeoff-rules:' || version_id::text end, 0));
  if version_id is null then
    perform pg_advisory_xact_lock(hashtextextended('takeoff-job:' || p_job_id::text, 0));
  end if;

  update public.takeoff_items as item set
    quantity = coalesce(line.quantity, item.quantity),
    quantity_reductions = jsonb_build_object('target', line.target, 'expected_updated_at', line.updated_at,
      'expected_rules_evaluated_at', line.rules_evaluated_at,
      'at_send', case when line.quantity is null then 'set_aside' else 'reduced' end),
    is_excluded = line.quantity is null,
    exclusion_reason = case when line.quantity is null then line.exclusion_reason end,
    updated_at = clock_timestamp()
  from jsonb_to_recordset(p_lines) as line(item_id uuid, updated_at timestamptz, rules_evaluated_at timestamptz,
    quantity numeric, target jsonb, exclusion_reason text)
  where item.id = line.item_id and item.job_id = p_job_id and item.tenant_id = p_tenant_id
    and not item.is_excluded and not item.rules_stale
    and item.updated_at = line.updated_at and item.rules_evaluated_at = line.rules_evaluated_at;
  get diagnostics settled = row_count;
  if settled <> jsonb_array_length(p_lines) then
    raise exception 'TAKEOFF_REDUCTION_REVISION_CONFLICT' using errcode = 'PT409';
  end if;
  return settled;
end;
$$;
revoke all on function public.settle_takeoff_duplicates_for_review(uuid, uuid, jsonb) from public, anon;
grant execute on function public.settle_takeoff_duplicates_for_review(uuid, uuid, jsonb) to authenticated;
