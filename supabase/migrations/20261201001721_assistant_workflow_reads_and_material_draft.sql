-- A bounded CCTP view for the assistant, under the same authorization as the coverage workspace.
create function public.read_assistant_unlinked_cctp_requirements(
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
    where review.version_id = p_version_id
      and review.project_id = (context->>'project_id')::uuid
      and review.tenant_id = (context->>'tenant_id')::uuid
      and not requirement.archived
      and (p_after_id is null or requirement.id > p_after_id)
      and not exists (
        select 1 from private.estimate_source_coverage_links link
        where link.requirement_id = requirement.id and link.kind in ('line', 'component')
      )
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
      then (array_agg(page.id order by page.id))[p_limit] end
  ) into result
  from page
  left join lateral (
    select jsonb_build_object('copyId', reference.id, 'page', source.page, 'excerpt', left(source.excerpt, 500)) as value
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

revoke all on function public.read_assistant_unlinked_cctp_requirements(uuid, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.read_assistant_unlinked_cctp_requirements(uuid, uuid, integer) to authenticated;

-- One explicit submit creates both draft rows. The caller's UUID identifies a retry of the same form.
create function public.save_assistant_material_draft(
  p_id uuid,
  p_project_id uuid,
  p_technician_id uuid,
  p_product_type text,
  p_quantity numeric,
  p_unit text default null,
  p_dimension text default null,
  p_needed_on date default null,
  p_source_text text default null
) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  actor uuid := auth.uid();
  tenant uuid := public.current_tenant_id();
  draft_product_type text := nullif(btrim(p_product_type), '');
  draft_unit text := nullif(btrim(p_unit), '');
  draft_dimension text := nullif(btrim(p_dimension), '');
  draft_source_text text := nullif(btrim(p_source_text), '');
  saved_id uuid;
begin
  if p_id is null or draft_product_type is null or p_quantity is null
    or p_quantity <= 0 or p_quantity > 1000000 or p_quantity <> trunc(p_quantity, 3)
    or char_length(draft_product_type) > 200 or char_length(draft_unit) > 20
    or char_length(draft_dimension) > 80 or char_length(draft_source_text) > 2000 then
    raise exception using errcode = '22023', message = 'ASSISTANT_MATERIAL_DRAFT_INVALID';
  end if;

  if not exists (
    select 1 from public.estimate_projects project
    where project.id = p_project_id and project.tenant_id = tenant and not project.is_archived
  ) then
    raise exception using errcode = '42501', message = 'ASSISTANT_MATERIAL_DRAFT_AFFAIRE';
  end if;

  if not exists (
    select 1 from public.material_request_technicians technician
    where technician.id = p_technician_id and technician.tenant_id = tenant and technician.is_active
  ) then
    raise exception using errcode = '22023', message = 'ASSISTANT_MATERIAL_DRAFT_TECHNICIAN';
  end if;

  insert into public.material_requests (id, project_id, tenant_id, technician_id, created_by, needed_on, source_text)
  values (p_id, p_project_id, tenant, p_technician_id, actor, p_needed_on, draft_source_text)
  on conflict (id) do nothing returning id into saved_id;

  if saved_id is not null then
    insert into public.material_request_lines (id, request_id, position, product_type, quantity, unit, dimension, original_text)
    values (p_id, p_id, 1, draft_product_type, p_quantity, draft_unit, draft_dimension, left(draft_source_text, 500));
    return saved_id;
  end if;

  if exists (
    select 1 from public.material_requests request
    join public.material_request_lines line on line.id = p_id and line.request_id = request.id
    where request.id = p_id and request.created_by = actor and request.tenant_id = tenant
      and request.project_id = p_project_id and request.technician_id = p_technician_id
      and request.needed_on is not distinct from p_needed_on
      and request.source_text is not distinct from draft_source_text
      and line.position = 1 and line.status = 'draft' and line.product_type = draft_product_type
      and line.quantity = p_quantity
      and line.unit is not distinct from draft_unit
      and line.dimension is not distinct from draft_dimension
      and line.original_text is not distinct from left(draft_source_text, 500)
  ) then
    return p_id;
  end if;

  raise exception using errcode = '23505', message = 'ASSISTANT_MATERIAL_DRAFT_CONFLICT';
end;
$$;

revoke all on function public.save_assistant_material_draft(uuid, uuid, uuid, text, numeric, text, text, date, text)
  from public, anon, authenticated, service_role;
grant execute on function public.save_assistant_material_draft(uuid, uuid, uuid, text, numeric, text, text, date, text)
  to authenticated;
