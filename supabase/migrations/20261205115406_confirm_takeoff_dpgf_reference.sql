begin;

-- Keep the existing review writer, including its receipt, target checks and ordinary entry path.
alter function public.review_takeoff_items(uuid, uuid, jsonb) rename to write_takeoff_item_review;
alter function public.write_takeoff_item_review(uuid, uuid, jsonb) set schema private;
revoke all on function private.write_takeoff_item_review(uuid, uuid, jsonb) from public, anon, authenticated, service_role;

create function public.review_takeoff_items(p_tenant_id uuid, p_project_id uuid, p_command jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  proposal jsonb := p_command -> 'dpgf_proposal';
  actor uuid := (select auth.uid());
  item_id_ uuid;
  intent_id_ uuid;
  answer_id_ uuid;
begin
  if proposal is null then
    return private.write_takeoff_item_review(p_tenant_id, p_project_id, p_command);
  end if;

  if actor is null or private.can_access_takeoff_scope(p_tenant_id, p_project_id, null, false) is not true
    or private.takeoff_item_list_writer(p_tenant_id, p_project_id, actor) is not true then
    raise exception 'TAKEOFF_ITEM_REVIEW_FORBIDDEN' using errcode = '42501';
  end if;

  if (pg_catalog.jsonb_typeof(proposal) = 'object'
    and pg_catalog.jsonb_typeof(p_command -> 'targets') = 'array'
    and pg_catalog.jsonb_typeof(p_command -> 'values') = 'array') is not true then
    raise exception 'TAKEOFF_ITEM_REVIEW_INVALID' using errcode = '22023';
  end if;
  if (private.takeoff_item_send_keys(proposal, array['quantity', 'unit', 'reference'])
    and p_command ->> 'gesture' = 'enter_quantity'
    and pg_catalog.jsonb_array_length(p_command -> 'targets') = 1
    and pg_catalog.jsonb_array_length(p_command -> 'values') = 1
    and private.takeoff_item_answer_is_uuid(p_command -> 'intent_key')
    and private.takeoff_item_answer_is_uuid(p_command #> '{targets,0,item_id}')
    and p_command #> '{targets,0,item_id}' = p_command #> '{values,0,item_id}'
    and private.takeoff_item_answer_is_number(proposal -> 'quantity', 0, 999999999.999999, false, true)
    and private.takeoff_item_answer_is_text(proposal -> 'unit', null, 16)
    and (proposal -> 'reference' = 'null'::jsonb or private.takeoff_item_answer_is_text(proposal -> 'reference', null, 160))
    and proposal -> 'quantity' = p_command #> '{values,0,quantity}'
    and proposal -> 'unit' = p_command #> '{values,0,unit}'
    and p_command #>> '{entry,category}' = 'dpgf_cctp'
    and p_command #>> '{entry,note}' = pg_catalog.regexp_replace(
      pg_catalog.concat_ws(' · ', 'Source DPGF', proposal ->> 'reference'), E'[ \\t\\n\\r\\f\\v]+$', 'g')) is not true then
    raise exception 'TAKEOFF_ITEM_REVIEW_INVALID' using errcode = '22023';
  end if;

  item_id_ := (p_command #>> '{targets,0,item_id}')::uuid;
  intent_id_ := (p_command ->> 'intent_key')::uuid;
  -- Same order as retention and entry-scope writers: project, review, list.
  perform 1 from public.estimate_projects p where (p.tenant_id, p.id) = (p_tenant_id, p_project_id) for key share;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('takeoff-item-review:' || p_project_id, 0));
  -- Let the writer verify the actor and command digest on a replay, even after a later list revision.
  if exists (select 1 from public.takeoff_item_review_commands c
      where (c.tenant_id, c.project_id, c.intent_key) = (p_tenant_id, p_project_id, intent_id_)) then
    return private.write_takeoff_item_review(p_tenant_id, p_project_id, p_command);
  end if;

  perform private.lock_takeoff_item_list(p_project_id);
  if not exists (
    select 1 from public.takeoff_list_revision_entries e
    where (e.tenant_id, e.project_id, e.item_id) = (p_tenant_id, p_project_id, item_id_)
      and e.revision_id = (select r.id from public.takeoff_list_revisions r
        where (r.tenant_id, r.project_id) = (p_tenant_id, p_project_id) order by r.revision desc limit 1)
      and e.origin_kind = 'dpgf'
      and e.reference_quantity = (proposal ->> 'quantity')::numeric
      and pg_catalog.btrim(e.expected_unit) = proposal ->> 'unit'
      and nullif(e.origin ->> 'reference', '') is not distinct from proposal ->> 'reference'
  ) or exists (
    select 1 from public.takeoff_item_entries e
    where (e.tenant_id, e.project_id, e.item_id) = (p_tenant_id, p_project_id, item_id_)
  ) then
    raise exception 'TAKEOFF_DPGF_REFERENCE_CHANGED' using errcode = '40001';
  end if;

  -- Manual edits of count marks lock their answer states, independently of the review key.
  for answer_id_ in
    select distinct p.answer_id from private.takeoff_item_reading_pairs(p_tenant_id, p_project_id, null) p
    where p.item_id = item_id_ and p.answer_id is not null order by p.answer_id
  loop
    perform private.lock_takeoff_count_marks_revision(answer_id_);
  end loop;
  if exists (
    select 1 from private.takeoff_item_reading_pairs(p_tenant_id, p_project_id, null) p
    where p.item_id = item_id_ and (p.outcome = 'measured' or private.takeoff_verified_count(p.answer_id) is not null)
  ) then
    raise exception 'TAKEOFF_DPGF_REFERENCE_CHANGED' using errcode = '40001';
  end if;

  return private.write_takeoff_item_review(p_tenant_id, p_project_id, p_command);
end;
$$;

revoke all on function public.review_takeoff_items(uuid, uuid, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.review_takeoff_items(uuid, uuid, jsonb) to authenticated;

comment on function public.review_takeoff_items(uuid, uuid, jsonb) is
  'Record a takeoff review gesture. A confirmed DPGF proposal must still match the latest list when its entry is written.';

commit;
