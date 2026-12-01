-- TI-759. Keep the quantities of existing lines without inventing a target for past edits.
alter table public.takeoff_items add column quantity_reductions jsonb not null default '[]'::jsonb
  constraint takeoff_items_quantity_reductions_array check (
    case when jsonb_typeof(quantity_reductions) = 'array' then jsonb_array_length(quantity_reductions) <= 64 else false end
  );
comment on column public.takeoff_items.quantity_reductions is
  'Active guided deductions from the saved quantity, each with a reason, target geometry and amount in millimetres.';

create function private.takeoff_reduction_revision_stamp(p_tenant_id uuid, p_project_id uuid)
returns text language sql stable security invoker set search_path = pg_catalog as $$
  select encode(sha256(convert_to(jsonb_build_array(p_tenant_id, p_project_id,
    takeoff_internal.rule_dossier_revision_stamp(p_tenant_id, p_project_id))::text, 'UTF8')), 'hex');
$$;
revoke all on function private.takeoff_reduction_revision_stamp(uuid, uuid) from public, anon, authenticated, service_role;

-- The evaluator gets the fingerprint and the data it certifies from one statement snapshot.
-- Use the same dossier selection as TI-758, including plan files changed outside preparation.
create function public.read_takeoff_rule_revision_inputs(p_tenant_id uuid, p_project_id uuid)
returns jsonb language sql stable security definer set search_path = pg_catalog as $$
  select jsonb_build_object(
    'stamp', private.takeoff_reduction_revision_stamp(p_tenant_id, p_project_id),
    'draft', (select prep.draft from public.takeoff_preparations prep
      where prep.tenant_id = p_tenant_id and prep.project_id = p_project_id),
    'files', coalesce((select jsonb_agg(to_jsonb(source) order by source.id) from (
      select file.id, file.plan_set_id, file.file_name, file.file_path, file.file_size_bytes, file.file_hash,
        file.page_count, file.updated_at, jsonb_build_object(
          'original_file_name', file.metadata -> 'original_file_name', 'revision', file.metadata -> 'revision',
          'logical_document_id', file.metadata -> 'logical_document_id') as metadata
      from public.plan_sets plans join public.plan_files file
        on file.plan_set_id = plans.id and file.tenant_id = plans.tenant_id
      where plans.tenant_id = p_tenant_id and plans.project_id = p_project_id
        and (file.metadata ->> 'intake_cleanup_pending') is distinct from 'true'
    ) source), '[]'::jsonb));
$$;
revoke all on function public.read_takeoff_rule_revision_inputs(uuid, uuid) from public, anon, authenticated;
grant execute on function public.read_takeoff_rule_revision_inputs(uuid, uuid) to service_role;

-- Keep the review guard and its attestation behavior. The new field has its own validator (aad, below).
-- PostgreSQL expands SELECT * in a SQL-standard function body when it is defined.
-- Rebind the existing invoker wrapper to the new composite row without changing its ACL.
create or replace function public.read_takeoff_apply_items(p_tenant_id uuid, p_job_id uuid)
returns setof public.takeoff_items
language sql stable security invoker set search_path = pg_catalog
begin atomic
  select * from private.read_takeoff_apply_items(p_tenant_id, p_job_id);
end;

create or replace function public.enforce_authenticated_takeoff_item_fields()
returns trigger
language plpgsql
set search_path = pg_catalog
as $$
declare
  parent_status public.takeoff_job_status;
  parent_level public.takeoff_job_level;
begin
  if current_user <> 'authenticated'
    or coalesce(current_setting('app.takeoff_apply_atomic', true), '') = 'on'
  then
    return new;
  end if;

  select job.status, job.level
    into parent_status, parent_level
  from public.takeoff_jobs as job
  where job.id = new.job_id
    and job.tenant_id = new.tenant_id;

  if parent_status is distinct from 'completed'::public.takeoff_job_status then
    raise exception 'TAKEOFF_ITEM_COMPLETED_JOB_REQUIRED' using errcode = '42501';
  end if;

  if (to_jsonb(new) - array[
    'designation', 'quantity', 'unit', 'is_excluded', 'exclusion_reason',
    'is_verified', 'verification_justification', 'verified_at', 'verified_by', 'evidence', 'source_page',
    'quantity_entered_at', 'quantity_entered_by', 'quantity_entry_category', 'quantity_entry_note', 'quantity_reductions', 'updated_at'
  ]) is distinct from (to_jsonb(old) - array[
    'designation', 'quantity', 'unit', 'is_excluded', 'exclusion_reason',
    'is_verified', 'verification_justification', 'verified_at', 'verified_by', 'evidence', 'source_page',
    'quantity_entered_at', 'quantity_entered_by', 'quantity_entry_category', 'quantity_entry_note', 'quantity_reductions', 'updated_at'
  ]) then
    raise exception 'TAKEOFF_ITEM_TRUSTED_FIELDS_IMMUTABLE' using errcode = '42501';
  end if;

  -- Any content edit invalidates an earlier attestation unless the caller
  -- explicitly re-attests the new value in the same statement.
  if old.is_verified
    and (
      new.designation is distinct from old.designation
      or new.quantity is distinct from old.quantity
      or new.unit is distinct from old.unit
      or new.is_excluded is distinct from old.is_excluded
      or new.exclusion_reason is distinct from old.exclusion_reason
      or new.evidence is distinct from old.evidence
      or new.source_page is distinct from old.source_page
    )
    and new.is_verified is not distinct from old.is_verified
    and new.verified_at is not distinct from old.verified_at
    and new.verified_by is not distinct from old.verified_by
  then
    new.is_verified := false;
    new.verified_at := null;
    new.verified_by := null;
  end if;

  if new.is_verified is distinct from old.is_verified
    or new.verified_at is distinct from old.verified_at
    or new.verified_by is distinct from old.verified_by
  then
    if new.is_verified then
      if new.verified_by is distinct from (select auth.uid())
        or new.verified_at is null
      then
        raise exception 'TAKEOFF_ITEM_VERIFICATION_INVALID' using errcode = '42501';
      end if;
    elsif new.verified_by is not null or new.verified_at is not null then
      raise exception 'TAKEOFF_ITEM_VERIFICATION_INVALID' using errcode = '42501';
    end if;
  end if;

  if parent_level = 'C'::public.takeoff_job_level
    and new.is_verified
    and (
      nullif(btrim(new.evidence), '') is null
      or new.source_page is null
      or new.source_page < 1
    )
  then
    raise exception 'TAKEOFF_ITEM_VERIFICATION_PROOF_REQUIRED' using errcode = '42501';
  end if;

  -- TI-686 D12: what an entry rests on is written with its attestation (a new time), never on its own.
  if (new.quantity_entry_category is distinct from old.quantity_entry_category
      or new.quantity_entry_note is distinct from old.quantity_entry_note)
    and new.quantity_entered_at is not distinct from old.quantity_entered_at
  then
    raise exception 'TAKEOFF_ITEM_QUANTITY_ENTRY_INVALID' using errcode = '42501';
  end if;

  -- TI-664: a typed quantity is attested by its author, now; a quantity changed
  -- without a new attestation is no longer the one entered, nor what it rested on.
  if new.quantity is distinct from old.quantity
    and new.quantity_entered_by is not distinct from old.quantity_entered_by
    and new.quantity_entered_at is not distinct from old.quantity_entered_at
  then
    new.quantity_entered_by := null;
    new.quantity_entered_at := null;
    new.quantity_entry_category := null;
    new.quantity_entry_note := null;
  end if;

  if new.quantity_entered_by is distinct from old.quantity_entered_by
    or new.quantity_entered_at is distinct from old.quantity_entered_at
  then
    if new.quantity_entered_by is not null then
      -- TI-686 D12: an attestation says what the quantity rests on.
      if new.quantity_entered_by is distinct from (select auth.uid())
        or new.quantity_entered_at is null
        or new.quantity_entry_category is null
      then
        raise exception 'TAKEOFF_ITEM_QUANTITY_ENTRY_INVALID' using errcode = '42501';
      end if;
    elsif new.quantity_entered_at is not null then
      raise exception 'TAKEOFF_ITEM_QUANTITY_ENTRY_INVALID' using errcode = '42501';
    end if;
  end if;

  -- TI-664: the rules read the quantity, its entry (TI-686 D12: its category),
  -- the unit, the exclusion and the page (the scale rule) as they are now;
  -- after a client edit their results wait for the server.
  if (old.rules_evaluated_at is not null or old.rules_stale)
    and (
      new.quantity is distinct from old.quantity
      or new.quantity_entered_by is distinct from old.quantity_entered_by
      or new.quantity_entry_category is distinct from old.quantity_entry_category
      or new.unit is distinct from old.unit
      or new.is_excluded is distinct from old.is_excluded
      or new.source_page is distinct from old.source_page
    )
  then
    new.rules_stale := true;
    new.rules_stale_at := pg_catalog.clock_timestamp();
  end if;

  return new;
end;
$$;

-- Store the target and quantity in the same update. Only the six-argument RPC can submit a target
-- in p_fields. The table trigger also checks both tokens and the stored offer on every direct write.
create or replace function public.update_takeoff_item_for_review(
  p_tenant_id uuid, p_job_id uuid, p_item_id uuid, p_expected_updated_at timestamptz,
  p_fields jsonb, p_expected_rules_evaluated_at timestamptz
)
returns setof public.takeoff_items
language plpgsql security invoker set search_path = pg_catalog, pg_temp as $$
declare
  version_id uuid;
  assignments text;
begin
  select job.estimate_version_id into version_id from public.takeoff_jobs job
  where job.id = p_job_id and job.tenant_id = p_tenant_id;
  if not found or p_expected_rules_evaluated_at is null then return; end if;

  perform pg_advisory_xact_lock(hashtextextended(case when version_id is null then 'takeoff-job-rules:' || p_job_id::text
    else 'takeoff-rules:' || version_id::text end, 0));
  if version_id is null then
    perform pg_advisory_xact_lock(hashtextextended('takeoff-job:' || p_job_id::text, 0));
  end if;

  if not exists (select 1 from public.takeoff_items item
    where item.id = p_item_id and item.job_id = p_job_id and item.tenant_id = p_tenant_id
      and not item.rules_stale and item.rules_evaluated_at = p_expected_rules_evaluated_at) then return; end if;

  if not coalesce(p_fields ? 'quantity_reductions', false) then
    return query select * from public.update_takeoff_item_for_review(
      p_tenant_id, p_job_id, p_item_id, p_expected_updated_at, p_fields
    );
    return;
  end if;

  if jsonb_typeof(p_fields) is distinct from 'object' or not (p_fields ? 'quantity')
    or p_fields - array[
      'quantity', 'quantity_reductions', 'updated_at', 'quantity_entered_at', 'quantity_entered_by',
      'quantity_entry_category', 'quantity_entry_note', 'is_verified', 'verified_at', 'verified_by'
    ] <> '{}'::jsonb then
    raise exception 'TAKEOFF_ITEM_PATCH_INVALID' using errcode = '22023';
  end if;

  select string_agg(format('%I = patch.%I', field.name, field.name), ', ' order by field.name)
  into assignments from jsonb_object_keys(p_fields) as field(name);
  return query execute format(
    'update public.takeoff_items as item set %s
     from jsonb_populate_record(null::public.takeoff_items, $1) as patch
     where item.id = $2 and item.job_id = $3 and item.tenant_id = $4 and item.updated_at = $5
       and not item.rules_stale and item.rules_evaluated_at = $6
     returning item.*', assignments
  ) using p_fields || jsonb_build_object('quantity_reductions', jsonb_build_object(
    'target', p_fields -> 'quantity_reductions', 'expected_updated_at', p_expected_updated_at,
    'expected_rules_evaluated_at', p_expected_rules_evaluated_at)),
    p_item_id, p_job_id, p_tenant_id, p_expected_updated_at, p_expected_rules_evaluated_at;
exception when sqlstate 'PT409' then
  if sqlerrm <> 'TAKEOFF_REDUCTION_REVISION_CONFLICT' then raise; end if;
  return;
end;
$$;

create function private.apply_takeoff_quantity_reduction()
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
begin
  if tg_op = 'INSERT' then
    if request is distinct from '[]'::jsonb then
      raise exception 'TAKEOFF_REDUCTION_INVALID' using errcode = '22023';
    end if;
    return new;
  end if;
  if request is not distinct from old.quantity_reductions then
    if new.quantity is distinct from old.quantity or new.unit is distinct from old.unit
      or new.source_page is distinct from old.source_page then
      new.quantity_reductions := '[]'::jsonb;
    end if;
    return new;
  end if;

  if current_user <> 'authenticated' or jsonb_typeof(request) is distinct from 'object'
    or request - array['target', 'expected_updated_at', 'expected_rules_evaluated_at'] <> '{}'::jsonb
    or (request ->> 'expected_updated_at')::timestamptz is distinct from old.updated_at
    or (request ->> 'expected_rules_evaluated_at')::timestamptz is distinct from old.rules_evaluated_at
    or jsonb_typeof(target) is distinct from 'object'
    or reason is null or reason not in ('duplicate', 'coverage')
    or coalesce(target ->> 'geometry_key', '') !~ '^[0-9a-f]{64}$'
    or old.rules_stale or old.rules_evaluated_at is null or old.is_excluded or new.is_excluded
    or new.quantity is null or new.quantity <= 0 or new.quantity >= old.quantity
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
          and (version_id is not null or partner.job_id = old.job_id)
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
  if removed_mm is null or removed_mm <= 0 or new.quantity <> old.quantity - removed_mm::numeric / 1000 then
    raise exception 'TAKEOFF_REDUCTION_INVALID' using errcode = '22023';
  end if;

  new.quantity_reductions := old.quantity_reductions || jsonb_build_array(target || jsonb_build_object('removed_mm', removed_mm));
  return new;
end;
$$;
revoke all on function private.apply_takeoff_quantity_reduction() from public, anon, authenticated;

create trigger aad_apply_takeoff_quantity_reduction before insert or update on public.takeoff_items
for each row execute function private.apply_takeoff_quantity_reduction();

-- Runs after aad, which authorizes the target through RLS and validates the debit.
-- Read the affaire after the line/rule locks using this volatile trigger's fresh
-- snapshot. A concurrent dossier edit can be ordered before or after this read.
create function private.check_takeoff_reduction_revision()
returns trigger language plpgsql volatile security definer set search_path = pg_catalog as $$
declare
  target jsonb := (new.quantity_reductions -> -1) - 'removed_mm';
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
revoke all on function private.check_takeoff_reduction_revision() from public, anon, authenticated, service_role;
create trigger aae_check_takeoff_reduction_revision before update on public.takeoff_items
for each row when (jsonb_array_length(new.quantity_reductions) > jsonb_array_length(old.quantity_reductions))
execute function private.check_takeoff_reduction_revision();

-- Keep the reason after a later manual quantity replaces the guided decisions on the row.
create or replace function public.audit_takeoff_item_decisions()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog
as $$
declare
  actor uuid := (select auth.uid());
begin
  if pg_catalog.current_setting('role', true) is distinct from 'authenticated'
    or coalesce(pg_catalog.current_setting('app.takeoff_apply_atomic', true), '') = 'on'
  then
    return null;
  end if;

  insert into public.audit_logs (tenant_id, user_id, table_name, record_id, estimate_version_id, action, after_data)
  select new.tenant_id, actor, 'takeoff_items', new.job_id, job.estimate_version_id, change.action,
    pg_catalog.jsonb_build_object('schema_version', 1, 'action', change.action, 'job_id', new.job_id,
      'tenant_id', new.tenant_id, 'user_id', actor, 'metadata', change.metadata)
  from (
    select field.position,
      case when field.name = 'is_excluded' and new.is_excluded then 'takeoff.item.excluded' else 'takeoff.item.modified' end
        as action,
      case when field.name = 'is_excluded' and new.is_excluded
        then pg_catalog.jsonb_build_object('item_id', new.id, 'is_excluded', true, 'reason', new.exclusion_reason)
        else pg_catalog.jsonb_build_object('item_id', new.id, 'field', field.name, 'previous_value', field.previous,
          'next_value', field.next, 'reason', null)
          || case when field.name = 'is_verified' and new.is_verified then pg_catalog.jsonb_build_object(
            'justification', new.verification_justification,
            'rule_failures', coalesce((select proof.failure_keys from takeoff_internal.rule_failure_proofs proof
              where proof.item_id = new.id), public.takeoff_rule_failure_keys(new.rule_results)))
            when field.name = 'quantity' and jsonb_array_length(new.quantity_reductions) > jsonb_array_length(old.quantity_reductions)
            then jsonb_build_object('reduction', new.quantity_reductions -> -1)
            else '{}'::jsonb end
      end as metadata
    from (values
      (1, 'designation', pg_catalog.to_jsonb(old.designation), pg_catalog.to_jsonb(new.designation)),
      (2, 'quantity', pg_catalog.to_jsonb(old.quantity), pg_catalog.to_jsonb(new.quantity)),
      (3, 'quantity_entered_by', pg_catalog.to_jsonb(old.quantity_entered_by), pg_catalog.to_jsonb(new.quantity_entered_by)),
      (4, 'unit', pg_catalog.to_jsonb(old.unit), pg_catalog.to_jsonb(new.unit)),
      (5, 'source_page', pg_catalog.to_jsonb(old.source_page), pg_catalog.to_jsonb(new.source_page)),
      (6, 'evidence', pg_catalog.to_jsonb(old.evidence), pg_catalog.to_jsonb(new.evidence)),
      (7, 'is_excluded', pg_catalog.to_jsonb(old.is_excluded), pg_catalog.to_jsonb(new.is_excluded)),
      -- The reason of a line that stays excluded (an exclusion carries its own, an inclusion clears it).
      (8, 'exclusion_reason',
        case when old.is_excluded is not distinct from new.is_excluded then pg_catalog.to_jsonb(old.exclusion_reason) end,
        case when old.is_excluded is not distinct from new.is_excluded then pg_catalog.to_jsonb(new.exclusion_reason) end),
      (9, 'is_verified', pg_catalog.to_jsonb(old.is_verified), pg_catalog.to_jsonb(new.is_verified)),
      (10, 'quantity_entry_category', pg_catalog.to_jsonb(old.quantity_entry_category),
        pg_catalog.to_jsonb(new.quantity_entry_category)),
      (11, 'quantity_entry_note', pg_catalog.to_jsonb(old.quantity_entry_note), pg_catalog.to_jsonb(new.quantity_entry_note))
    ) as field(position, name, previous, next)
    where field.previous is distinct from field.next
      -- A verification another user takes over is theirs (true to true, in their name).
      or (field.name = 'is_verified' and new.is_verified and (old.verified_by is distinct from new.verified_by
        or old.verification_justification is distinct from new.verification_justification))
  ) as change
  left join public.takeoff_jobs as job on job.id = new.job_id and job.tenant_id = new.tenant_id
  order by change.position;

  return null;
end;
$$;
