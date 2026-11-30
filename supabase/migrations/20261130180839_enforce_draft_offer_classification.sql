-- TI-682 / TI-698. Back the editor and offer lifecycle checks with persisted data.
begin;

create function private.offer_line_classification_error(line public.estimate_items)
returns text
language sql stable
set search_path = ''
as $$
  select case
    when line.item_type <> 'line' then null
    when line.pricing_status = 'not_priced' and not coalesce(
      public.estimate_offer_choice_valid(line.offer_choice, line.pricing_status), false
    ) then 'not_priced_unclassified'
    when line.was_not_priced and line.pricing_status in ('included', 'for_memory', 'out_of_scope', 'not_applicable')
      and not coalesce(public.estimate_status_reason_valid(line.status_reason), false) then 'excluded_without_reason'
    when line.was_not_priced and line.pricing_status = 'priced' and line.unit_price_ht_cents = 1
      and greatest(line.h_mo, line.h_mo_atelier, line.h_mo_chantier,
        line.h_mo_per_unit, line.h_mo_atelier_per_unit, line.h_mo_chantier_per_unit, 0) = 0
      then 'priced_line_placeholder_amount'
    when line.offer_choice is not null and not public.estimate_offer_choice_valid(line.offer_choice, line.pricing_status)
      then 'offer_choice_unreadable'
  end
$$;
revoke all on function private.offer_line_classification_error(public.estimate_items)
  from public, anon, authenticated, service_role;

create function private.check_draft_offer_classification()
returns trigger
language plpgsql security definer
set search_path = ''
as $$
declare
  blocked_line_id uuid;
  reason text;
begin
  select item.id, problem.reason into blocked_line_id, reason
  from public.estimate_items as item
  cross join lateral (select private.offer_line_classification_error(item) as reason) as problem
  where item.tenant_id = new.tenant_id and item.version_id = new.id and item.item_type = 'line'
    and problem.reason is not null
  limit 1;
  if found then
    raise check_violation using message = 'ESTIMATE_OFFER_CLASSIFICATION_REQUIRED',
      detail = jsonb_build_object('item_id', blocked_line_id, 'reason', reason)::text;
  end if;

  if lower(regexp_replace(normalize(coalesce(new.exclusions, ''), NFD), '[^[:alnum:]]', '', 'g')) in ('', 'neant')
    and exists (
      select 1 from public.estimate_items as item
      where item.tenant_id = new.tenant_id and item.version_id = new.id and item.item_type = 'line'
        and item.offer_choice->>'kind' in ('reserve', 'provisional_quantity')
    )
  then
    raise check_violation using message = 'ESTIMATE_OFFER_LIMITS_REQUIRED';
  end if;
  return new;
end;
$$;
revoke all on function private.check_draft_offer_classification() from public, anon, authenticated, service_role;

create trigger check_draft_offer_classification
before update of status on public.estimate_versions
for each row when (old.status = 'draft' and new.status in ('sending', 'sent') and old.calc_engine_version = 3)
execute function private.check_draft_offer_classification();

-- Refuse deletion in the editor batch, including removal through a parent section. Other workflows own their deletions.
do $patch$
declare
  definition text := pg_get_functiondef(
    'public.commit_estimate_batch(uuid,uuid,timestamptz,uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)'::regprocedure
  );
  delete_anchor constant text := 'delete from public.estimate_items where id=item_id and version_id=p_version_id;';
  failure_anchor constant text := $anchor$if failure_message not in('ESTIMATE_ANALYSIS_OUT_OF_SCOPE',$anchor$;
begin
  if cardinality(string_to_array(definition, delete_anchor)) <> 2
    or cardinality(string_to_array(definition, failure_anchor)) <> 2 then
    raise exception 'TI698_ESTIMATE_BATCH_ANCHORS_CHANGED';
  end if;
  definition := replace(definition, delete_anchor, $guard$
          if is_v3 and exists (
            select 1 from public.estimate_items as removed
            where removed.id = any(deleted_ids) and removed.version_id = p_version_id
              and removed.tenant_id = target_tenant and removed.item_type = 'line'
              and private.offer_line_classification_error(removed) is not null
          ) then
            raise check_violation using message = 'ESTIMATE_OFFER_LINE_DELETE_REQUIRES_CLASSIFICATION';
          end if;
          delete from public.estimate_items where id=item_id and version_id=p_version_id;
$guard$);
  definition := replace(definition, failure_anchor,
    failure_anchor || quote_literal('ESTIMATE_OFFER_LINE_DELETE_REQUIRES_CLASSIFICATION') || ',');
  execute definition;
end;
$patch$;

commit;
