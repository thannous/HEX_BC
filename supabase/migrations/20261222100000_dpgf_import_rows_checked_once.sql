-- An import's rows, read and written with its right checked once.
-- The policies of dpgf_rows_raw and dpgf_rows_mapped ask, for each row, whether its import is open to the member: the
-- import's own policy, its affaire's, the member's role. For the 2,000 rows of an ordinary DPGF, each statement asked
-- the same question 2,000 times (and assign_tenant_id once more per written row), about 1.7 s to store the rows, as
-- much for their mapping, and again for each page read. The answer only depends on the import: these functions ask it
-- once, then read or write its rows. The policies stay as they are for every other access.
begin;

-- Whether the caller may open this import: the SELECT policies of dpgf_rows_raw, dpgf_imports and estimate_projects
-- taken together, and the one policy of dpgf_rows_mapped, which reads and writes under the same condition.
create function private.dpgf_import_open(p_tenant_id uuid, p_import_id uuid)
returns boolean
language sql stable security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.dpgf_imports i
    where i.id = p_import_id and i.tenant_id = p_tenant_id
      and (select public.is_tenant_member(i.tenant_id))
      and (i.user_id = (select auth.uid())
        or (select public.has_tenant_role(i.tenant_id, array['admin'::public.tenant_role])))
      and (i.project_id is null or exists (
        select 1
        from public.estimate_projects p
        where p.id = i.project_id and p.tenant_id = i.tenant_id
          and (p.user_id = (select auth.uid())
            or (select public.has_tenant_role(p.tenant_id, array['admin'::public.tenant_role])))
          and private.affaire_in_scope(p.tenant_id, p.user_id)
      ))
  );
$$;
revoke all on function private.dpgf_import_open(uuid, uuid) from public, anon, authenticated, service_role;

-- The rows the import's file gave, in the file's order. One value: no page limit, one snapshot.
create function public.read_dpgf_import_rows(p_tenant_id uuid, p_import_id uuid)
returns json
language sql stable security definer
set search_path = ''
as $$
  select coalesce(json_agg(json_build_object('id', r.id, 'row_index', r.row_index, 'payload', r.payload) order by r.row_index), '[]')
  from public.dpgf_rows_raw r
  where r.import_id = p_import_id and r.tenant_id = p_tenant_id
    and (select private.dpgf_import_open(p_tenant_id, p_import_id));
$$;

-- The rows of the import's mapping, in the order its digest reads them (dpgf_import_rows_sha256).
create function public.read_dpgf_mapped_rows(p_tenant_id uuid, p_import_id uuid)
returns json
language sql stable security definer
set search_path = ''
as $$
  select coalesce(json_agg(json_build_object('id', m.id, 'raw_row_id', m.raw_row_id, 'status', m.status, 'payload', m.payload)
    order by m.created_at, m.id), '[]')
  from public.dpgf_rows_mapped m
  where m.import_id = p_import_id and m.tenant_id = p_tenant_id
    and (select private.dpgf_import_open(p_tenant_id, p_import_id));
$$;

-- Stores rows of the import's file, numbered from p_first_row_index in the order given. The role is the one the
-- INSERT policy of dpgf_rows_raw asks.
create function public.write_dpgf_import_rows(p_tenant_id uuid, p_import_id uuid, p_first_row_index integer, p_payloads jsonb)
returns integer
language plpgsql security definer
set search_path = ''
as $$
declare
  written integer;
begin
  if not public.has_tenant_role(p_tenant_id, array['admin', 'engineer']::public.tenant_role[])
    or not private.dpgf_import_open(p_tenant_id, p_import_id) then
    raise insufficient_privilege using message = 'DPGF_IMPORT_FORBIDDEN';
  end if;
  insert into public.dpgf_rows_raw (tenant_id, import_id, row_index, payload)
  select p_tenant_id, p_import_id, p_first_row_index + given.position::integer - 1, given.payload
  from jsonb_array_elements(p_payloads) with ordinality as given(payload, position);
  get diagnostics written = row_count;
  return written;
end;
$$;

-- Records a mapping of the import and the rows it gives, which replace those of the previous one: both or neither.
-- Each row names its raw row, whose position and content are copied here: they already are in the database.
-- Returns the mapping and the identifiers of its rows, in the order given. dpgf_mappings has the policy of
-- dpgf_rows_mapped.
create function public.write_dpgf_mapping(p_tenant_id uuid, p_import_id uuid, p_mapping jsonb, p_rows jsonb)
returns json
language plpgsql security definer
set search_path = ''
as $$
declare
  stamp timestamptz;
  mapping public.dpgf_mappings;
  written uuid[];
begin
  if not private.dpgf_import_open(p_tenant_id, p_import_id) then
    raise insufficient_privilege using message = 'DPGF_IMPORT_FORBIDDEN';
  end if;
  -- Two tabs: the second one waits here, then replaces what the first one wrote. The time is read after the wait, so
  -- that the latest mapping is the one the rows come from.
  perform 1 from public.dpgf_imports where id = p_import_id and tenant_id = p_tenant_id for no key update;
  -- Each write below makes its trigger hold the affaire's takeoff lock (advance_takeoff_item_list_dpgf_generation) until
  -- the end. Whoever else asks for that lock already holds the affaire (persist_estimate_creation_atomic) or mapped rows
  -- (a link to the catalogue): both are taken here before it, or the two would wait for each other.
  perform 1 from public.estimate_projects p
  where p.id = (select i.project_id from public.dpgf_imports i where i.id = p_import_id) for key share;
  delete from public.dpgf_rows_mapped where import_id = p_import_id and tenant_id = p_tenant_id;
  stamp := clock_timestamp();
  insert into public.dpgf_mappings (created_at, updated_at, tenant_id, import_id, template_id, status, column_mapping,
    required_fields_present, duplicate_count, notes)
  values (stamp, stamp, p_tenant_id, p_import_id, (p_mapping ->> 'template_id')::uuid, 'validated', p_mapping -> 'column_mapping',
    true, (p_mapping ->> 'duplicate_count')::integer, p_mapping ->> 'notes')
  returning * into mapping;
  -- The rows are read by created_at, some of them up to a limit: a microsecond apart, they keep the order given.
  with given as materialized (
    select gen_random_uuid() as id, g.position, (g.value ->> 'raw_row_id')::uuid as raw_row_id, g.value -> 'payload' as payload
    from jsonb_array_elements(p_rows) with ordinality as g(value, position)
  ), stored as (
    insert into public.dpgf_rows_mapped (id, created_at, tenant_id, import_id, raw_row_id, status, payload)
    select g.id, stamp + g.position * interval '1 microsecond', p_tenant_id, p_import_id, r.id, 'mapped',
      g.payload || jsonb_build_object('raw_row_id', r.id, 'row_index', r.row_index,
        'raw_row', case when jsonb_typeof(r.payload) = 'object' then r.payload else '{}'::jsonb end)
    from given g
    join public.dpgf_rows_raw r on r.id = g.raw_row_id and r.import_id = p_import_id and r.tenant_id = p_tenant_id
    returning id
  )
  select coalesce(array_agg(g.id order by g.position), '{}') into written from given g join stored s on s.id = g.id;
  -- A row whose raw row is not in this import stores nothing.
  if cardinality(written) <> jsonb_array_length(p_rows) then
    raise exception using errcode = '23503', message = 'DPGF_RAW_ROW_NOT_FOUND';
  end if;
  return json_build_object('mapping', to_json(mapping), 'mapped_row_ids', to_json(written));
end;
$$;

revoke all on function public.read_dpgf_import_rows(uuid, uuid) from public, anon, service_role;
revoke all on function public.read_dpgf_mapped_rows(uuid, uuid) from public, anon, service_role;
revoke all on function public.write_dpgf_import_rows(uuid, uuid, integer, jsonb) from public, anon, service_role;
revoke all on function public.write_dpgf_mapping(uuid, uuid, jsonb, jsonb) from public, anon, service_role;
grant execute on function public.read_dpgf_import_rows(uuid, uuid) to authenticated;
grant execute on function public.read_dpgf_mapped_rows(uuid, uuid) to authenticated;
grant execute on function public.write_dpgf_import_rows(uuid, uuid, integer, jsonb) to authenticated;
grant execute on function public.write_dpgf_mapping(uuid, uuid, jsonb, jsonb) to authenticated;

commit;
