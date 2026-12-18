-- Keep the service-only invoker, signature and ACL. An old installation refuses
-- the null reviewer before opening a cycle. Only a direct admin request may omit it.
do $migration$
declare
  target regprocedure := 'public.open_estimate_review_cycle(uuid,uuid,uuid,uuid,uuid[],text,jsonb)'::regprocedure;
  definition text := pg_catalog.pg_get_functiondef(target);
  before_input text := '  if p_version_id is null';
  before_replay text := '  if existing_cycle.id is not null' || chr(10) || '    and existing_cycle.requested_content_revision =';
  bind_admin text := $bind$  if normalized_event_metadata ->> 'source' = 'admin_direct' then
    if p_assigned_reviewer_id is not null then
      raise exception using errcode = '22023', message = 'ESTIMATE_DIRECT_REVIEW_INVALID';
    end if;
    p_assigned_reviewer_id := p_actor_user_id;
  end if;

$bind$;
  guard text := $guard$  -- The draft, review cycles and pending approvals are locked above.
  -- Refuse a concurrent submission BEFORE the normal replay/supersession path.
  if normalized_event_metadata ->> 'source' = 'admin_direct' then
    perform 1 from public.tenant_memberships m
      where m.tenant_id = p_tenant_id and m.user_id = p_actor_user_id
        and m.role = 'admin'::public.tenant_role for share;
    if not found then
      raise exception using errcode = '42501', message = 'ESTIMATE_REVIEW_OPEN_FORBIDDEN';
    end if;
    select cycle.* into latest_cycle from public.estimate_review_cycles cycle
      where cycle.tenant_id = p_tenant_id and cycle.version_id = p_version_id
      order by cycle.cycle_number desc limit 1;
    if existing_cycle.id is not null
       or (normalized_event_metadata ->> 'expectedRevision') is distinct from target_version.content_revision::text
       or (normalized_event_metadata -> 'previousCycleId') is distinct from coalesce(to_jsonb(latest_cycle.id), 'null'::jsonb)
       or exists (
         select 1 from public.estimate_approvals a
         where a.tenant_id = p_tenant_id and a.version_id = p_version_id
           and a.status = 'pending' and a.superseded_at is null
       ) then
      raise exception using errcode = '40001', message = 'ESTIMATE_DIRECT_REVIEW_CONFLICT';
    end if;
  end if;

$guard$;
begin
  if strpos(definition, 'ESTIMATE_DIRECT_REVIEW_CONFLICT') > 0 then
    if strpos(definition, bind_admin || before_input) > 0 and strpos(definition, guard || before_replay) > 0 then
      return;
    end if;
    raise exception 'Unexpected direct approval guard';
  end if;
  if array_length(string_to_array(definition, before_input), 1) <> 2
     or array_length(string_to_array(definition, before_replay), 1) <> 2
     or strpos(definition, 'for update of approval;') = 0
     or strpos(definition, 'for update of approval;') > strpos(definition, before_replay) then
    raise exception 'Unexpected review submission function, refusing to modify it';
  end if;
  execute replace(replace(definition, before_input, bind_admin || before_input),
    before_replay, guard || before_replay);
end;
$migration$;
