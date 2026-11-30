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
    when line.was_not_priced and line.pricing_status = 'priced' and coalesce(line.unit_price_ht_cents, 0) < 2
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

-- A paste undo may remove an unresolved line it just created. Verify the actor, version and persisted inputs
-- from the original batch receipt. Moving it up or down during insertion does not change those inputs.
create function private.estimate_batch_can_undo_creation(
  line public.estimate_items, original_operation_key uuid, actor_id uuid
)
returns boolean language sql stable set search_path = '' as $$
  select exists (
    select 1 from private.estimate_batch_receipts receipt
    cross join lateral jsonb_array_elements(receipt.response->'results') result(value)
    cross join lateral (select result.value->'data'->'item' as created, to_jsonb(line) as current) snapshot
    where receipt.tenant_id = line.tenant_id and receipt.version_id = line.version_id
      and receipt.actor_id = $3 and receipt.operation_key = original_operation_key
      and result.value->>'op' = 'create' and result.value->>'status' = 'ok'
      and snapshot.created->>'id' = line.id::text
      and snapshot.created ? 'source_metadata'
      and snapshot.created->'source_metadata' = snapshot.current->'source_metadata'
      and not exists (
        select 1 from unnest(array['created_at','parent_id','title','description','aid','quantity','unit_code',
          'unit_price_ht_cents','tax_rate_bp','line_nature','pricing_status','was_not_priced','status_reason','offer_choice',
          'category_id','supply_type_id','product_id','selected_supplier_price_id','fo_price_origin','k_fo','k_fo_manual',
          'h_mo_per_unit','h_mo_atelier_per_unit','h_mo_chantier_per_unit','h_mo','h_mo_atelier','h_mo_chantier',
          'k_mo','k_mo_atelier','k_mo_chantier','h_mo_majoration','labor_role_id','labor_role_atelier_id',
          'labor_role_chantier_id','source_provider','source_job_id','source_file_name','source_page']) fields(key)
        where coalesce(snapshot.created->fields.key, 'null'::jsonb) is distinct from
          coalesce(snapshot.current->fields.key, 'null'::jsonb)
      )
  )
$$;
revoke all on function private.estimate_batch_can_undo_creation(public.estimate_items, uuid, uuid)
  from public, anon, authenticated, service_role;

-- Dry runs and the transactional writer use the same receipt check. Only eligible pairs from the caller's own
-- receipt are returned, never saved items from the receipt.
create function public.read_estimate_batch_undo_eligible(p_version_id uuid, p_proofs jsonb)
returns text[] language plpgsql stable security definer set search_path = '' as $$
declare
  ctx jsonb := private.estimate_batch_context(p_version_id, true);
begin
  if jsonb_typeof(p_proofs) is distinct from 'array' or jsonb_array_length(p_proofs) > 1000 then
    raise invalid_parameter_value using message = 'INVALID_INPUT';
  end if;
  return array(
    select item.id::text || ':' || proof.creation_key::text from jsonb_to_recordset(p_proofs) proof(id uuid, creation_key uuid)
    join public.estimate_items item on item.id = proof.id and item.version_id = p_version_id
      and item.tenant_id = (ctx->>'tenant_id')::uuid
    where private.estimate_batch_can_undo_creation(item, proof.creation_key, (ctx->>'actor_id')::uuid)
  );
end;
$$;
revoke all on function public.read_estimate_batch_undo_eligible(uuid, jsonb) from public, anon, service_role;
grant execute on function public.read_estimate_batch_undo_eligible(uuid, jsonb) to authenticated;

-- Refuse deletion in the editor batch, including removal through a parent section. Other workflows own their deletions.
do $patch$
declare
  definition text;
  canonical_delete constant text := $anchor$when 'delete' then array['op','id']$anchor$;
  canonical_id constant text := $anchor$if name in('update','delete') then$anchor$;
  delete_anchor constant text := 'delete from public.estimate_items where id=item_id and version_id=p_version_id;';
  failure_anchor constant text := $anchor$if failure_message not in('ESTIMATE_ANALYSIS_OUT_OF_SCOPE',$anchor$;
begin
  definition := pg_get_functiondef('private.canonical_estimate_batch_operations(jsonb)'::regprocedure);
  if cardinality(string_to_array(definition, canonical_delete)) <> 2
    or cardinality(string_to_array(definition, canonical_id)) <> 2 then
    raise exception 'TI698_CANONICAL_BATCH_ANCHORS_CHANGED';
  end if;
  definition := replace(definition, canonical_delete, $guard$when 'delete' then array['op','id','undo_creation_operation_key','undo_creation_proofs']$guard$);
  definition := replace(definition, canonical_id, $guard$
    if name = 'delete' and op ? 'undo_creation_operation_key' then
      if jsonb_typeof(op->'undo_creation_operation_key') is distinct from 'string' then perform private.estimate_batch_error('INVALID_INPUT'); end if;
      op := jsonb_set(op, '{undo_creation_operation_key}', to_jsonb((op->>'undo_creation_operation_key')::uuid));
    end if;
    if name = 'delete' and op ? 'undo_creation_proofs' then
      if jsonb_typeof(op->'undo_creation_proofs') is distinct from 'object' then perform private.estimate_batch_error('INVALID_INPUT'); end if;
      if (select count(*) from jsonb_each(op->'undo_creation_proofs')) > 1000 then perform private.estimate_batch_error('INVALID_INPUT'); end if;
      op := jsonb_set(op, '{undo_creation_proofs}', coalesce((
        select jsonb_object_agg(proof.item_id::uuid::text, (proof.creation_key #>> '{}')::uuid)
        from jsonb_each(op->'undo_creation_proofs') proof(item_id, creation_key)
      ), '{}'::jsonb));
    end if;
    if name in('update','delete') then$guard$);
  execute definition;
  definition := pg_get_functiondef(
    'public.commit_estimate_batch(uuid,uuid,timestamptz,uuid,jsonb,jsonb,jsonb,jsonb,jsonb,jsonb)'::regprocedure
  );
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
              and not private.estimate_batch_can_undo_creation(removed, coalesce(
                (op->'undo_creation_proofs'->>removed.id::text)::uuid,
                case when removed.id = item_id then (op->>'undo_creation_operation_key')::uuid end
              ), actor)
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
