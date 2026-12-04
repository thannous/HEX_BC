-- TI-741. An active company member's private item templates.
begin;
set local lock_timeout = '5s';

create table public.takeoff_personal_item_templates (
  id uuid primary key default pg_catalog.gen_random_uuid(),
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  revision integer not null default 1 check (revision >= 1),
  definition jsonb not null,
  created_at timestamptz not null default pg_catalog.clock_timestamp(),
  updated_at timestamptz not null default pg_catalog.clock_timestamp()
);

create index takeoff_personal_item_templates_owner_idx
  on public.takeoff_personal_item_templates (owner_id, tenant_id, updated_at desc);
create index takeoff_personal_item_templates_tenant_idx
  on public.takeoff_personal_item_templates (tenant_id);

alter table public.takeoff_personal_item_templates enable row level security;
revoke all on public.takeoff_personal_item_templates from public, anon, authenticated, service_role;
grant select on public.takeoff_personal_item_templates to authenticated;

create policy takeoff_personal_item_templates_owner_select
  on public.takeoff_personal_item_templates for select to authenticated
  using (owner_id = (select auth.uid()) and tenant_id = (select public.current_tenant_id()));

-- A receipt outlives the template so that an earlier creation can be retried
-- after an edit or a deletion.
create table private.takeoff_personal_item_template_creations (
  tenant_id uuid not null references public.tenants (id) on delete cascade,
  owner_id uuid not null references auth.users (id) on delete cascade,
  creation_intent uuid not null,
  definition_sha256 text not null,
  primary key (tenant_id, owner_id, creation_intent)
);
create index takeoff_personal_item_template_creations_owner_idx
  on private.takeoff_personal_item_template_creations (owner_id);
revoke all on private.takeoff_personal_item_template_creations from public, anon, authenticated, service_role;

create function private.validate_takeoff_personal_item_template()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform private.assert_takeoff_item_template_definition(new.definition);
  -- The editor expects canonical definitions on read, including the line keys
  -- the shared SQL validator also accepts as omitted.
  if new.definition ->> 'title' ~ '(^[[:space:]]|[[:space:]]$)'
    or exists (
      select 1
      from jsonb_array_elements(new.definition -> 'families') family(value)
      where jsonb_typeof(family.value -> 'id') is distinct from 'string'
        or family.value ->> 'title' ~ '(^[[:space:]]|[[:space:]]$)'
        or exists (
          select 1
          from jsonb_array_elements(family.value -> 'lines') line(value)
          where not (line.value ?& array['id', 'label', 'expectedUnit', 'measurementBasis', 'qualifiers', 'synonyms'])
            or jsonb_typeof(line.value -> 'id') is distinct from 'string'
            or line.value ->> 'label' ~ '(^[[:space:]]|[[:space:]]$)'
            or exists (select 1 from jsonb_each_text(line.value -> 'qualifiers') qualifier
              where qualifier.value !~ '[^[:space:]]')
            or exists (select 1 from jsonb_array_elements_text(line.value -> 'synonyms') synonym(value)
              where synonym.value !~ '[^[:space:]]')
        )
    ) then
    raise exception 'TAKEOFF_ITEM_TEMPLATE_INVALID' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function private.validate_takeoff_personal_item_template()
  from public, anon, authenticated, service_role;

create trigger takeoff_personal_item_templates_validate
  before insert or update of definition on public.takeoff_personal_item_templates
  for each row execute function private.validate_takeoff_personal_item_template();

create function private.create_takeoff_personal_item_template(
  p_tenant_id uuid, p_creation_intent uuid, p_definition jsonb
)
returns boolean language plpgsql security definer set search_path = '' as $$
declare
  actor_id uuid := (select auth.uid());
  expected_digest text;
  saved_digest text;
begin
  if actor_id is null or p_tenant_id is null or p_tenant_id is distinct from public.current_tenant_id() then
    raise exception 'TAKEOFF_PERSONAL_ITEM_TEMPLATE_FORBIDDEN' using errcode = '42501';
  end if;
  if p_creation_intent is null or jsonb_typeof(p_definition) is distinct from 'object'
    or pg_catalog.octet_length(p_definition::text) > 524288 then
    raise exception 'TAKEOFF_ITEM_TEMPLATE_INVALID' using errcode = '22023';
  end if;
  expected_digest := private.takeoff_sha256(p_definition);
  insert into private.takeoff_personal_item_template_creations (tenant_id, owner_id, creation_intent, definition_sha256)
  values (p_tenant_id, actor_id, p_creation_intent, expected_digest)
  on conflict do nothing;
  if not found then
    select receipt.definition_sha256 into saved_digest
    from private.takeoff_personal_item_template_creations receipt
    where receipt.tenant_id = p_tenant_id and receipt.owner_id = actor_id and receipt.creation_intent = p_creation_intent;
    if saved_digest is distinct from expected_digest then
      raise exception 'TAKEOFF_PERSONAL_ITEM_TEMPLATE_CREATION_CONFLICT' using errcode = '23505';
    end if;
    return false;
  end if;
  insert into public.takeoff_personal_item_templates (tenant_id, owner_id, definition)
  values (p_tenant_id, actor_id, p_definition);
  return true;
end;
$$;
revoke all on function private.create_takeoff_personal_item_template(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function private.create_takeoff_personal_item_template(uuid, uuid, jsonb) to authenticated;

create function public.create_takeoff_personal_item_template(p_tenant_id uuid, p_creation_intent uuid, p_definition jsonb)
returns boolean language sql security invoker set search_path = pg_catalog
begin atomic
  select private.create_takeoff_personal_item_template(p_tenant_id, p_creation_intent, p_definition);
end;
revoke all on function public.create_takeoff_personal_item_template(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.create_takeoff_personal_item_template(uuid, uuid, jsonb) to authenticated;

-- A write must name the revision the member saw. Hold the row lock from
-- the comparison through the update or delete in the same transaction.
create function private.lock_takeoff_personal_item_template(p_id uuid, p_expected_revision integer)
returns integer language plpgsql set search_path = '' as $$
declare
  template_revision integer;
begin
  select template.revision into template_revision
  from public.takeoff_personal_item_templates template
  where template.id = p_id
    and template.owner_id = (select auth.uid())
    and template.tenant_id = (select public.current_tenant_id())
  for update;
  if not found then
    raise exception 'TAKEOFF_PERSONAL_ITEM_TEMPLATE_NOT_FOUND' using errcode = 'P0002';
  end if;
  if template_revision is distinct from p_expected_revision then
    raise exception 'TAKEOFF_PERSONAL_ITEM_TEMPLATE_STALE' using errcode = '40001';
  end if;
  return template_revision;
end;
$$;
revoke all on function private.lock_takeoff_personal_item_template(uuid, integer)
  from public, anon, authenticated, service_role;

create function private.update_takeoff_personal_item_template(p_id uuid, p_expected_revision integer, p_definition jsonb)
returns setof public.takeoff_personal_item_templates
language plpgsql security definer set search_path = '' as $$
declare
  template_revision integer := private.lock_takeoff_personal_item_template(p_id, p_expected_revision);
begin
  return query
    update public.takeoff_personal_item_templates template
    set definition = p_definition, revision = template_revision + 1, updated_at = pg_catalog.clock_timestamp()
    where template.id = p_id
    returning template.*;
end;
$$;
revoke all on function private.update_takeoff_personal_item_template(uuid, integer, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function private.update_takeoff_personal_item_template(uuid, integer, jsonb) to authenticated;

create function public.update_takeoff_personal_item_template(p_id uuid, p_expected_revision integer, p_definition jsonb)
returns setof public.takeoff_personal_item_templates
language sql security invoker set search_path = pg_catalog
begin atomic
  select * from private.update_takeoff_personal_item_template(p_id, p_expected_revision, p_definition);
end;
revoke all on function public.update_takeoff_personal_item_template(uuid, integer, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.update_takeoff_personal_item_template(uuid, integer, jsonb) to authenticated;

create function private.delete_takeoff_personal_item_template(p_id uuid, p_expected_revision integer)
returns boolean language plpgsql security definer set search_path = '' as $$
begin
  perform private.lock_takeoff_personal_item_template(p_id, p_expected_revision);
  delete from public.takeoff_personal_item_templates template where template.id = p_id;
  return found;
end;
$$;
revoke all on function private.delete_takeoff_personal_item_template(uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function private.delete_takeoff_personal_item_template(uuid, integer) to authenticated;

create function public.delete_takeoff_personal_item_template(p_id uuid, p_expected_revision integer)
returns boolean language sql security invoker set search_path = pg_catalog
begin atomic
  select private.delete_takeoff_personal_item_template(p_id, p_expected_revision);
end;
revoke all on function public.delete_takeoff_personal_item_template(uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.delete_takeoff_personal_item_template(uuid, integer) to authenticated;

-- The canonical resolver checks DPGF readiness in TypeScript. This generation
-- changes in the same transaction as any input to that reading, including
-- changes that introduce a previously absent source.
create table private.takeoff_item_list_dpgf_generations (
  project_id uuid primary key references public.estimate_projects (id) on delete cascade,
  generation uuid not null
);
revoke all on private.takeoff_item_list_dpgf_generations from public, anon, authenticated, service_role;

create function private.takeoff_item_list_dpgf_lock_key(p_project_id uuid)
returns bigint language sql immutable set search_path = '' as $$
  select pg_catalog.hashtextextended('takeoff-item-list-dpgf:' || p_project_id::text, 0)
$$;
revoke all on function private.takeoff_item_list_dpgf_lock_key(uuid) from public, anon, authenticated, service_role;

create function private.takeoff_item_list_dpgf_import_lock_key(p_import_id uuid)
returns bigint language sql immutable set search_path = '' as $$
  select pg_catalog.hashtextextended('takeoff-item-list-dpgf-import:' || p_import_id::text, 0)
$$;
revoke all on function private.takeoff_item_list_dpgf_import_lock_key(uuid) from public, anon, authenticated, service_role;

-- Only a change of scope needs to exclude child mutations. A DPGF
-- confirmation may hold the import row while a remap updates its children.
create function private.lock_takeoff_item_list_dpgf_import_move()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if not pg_catalog.pg_try_advisory_xact_lock(private.takeoff_item_list_dpgf_import_lock_key(old.id)) then
    raise exception 'TAKEOFF_ITEM_LIST_DPGF_CHANGED' using errcode = '40001';
  end if;
  return new;
end;
$$;
revoke all on function private.lock_takeoff_item_list_dpgf_import_move() from public, anon, authenticated, service_role;
create trigger takeoff_item_list_dpgf_import_move before update of project_id, tenant_id on public.dpgf_imports
  for each row when (old.project_id is distinct from new.project_id or old.tenant_id is distinct from new.tenant_id)
  execute function private.lock_takeoff_item_list_dpgf_import_move();

create function private.advance_takeoff_item_list_dpgf_generation()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  source_kind text := tg_argv[0];
  source_columns text := case source_kind
    when 'confirmation' then 'tenant_id, import_id, estimate_version_id'
    when 'import_child' then 'tenant_id, import_id'
    else 'project_id'
  end;
  source_filter text := case source_kind
    when 'document' then ' where document_kind = ''dpgf'''
    when 'estimate_creation' then ' where pg_catalog.cardinality(import_ids) > 0'
    else ''
  end;
  source_query text;
  project_query text;
  affected_import uuid;
  affected_project uuid;
begin
  -- The transition tables include the previous scope of a moved or deleted row.
  source_query := case tg_op
    when 'INSERT' then 'select ' || source_columns || ' from new_rows' || source_filter
    when 'DELETE' then 'select ' || source_columns || ' from old_rows' || source_filter
    else 'select ' || source_columns || ' from old_rows' || source_filter
      || ' union all select ' || source_columns || ' from new_rows' || source_filter
  end;
  if source_kind in ('import_child', 'confirmation') then
    for affected_import in execute 'select distinct import_id from (' || source_query || ') changed order by import_id'
    loop
      if not pg_catalog.pg_try_advisory_xact_lock_shared(private.takeoff_item_list_dpgf_import_lock_key(affected_import)) then
        raise exception 'TAKEOFF_ITEM_LIST_DPGF_CHANGED' using errcode = '40001';
      end if;
    end loop;
    -- Read the project in a new statement under the scope lock.
    project_query := 'select i.project_id from changed c join public.dpgf_imports i
        on i.id = c.import_id and i.tenant_id = c.tenant_id';
    if source_kind = 'confirmation' then
      project_query := project_query || ' union all
        select k.project_id from changed c join private.estimate_version_creations k
          on k.version_id = c.estimate_version_id';
    end if;
  else
    project_query := 'select project_id from changed';
  end if;

  -- Skip cascading project deletions and acquire locks in project order.
  for affected_project in execute 'with changed as (' || source_query || '), affected as materialized (' || project_query || ')
    select distinct p.id from public.estimate_projects p join affected a on a.project_id = p.id order by p.id'
  loop
    perform pg_catalog.pg_advisory_xact_lock(private.takeoff_item_list_dpgf_lock_key(affected_project));
    insert into private.takeoff_item_list_dpgf_generations (project_id, generation)
    values (affected_project, pg_catalog.gen_random_uuid())
    on conflict (project_id) do update set generation = excluded.generation;
  end loop;
  return null;
end;
$$;
revoke all on function private.advance_takeoff_item_list_dpgf_generation() from public, anon, authenticated, service_role;

do $$
declare
  source record;
begin
  for source in select * from (values
    ('private.estimate_version_creations'::regclass, 'estimate_creation'),
    ('public.affaire_intake_documents'::regclass, 'document'),
    ('public.dpgf_import_confirmations'::regclass, 'confirmation'),
    ('public.dpgf_imports'::regclass, 'project'),
    ('public.dpgf_mappings'::regclass, 'import_child'),
    ('public.dpgf_rows_mapped'::regclass, 'import_child'),
    ('public.dpgf_rows_raw'::regclass, 'import_child')
  ) as sources(relation, kind) loop
    execute pg_catalog.format('create trigger takeoff_item_list_dpgf_generation_insert after insert on %s
      referencing new table as new_rows for each statement execute function private.advance_takeoff_item_list_dpgf_generation(%L)',
      source.relation, source.kind);
    execute pg_catalog.format('create trigger takeoff_item_list_dpgf_generation_update after update on %s
      referencing old table as old_rows new table as new_rows for each statement
      execute function private.advance_takeoff_item_list_dpgf_generation(%L)', source.relation, source.kind);
    execute pg_catalog.format('create trigger takeoff_item_list_dpgf_generation_delete after delete on %s
      referencing old table as old_rows for each statement execute function private.advance_takeoff_item_list_dpgf_generation(%L)',
      source.relation, source.kind);
  end loop;
end;
$$;

create function public.read_takeoff_item_list_dpgf_generation(p_tenant_id uuid, p_project_id uuid)
returns uuid language sql stable security definer set search_path = '' as $$
  select coalesce((
    select g.generation from private.takeoff_item_list_dpgf_generations g
    join public.estimate_projects p on p.id = g.project_id
    where p.id = p_project_id and p.tenant_id = p_tenant_id
  ), '00000000-0000-0000-0000-000000000000'::uuid)
$$;
revoke all on function public.read_takeoff_item_list_dpgf_generation(uuid, uuid) from public, anon, authenticated, service_role;
grant execute on function public.read_takeoff_item_list_dpgf_generation(uuid, uuid) to service_role;

create function private.lock_takeoff_item_list_dpgf_generation(
  p_tenant_id uuid, p_project_id uuid, p_expected_generation uuid
)
returns boolean language plpgsql set search_path = '' as $$
begin
  -- A busy project or source writer leaves the user free to refresh. The
  -- source writes wait for this guard, including the first DPGF of an affaire.
  perform 1 from public.estimate_projects p
  where p.id = p_project_id and p.tenant_id = p_tenant_id for key share nowait;
  if not found or not pg_catalog.pg_try_advisory_xact_lock(private.takeoff_item_list_dpgf_lock_key(p_project_id)) then
    return false;
  end if;
  return public.read_takeoff_item_list_dpgf_generation(p_tenant_id, p_project_id) is not distinct from p_expected_generation;
exception
  when lock_not_available then return false;
end;
$$;
revoke all on function private.lock_takeoff_item_list_dpgf_generation(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

-- A project keeps its snapshot. The member's gabarit itself remains private
-- and is locked only while the project records a list made from this revision.
create function public.record_takeoff_personal_template_list_revision(
  p_tenant_id uuid, p_project_id uuid, p_actor uuid, p_expected_revision integer,
  p_intent_key uuid, p_gesture_sha256 text, p_cause text, p_sources jsonb, p_entries jsonb,
  p_continuities jsonb, p_template_id uuid, p_template_revision integer, p_dpgf_generation uuid
)
returns table (revision_id uuid, revision integer, content_sha256 text, replayed boolean)
language plpgsql security definer set search_path = '' as $$
declare
  source_template public.takeoff_personal_item_templates%rowtype;
  active_tenant uuid;
begin
  perform private.lock_takeoff_item_list(p_project_id);
  if not private.takeoff_item_list_writer(p_tenant_id, p_project_id, p_actor) then
    raise exception 'TAKEOFF_ITEM_LIST_FORBIDDEN' using errcode = '42501';
  end if;
  -- A service-role request has no member session. Resolve the writer's
  -- active membership with the same ordering as current_tenant_id().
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
    if not private.lock_takeoff_item_list_dpgf_generation(p_tenant_id, p_project_id, p_dpgf_generation) then
      raise exception 'TAKEOFF_ITEM_LIST_DPGF_CHANGED' using errcode = '40001';
    end if;
    select template.* into source_template
    from public.takeoff_personal_item_templates template
    where template.id = p_template_id and template.tenant_id = p_tenant_id and template.owner_id = p_actor
    for share;
    if not found then
      raise exception 'TAKEOFF_PERSONAL_ITEM_TEMPLATE_NOT_FOUND' using errcode = 'P0002';
    end if;
    if source_template.revision is distinct from p_template_revision then
      raise exception 'TAKEOFF_PERSONAL_ITEM_TEMPLATE_STALE' using errcode = '40001';
    end if;
    if p_sources is distinct from jsonb_build_object(
      'kind', 'template', 'templateScope', 'personal', 'title', source_template.definition ->> 'title',
      'version', p_template_revision, 'fallback', true
    ) then
      raise exception 'TAKEOFF_ITEM_LIST_INVALID' using errcode = '22023';
    end if;
  end if;

  return query select * from public.record_takeoff_list_revision(
    p_tenant_id, p_project_id, p_actor, p_expected_revision, p_intent_key, p_gesture_sha256,
    p_cause, p_sources, p_entries, p_continuities
  );
end;
$$;
revoke all on function public.record_takeoff_personal_template_list_revision(
  uuid, uuid, uuid, integer, uuid, text, text, jsonb, jsonb, jsonb, uuid, integer, uuid
) from public, anon, authenticated, service_role;
grant execute on function public.record_takeoff_personal_template_list_revision(
  uuid, uuid, uuid, integer, uuid, text, text, jsonb, jsonb, jsonb, uuid, integer, uuid
) to service_role;

commit;
