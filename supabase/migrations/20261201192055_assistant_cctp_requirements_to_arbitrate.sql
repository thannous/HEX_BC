-- The assistant's CCTP review lists the requirements still to arbitrate: active ones whose current treatment is
-- « Non arbitré » (no decision, or a last decision `unresolved`), with or without a link. Same reader, same rights and
-- same bounds as read_assistant_unlinked_cctp_requirements, which stays in place until a later removal. It reads only
-- what the coverage review already shows this member, and writes nothing.
create function public.read_assistant_cctp_requirements_to_arbitrate(
  p_version_id uuid,
  p_after_id uuid default null,
  p_limit integer default 10
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  context jsonb;
  result jsonb;
begin
  if p_limit is null or p_limit not between 1 and 10 then
    perform private.source_coverage_error('INVALID_INPUT');
  end if;
  context := private.source_coverage_context(auth.uid(), p_version_id);

  with candidates as (
    select requirement.id, requirement.prescription, review.id as review_id, review.active_copy_id
    from private.estimate_source_reviews review
    join private.estimate_source_coverage_requirements requirement on requirement.review_id = review.id
    left join private.estimate_source_coverage_events decision
      on decision.id = requirement.last_decision_id and decision.requirement_id = requirement.id
    where review.version_id = p_version_id
      and review.project_id = (context->>'project_id')::uuid
      and review.tenant_id = (context->>'tenant_id')::uuid
      and not requirement.archived
      and (p_after_id is null or requirement.id > p_after_id)
      -- The coverage review's own rule: the treatment is the last decision's, « unresolved » without one.
      and coalesce(decision.decision->>'treatment', 'unresolved') = 'unresolved'
    order by requirement.id
    limit p_limit + 1
  ), page as (
    select * from candidates order by id limit p_limit
  )
  select jsonb_build_object(
    'items', coalesce(jsonb_agg(jsonb_build_object(
      'id', page.id, 'prescription', left(page.prescription, 600), 'citation', citation.value
    ) order by page.id), '[]'::jsonb),
    'nextAfterId', case when (select count(*) from candidates) > p_limit
      then (array_agg(page.id order by page.id))[p_limit] end,
    -- The coverage review's write rule (draft estimate, active affaire, admin or owning engineer): the screen hides
    -- the arbitration buttons without it. The review itself still checks every write.
    'canDecide', not coalesce((context->>'is_archived')::boolean, false) and context->>'status' = 'draft'
      and (context->>'role' = 'admin' or (context->>'role' = 'engineer' and context->>'user_id' = auth.uid()::text))
  ) into result
  from page
  left join lateral (
    select jsonb_build_object('copyId', reference.id, 'page', source.page, 'excerpt', left(source.excerpt, 500),
      'fileName', left(nullif(btrim(reference.source_metadata->>'file_name'), ''), 180)) as value
    from private.estimate_source_coverage_citations source
    join private.estimate_source_reference_copies reference
      on reference.id = source.copy_id and reference.review_id = page.review_id
    where source.requirement_id = page.id and source.active
      and reference.state = 'verified' and source.page <= reference.page_count
    order by (reference.id = page.active_copy_id) desc, source.page, source.id
    limit 1
  ) citation on true;

  return result;
end;
$$;

revoke all on function public.read_assistant_cctp_requirements_to_arbitrate(uuid, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.read_assistant_cctp_requirements_to_arbitrate(uuid, uuid, integer) to authenticated;
