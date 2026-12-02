-- TI-744 (delivery 1): one confirmation of the assistant's draft saves a material request and all its dictated
-- lines in one transaction, or nothing. A new function beside save_assistant_material_draft (one line), which
-- stays for the deployed code until a later migration removes it. No table, column, policy or grant on data
-- changes: the function runs as the caller, so the row level security of material requests and their lines
-- decides who may write (an admin, or the engineer who owns the affaire), as for the one-line function.
--
-- Retries reuse one UUID. A resend identical to the saved request returns it without writing; a resend that
-- differs in any field, line or order is ASSISTANT_MATERIAL_DRAFT_CONFLICT. Two concurrent sends of one UUID
-- meet on the primary key: the second waits for the first, then compares. The dictated words are not kept
-- (source_text stays null), and each saved line is a draft whose quantity the member confirmed on screen.
create function public.save_assistant_material_request(
  p_id uuid,
  p_project_id uuid,
  p_lines jsonb,
  p_technician_id uuid default null,
  p_needed_on date default null,
  p_is_urgent boolean default false
) returns uuid
language plpgsql security invoker set search_path = '' as $$
declare
  -- ASSISTANT_MATERIAL_DRAFT_MAX_LINES in src/lib/assistant/workflow-contract.ts.
  max_lines constant integer := 50;
  actor uuid := auth.uid();
  tenant uuid := public.current_tenant_id();
  line_count integer;
  entry jsonb;
  quantity numeric;
  saved_id uuid;
begin
  if p_id is null or p_project_id is null or p_is_urgent is null or jsonb_typeof(p_lines) is distinct from 'array' then
    raise exception using errcode = '22023', message = 'ASSISTANT_MATERIAL_DRAFT_INVALID';
  end if;
  line_count := jsonb_array_length(p_lines);
  if line_count not between 1 and max_lines then
    raise exception using errcode = '22023', message = 'ASSISTANT_MATERIAL_DRAFT_LINE_LIMIT';
  end if;

  -- Each line: an article, a quantity, an optional unit and dimension, and nothing else. The bounds are those of
  -- the one-line function and of the line columns.
  for entry in select value from jsonb_array_elements(p_lines) loop
    if jsonb_typeof(entry) is distinct from 'object' then
      raise exception using errcode = '22023', message = 'ASSISTANT_MATERIAL_DRAFT_INVALID';
    end if;
    if entry - array['product_type', 'quantity', 'unit', 'dimension'] <> '{}'::jsonb
      or jsonb_typeof(entry->'product_type') is distinct from 'string'
      or jsonb_typeof(entry->'quantity') is distinct from 'number'
      or coalesce(jsonb_typeof(entry->'unit'), 'null') not in ('string', 'null')
      or coalesce(jsonb_typeof(entry->'dimension'), 'null') not in ('string', 'null') then
      raise exception using errcode = '22023', message = 'ASSISTANT_MATERIAL_DRAFT_INVALID';
    end if;
    quantity := (entry->>'quantity')::numeric;
    if nullif(btrim(entry->>'product_type'), '') is null or char_length(btrim(entry->>'product_type')) > 200
      or quantity <= 0 or quantity > 1000000 or quantity <> trunc(quantity, 3)
      or char_length(btrim(entry->>'unit')) > 20 or char_length(btrim(entry->>'dimension')) > 80 then
      raise exception using errcode = '22023', message = 'ASSISTANT_MATERIAL_DRAFT_INVALID';
    end if;
  end loop;

  if not exists (
    select 1 from public.estimate_projects project
    where project.id = p_project_id and project.tenant_id = tenant and not project.is_archived
  ) then
    raise exception using errcode = '42501', message = 'ASSISTANT_MATERIAL_DRAFT_AFFAIRE';
  end if;

  if p_technician_id is not null and not exists (
    select 1 from public.material_request_technicians technician
    where technician.id = p_technician_id and technician.tenant_id = tenant and technician.is_active
  ) then
    raise exception using errcode = '22023', message = 'ASSISTANT_MATERIAL_DRAFT_TECHNICIAN';
  end if;

  insert into public.material_requests (id, project_id, tenant_id, technician_id, created_by, needed_on, is_urgent)
  values (p_id, p_project_id, tenant, p_technician_id, actor, p_needed_on, p_is_urgent)
  on conflict (id) do nothing returning id into saved_id;

  if saved_id is not null then
    insert into public.material_request_lines (request_id, position, product_type, quantity, unit, dimension)
    select p_id, line.position, btrim(line.value->>'product_type'), (line.value->>'quantity')::numeric,
      nullif(btrim(line.value->>'unit'), ''), nullif(btrim(line.value->>'dimension'), '')
    from jsonb_array_elements(p_lines) with ordinality as line(value, position)
    order by line.position;
    return saved_id;
  end if;

  -- The same confirmation sent again: the request it saved, line for line, still untouched.
  if exists (
    select 1 from public.material_requests request
    where request.id = p_id and request.created_by = actor and request.tenant_id = tenant
      and request.project_id = p_project_id and request.technician_id is not distinct from p_technician_id
      and request.needed_on is not distinct from p_needed_on and request.is_urgent = p_is_urgent
      and request.source_text is null
  ) and (select count(*) from public.material_request_lines line where line.request_id = p_id) = line_count
    and not exists (
      select 1 from jsonb_array_elements(p_lines) with ordinality as sent(value, position)
      where not exists (
        select 1 from public.material_request_lines line
        where line.request_id = p_id and line.position = sent.position and line.status = 'draft'
          and not line.quantity_doubtful and line.original_text is null
          and line.product_type = btrim(sent.value->>'product_type')
          and line.quantity = (sent.value->>'quantity')::numeric
          and line.unit is not distinct from nullif(btrim(sent.value->>'unit'), '')
          and line.dimension is not distinct from nullif(btrim(sent.value->>'dimension'), '')
      )
    ) then
    return p_id;
  end if;

  raise exception using errcode = '23505', message = 'ASSISTANT_MATERIAL_DRAFT_CONFLICT';
end;
$$;

revoke all on function public.save_assistant_material_request(uuid, uuid, jsonb, uuid, date, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.save_assistant_material_request(uuid, uuid, jsonb, uuid, date, boolean)
  to authenticated;
