-- TI-741. An explicit copy checks the publication and the DPGF reading in
-- the transaction that records the list.
begin;
set local lock_timeout = '5s';

create function public.record_takeoff_company_template_list_revision(
  p_tenant_id uuid, p_project_id uuid, p_actor uuid, p_expected_revision integer,
  p_intent_key uuid, p_gesture_sha256 text, p_cause text, p_sources jsonb, p_entries jsonb,
  p_continuities jsonb, p_template_key text, p_template_version integer, p_dpgf_generation uuid,
  p_template_publication_id uuid default null
)
returns table (revision_id uuid, revision integer, content_sha256 text, replayed boolean)
language plpgsql security definer set search_path = '' as $$
declare
  active_tenant uuid;
  publication_id uuid;
  publication_version integer;
begin
  perform private.lock_takeoff_item_list(p_project_id);
  if not private.takeoff_item_list_writer(p_tenant_id, p_project_id, p_actor) then
    raise exception 'TAKEOFF_ITEM_LIST_FORBIDDEN' using errcode = '42501';
  end if;
  select membership.tenant_id into active_tenant
  from public.tenant_memberships membership
  join public.tenants tenant on tenant.id = membership.tenant_id and tenant.is_active
  where membership.user_id = p_actor
  order by membership.is_default desc, membership.created_at asc
  limit 1;
  if active_tenant is distinct from p_tenant_id then
    raise exception 'TAKEOFF_ITEM_LIST_FORBIDDEN' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.takeoff_list_revisions saved
    where saved.tenant_id = p_tenant_id and saved.project_id = p_project_id and saved.intent_key = p_intent_key
  ) then
    if coalesce(p_template_key, '') !~ '^[a-z][a-z0-9-]{0,63}$'
      or p_template_version is null or p_template_version < 1
      or p_cause is null or p_cause not in ('initial', 'proposal')
      or jsonb_typeof(p_sources -> 'title') is distinct from 'string'
      or pg_catalog.char_length(p_sources ->> 'title') not between 1 and 120
      or p_sources is distinct from jsonb_build_object(
        'kind', 'template', 'templateScope', 'company', 'templateKey', p_template_key,
        'publicationId', p_template_publication_id, 'title', p_sources -> 'title',
        'version', p_template_version, 'fallback', true
      ) then
      raise exception 'TAKEOFF_ITEM_LIST_INVALID' using errcode = '22023';
    end if;
    -- Acquire the same transaction lock used by publishing. The shipped
    -- definition is owned by the application and requires absence of a publication.
    perform private.lock_takeoff_item_template(p_tenant_id, p_template_key);
    select v.id, v.version into publication_id, publication_version
    from public.takeoff_item_template_versions v
    where v.tenant_id = p_tenant_id and v.template_key = p_template_key
    order by v.version desc
    limit 1;
    if publication_id is distinct from p_template_publication_id
      or (publication_id is not null and publication_version is distinct from p_template_version) then
      raise exception 'TAKEOFF_ITEM_TEMPLATE_STALE' using errcode = '40001';
    end if;
    if not private.lock_takeoff_item_list_dpgf_generation(p_tenant_id, p_project_id, p_dpgf_generation) then
      raise exception 'TAKEOFF_ITEM_LIST_DPGF_CHANGED' using errcode = '40001';
    end if;
  end if;

  return query select * from public.record_takeoff_list_revision(
    p_tenant_id, p_project_id, p_actor, p_expected_revision, p_intent_key, p_gesture_sha256,
    p_cause, p_sources, p_entries, p_continuities
  );
end;
$$;
revoke all on function public.record_takeoff_company_template_list_revision(
  uuid, uuid, uuid, integer, uuid, text, text, jsonb, jsonb, jsonb, text, integer, uuid, uuid
) from public, anon, authenticated, service_role;
grant execute on function public.record_takeoff_company_template_list_revision(
  uuid, uuid, uuid, integer, uuid, text, text, jsonb, jsonb, jsonb, text, integer, uuid, uuid
) to service_role;

-- A measuring order for an explicit copy carries the generation checked
-- just before resolving the DPGF. Keep the existing identity and list checks.
do $$
declare
  definition text := pg_catalog.pg_get_functiondef(
    'private.assert_takeoff_launch_order(public.takeoff_launch_requests,jsonb)'::regprocedure);
  previous constant text := $anchor$
    raise exception 'TAKEOFF_LAUNCH_DOSSIER_CHANGED' using errcode = '40001';
  end if;
  return sealed.id;
$anchor$;
  revised constant text := $replacement$
    raise exception 'TAKEOFF_LAUNCH_DOSSIER_CHANGED' using errcode = '40001';
  end if;
  if p_request.admitted_at is null and sealed.sources ->> 'kind' = 'template'
    and sealed.sources ->> 'templateScope' in ('personal', 'company') then
    if coalesce(p_manifest #>> '{order,dpgf_generation}', '')
      !~ '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$' then
      raise exception 'TAKEOFF_LAUNCH_SEAL_INVALID' using errcode = '22023';
    end if;
    if not private.lock_takeoff_item_list_dpgf_generation(
      p_request.tenant_id, p_request.project_id, (p_manifest #>> '{order,dpgf_generation}')::uuid
    ) then
      raise exception 'TAKEOFF_LAUNCH_DOSSIER_CHANGED' using errcode = '40001';
    end if;
  end if;
  return sealed.id;
$replacement$;
begin
  if definition is null or (pg_catalog.length(definition) - pg_catalog.length(pg_catalog.replace(definition, previous, '')))
    <> pg_catalog.length(previous) then
    raise exception 'Unexpected takeoff item list seal';
  end if;
  execute pg_catalog.replace(definition, previous, revised);
end;
$$;

commit;
