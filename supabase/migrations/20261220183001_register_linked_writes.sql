-- Keep linked writes on the same connection as the source lock. These two
-- invoker functions are only for the existing authenticated server workflows.
do $migration$
begin
  create function public.save_register_preparation_draft(
    p_tenant_id uuid, p_project_id uuid, p_entry_id uuid, p_expected_at timestamptz,
    p_actor uuid, p_revision integer, p_draft jsonb
  ) returns void language plpgsql security invoker set search_path = '' as $body$
  begin
    if (auth.jwt()->>'role') is distinct from 'service_role' then
      raise exception 'AFFAIRE_REGISTER_SERVICE_ROLE_REQUIRED';
    end if;
    perform 1 from public.affaire_register_entries
      where tenant_id = p_tenant_id and project_id = p_project_id and id = p_entry_id
        and updated_at = p_expected_at and is_active and kind = 'assumption'
        and status in ('open', 'clarify_with_client')
      for share;
    if not found then raise exception 'AFFAIRE_REGISTER_ANSWER_STALE'; end if;

    update public.takeoff_preparations
      set revision = revision + 1, draft = p_draft, updated_by = p_actor
      where tenant_id = p_tenant_id and project_id = p_project_id
        and revision = p_revision and confirmed_at is null;
    if not found then raise exception 'AFFAIRE_REGISTER_TAKEOFF_STALE'; end if;
  end
  $body$;
  revoke all on function public.save_register_preparation_draft(uuid,uuid,uuid,timestamptz,uuid,integer,jsonb)
    from public, anon, authenticated;
  grant execute on function public.save_register_preparation_draft(uuid,uuid,uuid,timestamptz,uuid,integer,jsonb)
    to service_role;

  create function public.continue_register_with_assumption(
    p_tenant_id uuid, p_project_id uuid, p_entry_id uuid, p_expected_at timestamptz,
    p_actor uuid, p_metadata jsonb, p_new_assumption jsonb
  ) returns jsonb language plpgsql security invoker set search_path = '' as $body$
  declare
    point public.affaire_register_entries%rowtype;
    hypothesis public.affaire_register_entries%rowtype;
    decision jsonb := p_metadata->'continuationDecision';
    target_id uuid := (decision->>'hypothesisEntryId')::uuid;
    updated jsonb;
  begin
    if (auth.jwt()->>'role') is distinct from 'service_role' then
      raise exception 'AFFAIRE_REGISTER_SERVICE_ROLE_REQUIRED';
    end if;
    select * into point from public.affaire_register_entries
      where tenant_id = p_tenant_id and project_id = p_project_id and id = p_entry_id
        and updated_at = p_expected_at and is_active and kind = 'missing_piece' and status = 'open'
      for update;
    if not found then raise exception 'AFFAIRE_REGISTER_ANSWER_STALE'; end if;

    if p_new_assumption is not null then
      if (p_new_assumption#>>'{continuationSource,entryId}') is distinct from point.id::text then
        raise exception 'AFFAIRE_REGISTER_ANSWER_STALE';
      end if;
      insert into public.affaire_register_entries(
        id, tenant_id, project_id, version_id, source_document_id, kind, code, text, severity,
        scope_type, scope_id, scope_ref, scope_label, source_file_name, metadata, created_by, updated_by
      ) values (
        target_id, point.tenant_id, point.project_id, point.version_id, point.source_document_id,
        'assumption', point.code, decision->>'hypothesisText', point.severity, point.scope_type,
        point.scope_id, point.scope_ref, point.scope_label, point.source_file_name, p_new_assumption, p_actor, p_actor
      ) returning * into hypothesis;
      insert into public.affaire_register_events(entry_id, actor_user_id, event_type, reason, after_payload)
        values (target_id, p_actor, 'created', 'manual.continue_with_hypothesis',
          jsonb_build_object('kind', hypothesis.kind, 'severity', hypothesis.severity,
            'status', hypothesis.status, 'sourceEntryId', point.id));
    else
      select * into hypothesis from public.affaire_register_entries
        where tenant_id = p_tenant_id and project_id = p_project_id and id = target_id
          and kind = 'assumption' and is_active and metadata#>>'{continuationSource,entryId}' = point.id::text
          and text = decision->>'hypothesisText'
        for share;
      if not found then raise exception 'AFFAIRE_REGISTER_ANSWER_STALE'; end if;
    end if;
    updated := public.update_affaire_register_entry_with_event(
      point.id, jsonb_build_object('metadata', p_metadata), 'continued_with_hypothesis', decision->>'comment',
      jsonb_build_object('expectedUpdatedAt', p_expected_at, 'status', point.status, 'continuationDecision', null),
      jsonb_build_object('status', point.status, 'continuationDecision', decision, 'comment', decision->>'comment'), p_actor
    );
    return jsonb_build_object('entry', updated, 'hypothesis', to_jsonb(hypothesis));
  end
  $body$;
  revoke all on function public.continue_register_with_assumption(uuid,uuid,uuid,timestamptz,uuid,jsonb,jsonb)
    from public, anon, authenticated;
  grant execute on function public.continue_register_with_assumption(uuid,uuid,uuid,timestamptz,uuid,jsonb,jsonb)
    to service_role;
end
$migration$;
