-- An import's rows through read_dpgf_import_rows, read_dpgf_mapped_rows, write_dpgf_import_rows and
-- write_dpgf_mapping (supabase/migrations/20261222100000_dpgf_import_rows_checked_once.sql). They check once per
-- call what the policies of dpgf_rows_raw and dpgf_rows_mapped check per row, are security definer and callable by any
-- authenticated user through PostgREST: for every role and every kind of import, this file does each operation both
-- ways, through the function and through the table under its policies, and compares what is read, refused and stored.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

\ir ../fixtures/copy-items-estimate.sql

-- Besides the fixture's owner (01, engineer), admin (02), engineer (03), viewer (04) and outsider (05): a director of
-- the tenant (06) and a platform admin who is not a member of it (07).
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data,
  raw_user_meta_data, created_at, updated_at, confirmation_token, email_change, email_change_token_new, recovery_token)
select '00000000-0000-0000-0000-000000000000', ('29300000-0000-4000-8000-00000000000' || n)::uuid, 'authenticated',
  'authenticated', 'dpgf-rows-' || n || '@example.test', crypt('test-password', gen_salt('bf')), now(),
  '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', ''
from generate_series(6, 7) n;
insert into public.tenant_memberships (tenant_id, user_id, role)
values (current_setting('test.tenant_id')::uuid, '29300000-0000-4000-8000-000000000006', 'director');
select set_config('test.other_tenant_id', (select tenant_id::text from public.tenant_memberships
  where user_id = '29300000-0000-4000-8000-000000000005' limit 1), true);

create temporary table dr_actor (n integer, label text, actor uuid, platform_admin boolean);
insert into dr_actor values
  (1, 'the engineer', '29300000-0000-4000-8000-000000000001', false),
  (2, 'an admin', '29300000-0000-4000-8000-000000000002', false),
  (3, 'another engineer', '29300000-0000-4000-8000-000000000003', false),
  (4, 'a viewer', '29300000-0000-4000-8000-000000000004', false),
  (5, 'a member of another tenant', '29300000-0000-4000-8000-000000000005', false),
  (6, 'a director', '29300000-0000-4000-8000-000000000006', false),
  (7, 'the platform admin, outside the tenant', '29300000-0000-4000-8000-000000000007', true),
  (8, 'a request without a user', null, false);

-- The affaires, then an import per case. The last affaire is in another tenant than its import, a row the tenant
-- triggers never write: they are disabled while these rows are laid down.
create temporary table dr_import (n integer, label text, id uuid, owner uuid, project uuid);
insert into dr_import
select n, label, ('29700000-0000-4000-8000-00000000000' || n)::uuid, ('29300000-0000-4000-8000-00000000000' || owner)::uuid,
  ('29710000-0000-4000-8000-00000000000' || project)::uuid
from (values (1, 'the engineer''s import, no affaire', 1, null), (2, 'the engineer''s import, own affaire', 1, 1),
  (3, 'the engineer''s import, a colleague''s affaire', 1, 3), (4, 'the viewer''s import, no affaire', 4, null),
  (5, 'the director''s import, own affaire', 6, 6), (6, 'the director''s import, the engineer''s affaire', 6, 1),
  (7, 'the engineer''s import, an affaire of another tenant', 1, 9)) cases(n, label, owner, project);
alter table public.estimate_projects disable trigger user;
alter table public.dpgf_imports disable trigger user;
insert into public.estimate_projects (id, tenant_id, user_id, name)
select ('29710000-0000-4000-8000-00000000000' || n)::uuid,
  current_setting(case when n = 9 then 'test.other_tenant_id' else 'test.tenant_id' end)::uuid,
  ('29300000-0000-4000-8000-00000000000' || case when n = 9 then 1 else n end)::uuid, 'DPGF rows affaire ' || n
from (values (1), (3), (6), (9)) affaires(n);
insert into public.dpgf_imports (id, tenant_id, user_id, project_id, filename, source_format, parse_mode, status, row_count)
select id, current_setting('test.tenant_id')::uuid, owner, project, 'dpgf-' || n || '.csv', 'csv', 'server', 'completed', 4
from dr_import;
alter table public.dpgf_imports enable trigger user;
alter table public.estimate_projects enable trigger user;

-- Four rows per import, the last one stored as something else than an object, and two mapped rows.
insert into public.dpgf_rows_raw (import_id, row_index, payload)
select id, i, case when i = 3 then '["hors tableau"]'::jsonb
  else jsonb_build_object('Désignation', 'Tube Ø ' || i, 'Qté', i, 'Vide', null, 'Détail', '{"a":[1,null]}'::jsonb) end
from dr_import cross join generate_series(0, 3) i;
insert into public.dpgf_rows_mapped (import_id, raw_row_id, status, payload, created_at)
select r.import_id, r.id, 'mapped', '{"designation":"avant"}', now() - r.row_index * interval '1 second'
from public.dpgf_rows_raw r join dr_import i on i.id = r.import_id where r.row_index < 2;
-- The raw rows as the application knew them when it wrote a mapping row by row, whoever asks.
create temporary table dr_known as select r.* from public.dpgf_rows_raw r join dr_import i on i.id = r.import_id;
grant select on dr_known to public;

-- What `p_op` on (`p_tenant`, `p_import`) gives `p_actor`: the rows read, or the rows of the import once written, or
-- 'refused'. `p_function`: through the functions; otherwise the statements they replace, under the policies. Nothing
-- is kept: a write reports what it stored, then is undone.
create function pg_temp.dr_result(p_actor uuid, p_platform_admin boolean, p_tenant uuid, p_import uuid, p_op text,
  p_function boolean, p_role text default 'authenticated') returns jsonb language plpgsql as $$
declare
  result jsonb;
  stored text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_actor, 'role', p_role, 'app_metadata',
    case when p_platform_admin then '{"role":"admin"}'::jsonb else '{}'::jsonb end)::text, true);
  perform set_config('role', p_role, true);
  begin
    if p_op = 'read raw' and p_function then
      result := public.read_dpgf_import_rows(p_tenant, p_import);
    elsif p_op = 'read raw' then
      select coalesce(jsonb_agg(jsonb_build_object('id', id, 'row_index', row_index, 'payload', payload) order by row_index), '[]')
      into result from public.dpgf_rows_raw where tenant_id = p_tenant and import_id = p_import;
    elsif p_op = 'read mapped' and p_function then
      result := public.read_dpgf_mapped_rows(p_tenant, p_import);
    elsif p_op = 'read mapped' then
      select coalesce(jsonb_agg(jsonb_build_object('id', id, 'raw_row_id', raw_row_id, 'status', status, 'payload', payload)
        order by created_at, id), '[]')
      into result from public.dpgf_rows_mapped where tenant_id = p_tenant and import_id = p_import;
    else
      if p_op = 'write raw' and p_function then
        perform public.write_dpgf_import_rows(p_tenant, p_import, 10, '[{"Désignation":"Vanne"},{"Désignation":null,"Qté":2.50}]');
      elsif p_op = 'write raw' then
        insert into public.dpgf_rows_raw (import_id, row_index, payload)
        values (p_import, 10, '{"Désignation":"Vanne"}'), (p_import, 11, '{"Désignation":null,"Qté":2.50}');
      elsif p_function then
        perform public.write_dpgf_mapping(p_tenant, p_import,
          '{"template_id":null,"column_mapping":{"Désignation":"designation"},"duplicate_count":2,"notes":"Relu"}',
          (select jsonb_agg(jsonb_build_object('raw_row_id', id, 'payload', jsonb_build_object('designation', 'après ' || row_index,
            'unit', null, 'row_index', -1)) order by row_index) from dr_known where import_id = p_import));
      else
        insert into public.dpgf_mappings (import_id, template_id, status, column_mapping, required_fields_present,
          missing_required_fields, duplicate_count, notes)
        values (p_import, null, 'validated', '{"Désignation":"designation"}', true, '{}', 2, 'Relu');
        delete from public.dpgf_rows_mapped where tenant_id = p_tenant and import_id = p_import;
        insert into public.dpgf_rows_mapped (import_id, raw_row_id, status, payload)
        select import_id, id, 'mapped', jsonb_build_object('raw_row_id', id, 'row_index', row_index, 'raw_row',
          case when row_index = 3 then '{}' else payload end, 'designation', 'après ' || row_index, 'unit', null)
        from dr_known where import_id = p_import;
      end if;
      perform set_config('role', 'none', true);
      if p_op = 'write raw' then
        select jsonb_agg(to_jsonb(r) - 'id' - 'created_at' order by r.row_index) into stored
        from public.dpgf_rows_raw r where r.import_id = p_import;
      else
        select jsonb_agg(to_jsonb(m) - 'id' - 'created_at' - 'updated_at' order by m.payload ->> 'row_index') into stored
        from public.dpgf_rows_mapped m where m.import_id = p_import;
        stored := jsonb_build_object('rows', stored::jsonb, 'mappings', (select jsonb_agg(to_jsonb(g) - 'id' - 'created_at' - 'updated_at')
          from public.dpgf_mappings g where g.import_id = p_import));
      end if;
      raise exception using errcode = 'DR000', message = stored;
    end if;
  exception
    when insufficient_privilege then result := '"refused"';
    when sqlstate 'DR000' then result := sqlerrm::jsonb;
  end;
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return result;
end
$$;

create temporary table dr_op (op text);
insert into dr_op values ('read raw'), ('read mapped'), ('write raw'), ('write mapped');

-- Every actor on every import, in the state the settings leave: one line of the report per actor and operation.
create function pg_temp.dr_compare(p_state text) returns setof text language sql as $$
  select is(
    jsonb_object_agg(i.label, pg_temp.dr_result(a.actor, a.platform_admin, current_setting('test.tenant_id')::uuid, i.id, o.op, true)),
    jsonb_object_agg(i.label, pg_temp.dr_result(a.actor, a.platform_admin, current_setting('test.tenant_id')::uuid, i.id, o.op, false)),
    format('%s: %s, %s, as the policies decide', p_state, a.label, o.op))
  from dr_actor a cross join dr_op o cross join dr_import i
  group by a.n, a.label, o.op order by a.n, o.op;
$$;
select pg_temp.dr_compare('no role settings');

-- The comparison covers both answers: the imports each actor opens, and those it writes.
create function pg_temp.dr_open(p_actor integer, p_op text) returns integer[] language sql as $$
  select coalesce(array_agg(i.n order by i.n) filter (where r.result not in ('[]', '"refused"')), '{}')
  from dr_actor a cross join dr_import i cross join lateral (select pg_temp.dr_result(a.actor, a.platform_admin,
    current_setting('test.tenant_id')::uuid, i.id, p_op, true) as result) r
  where a.n = p_actor;
$$;
select is(pg_temp.dr_open(a, op), expected, format('actor %s, %s: imports %s', a, op, expected))
from (values (1, 'read raw', '{1,2}'::integer[]), (1, 'write raw', '{1,2}'), (1, 'write mapped', '{1,2}'),
  (2, 'read raw', '{1,2,3,4,5,6}'), (2, 'write raw', '{1,2,3,4,5,6}'), (2, 'write mapped', '{1,2,3,4,5,6}'),
  (3, 'read raw', '{}'), (3, 'write raw', '{}'), (4, 'read mapped', '{4}'), (4, 'write raw', '{}'), (4, 'write mapped', '{4}'),
  (5, 'read raw', '{}'), (5, 'write mapped', '{}'), (6, 'read raw', '{5}'), (6, 'write raw', '{}'),
  (7, 'read raw', '{1,2,3,4,5,6}'), (8, 'read raw', '{}'), (8, 'write mapped', '{}')) cases(a, op, expected);

-- An import named under another tenant opens nothing, even to the platform admin.
select is(jsonb_agg(distinct pg_temp.dr_result(a.actor, a.platform_admin, current_setting('test.other_tenant_id')::uuid, i.id, o.op, true)),
  case when o.op like 'read%' then '[[]]'::jsonb else '["refused"]' end, o.op || ': nothing under another tenant''s name')
from dr_actor a cross join dr_import i cross join dr_op o group by o.op;

-- The organisation's own role settings narrow the affaires a role opens: the import of a hidden affaire is hidden.
insert into private.tenant_role_revisions (tenant_id, revision, actor_id, roles)
values (current_setting('test.tenant_id')::uuid, 1, '29300000-0000-4000-8000-000000000002',
  '{"engineer":{"open":"none"},"admin":{"open":"own"},"viewer":{"open":"all"},"director":{"open":"own"}}');
select pg_temp.dr_compare('restricted roles');
select is(pg_temp.dr_open(1, 'read raw'), '{1}', 'restricted roles: the engineer keeps the import without an affaire only');
select is(pg_temp.dr_open(2, 'write mapped'), '{1,4}', 'restricted roles: the admin opens no import of a colleague''s affaire');
delete from private.tenant_role_revisions where tenant_id = current_setting('test.tenant_id')::uuid;

update public.tenants set is_active = false where id = current_setting('test.tenant_id')::uuid;
select pg_temp.dr_compare('inactive tenant');
select is(pg_temp.dr_open(2, 'read raw') || pg_temp.dr_open(1, 'write raw'), '{}', 'inactive tenant: nothing is open');
update public.tenants set is_active = true where id = current_setting('test.tenant_id')::uuid;

-- The owner's writes, kept this time.
select set_config('request.jwt.claims', '{"sub":"29300000-0000-4000-8000-000000000001","role":"authenticated"}', true);
create function pg_temp.dr_rows(p_import uuid, p_indexes integer[]) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('raw_row_id', k.id, 'payload', jsonb_build_object('designation', 'ligne ' || k.row_index)) order by w.i)
  from unnest(p_indexes) with ordinality w(row_index, i) join dr_known k on k.row_index = w.row_index and k.import_id = p_import;
$$;
create function pg_temp.dr_designations(p_ids uuid[] default null) returns text[] language sql as $$
  select array_agg(m.payload ->> 'designation' order by coalesce(array_position(p_ids, m.id), 0), m.payload ->> 'row_index')
  from public.dpgf_rows_mapped m where m.import_id = '29700000-0000-4000-8000-000000000001' and (p_ids is null or m.id = any(p_ids));
$$;
create function pg_temp.dr_write(p_rows jsonb) returns uuid[] language sql as $$
  select array(select value::uuid from json_array_elements_text(public.write_dpgf_mapping(current_setting('test.tenant_id')::uuid,
    '29700000-0000-4000-8000-000000000001', '{"column_mapping":{},"duplicate_count":0}', p_rows) -> 'mapped_row_ids'));
$$;
create function pg_temp.dr_read() returns text[] language sql as $$
  select array(select value -> 'payload' ->> 'designation' from json_array_elements(public.read_dpgf_mapped_rows(
    current_setting('test.tenant_id')::uuid, '29700000-0000-4000-8000-000000000001')));
$$;
select is(pg_temp.dr_designations(pg_temp.dr_write(pg_temp.dr_rows('29700000-0000-4000-8000-000000000001', '{2,0,3,1}'))),
  '{ligne 2,ligne 0,ligne 3,ligne 1}', 'the identifiers come back in the order of the rows given');
select is(pg_temp.dr_designations(), '{ligne 0,ligne 1,ligne 2,ligne 3}', 'the rows of the previous mapping are gone');
select is(pg_temp.dr_read(), '{ligne 2,ligne 0,ligne 3,ligne 1}', 'the rows are read in the order they were given');
select is(array(select m.payload ->> 'designation' from public.dpgf_rows_mapped m
    where m.import_id = '29700000-0000-4000-8000-000000000001' order by m.created_at limit 2),
  '{ligne 2,ligne 0}', 'a reader that stops at a limit gets the first rows given');
select ok((select bool_and(m.created_at > g.created_at) from public.dpgf_rows_mapped m, public.dpgf_mappings g
    where m.import_id = '29700000-0000-4000-8000-000000000001' and g.import_id = m.import_id), 'no row is older than its mapping');
select throws_ok(format('select pg_temp.dr_write(%L)', pg_temp.dr_rows('29700000-0000-4000-8000-000000000001', '{0}')
      || pg_temp.dr_rows('29700000-0000-4000-8000-000000000002', '{1}')),
  '23503', 'DPGF_RAW_ROW_NOT_FOUND', 'a raw row of another import refuses the whole mapping');
select is(pg_temp.dr_read(), '{ligne 2,ligne 0,ligne 3,ligne 1}', 'a refused mapping leaves the previous rows');
select is((select count(*)::integer from public.dpgf_mappings where import_id = '29700000-0000-4000-8000-000000000001'), 1,
  'and is not recorded itself');
select throws_ok(format('select public.write_dpgf_import_rows(%L, %L, 3, %L)', current_setting('test.tenant_id'),
    '29700000-0000-4000-8000-000000000001', '[{"a":1}]'), '23505', null, 'a row index already stored is refused');
select is(pg_temp.dr_write('[]'), '{}', 'a mapping without rows clears the previous one');
select is(pg_temp.dr_read(), '{}', 'and leaves none');
select set_config('request.jwt.claims', '', true);

-- Grants and definitions.
select ok(has_function_privilege('authenticated', f, 'execute') and not has_function_privilege('anon', f, 'execute')
  and not has_function_privilege('service_role', f, 'execute'), f || ' is executable by authenticated only')
from unnest(array['public.read_dpgf_import_rows(uuid,uuid)', 'public.read_dpgf_mapped_rows(uuid,uuid)',
  'public.write_dpgf_import_rows(uuid,uuid,integer,jsonb)', 'public.write_dpgf_mapping(uuid,uuid,jsonb,jsonb)']) f;
select ok(not has_function_privilege(r, 'private.dpgf_import_open(uuid,uuid)', 'execute'), r || ' cannot call the access rule itself')
from unnest(array['anon', 'authenticated', 'service_role']) r;
select is((select count(*)::integer from pg_proc p where p.prosecdef and p.proconfig = array['search_path=""']
    and p.oid = any (array['public.read_dpgf_import_rows(uuid,uuid)', 'public.read_dpgf_mapped_rows(uuid,uuid)',
      'public.write_dpgf_import_rows(uuid,uuid,integer,jsonb)', 'public.write_dpgf_mapping(uuid,uuid,jsonb,jsonb)',
      'private.dpgf_import_open(uuid,uuid)']::regprocedure[])), 5, 'the five functions run with an empty search_path');

-- The policies the functions restate. A change to any of them must change private.dpgf_import_open and this file.
select is((select string_agg(format('%s · %s · %s', tablename, policyname, md5(concat_ws('|', permissive, cmd, roles,
      regexp_replace(qual, '\s+', ' ', 'g'), regexp_replace(with_check, '\s+', ' ', 'g')))), E'\n' order by tablename, policyname)
    from pg_policies where schemaname = 'public' and (tablename in ('dpgf_rows_raw', 'dpgf_rows_mapped', 'dpgf_mappings')
      or tablename in ('dpgf_imports', 'estimate_projects') and cmd in ('SELECT', 'ALL'))),
  concat_ws(E'\n',
    'dpgf_imports · Tenant users can select own dpgf imports · fe34108345039e94691094ecd29d10bf',
    'dpgf_mappings · Users can manage own dpgf mappings · 0864a7ab41937985d80ae0ce3dd62835',
    'dpgf_rows_mapped · Users can manage own dpgf mapped rows · 9839f17ba0a9c8afdc82ef35862c6b4c',
    'dpgf_rows_raw · Tenant users can select own dpgf raw rows · a315e647dbddc7ac9475098bc2886b30',
    'dpgf_rows_raw · Tenant writers can delete own dpgf raw rows · 6f8d52039634f7618f7c44a19932f088',
    'dpgf_rows_raw · Tenant writers can insert own dpgf raw rows · db8501bd5bb4afbfb4f25f2f907dc987',
    'dpgf_rows_raw · Tenant writers can update own dpgf raw rows · e400f71cbeedb80d078a5c4fe905041a',
    'estimate_projects · Tenant directors can view estimate projects · 0e9ef5a15796e2b908abb5e4b2600f1c',
    'estimate_projects · Users can manage estimate projects · 575159af925af5395bda20f752f916c4',
    'estimate_projects · role_policy_scope · f2caa73dbafad4372bb15a237e7b8020'), 'the policies the functions restate are unchanged');

select * from finish();
rollback;
