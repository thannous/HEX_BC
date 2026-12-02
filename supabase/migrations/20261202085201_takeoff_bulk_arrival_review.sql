-- TI-697: the grouped gesture commits each accepted row through the usual
-- optimistic review save. Check the existing single-source guard in the same
-- transaction while holding that save's session-independent locks.
begin;

create function private.check_grouped_takeoff_inclusion()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, pg_temp
as $$
declare
  selection text := coalesce(current_setting('app.takeoff_grouped_inclusion', true), '');
  arrival jsonb := old.metadata -> 'arrival_review';
  estimated boolean;
  pending_category text;
begin
  if selection not in ('displayed', 'estimate') then return new; end if;
  estimated := coalesce(public.takeoff_item_hypothesis_cause(old.metadata, old.quantity_entry_category) = 'estimated', false);

  if old.quantity_entry_category is null and (
    (jsonb_typeof(old.metadata #> '{rule_inputs,non_observable}') = 'string'
      and old.metadata #>> '{rule_inputs,non_observable}' <> '')
    or old.rule_results @> '[{"code":"NON_OBSERVABLE_TO_ENTER"}]'::jsonb
    or old.exclusion_reason = 'Hypothèse non présélectionnée : quantité non lisible sur un plan. Saisissez-la avec sa justification pour la compter.'
  ) then
    raise exception 'TAKEOFF_BULK_QUANTITY_ENTRY_REQUIRED' using errcode = '22023';
  end if;

  if old.exclusion_reason = arrival ->> 'reason' then
    pending_category := arrival ->> 'category';
  elsif estimated and old.exclusion_reason = 'Hypothèse non présélectionnée : quantité estimée, sans mesure sur un plan. Incluez la ligne pour la compter.' then
    pending_category := 'hypothesis';
  end if;

  if pending_category is null or pending_category not in ('vector', 'model_measure', 'count', 'hypothesis')
    or ((selection = 'estimate' or pending_category = 'hypothesis') and not estimated) then
    raise exception 'TAKEOFF_BULK_LINE_NOT_PENDING' using errcode = '22023';
  end if;

  if (new.source_page is null or new.source_page < 1 or nullif(btrim(new.evidence), '') is null)
    and exists (select 1 from public.takeoff_jobs job where job.id = new.job_id and job.tenant_id = new.tenant_id
      and job.level = 'C') then
    raise exception 'TAKEOFF_BULK_LOCALIZED_PROOF_REQUIRED' using errcode = '22023';
  end if;

  perform private.assert_takeoff_single_quantity_source(new.job_id);
  return new;
end;
$$;
revoke all on function private.check_grouped_takeoff_inclusion() from public, anon, authenticated, service_role;

create trigger check_grouped_takeoff_inclusion
after update of is_excluded on public.takeoff_items for each row
when (old.is_excluded and not new.is_excluded)
execute function private.check_grouped_takeoff_inclusion();

create or replace function public.update_takeoff_item_for_review(
  p_tenant_id uuid,
  p_job_id uuid,
  p_item_id uuid,
  p_expected_updated_at timestamptz,
  p_fields jsonb
)
returns setof public.takeoff_items
language plpgsql
security invoker
set search_path = pg_catalog, pg_temp
as $$
declare
  version_id uuid;
  assignments text;
  selection text := p_fields ->> 'bulk_selection';
  previous_selection text;
  preparation_snapshot jsonb;
begin
  if p_fields ? 'bulk_selection' then
    p_fields := p_fields - 'bulk_selection';
    if selection is null or selection not in ('displayed', 'estimate')
      or p_fields -> 'is_excluded' is distinct from 'false'::jsonb
      or p_fields -> 'exclusion_reason' is distinct from 'null'::jsonb
      or coalesce(p_fields -> 'is_verified', 'false'::jsonb) <> 'false'::jsonb
      or coalesce(p_fields -> 'verified_at', 'null'::jsonb) <> 'null'::jsonb
      or coalesce(p_fields -> 'verified_by', 'null'::jsonb) <> 'null'::jsonb
      or p_fields - array['is_excluded', 'exclusion_reason', 'updated_at', 'is_verified', 'verified_at', 'verified_by'] <> '{}'::jsonb then
      raise exception 'TAKEOFF_ITEM_PATCH_INVALID' using errcode = '22023';
    end if;
  end if;
  if jsonb_typeof(p_fields) is distinct from 'object'
    or p_fields - array[
      'designation', 'quantity', 'unit', 'source_page', 'is_excluded', 'exclusion_reason', 'is_verified',
      'verified_at', 'verified_by', 'verification_justification', 'evidence', 'quantity_entered_at', 'quantity_entered_by',
      'quantity_entry_category', 'quantity_entry_note', 'updated_at'
    ] <> '{}'::jsonb then
    raise exception 'TAKEOFF_ITEM_PATCH_INVALID' using errcode = '22023';
  end if;

  select string_agg(format('%I = patch.%I', field.name, field.name), ', ' order by field.name)
    into assignments
  from jsonb_object_keys(p_fields) as field(name);
  if assignments is null then return; end if;

  select job.estimate_version_id into version_id
  from public.takeoff_jobs job
  where job.id = p_job_id and job.tenant_id = p_tenant_id;
  if not found then return; end if;

  perform pg_advisory_xact_lock(hashtextextended(case when version_id is null then 'takeoff-job-rules:' || p_job_id::text
      else 'takeoff-rules:' || version_id::text end, 0));
  if version_id is null then
    perform pg_advisory_xact_lock(hashtextextended('takeoff-job:' || p_job_id::text, 0));
  end if;

  if selection is not null then
    select job.preparation_snapshot into preparation_snapshot from public.takeoff_jobs job
      where job.id = p_job_id and job.tenant_id = p_tenant_id and job.status = 'completed';
    if not found then return; end if;
    if selection = 'estimate' and preparation_snapshot #>> '{preparation,objective}' is distinct from 'estimate' then
      raise exception 'TAKEOFF_BULK_ESTIMATED_JOB_REQUIRED' using errcode = '22023';
    end if;
    previous_selection := coalesce(current_setting('app.takeoff_grouped_inclusion', true), '');
    perform set_config('app.takeoff_grouped_inclusion', selection, true);
  end if;

  return query execute format(
    'update public.takeoff_items as item set %s
     from jsonb_populate_record(null::public.takeoff_items, $1) as patch
     where item.id = $2 and item.job_id = $3 and item.tenant_id = $4 and item.updated_at = $5
       and ($6::text is null or item.is_excluded)
     returning item.*',
    assignments
  ) using p_fields, p_item_id, p_job_id, p_tenant_id, p_expected_updated_at, selection;

  if selection is not null then
    perform set_config('app.takeoff_grouped_inclusion', previous_selection, true);
  end if;
end;
$$;

commit;
