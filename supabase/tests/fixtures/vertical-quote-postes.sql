create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('d5c20000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.sign_in(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.f(n)::text, true);
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.f(n))::text, true);
$$;

-- Company A (10) and company B (11). Member 1: the engineer who owns the affaires in A, and an administrator of B (A is
-- the one they work in: their default). 2: an engineer of A who owns nothing. 3: a viewer of A. 4: an administrator of
-- B only. 5: an administrator of A.
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select pg_temp.f(n), 'vertical-part-' || n || '@example.test', '{}'::jsonb, now() from generate_series(1, 5) as n;
update public.tenant_memberships set is_default = false where user_id::text like 'd5c20000-%';
insert into public.tenants (id, name, slug) values (pg_temp.f(10), 'Entreprise A (fictive)', 'vertical-part-a-test'),
  (pg_temp.f(11), 'Entreprise B (fictive)', 'vertical-part-b-test');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  (pg_temp.f(10), pg_temp.f(1), 'engineer', true, '2020-01-01'),
  (pg_temp.f(11), pg_temp.f(1), 'admin', false, '2020-01-02'),
  (pg_temp.f(10), pg_temp.f(2), 'engineer', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(3), 'viewer', true, '2020-01-01'),
  (pg_temp.f(11), pg_temp.f(4), 'admin', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(5), 'admin', true, '2020-01-01');
update public.feature_flags set enabled = true where tenant_id in (pg_temp.f(10), pg_temp.f(11)) and flag_key = 'TAKEOFF_MODULE_ENABLED';
-- Affaires: 20 and 22 in A, 21 in B, all owned by member 1.
insert into public.estimate_projects (id, tenant_id, user_id, name) values
  (pg_temp.f(20), pg_temp.f(10), pg_temp.f(1), 'Résidence fictive A'),
  (pg_temp.f(21), pg_temp.f(11), pg_temp.f(1), 'Résidence fictive B'),
  (pg_temp.f(22), pg_temp.f(10), pg_temp.f(1), 'Autre résidence fictive A');

-- The lists, as the list's function stores them (fictional digests). Affaire 20: chutes EU (300, ml), dalles (301, u),
-- colonnes EV (302, ml), a DPGF row (303, ml, 12 at « 1.1 »); 22: 320 (ml); 21: 330 (ml).
set local session_replication_role = replica;
insert into public.takeoff_list_items (id, tenant_id, project_id, origin_kind, created_in_revision, created_by) values
  (pg_temp.f(300), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(301), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(302), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(303), pg_temp.f(10), pg_temp.f(20), 'dpgf', 1, pg_temp.f(1)),
  (pg_temp.f(320), pg_temp.f(10), pg_temp.f(22), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(330), pg_temp.f(11), pg_temp.f(21), 'manual', 1, pg_temp.f(1));
insert into public.takeoff_list_revisions (id, tenant_id, project_id, revision, cause, sources, item_count, content_sha256,
  gesture_sha256, intent_key, created_by) values
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), 1, 'item_added', '{}', 4, repeat('1', 64), repeat('a', 64), pg_temp.f(311), pg_temp.f(1)),
  (pg_temp.f(312), pg_temp.f(10), pg_temp.f(22), 1, 'item_added', '{}', 1, repeat('2', 64), repeat('b', 64), pg_temp.f(313), pg_temp.f(1)),
  (pg_temp.f(314), pg_temp.f(11), pg_temp.f(21), 1, 'item_added', '{}', 1, repeat('3', 64), repeat('c', 64), pg_temp.f(315), pg_temp.f(1));
insert into public.takeoff_list_revision_entries (revision_id, tenant_id, project_id, item_id, position, source_key, label,
  expected_unit, origin_kind, origin, reference_quantity) values
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(300), 0, 'manual:chute-eu', 'Chute EU PVC Ø100 (fictive)', 'ml', 'manual', '{"kind":"manual"}', null),
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(301), 1, 'manual:dalles', 'Traversées de dalle (fictives)', 'u', 'manual', '{"kind":"manual"}', null),
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(302), 2, 'manual:colonne-ev', 'Colonne EV (fictive)', 'ml', 'manual', '{"kind":"manual"}', null),
  (pg_temp.f(310), pg_temp.f(10), pg_temp.f(20), pg_temp.f(303), 3, 'dpgf:1.1', 'Chute EP (fictive)', 'ml', 'dpgf', '{"kind":"dpgf","reference":"1.1"}', 12),
  (pg_temp.f(312), pg_temp.f(10), pg_temp.f(22), pg_temp.f(320), 0, 'manual:chute', 'Chute (fictive)', 'ml', 'manual', '{"kind":"manual"}', null),
  (pg_temp.f(314), pg_temp.f(11), pg_temp.f(21), pg_temp.f(330), 0, 'manual:chute', 'Chute (fictive)', 'ml', 'manual', '{"kind":"manual"}', null);
set local session_replication_role = origin;

-- The rubrics (as their writer leaves them): affaire 20 at generation 3 with its stack at 2, gaine 1 « Palier fictif »
-- (400), gaine 2 without label (401); affaire 22 at 1 with a gaine 1 (402); affaire 21 at 1.
insert into public.takeoff_level_stacks (tenant_id, project_id, revision, created_by, updated_by) values
  (pg_temp.f(10), pg_temp.f(20), 2, pg_temp.f(1), pg_temp.f(1));
insert into public.takeoff_vertical_registers (tenant_id, project_id, revision, created_by, updated_by) values
  (pg_temp.f(10), pg_temp.f(20), 3, pg_temp.f(1), pg_temp.f(1)),
  (pg_temp.f(10), pg_temp.f(22), 1, pg_temp.f(1), pg_temp.f(1)),
  (pg_temp.f(11), pg_temp.f(21), 1, pg_temp.f(1), pg_temp.f(1));
insert into public.takeoff_vertical_shafts (id, tenant_id, project_id, number, label) values
  (pg_temp.f(400), pg_temp.f(10), pg_temp.f(20), 1, 'Palier fictif'),
  (pg_temp.f(401), pg_temp.f(10), pg_temp.f(20), 2, null),
  (pg_temp.f(402), pg_temp.f(10), pg_temp.f(22), 1, null);

-- A selection's lines: EU then EV in PVC Ø100 (canonical order).
create function pg_temp.lines() returns jsonb language sql immutable as $$
  select '[{"nature":"EU","material_key":"pvc","diameter_key":"ø:100","material":"PVC","diameter":"Ø100"},
    {"nature":"EV","material_key":"pvc","diameter_key":"ø:100","material":"PVC","diameter":"Ø100"}]'::jsonb
$$;
create function pg_temp.everywhere() returns jsonb language sql immutable as $$
  select '{"scope_kind":"all","shaft_id":null,"shaft_number":null,"shaft_label":null}'::jsonb
$$;
create function pg_temp.gaine(id integer, number integer, label text) returns jsonb language sql immutable as $$
  select jsonb_build_object('scope_kind', 'shaft', 'shaft_id', pg_temp.f(id), 'shaft_number', number, 'shaft_label', label)
$$;
-- A part as the server computes it; the generations default to the affaire's as they are now.
create function pg_temp.part(quantity numeric default 352.4, unit text default 'ml', measure text default 'length',
  scope jsonb default null, lines jsonb default null, reg integer default null, stack integer default null,
  list integer default null, project integer default 20) returns jsonb language sql stable as $$
  select jsonb_build_object('measure', measure, 'quantity', quantity, 'unit', unit, 'lines', coalesce(lines, pg_temp.lines()),
    'verticals_count', 26, 'left_out_count', 0,
    'register_revision', coalesce(reg, (select r.revision from public.takeoff_vertical_registers r where r.project_id = pg_temp.f(project))),
    'stack_revision', coalesce(stack, (select s.revision from public.takeoff_level_stacks s where s.project_id = pg_temp.f(project)), 0),
    'list_revision', coalesce(list, (select max(r.revision) from public.takeoff_list_revisions r where r.project_id = pg_temp.f(project))))
    || coalesce(scope, pg_temp.everywhere())
$$;
create function pg_temp.cmd(gesture text, key integer, item integer, expected integer, part jsonb default null)
returns jsonb language sql immutable as $$
  select jsonb_build_object('intent_key', pg_temp.f(key), 'item_id', pg_temp.f(item), 'gesture', gesture,
    'expected_revision', expected) || case when part is null then '{}'::jsonb else jsonb_build_object('part', part) end
$$;
create function pg_temp.write(actor integer, command jsonb, tenant integer default 10, project integer default 20)
returns jsonb language sql as $$
  select public.set_takeoff_item_vertical_part(pg_temp.f(tenant), pg_temp.f(project), pg_temp.f(actor), command)
$$;
