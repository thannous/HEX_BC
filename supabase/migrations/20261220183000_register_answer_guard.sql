-- Check the reviewed versions inside the existing service-only transaction, after
-- its FOR UPDATE. Older callers do not set these optional event fields.
do $migration$
declare
  body text := replace(pg_get_functiondef(
    'public.update_affaire_register_entry_with_event(uuid,jsonb,text,text,jsonb,jsonb,uuid)'::regprocedure
  ), chr(13), '');
  marker text := '  update public.affaire_register_entries' || chr(10) || '  set';
  guard text := $guard$
  if p_before_payload ? 'expectedUpdatedAt' and
     (current_entry.is_active is distinct from coalesce((p_before_payload->>'is_active')::boolean,true)
      or current_entry.updated_at is distinct from
        (p_before_payload->>'expectedUpdatedAt')::timestamptz) then
    raise exception using message = 'AFFAIRE_REGISTER_ANSWER_STALE';
  end if;
  if p_after_payload#>>'{answerSource,kind}' = 'takeoff' then
    perform 1 from public.takeoff_preparations
      where tenant_id = current_entry.tenant_id and project_id = current_entry.project_id
        and revision = (p_after_payload#>>'{answerSource,revision}')::bigint
      for share;
    if not found then raise exception using message = 'AFFAIRE_REGISTER_TAKEOFF_STALE'; end if;
  elsif p_after_payload#>>'{answerSource,kind}' = 'client' then
    perform 1 from public.estimate_projects
      where tenant_id = current_entry.tenant_id and id = current_entry.project_id
        and btrim(client_name) = p_after_payload#>>'{answerSource,name}'
      for share;
    if not found then raise exception using message = 'AFFAIRE_REGISTER_CLIENT_STALE'; end if;
  end if;
$guard$;
begin
  if array_length(string_to_array(body, marker), 1) <> 2 then
    raise exception 'Unexpected register transaction definition';
  end if;
  execute replace(body, marker, guard || marker);
end
$migration$;
