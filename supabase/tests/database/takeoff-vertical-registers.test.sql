-- The « Liaisons verticales » rubric of an affaire (lot 2a of the vertical links): the register, its shafts, verticals
-- and runs, the reader and the one writer, with the level stack's writer (lot 1) deleting, renaming and moving the
-- levels the runs name.
-- Isolation justified: the rights of the writer, its compare-and-set of two generations under the affaire's, the
-- stack's and the register's row locks, the set-null of a removed level, the deferred uniqueness of a swap and the waits
-- between two sessions are only reproducible in SQL; the journey e2e/army/critical/metre-vertical-links.e2e.ts covers
-- the screen.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.fixture(n integer) returns uuid language sql immutable as $$
  select ('c7b30000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.sign_in(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.fixture(n)::text, true);
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.fixture(n))::text, true);
$$;
-- A level of the stack's payload: a typed altitude (finished, NGF), or none.
create function pg_temp.lvl(id uuid, level text, rank integer, altitude numeric, in_building text default '')
returns jsonb language sql immutable as $$
  select jsonb_build_object('id', id, 'building', in_building, 'level', level, 'rank', rank, 'altitude_m', altitude,
    'altitude_nature', case when altitude is null then 'unknown' else 'fini' end,
    'altitude_datum', case when altitude is null then null else 'NGF' end,
    'altitude_source', case when altitude is null then 'unknown' else 'value' end, 'proof', null, 'plans', '[]'::jsonb)
$$;
create function pg_temp.stack(expected integer, levels jsonb, project integer default 20) returns integer language sql as $$
  select (public.save_takeoff_level_stack(pg_temp.fixture(project), expected, levels, null) ->> 'revision')::integer
$$;
create function pg_temp.level_id(name text, project integer default 20, in_building text default '') returns uuid language sql as $$
  select id from public.takeoff_building_levels where project_id = pg_temp.fixture(project) and level = name and building = in_building
$$;
-- The stored stack as its writer's payload, without the levels named, ranks closed up.
create function pg_temp.stack_less(names text[], project integer default 20) returns jsonb language sql as $$
  select coalesce(jsonb_agg(pg_temp.lvl(s.id, s.level, (s.r - 1)::integer, s.altitude_m, s.building) order by s.building, s.r), '[]'::jsonb)
  from (select l.*, row_number() over (partition by l.building order by l.rank) as r from public.takeoff_building_levels l
    where l.project_id = pg_temp.fixture(project) and not (l.level = any (names))) s
$$;
create function pg_temp.stack_revision(project integer default 20) returns integer language sql as $$
  select coalesce((select revision from public.takeoff_level_stacks where project_id = pg_temp.fixture(project)), 0)
$$;
create function pg_temp.revision(project integer default 20) returns integer language sql as $$
  select coalesce((select revision from public.takeoff_vertical_registers where project_id = pg_temp.fixture(project)), 0)
$$;
create function pg_temp.run(bottom uuid default null, top uuid default null, id uuid default null, typed numeric default null,
  extra numeric default 0, crosses boolean default true, material text default null, diameter text default null)
returns jsonb language sql immutable as $$
  select jsonb_build_object('id', id, 'bottom_level_id', bottom, 'top_level_id', top, 'crosses_top_slab', crosses,
    'typed_height_m', typed, 'extra_length_m', extra, 'extra_note', null, 'material', material, 'diameter', diameter)
$$;
create function pg_temp.vertical(nature text, number text, runs jsonb, shaft integer default null, id uuid default null,
  note text default null) returns jsonb language sql immutable as $$
  select jsonb_build_object('id', id, 'nature', nature, 'number', number, 'shaft', shaft, 'note', note, 'runs', runs)
$$;
create function pg_temp.shaft(number integer, label text default null, id uuid default null) returns jsonb language sql immutable as $$
  select jsonb_build_object('id', id, 'number', number, 'label', label)
$$;
create function pg_temp.save(expected integer, stack integer, shafts jsonb, verticals jsonb, project integer default 20)
returns jsonb language sql as $$
  select public.save_takeoff_vertical_register(pg_temp.fixture(project), expected, stack, shafts, verticals)
$$;
create function pg_temp.vid(name text, project integer default 20) returns uuid language sql as $$
  select id from public.takeoff_verticals where project_id = pg_temp.fixture(project) and nature || '.' || number = name
$$;
create function pg_temp.rid(name text, pos integer, project integer default 20) returns uuid language sql as $$
  select x.id from public.takeoff_vertical_runs x join public.takeoff_verticals v on v.id = x.vertical_id
  where v.project_id = pg_temp.fixture(project) and v.nature || '.' || v.number = name and x.position = pos
$$;
create function pg_temp.sid(number integer, project integer default 20) returns uuid language sql as $$
  select id from public.takeoff_vertical_shafts where project_id = pg_temp.fixture(project) and takeoff_vertical_shafts.number = sid.number
$$;
-- The stored rubric as the writer's payload: ids kept, a removed end kept with its label.
create function pg_temp.stored_shafts(project integer default 20) returns jsonb language sql as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', t.id, 'number', t.number, 'label', t.label) order by t.number), '[]'::jsonb)
  from public.takeoff_vertical_shafts t where t.project_id = pg_temp.fixture(project)
$$;
create function pg_temp.stored_verticals(project integer default 20) returns jsonb language sql as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'nature', v.nature, 'number', v.number,
      'shaft', (select t.number from public.takeoff_vertical_shafts t where t.id = v.shaft_id), 'note', v.note,
      'runs', coalesce((select jsonb_agg(jsonb_build_object('id', x.id, 'bottom_level_id', x.bottom_level_id,
          'bottom_removed', x.bottom_level_id is null and x.bottom_level_label is not null, 'top_level_id', x.top_level_id,
          'top_removed', x.top_level_id is null and x.top_level_label is not null, 'crosses_top_slab', x.crosses_top_slab,
          'typed_height_m', x.typed_height_m, 'extra_length_m', x.extra_length_m, 'extra_note', x.extra_note,
          'material', x.material, 'diameter', x.diameter) order by x.position)
        from public.takeoff_vertical_runs x where x.vertical_id = v.id), '[]'::jsonb)) order by v.rank), '[]'::jsonb)
  from public.takeoff_verticals v where v.project_id = pg_temp.fixture(project)
$$;
create function pg_temp.resave(verticals jsonb default null, shafts jsonb default null, project integer default 20)
returns integer language sql as $$
  select (pg_temp.save(pg_temp.revision(project), pg_temp.stack_revision(project), coalesce(shafts, pg_temp.stored_shafts(project)),
    coalesce(verticals, pg_temp.stored_verticals(project)), project) ->> 'revision')::integer
$$;
-- Every row of an affaire's rubric, to prove a refused save changed nothing.
create function pg_temp.snapshot(project integer default 20) returns jsonb language sql as $$
  select jsonb_build_object(
    'register', (select to_jsonb(r) from public.takeoff_vertical_registers r where r.project_id = pg_temp.fixture(project)),
    'shafts', (select jsonb_agg(to_jsonb(t) order by t.id) from public.takeoff_vertical_shafts t where t.project_id = pg_temp.fixture(project)),
    'verticals', (select jsonb_agg(to_jsonb(v) order by v.id) from public.takeoff_verticals v where v.project_id = pg_temp.fixture(project)),
    'runs', (select jsonb_agg(to_jsonb(x) order by x.id) from public.takeoff_vertical_runs x where x.project_id = pg_temp.fixture(project)))
$$;
create temp table vertical_snapshots(label text primary key, value jsonb);
grant select, insert, update on vertical_snapshots to authenticated;

-- 0. The objects and what the API roles may do with them.
select ok((select relrowsecurity from pg_catalog.pg_class where oid = 'public.takeoff_vertical_registers'::regclass), '0 registers have row level security');
select ok((select relrowsecurity from pg_catalog.pg_class where oid = 'public.takeoff_vertical_shafts'::regclass), '0 shafts have row level security');
select ok((select relrowsecurity from pg_catalog.pg_class where oid = 'public.takeoff_verticals'::regclass), '0 verticals have row level security');
select ok((select relrowsecurity from pg_catalog.pg_class where oid = 'public.takeoff_vertical_runs'::regclass), '0 runs have row level security');
select results_eq($$select tablename::text collate "default", policyname::text collate "default", cmd::text collate "default",
    roles::text collate "default" from pg_catalog.pg_policies
    where schemaname = 'public' and tablename in ('takeoff_vertical_registers', 'takeoff_vertical_shafts', 'takeoff_verticals', 'takeoff_vertical_runs')
    order by tablename$$,
  $$values ('takeoff_vertical_registers'::text, 'takeoff_vertical_registers_reader_select'::text, 'SELECT'::text, '{authenticated}'::text),
    ('takeoff_vertical_runs', 'takeoff_vertical_runs_reader_select', 'SELECT', '{authenticated}'),
    ('takeoff_vertical_shafts', 'takeoff_vertical_shafts_reader_select', 'SELECT', '{authenticated}'),
    ('takeoff_verticals', 'takeoff_verticals_reader_select', 'SELECT', '{authenticated}')$$,
  '0 one policy per table: members select, nothing else');
select ok((select bool_and(qual like '%private.can_access_takeoff_scope(%tenant_id, %project_id, NULL::uuid, false)%')
  from pg_catalog.pg_policies where schemaname = 'public' and tablename like 'takeoff_vertical%'), '0 the policies read the rubric as the affaire is read');
select table_privs_are('public', 'takeoff_vertical_registers', 'authenticated', array['SELECT'], '0 members only read registers');
select table_privs_are('public', 'takeoff_vertical_shafts', 'authenticated', array['SELECT'], '0 members only read shafts');
select table_privs_are('public', 'takeoff_verticals', 'authenticated', array['SELECT'], '0 members only read verticals');
select table_privs_are('public', 'takeoff_vertical_runs', 'authenticated', array['SELECT'], '0 members only read runs');
select table_privs_are('public', 'takeoff_vertical_registers', 'anon', array[]::text[], '0 anonymous clients see no register');
select table_privs_are('public', 'takeoff_verticals', 'anon', array[]::text[], '0 nor any vertical');
select table_privs_are('public', 'takeoff_vertical_runs', 'anon', array[]::text[], '0 nor any run');
select table_privs_are('public', 'takeoff_vertical_runs', 'service_role', array['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  '0 the service role keeps the usual table rights (its direct writes are refused below)');
select is((select count(*)::integer from pg_catalog.pg_trigger where not tgisinternal
  and tgrelid in ('public.takeoff_vertical_registers'::regclass, 'public.takeoff_vertical_shafts'::regclass,
    'public.takeoff_verticals'::regclass, 'public.takeoff_vertical_runs'::regclass) and tgname like 'takeoff_vertical%_writer'
  and tgfoid = 'private.refuse_takeoff_vertical_direct_write()'::regprocedure), 4, '0 each table refuses the service role''s direct write');
select is(has_function_privilege('authenticated', 'public.save_takeoff_vertical_register(uuid, integer, integer, jsonb, jsonb)', 'EXECUTE'),
  true, '0 members call the writer, which checks their rights');
select is(has_function_privilege('anon', 'public.save_takeoff_vertical_register(uuid, integer, integer, jsonb, jsonb)', 'EXECUTE')
  or has_function_privilege('service_role', 'public.save_takeoff_vertical_register(uuid, integer, integer, jsonb, jsonb)', 'EXECUTE'),
  false, '0 neither anonymous clients nor the service role call the writer');
select is(has_function_privilege('authenticated', 'public.read_takeoff_vertical_register(uuid)', 'EXECUTE'), true, '0 members call the reader');
select is(has_function_privilege('anon', 'public.read_takeoff_vertical_register(uuid)', 'EXECUTE')
  or has_function_privilege('service_role', 'public.read_takeoff_vertical_register(uuid)', 'EXECUTE'), false,
  '0 neither anonymous clients nor the service role call the reader');
select results_eq($$select p.proname::text collate "default", p.prosecdef, array_to_string(p.proconfig, ',') collate "default" from pg_catalog.pg_proc p
    where p.oid in ('public.save_takeoff_vertical_register(uuid, integer, integer, jsonb, jsonb)'::regprocedure,
      'public.read_takeoff_vertical_register(uuid)'::regprocedure) order by 1$$,
  $$values ('read_takeoff_vertical_register'::text, false, 'search_path=""'::text),
    ('save_takeoff_vertical_register', true, 'search_path=""')$$,
  '0 the writer is security definer, the reader security invoker, both with an empty search path');
select is((select bool_or(has_function_privilege(role, p.oid, 'EXECUTE'))
  from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  cross join (values ('anon'), ('authenticated'), ('service_role')) as roles(role)
  where n.nspname = 'private' and (p.proname like 'takeoff_vertical%' or p.proname = 'refuse_takeoff_vertical_direct_write')), false,
  '0 the private helpers are internal');
select is((select count(*)::integer from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'private' and p.proname like 'takeoff_vertical%' and not exists (select 1 from unnest(p.proconfig) c where c like 'search_path=%')),
  0, '0 the private helpers pin their search path');
select results_eq($$select conname::text collate "default", condeferrable, condeferred from pg_catalog.pg_constraint
    where conname in ('takeoff_vertical_shafts_number_key', 'takeoff_verticals_name_key', 'takeoff_verticals_rank_key',
      'takeoff_vertical_runs_position_key', 'takeoff_vertical_shafts_scope_key', 'takeoff_verticals_scope_key') order by 1$$,
  $$values ('takeoff_vertical_runs_position_key'::text, true, true), ('takeoff_vertical_shafts_number_key', true, true),
    ('takeoff_vertical_shafts_scope_key', false, false), ('takeoff_verticals_name_key', true, true),
    ('takeoff_verticals_rank_key', true, true), ('takeoff_verticals_scope_key', false, false)$$,
  '0 numbers, names, ranks and positions are unique at commit (a swap passes); the keys foreign keys target are immediate');

-- Tenant 10: an engineer who owns affaires 20, 21, 23, 24 (archived) and 25 (1), an engineer who does not (2), a
-- director (3), an admin of tenant 10 whose active tenant is 11 where they are admin too (6: a member of two companies).
-- Tenant 11's admin (4) owns affaire 22.
insert into auth.users(id, email, raw_user_meta_data)
select pg_temp.fixture(n), 'vertical-register-' || n || '@example.test', '{}'::jsonb from generate_series(1, 6) as n;
update public.tenant_memberships set is_default = false where user_id::text like 'c7b30000-%';
insert into public.tenants(id, name, slug) values
  (pg_temp.fixture(10), 'Liaisons (fictif)', 'vertical-register-test'),
  (pg_temp.fixture(11), 'Autre entreprise (fictif)', 'vertical-register-other-test');
insert into public.tenant_memberships(tenant_id, user_id, role, is_default, created_at) values
  (pg_temp.fixture(10), pg_temp.fixture(1), 'engineer', true, '2020-01-01'),
  (pg_temp.fixture(10), pg_temp.fixture(2), 'engineer', true, '2020-01-01'),
  (pg_temp.fixture(10), pg_temp.fixture(3), 'director', true, '2020-01-01'),
  (pg_temp.fixture(10), pg_temp.fixture(6), 'admin', false, '2020-01-01'),
  (pg_temp.fixture(11), pg_temp.fixture(6), 'admin', true, '2020-01-01'),
  (pg_temp.fixture(11), pg_temp.fixture(4), 'admin', true, '2020-01-01');
insert into public.estimate_projects(id, tenant_id, user_id, name) values
  (pg_temp.fixture(20), pg_temp.fixture(10), pg_temp.fixture(1), 'Résidence des Charmes (fictif)'),
  (pg_temp.fixture(21), pg_temp.fixture(10), pg_temp.fixture(1), 'Affaire à supprimer (fictif)'),
  (pg_temp.fixture(23), pg_temp.fixture(10), pg_temp.fixture(1), 'Groupe scolaire des Saules (fictif)'),
  (pg_temp.fixture(24), pg_temp.fixture(10), pg_temp.fixture(1), 'Affaire archivée (fictif)'),
  (pg_temp.fixture(25), pg_temp.fixture(10), pg_temp.fixture(1), 'Tour des Érables (fictif)'),
  (pg_temp.fixture(22), pg_temp.fixture(11), pg_temp.fixture(4), 'Affaire de l''autre entreprise (fictif)');

select pg_temp.sign_in(1);
set local role authenticated;

-- 1. Before any level stack: the reader says 0 and 0; a typed-only rubric is saved, at generation 1; a level named is
--    refused (there is none to name).
select is(public.read_takeoff_vertical_register(pg_temp.fixture(20)),
  '{"levels": [], "shafts": [], "revision": 0, "verticals": [], "stack_revision": 0}'::jsonb, '1 an affaire never saved reads empty, both generations 0');
select throws_ok($$select pg_temp.save(0, 0, '[]', jsonb_build_array(pg_temp.vertical('EU', '1',
  jsonb_build_array(pg_temp.run(pg_temp.fixture(99), null)))))$$, '22023', 'TAKEOFF_VERTICAL_REGISTER_INVALID',
  '1 without a stack, a run cannot name a level');
select is((pg_temp.save(0, 0, jsonb_build_array(pg_temp.shaft(1, 'Noyau est')), jsonb_build_array(pg_temp.vertical('EU', '1',
  jsonb_build_array(pg_temp.run(typed => 2.80, material => 'PVC', diameter => '100')), 1))) ->> 'revision')::integer, 1,
  '1 a typed-only save before any stack creates the register at generation 1');
select results_eq($$select x.typed_height_m, x.bottom_level_id, x.bottom_level_label, x.top_level_label, x.crosses_top_slab, v.set_by
  from public.takeoff_vertical_runs x join public.takeoff_verticals v on v.id = x.vertical_id where v.project_id = pg_temp.fixture(20)$$,
  $$values (2.80::numeric, null::uuid, null::text, null::text, true, pg_temp.fixture(1))$$, '1 the run keeps its typed height, ends never chosen');

-- 2. The stack is validated (through its own writer). A save that saw another generation of either is refused.
select is(pg_temp.stack(0, jsonb_build_array(pg_temp.lvl(null, 'SS1', 0, 28.40), pg_temp.lvl(null, 'RDC', 1, 31.20),
  pg_temp.lvl(null, 'R+1', 2, 34.35), pg_temp.lvl(null, 'R+2', 3, 37.50), pg_temp.lvl(null, 'R+3', 4, 40.65),
  pg_temp.lvl(null, 'TOITURE', 5, 43.80))), 1, '2 the level stack is saved');
insert into vertical_snapshots values ('2', pg_temp.snapshot());
reset role;
create temp table vertical_first_run as select id from public.takeoff_vertical_runs where project_id = pg_temp.fixture(20);
grant select on vertical_first_run to authenticated;
set local role authenticated;
select throws_ok($$select pg_temp.save(1, 0, pg_temp.stored_shafts(), pg_temp.stored_verticals())$$, '40001',
  'TAKEOFF_VERTICAL_REGISTER_CONFLICT', '2 a save that saw no stack once it exists is refused');
select throws_ok($$select pg_temp.save(1, 2, pg_temp.stored_shafts(), pg_temp.stored_verticals())$$, '40001',
  'TAKEOFF_VERTICAL_REGISTER_CONFLICT', '2 a stack generation never reached is refused');
select throws_ok($$select pg_temp.save(0, 1, pg_temp.stored_shafts(), pg_temp.stored_verticals())$$, '40001',
  'TAKEOFF_VERTICAL_REGISTER_CONFLICT', '2 a second creation expecting 0 is refused');
select throws_ok($$select pg_temp.save(5, 1, pg_temp.stored_shafts(), pg_temp.stored_verticals())$$, '40001',
  'TAKEOFF_VERTICAL_REGISTER_CONFLICT', '2 a register generation never reached is refused');
select is(pg_temp.snapshot(), (select value from vertical_snapshots where label = '2'), '2 nothing changed');
select throws_ok($$select pg_temp.save(0, 0, '[]', jsonb_build_array(pg_temp.vertical('EU', '1',
  jsonb_build_array(pg_temp.run(pg_temp.level_id('RDC'), null)))), 25)$$, '22023', 'TAKEOFF_VERTICAL_REGISTER_INVALID',
  '2 an affaire without a stack refuses a run naming a level, even one that exists (another affaire''s)');
select is(pg_temp.revision(25), 0, '2 and creates no register there');

-- 3. The rubric: two shafts, five verticals (a nature outside the base list with a lettered mark among them). The stored
--    vertical and its run keep their ids; level labels are read from the levels.
select is((pg_temp.save(1, 1, jsonb_build_array(pg_temp.shaft(1, 'Noyau est', pg_temp.sid(1)), pg_temp.shaft(2)), jsonb_build_array(
    pg_temp.vertical('EU', '1', jsonb_build_array(
      pg_temp.run(pg_temp.level_id('SS1'), pg_temp.level_id('RDC'), pg_temp.rid('EU.1', 0), 2.90, material => 'PVC', diameter => '100'),
      pg_temp.run(pg_temp.level_id('RDC'), pg_temp.level_id('R+3'), extra => 0.50, material => 'PVC', diameter => '125')), 1, pg_temp.vid('EU.1')),
    pg_temp.vertical('EP', '1', jsonb_build_array(pg_temp.run(pg_temp.level_id('RDC'), pg_temp.level_id('TOITURE'), extra => 1.20,
      crosses => false, material => 'PVC', diameter => '100')), 1),
    pg_temp.vertical('CS', 'B1', jsonb_build_array(pg_temp.run(pg_temp.level_id('R+1'), pg_temp.level_id('R+2'), material => 'Acier',
      diameter => '65')), note => 'Escalier B'),
    pg_temp.vertical('ZZ9', 'A3', jsonb_build_array(pg_temp.run(typed => 3.10)), 2),
    pg_temp.vertical('EU', '2', jsonb_build_array(pg_temp.run(typed => 2.50, material => 'Fonte'), pg_temp.run(typed => 2.70, material => 'PVC')), 2)))
  ->> 'revision')::integer, 2, '3 the rubric is saved');
select results_eq($$select v.nature, v.number, v.rank, t.number, v.note from public.takeoff_verticals v
  left join public.takeoff_vertical_shafts t on t.id = v.shaft_id where v.project_id = pg_temp.fixture(20) order by v.rank$$,
  $$values ('EU'::text, '1'::text, 0, 1, null::text), ('EP', '1', 1, 1, null), ('CS', 'B1', 2, null, 'Escalier B'), ('ZZ9', 'A3', 3, 2, null),
    ('EU', '2', 4, 2, null)$$, '3 names, order and shafts as sent; an unknown nature and a lettered mark are accepted');
select results_eq($$select x.position, x.bottom_level_label, x.top_level_label, x.typed_height_m, x.extra_length_m, x.material, x.diameter
  from public.takeoff_vertical_runs x where x.vertical_id = pg_temp.vid('EU.1') order by x.position$$,
  $$values (0, 'SS1'::text, 'RDC'::text, 2.90::numeric, 0.00::numeric, 'PVC'::text, '100'::text), (1, 'RDC', 'R+3', null, 0.50, 'PVC', '125')$$,
  '3 the runs from the bottom up, with the labels the server read');
select is((select label from public.takeoff_vertical_shafts where number = 1 and project_id = pg_temp.fixture(20)), 'Noyau est',
  '3 the stored shaft keeps its label');
select is(pg_temp.rid('EU.1', 0), (select id from vertical_first_run), '3 the stored run kept its id');
select is((public.read_takeoff_vertical_register(pg_temp.fixture(20)) -> 'verticals' -> 0 -> 'runs' -> 1 ->> 'top_level_label'), 'R+3',
  '3 the reader returns the runs in order');
select is(jsonb_array_length(public.read_takeoff_vertical_register(pg_temp.fixture(20)) -> 'levels'), 6, '3 the reader returns the stack''s levels');

-- 4. Saved again unchanged: accepted, one generation on; nothing else moves.
reset role;
-- Not rewritten either: an update makes a new row version (a new ctid) even with equal values.
create function pg_temp.versions(project integer default 20) returns text language sql as $$
  select (select string_agg(ctid::text, ',' order by id) from public.takeoff_vertical_shafts where project_id = pg_temp.fixture(project))
    || '|' || (select string_agg(ctid::text, ',' order by id) from public.takeoff_verticals where project_id = pg_temp.fixture(project))
    || '|' || (select string_agg(ctid::text, ',' order by id) from public.takeoff_vertical_runs where project_id = pg_temp.fixture(project))
$$;
update public.takeoff_verticals set set_at = '2026-01-01T00:00:00Z' where project_id = pg_temp.fixture(20);
set local role authenticated;
insert into vertical_snapshots values ('4', pg_temp.snapshot());
insert into vertical_snapshots values ('4 versions', to_jsonb(pg_temp.versions()));
select is(pg_temp.resave(), 3, '4 an unchanged save is accepted and moves the generation once');
select is(pg_temp.snapshot() - 'register', (select value - 'register' from vertical_snapshots where label = '4'),
  '4 no shaft, vertical or run changed, not even an author or a date');
select is(to_jsonb(pg_temp.versions()), (select value from vertical_snapshots where label = '4 versions'),
  '4 no shaft, vertical or run row is rewritten by an unchanged save');

-- 5. A malformed or impossible payload is refused before anything changes.
insert into vertical_snapshots values ('5', pg_temp.snapshot());
create temp table vertical_bad_payloads(label text, shafts jsonb, verticals jsonb);
grant select on vertical_bad_payloads to authenticated;
reset role;
insert into vertical_bad_payloads
select label, coalesce(shafts, pg_temp.stored_shafts()), coalesce(verticals, pg_temp.stored_verticals()) from (values
  ('an object instead of the list of verticals', null, '{"verticals": []}'::jsonb),
  ('an object instead of the list of shafts', '{"shafts": []}'::jsonb, null),
  ('a string instead of a vertical', null, '["EU.1"]'::jsonb),
  ('an unknown key on a vertical', null, jsonb_set(pg_temp.stored_verticals(), '{0,building}', '"A"')),
  ('an unknown key on a run', null, jsonb_set(pg_temp.stored_verticals(), '{0,runs,0,length_m}', '3')),
  ('a malformed id', null, jsonb_set(pg_temp.stored_verticals(), '{0,id}', '"EU-1"')),
  ('a lower-case nature', null, jsonb_set(pg_temp.stored_verticals(), '{0,nature}', '"eu"')),
  ('a nature of nine characters', null, jsonb_set(pg_temp.stored_verticals(), '{0,nature}', '"EAUXUSEES"')),
  ('a number of seven characters', null, jsonb_set(pg_temp.stored_verticals(), '{0,number}', '"1234567"')),
  ('a number with a dot', null, jsonb_set(pg_temp.stored_verticals(), '{0,number}', '"1.2"')),
  ('a number as a JSON number', null, jsonb_set(pg_temp.stored_verticals(), '{0,number}', '1')),
  ('shaft number 0', jsonb_build_array(pg_temp.shaft(0)), '[]'::jsonb),
  ('shaft number 1000', jsonb_build_array(pg_temp.shaft(1000)), '[]'::jsonb),
  ('a shaft number of 1.5', '[{"id": null, "number": 1.5, "label": null}]'::jsonb, '[]'::jsonb),
  ('a shaft the payload does not hold', null, jsonb_set(pg_temp.stored_verticals(), '{0,shaft}', '7')),
  ('two shafts with one number', jsonb_build_array(pg_temp.shaft(1), pg_temp.shaft(1)), '[]'::jsonb),
  ('a shaft id twice', jsonb_build_array(pg_temp.shaft(1, null, pg_temp.sid(1)), pg_temp.shaft(2, null, pg_temp.sid(1))), '[]'::jsonb),
  ('two verticals with one name', null, jsonb_set(pg_temp.stored_verticals(), '{1,nature}', '"EU"')),
  ('a vertical id twice', null, jsonb_set(pg_temp.stored_verticals(), '{1,id}', to_jsonb(pg_temp.vid('EU.1')))),
  ('a run id twice', null, jsonb_set(pg_temp.stored_verticals(), '{0,runs,1,id}', to_jsonb(pg_temp.rid('EU.1', 0)))),
  ('a run moved to another vertical', null, jsonb_set(jsonb_set(pg_temp.stored_verticals(), '{0,runs}',
    jsonb_build_array(pg_temp.stored_verticals() -> 0 -> 'runs' -> 0)), '{4,runs,0,id}', to_jsonb(pg_temp.rid('EU.1', 1)))),
  ('a run id under a new vertical', null, pg_temp.stored_verticals() || jsonb_build_array(pg_temp.vertical('EU', '9',
    jsonb_build_array(pg_temp.run(id => pg_temp.rid('EU.2', 0)))))),
  ('an unknown vertical id', null, jsonb_set(pg_temp.stored_verticals(), '{0,id}', to_jsonb(pg_temp.fixture(98)))),
  ('an unknown shaft id', jsonb_build_array(pg_temp.shaft(1, null, pg_temp.fixture(98)), pg_temp.shaft(2, null, pg_temp.sid(2))), null),
  ('an unknown run id', null, jsonb_set(pg_temp.stored_verticals(), '{0,runs,0,id}', to_jsonb(pg_temp.fixture(98)))),
  ('an unknown level id', null, jsonb_set(pg_temp.stored_verticals(), '{0,runs,0,bottom_level_id}', to_jsonb(pg_temp.fixture(98)))),
  ('a typed height of 0', null, jsonb_set(pg_temp.stored_verticals(), '{3,runs,0,typed_height_m}', '0')),
  ('a typed height over 999', null, jsonb_set(pg_temp.stored_verticals(), '{3,runs,0,typed_height_m}', '999.01')),
  ('a typed height finer than the centimetre', null, jsonb_set(pg_temp.stored_verticals(), '{3,runs,0,typed_height_m}', '3.105')),
  ('a typed height as text', null, jsonb_set(pg_temp.stored_verticals(), '{3,runs,0,typed_height_m}', '"3,10"')),
  ('a negative complement', null, jsonb_set(pg_temp.stored_verticals(), '{3,runs,0,extra_length_m}', '-1')),
  ('a complement over 999', null, jsonb_set(pg_temp.stored_verticals(), '{3,runs,0,extra_length_m}', '1000')),
  ('no complement', null, pg_temp.stored_verticals() #- '{3,runs,0,extra_length_m}'),
  ('no slab box', null, pg_temp.stored_verticals() #- '{3,runs,0,crosses_top_slab}'),
  ('a slab box as text', null, jsonb_set(pg_temp.stored_verticals(), '{3,runs,0,crosses_top_slab}', '"oui"')),
  ('a note of 121 characters', null, jsonb_set(pg_temp.stored_verticals(), '{0,note}', to_jsonb(repeat('n', 121)))),
  ('a complement note of 121 characters', null, jsonb_set(pg_temp.stored_verticals(), '{3,runs,0,extra_note}', to_jsonb(repeat('n', 121)))),
  ('a material of 61 characters', null, jsonb_set(pg_temp.stored_verticals(), '{3,runs,0,material}', to_jsonb(repeat('m', 61)))),
  ('a diameter of 21 characters', null, jsonb_set(pg_temp.stored_verticals(), '{3,runs,0,diameter}', to_jsonb(repeat('9', 21)))),
  ('a shaft label of 61 characters', jsonb_build_array(pg_temp.shaft(1, repeat('g', 61), pg_temp.sid(1)), pg_temp.shaft(2, null, pg_temp.sid(2))), null),
  ('an untrimmed material', null, jsonb_set(pg_temp.stored_verticals(), '{3,runs,0,material}', '" PVC"')),
  ('a control character in a note', null, jsonb_set(pg_temp.stored_verticals(), '{0,note}', to_jsonb(E'ligne\nsuivante'::text))),
  ('an empty material', null, jsonb_set(pg_temp.stored_verticals(), '{3,runs,0,material}', '""')),
  ('one level at both ends', null, jsonb_set(pg_temp.stored_verticals(), '{0,runs,0,top_level_id}', to_jsonb(pg_temp.level_id('SS1')))),
  ('a removed end with a level', null, jsonb_set(pg_temp.stored_verticals(), '{0,runs,0,bottom_removed}', 'true')),
  ('a removed end on a new run', null, jsonb_set(pg_temp.stored_verticals(), '{3,runs,0}',
    pg_temp.run(typed => 3.10) || '{"top_removed": true}')),
  ('a removed end the stored run does not have', null, jsonb_set(jsonb_set(pg_temp.stored_verticals(), '{3,runs,0,top_removed}', 'true'),
    '{3,runs,0,top_level_id}', 'null')),
  ('a removed flag as text', null, jsonb_set(pg_temp.stored_verticals(), '{3,runs,0,top_removed}', '"true"')),
  ('a run going down', null, jsonb_set(jsonb_set(pg_temp.stored_verticals(), '{2,runs,0,bottom_level_id}', to_jsonb(pg_temp.level_id('R+2'))),
    '{2,runs,0,top_level_id}', to_jsonb(pg_temp.level_id('R+1')))),
  ('two runs that overlap', null, jsonb_set(pg_temp.stored_verticals(), '{0,runs,0,top_level_id}', to_jsonb(pg_temp.level_id('R+1')))),
  ('two runs out of order', null, jsonb_set(pg_temp.stored_verticals(), '{0,runs}', jsonb_build_array(
    pg_temp.stored_verticals() -> 0 -> 'runs' -> 1, pg_temp.stored_verticals() -> 0 -> 'runs' -> 0)))
) as bad(label, shafts, verticals);
set local role authenticated;
select throws_ok(format('select pg_temp.save(3, 1, %L::jsonb, %L::jsonb)', shafts, verticals), '22023', 'TAKEOFF_VERTICAL_REGISTER_INVALID',
  '5 refused: ' || label) from vertical_bad_payloads;
select throws_ok($$select pg_temp.save(3, 1, null, '[]')$$, '22023', 'TAKEOFF_VERTICAL_REGISTER_INVALID', '5 refused: no list of shafts');
select throws_ok($$select pg_temp.save(3, 1, '[]', null)$$, '22023', 'TAKEOFF_VERTICAL_REGISTER_INVALID', '5 refused: no list of verticals');
select throws_ok($$select pg_temp.save(3, null, '[]', '[]')$$, '22023', 'TAKEOFF_VERTICAL_REGISTER_INVALID', '5 refused: no stack generation');
select throws_ok($$select pg_temp.save(-1, 1, '[]', '[]')$$, '22023', 'TAKEOFF_VERTICAL_REGISTER_INVALID', '5 refused: a negative generation');
-- The bounds: 200 shafts, 400 verticals, 12 runs per vertical, 1,200 runs in all.
select throws_ok($$select pg_temp.save(3, 1, (select jsonb_agg(pg_temp.shaft(n)) from generate_series(1, 201) n), '[]')$$, '22023',
  'TAKEOFF_VERTICAL_REGISTER_INVALID', '5 refused: 201 shafts');
select throws_ok($$select pg_temp.save(3, 1, '[]', (select jsonb_agg(pg_temp.vertical('EU', n::text, '[]')) from generate_series(1, 401) n))$$,
  '22023', 'TAKEOFF_VERTICAL_REGISTER_INVALID', '5 refused: 401 verticals');
select throws_ok($$select pg_temp.save(3, 1, '[]', jsonb_build_array(pg_temp.vertical('EU', '1',
  (select jsonb_agg(pg_temp.run(typed => 1)) from generate_series(1, 13)))))$$, '22023', 'TAKEOFF_VERTICAL_REGISTER_INVALID',
  '5 refused: 13 runs in one vertical');
select throws_ok($$select pg_temp.save(3, 1, '[]', (select jsonb_agg(pg_temp.vertical('EU', n::text,
  (select jsonb_agg(pg_temp.run(typed => 1)) from generate_series(1, case when n = 101 then 1 else 12 end)))) from generate_series(1, 101) n))$$,
  '22023', 'TAKEOFF_VERTICAL_REGISTER_INVALID', '5 refused: 1,201 runs in all');
select is(pg_temp.snapshot(), (select value from vertical_snapshots where label = '5'), '5 nothing changed: revision, authors, dates and rows');

-- 6. Another affaire with two buildings: cross-affaire references are refused; a route lies in one building; a shared
--    level between two runs is valid.
select is(pg_temp.stack(0, jsonb_build_array(pg_temp.lvl(null, 'RDC', 0, 12.00, 'A'), pg_temp.lvl(null, 'R+1', 1, 15.10, 'A'),
  pg_temp.lvl(null, 'R+2', 2, 18.20, 'A'), pg_temp.lvl(null, 'RDC', 0, 12.50, 'B'), pg_temp.lvl(null, 'R+1', 1, 15.60, 'B')), 23), 1,
  '6 the second affaire has a stack of two buildings');
select is((pg_temp.save(0, 1, jsonb_build_array(pg_temp.shaft(1), pg_temp.shaft(2)), jsonb_build_array(
    pg_temp.vertical('EU', '1', jsonb_build_array(pg_temp.run(pg_temp.level_id('RDC', 23, 'A'), pg_temp.level_id('R+1', 23, 'A')),
      pg_temp.run(pg_temp.level_id('R+1', 23, 'A'), pg_temp.level_id('R+2', 23, 'A'))), 1),
    pg_temp.vertical('EU', '2', jsonb_build_array(pg_temp.run(pg_temp.level_id('RDC', 23, 'B'), pg_temp.level_id('R+1', 23, 'B'))), 2)), 23)
  ->> 'revision')::integer, 1, '6 two runs sharing a level are saved');
select throws_ok(format('select pg_temp.save(1, 1, pg_temp.stored_shafts(23), %L::jsonb, 23)',
  jsonb_set(pg_temp.stored_verticals(23), '{0,runs,1,top_level_id}', to_jsonb(pg_temp.level_id('R+1', 23, 'B'))) #- '{0,runs,1,id}'),
  '22023', 'TAKEOFF_VERTICAL_REGISTER_INVALID', '6 a vertical across two buildings is refused');
insert into vertical_snapshots values ('6', pg_temp.snapshot(23));
-- A save whose last run only is wrong changes nothing at all (revision, authors, dates, rows: checked below).
select throws_ok(format('select pg_temp.save(3, 1, pg_temp.stored_shafts(), %L::jsonb)',
  jsonb_set(pg_temp.stored_verticals(), '{4,runs,1,top_level_id}', to_jsonb(pg_temp.level_id('R+1', 23, 'A')))),
  '22023', 'TAKEOFF_VERTICAL_REGISTER_INVALID', '6 refused: a level of another affaire, on the last run');
select throws_ok(format('select pg_temp.save(3, 1, %L::jsonb, pg_temp.stored_verticals())',
  pg_temp.stored_shafts() || jsonb_build_array(pg_temp.shaft(9, null, pg_temp.sid(1, 23)))),
  '22023', 'TAKEOFF_VERTICAL_REGISTER_INVALID', '6 refused: a shaft of another affaire');
select throws_ok(format('select pg_temp.save(3, 1, pg_temp.stored_shafts(), %L::jsonb)',
  pg_temp.stored_verticals() || jsonb_build_array(pg_temp.vertical('EU', '8', '[]', id => pg_temp.vid('EU.2', 23)))),
  '22023', 'TAKEOFF_VERTICAL_REGISTER_INVALID', '6 refused: a vertical of another affaire');
select throws_ok(format('select pg_temp.save(3, 1, pg_temp.stored_shafts(), %L::jsonb)',
  jsonb_set(pg_temp.stored_verticals(), '{3,runs,0,id}', to_jsonb(pg_temp.rid('EU.2', 0, 23)))),
  '22023', 'TAKEOFF_VERTICAL_REGISTER_INVALID', '6 refused: a run of another affaire');
select is(pg_temp.snapshot(), (select value from vertical_snapshots where label = '5'), '6 the first affaire did not change');
select is(pg_temp.snapshot(23), (select value from vertical_snapshots where label = '6'), '6 nor the second');

-- 7. Swaps in one save (deferred uniqueness): two names, two places, two shaft numbers, two runs.
select is(pg_temp.resave(jsonb_build_array(
    jsonb_set(jsonb_set(pg_temp.stored_verticals(23) -> 1, '{number}', '"1"'), '{shaft}', '1'),
    jsonb_set(jsonb_set(pg_temp.stored_verticals(23) -> 0, '{number}', '"2"'), '{shaft}', '2')),
  jsonb_build_array(pg_temp.shaft(1, null, pg_temp.sid(2, 23)), pg_temp.shaft(2, null, pg_temp.sid(1, 23))), 23), 2,
  '7 names, places and shaft numbers swapped in one save');
select results_eq($$select v.number, v.rank, t.number, (select count(*)::integer from public.takeoff_vertical_runs x where x.vertical_id = v.id)
  from public.takeoff_verticals v join public.takeoff_vertical_shafts t on t.id = v.shaft_id where v.project_id = pg_temp.fixture(23) order by v.rank$$,
  $$values ('1'::text, 0, 1, 1), ('2', 1, 2, 2)$$, '7 each vertical kept its runs and its shaft under the new numbers');
select is(pg_temp.resave(jsonb_set(pg_temp.stored_verticals(), '{4,runs}', jsonb_build_array(pg_temp.stored_verticals() -> 4 -> 'runs' -> 1,
  pg_temp.stored_verticals() -> 4 -> 'runs' -> 0))), 4, '7 two runs swap their places');
select results_eq($$select material, position from public.takeoff_vertical_runs where vertical_id = pg_temp.vid('EU.2') order by position$$,
  $$values ('PVC'::text, 0), ('Fonte', 1)$$, '7 in the new order');

-- 8. Ids stay through a rename, a move and the edit of one run; only the verticals changed take the member's date.
reset role;
update public.takeoff_verticals set set_at = '2026-01-01T00:00:00Z' where project_id = pg_temp.fixture(20);
create temp table vertical_ids as select v.nature || '.' || v.number as name, v.id, x.position, x.id as run_id
  from public.takeoff_verticals v left join public.takeoff_vertical_runs x on x.vertical_id = v.id where v.project_id = pg_temp.fixture(20);
grant select on vertical_ids to authenticated;
set local role authenticated;
select is(pg_temp.resave(jsonb_build_array(
    jsonb_set(pg_temp.stored_verticals() -> 2, '{number}', '"B2"'),
    jsonb_set(pg_temp.stored_verticals() -> 0, '{runs,1,material}', '"Fonte"'),
    pg_temp.stored_verticals() -> 1, pg_temp.stored_verticals() -> 3, pg_temp.stored_verticals() -> 4)), 5,
  '8 a rename, a move and a one-run edit are saved');
select is((select count(*)::integer from vertical_ids i join public.takeoff_verticals v on v.id = i.id
  left join public.takeoff_vertical_runs x on x.id = i.run_id where (i.run_id is null) = (x.id is null)), 7,
  '8 every vertical and run keeps its id');
select results_eq($$select v.nature || '.' || v.number, v.rank, v.set_at = '2026-01-01T00:00:00Z' from public.takeoff_verticals v
  where v.project_id = pg_temp.fixture(20) order by v.rank$$,
  $$values ('CS.B2'::text, 0, false), ('EU.1', 1, false), ('EP.1', 2, true), ('ZZ9.A3', 3, true), ('EU.2', 4, true)$$,
  '8 the renamed and the edited vertical take the member''s date; a vertical only moved down keeps its own');
select results_eq($$select material, typed_height_m, bottom_level_label from public.takeoff_vertical_runs where vertical_id = pg_temp.vid('EU.1')
  order by position$$, $$values ('PVC'::text, 2.90::numeric, 'SS1'::text), ('Fonte', null, 'RDC')$$, '8 the sibling run is as it was');

-- 9. The stack moves under the rubric (through its own writer).
-- 9a. R+1 and R+2 swap: the dry riser now goes down. Saved back unchanged, and with another material, it is accepted;
--     a new route going down is not.
select is(pg_temp.stack(1, jsonb_build_array(pg_temp.lvl(pg_temp.level_id('SS1'), 'SS1', 0, 28.40),
  pg_temp.lvl(pg_temp.level_id('RDC'), 'RDC', 1, 31.20), pg_temp.lvl(pg_temp.level_id('R+2'), 'R+2', 2, 37.50),
  pg_temp.lvl(pg_temp.level_id('R+1'), 'R+1', 3, 34.35), pg_temp.lvl(pg_temp.level_id('R+3'), 'R+3', 4, 40.65),
  pg_temp.lvl(pg_temp.level_id('TOITURE'), 'TOITURE', 5, 43.80))), 2, '9a the stack moves R+1 above R+2');
select is(pg_temp.resave(), 6, '9a a route the stack inverted is saved back unchanged');
select is(pg_temp.resave(jsonb_set(pg_temp.stored_verticals(), '{0,runs,0,material}', '"Inox"')), 7,
  '9a and with another material');
select throws_ok(format('select pg_temp.save(7, 2, pg_temp.stored_shafts(), %L::jsonb)',
  jsonb_set(pg_temp.stored_verticals(), '{0,runs,0,top_level_id}', to_jsonb(pg_temp.level_id('RDC')))),
  '22023', 'TAKEOFF_VERTICAL_REGISTER_INVALID', '9a but a changed route going down is refused');
-- 9b. The bottom of a run (SS1) and the top of another (R+3) leave the stack.
reset role;
update public.takeoff_verticals set set_at = '2026-01-01T00:00:00Z' where project_id = pg_temp.fixture(20);
set local role authenticated;
select is(pg_temp.stack(2, pg_temp.stack_less(array['SS1', 'R+3'])), 3, '9b the stack removes SS1 and R+3');
select results_eq($$select position, bottom_level_id is null, bottom_level_label, top_level_id is null, top_level_label, typed_height_m, material, diameter
  from public.takeoff_vertical_runs where vertical_id = pg_temp.vid('EU.1') order by position$$,
  $$values (0, true, 'SS1'::text, false, 'RDC'::text, 2.90::numeric, 'PVC'::text, '100'::text), (1, false, 'RDC', true, 'R+3', null, 'Fonte', '125')$$,
  '9b each run keeps its id, the removed level''s label, its typed height and its other fields');
select is((select count(*)::integer from vertical_ids i join public.takeoff_vertical_runs x on x.id = i.run_id), 7, '9b no run was deleted');
-- 9c. A level renamed in the stack: a save takes its new label, without counting as the member's change.
select is(pg_temp.stack(3, jsonb_set(pg_temp.stack_less(array[]::text[]), '{1,level}', '"R+2 bis"')), 4, '9c the stack renames R+2');
select is((select top_level_label from public.takeoff_vertical_runs where vertical_id = pg_temp.vid('CS.B2')), 'R+2',
  '9c a run keeps the label read at its save');
select is(pg_temp.resave(), 8, '9c the rubric is saved again unchanged');
select results_eq($$select x.bottom_level_label, x.top_level_label, v.set_at = '2026-01-01T00:00:00Z' from public.takeoff_vertical_runs x
  join public.takeoff_verticals v on v.id = x.vertical_id where v.id = pg_temp.vid('CS.B2')$$,
  $$values ('R+1'::text, 'R+2 bis'::text, true)$$, '9c the save took the new label; the vertical keeps its date');
-- 9d. Both ends of a run (R+2 bis, R+1) and a level several runs share (RDC) leave the stack.
select is(pg_temp.stack(4, pg_temp.stack_less(array['R+2 bis', 'R+1', 'RDC'])), 5, '9d the stack removes R+2 bis, R+1 and RDC');
select results_eq($$select v.nature || '.' || v.number, x.position, x.bottom_level_id is null, x.bottom_level_label, x.top_level_id is null,
    x.top_level_label from public.takeoff_vertical_runs x join public.takeoff_verticals v on v.id = x.vertical_id
  where v.project_id = pg_temp.fixture(20) and v.nature <> 'ZZ9' and not (v.nature = 'EU' and v.number = '2') order by v.rank, x.position$$,
  $$values ('CS.B2'::text, 0, true, 'R+1'::text, true, 'R+2 bis'::text), ('EU.1', 0, true, 'SS1', true, 'RDC'), ('EU.1', 1, true, 'RDC', true, 'R+3'),
    ('EP.1', 0, true, 'RDC', false, 'TOITURE')$$,
  '9d every run that named them is detached and keeps the labels');
select results_eq($$select x.crosses_top_slab, x.extra_length_m, x.material from public.takeoff_vertical_runs x where x.vertical_id = pg_temp.vid('EP.1')$$,
  $$values (false, 1.20::numeric, 'PVC'::text)$$, '9d a detached run keeps its fields');
select is((select count(*)::integer from vertical_ids i join public.takeoff_vertical_runs x on x.id = i.run_id), 7, '9d still no run deleted');
select is((select count(*)::integer from public.takeoff_verticals where project_id = pg_temp.fixture(20) and set_at = '2026-01-01T00:00:00Z'), 5,
  '9d the stack''s changes are no member''s change of a vertical');
-- 9e. A new level with an old label does not reattach; saved back unchanged, the removed ends keep their labels.
select is(pg_temp.stack(5, jsonb_build_array(pg_temp.lvl(null, 'SS1', 0, 28.40), pg_temp.lvl(pg_temp.level_id('TOITURE'), 'TOITURE', 1, 43.80))), 6,
  '9e the stack gains a new SS1');
select is(pg_temp.resave(), 9, '9e the rubric is saved back unchanged');
select results_eq($$select bottom_level_id is null, bottom_level_label from public.takeoff_vertical_runs where id = pg_temp.rid('EU.1', 0)$$,
  $$values (true, 'SS1'::text)$$, '9e the new SS1 is not the removed one');
select is((select count(*)::integer from public.takeoff_vertical_runs where project_id = pg_temp.fixture(20)
  and ((bottom_level_id is null and bottom_level_label is not null) or (top_level_id is null and top_level_label is not null))), 4,
  '9e the four detached runs keep their labels');
select is((select count(*)::integer from public.takeoff_verticals where project_id = pg_temp.fixture(20) and set_at = '2026-01-01T00:00:00Z'), 5,
  '9e and no vertical changed');
-- 9f. An explicit clear and an explicit relink.
select is(pg_temp.resave(jsonb_set(jsonb_set(pg_temp.stored_verticals(), '{1,runs,1,top_removed}', 'false'),
  '{1,runs,0,bottom_level_id}', to_jsonb(pg_temp.level_id('SS1'))) #- '{1,runs,0,bottom_removed}'), 10,
  '9f the member clears one removed end and relinks another');
select results_eq($$select position, bottom_level_id = pg_temp.level_id('SS1'), bottom_level_label, top_level_id, top_level_label
  from public.takeoff_vertical_runs where vertical_id = pg_temp.vid('EU.1') order by position$$,
  $$values (0, true, 'SS1'::text, null::uuid, 'RDC'::text), (1, null, 'RDC', null, null)$$,
  '9f the relinked end takes the new level and its label; the cleared end has none');
select is((select set_at = '2026-01-01T00:00:00Z' from public.takeoff_verticals where id = pg_temp.vid('EU.1')), false,
  '9f a clear or a relink is the member''s change');

-- 10. What leaves with a shaft, a vertical, the rubric, an affaire; the second affaire is untouched each time.
insert into vertical_snapshots values ('10', pg_temp.snapshot(23));
select is(pg_temp.resave(jsonb_set(jsonb_set(pg_temp.stored_verticals(), '{3,shaft}', 'null'), '{4,shaft}', 'null'),
  jsonb_build_array(pg_temp.stored_shafts() -> 0)), 11, '10 a shaft removed, its verticals out of any shaft');
select results_eq($$select number, label from public.takeoff_vertical_shafts where project_id = pg_temp.fixture(20)$$,
  $$values (1, 'Noyau est'::text)$$, '10 the other shaft stays');
select is((select count(*)::integer from public.takeoff_verticals where project_id = pg_temp.fixture(20) and shaft_id is null), 3,
  '10 its verticals stay, out of any shaft');
select is(pg_temp.resave(pg_temp.stored_verticals() - 0), 12, '10 a vertical removed');
select is((select count(*)::integer from public.takeoff_vertical_runs x join vertical_ids i on i.run_id = x.id where i.name = 'CS.B1'), 0,
  '10 its runs leave with it');
select is((select count(*)::integer from public.takeoff_vertical_runs where project_id = pg_temp.fixture(20)), 6, '10 the other runs stay');
select is(pg_temp.snapshot(23), (select value from vertical_snapshots where label = '10'), '10 the second affaire is untouched');
-- Deleting a shaft as the owner (as a cascade would) leaves its verticals out of any shaft.
reset role;
delete from public.takeoff_vertical_shafts where project_id = pg_temp.fixture(23) and number = 2;
select results_eq($$select number, shaft_id is null from public.takeoff_verticals where project_id = pg_temp.fixture(23) order by rank$$,
  $$values ('1'::text, false), ('2', true)$$, '10 a shaft deleted sets its verticals'' shaft to null, its column only');
set local role authenticated;

-- 11. Rights. Another engineer of the company reads nothing of an affaire not theirs and saves nothing; a director reads
--     but does not save; an archived affaire is neither read nor saved; a member of two companies acts in the active one.
reset role;
select pg_temp.sign_in(2);
set local role authenticated;
select is((select count(*)::integer from public.takeoff_verticals where project_id = pg_temp.fixture(20)), 0,
  '11 an engineer reads the verticals of their own affaires only, as the affaire itself');
select is((public.read_takeoff_vertical_register(pg_temp.fixture(20)) ->> 'revision')::integer, 0, '11 the reader gives them nothing');
select throws_ok($$select pg_temp.save(12, 6, '[]', '[]')$$, '42501', 'TAKEOFF_VERTICAL_REGISTER_FORBIDDEN', '11 nor saves another engineer''s rubric');
reset role;
select pg_temp.sign_in(3);
set local role authenticated;
select is((select count(*)::integer from public.takeoff_vertical_runs where project_id = pg_temp.fixture(20)), 6, '11 a director reads the runs');
select is((public.read_takeoff_vertical_register(pg_temp.fixture(20)) ->> 'revision')::integer, 12, '11 and the rubric');
select throws_ok($$select pg_temp.save(12, 6, '[]', '[]')$$, '42501', 'TAKEOFF_VERTICAL_REGISTER_FORBIDDEN', '11 but cannot save it');
reset role;
select pg_temp.sign_in(6);
set local role authenticated;
select is((select count(*)::integer from public.takeoff_vertical_registers where project_id = pg_temp.fixture(20))
  + (select count(*)::integer from public.takeoff_vertical_shafts where project_id = pg_temp.fixture(20))
  + (select count(*)::integer from public.takeoff_verticals where project_id = pg_temp.fixture(20))
  + (select count(*)::integer from public.takeoff_vertical_runs where project_id = pg_temp.fixture(20)), 0,
  '11 a member of two companies reads nothing of the inactive one, where they are admin');
select is(public.read_takeoff_vertical_register(pg_temp.fixture(20)),
  '{"levels": [], "shafts": [], "revision": 0, "verticals": [], "stack_revision": 0}'::jsonb, '11 the reader neither');
select throws_ok($$select pg_temp.save(12, 6, '[]', '[]')$$, '42501', 'TAKEOFF_VERTICAL_REGISTER_FORBIDDEN', '11 nor saves into it');
reset role;
update public.tenant_memberships set is_default = false where user_id = pg_temp.fixture(6);
update public.tenant_memberships set is_default = true where user_id = pg_temp.fixture(6) and tenant_id = pg_temp.fixture(10);
set local role authenticated;
select is((select count(*)::integer from public.takeoff_vertical_runs where project_id = pg_temp.fixture(20)), 6,
  '11 once it is active, they read its runs');
select is((select count(*)::integer from public.takeoff_vertical_registers where project_id = pg_temp.fixture(22)), 0,
  '11 and nothing of the other company');
-- An admin of the company empties the rubric: the register stays, one generation on.
select is((pg_temp.save(12, 6, '[]', '[]') ->> 'revision')::integer, 13, '11 an admin of the company empties the rubric');
select results_eq($$select (select revision from public.takeoff_vertical_registers where project_id = pg_temp.fixture(20)),
    (select count(*)::integer from public.takeoff_vertical_shafts where project_id = pg_temp.fixture(20))
    + (select count(*)::integer from public.takeoff_verticals where project_id = pg_temp.fixture(20))
    + (select count(*)::integer from public.takeoff_vertical_runs where project_id = pg_temp.fixture(20))$$,
  $$values (13, 0)$$, '11 the empty rubric keeps its register and its generation');
reset role;
select pg_temp.sign_in(1);
-- A session without a member.
select set_config('request.jwt.claim.sub', '', true);
select set_config('request.jwt.claims', '{"role": "authenticated"}', true);
set local role authenticated;
select throws_ok($$select pg_temp.save(0, 0, '[]', '[]', 25)$$, '42501', 'TAKEOFF_VERTICAL_REGISTER_FORBIDDEN', '11 a session without a member saves nothing');
reset role;
set local role anon;
select throws_ok($$select public.read_takeoff_vertical_register('c7b30000-0000-4000-8000-000000000020')$$, '42501', null,
  '11 an anonymous session cannot call the reader');
select throws_ok($$select public.save_takeoff_vertical_register('c7b30000-0000-4000-8000-000000000020', 0, 0, '[]', '[]')$$, '42501', null,
  '11 nor the writer');
reset role;
select pg_temp.sign_in(4);
set local role authenticated;
select throws_ok($$select pg_temp.save(0, 0, '[]', '[]', 25)$$, '42501', 'TAKEOFF_VERTICAL_REGISTER_FORBIDDEN',
  '11 an admin of another company cannot save into this company''s affaire');
reset role;
select pg_temp.sign_in(1);
set local role authenticated;
select is((pg_temp.save(0, 0, '[]', jsonb_build_array(pg_temp.vertical('EU', '1', jsonb_build_array(pg_temp.run(typed => 3)))), 24)
  ->> 'revision')::integer, 1, '11 the owner saves an affaire before it is archived');
reset role;
update public.estimate_projects set is_archived = true where id = pg_temp.fixture(24);
set local role authenticated;
select is((select count(*)::integer from public.takeoff_verticals where project_id = pg_temp.fixture(24)), 0, '11 an archived affaire''s rubric is not read');
select throws_ok($$select pg_temp.save(1, 0, '[]', '[]', 24)$$, '42501', 'TAKEOFF_VERTICAL_REGISTER_FORBIDDEN', '11 nor saved');

-- 12. The service role: its direct writes are refused; a level it deletes and an affaire it deletes still cascade (as the
--     owner).
reset role;
set local role service_role;
select throws_ok($$insert into public.takeoff_vertical_registers(tenant_id, project_id, revision, created_by, updated_by)
  values ('c7b30000-0000-4000-8000-000000000010', 'c7b30000-0000-4000-8000-000000000025', 1,
    'c7b30000-0000-4000-8000-000000000001', 'c7b30000-0000-4000-8000-000000000001')$$, '42501',
  'TAKEOFF_VERTICAL_REGISTER_WRITER_REQUIRED', '12 the service role cannot create a register directly');
select throws_ok($$update public.takeoff_vertical_runs set material = 'Cuivre' where project_id = 'c7b30000-0000-4000-8000-000000000023'$$,
  '42501', 'TAKEOFF_VERTICAL_REGISTER_WRITER_REQUIRED', '12 nor change a run');
select throws_ok($$delete from public.takeoff_verticals where project_id = 'c7b30000-0000-4000-8000-000000000023'$$,
  '42501', 'TAKEOFF_VERTICAL_REGISTER_WRITER_REQUIRED', '12 nor delete a vertical');
select lives_ok($$delete from public.takeoff_building_levels where project_id = 'c7b30000-0000-4000-8000-000000000023'
  and building = 'B' and level = 'R+1'$$, '12 a level the service role deletes still detaches the runs');
reset role;
select results_eq($$select top_level_id is null, top_level_label from public.takeoff_vertical_runs where vertical_id = pg_temp.vid('EU.1', 23)
  and position = 0$$, $$values (true, 'R+1'::text)$$, '12 as the owner, keeping the label');
select pg_temp.sign_in(1);
set local role authenticated;
select is((pg_temp.save(0, 0, jsonb_build_array(pg_temp.shaft(1)), jsonb_build_array(pg_temp.vertical('EU', '1',
  jsonb_build_array(pg_temp.run(typed => 3)), 1)), 21) ->> 'revision')::integer, 1, '12 the affaire to delete has a rubric');
reset role;
insert into vertical_snapshots values ('12', pg_temp.snapshot(23));
set local role service_role;
select lives_ok($$delete from public.estimate_projects where id = 'c7b30000-0000-4000-8000-000000000021'$$,
  '12 the service role deletes an affaire');
reset role;
select is((select count(*)::integer from public.takeoff_vertical_registers where project_id = pg_temp.fixture(21))
  + (select count(*)::integer from public.takeoff_vertical_shafts where project_id = pg_temp.fixture(21))
  + (select count(*)::integer from public.takeoff_verticals where project_id = pg_temp.fixture(21))
  + (select count(*)::integer from public.takeoff_vertical_runs where project_id = pg_temp.fixture(21)), 0,
  '12 its register, shafts, verticals and runs leave with it');
select is(pg_temp.snapshot(23), (select value from vertical_snapshots where label = '12'), '12 the other affaire is untouched');

-- 13. The reader returns the whole rubric past the Data API's 1,000 rows: 1,001 then 1,200 runs; the first run edited,
--     the last keeps its id and its value.
select pg_temp.sign_in(1);
set local role authenticated;
select is((pg_temp.save(0, 0, '[]', (select jsonb_agg(pg_temp.vertical('EU', n::text, (select jsonb_agg(pg_temp.run(typed => 2.5,
    material => 'M' || n || '-' || k)) from generate_series(1, case when n = 84 then 5 else 12 end) k)) order by n)
  from generate_series(1, 84) n), 25) -> 'verticals') @? '$[*].runs[*] ? (@.material == "M84-5")', true, '13 1,001 runs are saved');
select is((select count(*)::integer from jsonb_path_query(public.read_takeoff_vertical_register(pg_temp.fixture(25)), '$.verticals[*].runs[*]')),
  1001, '13 the reader returns the 1,001 runs');
select is((pg_temp.save(1, 0, '[]', (select jsonb_agg(pg_temp.vertical('EU', n::text, (select jsonb_agg(pg_temp.run(typed => 2.5,
    material => 'M' || n || '-' || k)) from generate_series(1, 12) k)) order by n)
  from generate_series(1, 100) n), 25) ->> 'revision')::integer, 2, '13 1,200 runs are saved');
select is((select count(*)::integer from jsonb_path_query(public.read_takeoff_vertical_register(pg_temp.fixture(25)), '$.verticals[*].runs[*]')),
  1200, '13 the reader returns the 1,200 runs');
reset role;
create temp table vertical_last_run as select x.id, x.material from public.takeoff_vertical_runs x
  join public.takeoff_verticals v on v.id = x.vertical_id where v.project_id = pg_temp.fixture(25) and v.rank = 99 and x.position = 11;
grant select on vertical_last_run to authenticated;
set local role authenticated;
select is(pg_temp.resave(jsonb_set(pg_temp.stored_verticals(25), '{0,runs,0,material}', '"Fonte"'), null, 25), 3,
  '13 the whole rubric read back is saved with its first run edited');
select results_eq($$select x.id, x.material from public.takeoff_vertical_runs x join public.takeoff_verticals v on v.id = x.vertical_id
  where v.project_id = pg_temp.fixture(25) and v.rank = 99 and x.position = 11$$,
  $$select id, material from vertical_last_run$$, '13 the last run keeps its id and its value');
select is((select count(*)::integer from public.takeoff_vertical_runs where project_id = pg_temp.fixture(25)), 1200, '13 none was lost');
select is((select material from public.takeoff_vertical_runs where id = pg_temp.rid('EU.1', 0, 25)), 'Fonte', '13 the first run is edited');
select diag('13 reader answer at 1,200 runs: ' || octet_length(public.read_takeoff_vertical_register(pg_temp.fixture(25))::text) || ' bytes');
reset role;

-- 14. Two sessions (dblink). Each case: the second session waits on the first's lock, then gets its answer.
create temp table vertical_race_connection as select format('host=%s port=%s dbname=%s user=postgres password=postgres',
  trim(split_part(current_setting('unix_socket_directories'), ',', 1)), current_setting('port'), current_database()) as connection;
select is(extensions.dblink_connect('vertical_setup', (select connection from vertical_race_connection)), 'OK', '14 fixture session connected');
select is(extensions.dblink_connect('vertical_a', (select connection from vertical_race_connection)), 'OK', '14 first tab connected');
select is(extensions.dblink_connect('vertical_b', (select connection from vertical_race_connection)), 'OK', '14 second tab connected');
select is(extensions.dblink_exec('vertical_setup', $setup$
begin;
insert into auth.users(id, email, raw_user_meta_data) values ('c7b30000-0000-4000-8000-000000000101', 'vertical-register-race@example.test', '{}');
update public.tenant_memberships set is_default = false where user_id = 'c7b30000-0000-4000-8000-000000000101';
insert into public.tenants(id, name, slug) values ('c7b30000-0000-4000-8000-000000000110', 'Liaisons course (fictif)', 'vertical-register-race-test');
insert into public.tenant_memberships(tenant_id, user_id, role, is_default, created_at) values
  ('c7b30000-0000-4000-8000-000000000110', 'c7b30000-0000-4000-8000-000000000101', 'engineer', true, '2020-01-01');
insert into public.estimate_projects(id, tenant_id, user_id, name) values
  ('c7b30000-0000-4000-8000-000000000120', 'c7b30000-0000-4000-8000-000000000110', 'c7b30000-0000-4000-8000-000000000101', 'Course (fictif)'),
  ('c7b30000-0000-4000-8000-000000000121', 'c7b30000-0000-4000-8000-000000000110', 'c7b30000-0000-4000-8000-000000000101', 'Course suppression (fictif)'),
  ('c7b30000-0000-4000-8000-000000000122', 'c7b30000-0000-4000-8000-000000000110', 'c7b30000-0000-4000-8000-000000000101', 'Course première pile (fictif)');
commit;
$setup$), 'COMMIT', '14 race fixtures committed');
create function pg_temp.race_begin(session text) returns text language sql as $$
  select extensions.dblink_exec(session, $sql$begin;
    set local role authenticated;
    set local request.jwt.claim.sub = 'c7b30000-0000-4000-8000-000000000101';
    set local request.jwt.claims = '{"role": "authenticated", "sub": "c7b30000-0000-4000-8000-000000000101"}'$sql$)
$$;
-- A save as a query (sent, its answer read later) or run at once (dblink_exec: no row returned).
create function pg_temp.race_register_call(project integer, expected integer, stack integer, verticals jsonb) returns text language sql as $$
  select format('public.save_takeoff_vertical_register(%L, %s, %s, ''[]''::jsonb, %L::jsonb)', pg_temp.fixture(project), expected, stack, verticals)
$$;
create function pg_temp.race_stack_call(project integer, expected integer, levels jsonb) returns text language sql as $$
  select format('public.save_takeoff_level_stack(%L, %s, %L::jsonb, null)', pg_temp.fixture(project), expected, levels)
$$;
create function pg_temp.race_register_sql(project integer, expected integer, stack integer, verticals jsonb) returns text language sql as $$
  select 'select ' || pg_temp.race_register_call(project, expected, stack, verticals) || '::text'
$$;
create function pg_temp.race_stack_sql(project integer, expected integer, levels jsonb) returns text language sql as $$
  select 'select ' || pg_temp.race_stack_call(project, expected, levels) || '::text'
$$;
create function pg_temp.race_run(session text, call text) returns text language sql as $$
  select extensions.dblink_exec(session, 'do $do$ begin perform ' || call || '; end $do$')
$$;
-- Committed state, read by the fixture session.
create function pg_temp.race_value(query text) returns text language sql as $$
  select value from extensions.dblink('vertical_setup', query) as remote(value text)
$$;
create function pg_temp.race_revisions(project integer) returns text language sql as $$
  select pg_temp.race_value(format('select coalesce((select revision from public.takeoff_vertical_registers where project_id = %L), 0)
    || ''/'' || coalesce((select revision from public.takeoff_level_stacks where project_id = %L), 0)', pg_temp.fixture(project), pg_temp.fixture(project)))
$$;
create function pg_temp.race_level(project integer, name text) returns uuid language sql as $$
  select pg_temp.race_value(format('select id::text from public.takeoff_building_levels where project_id = %L and level = %L',
    pg_temp.fixture(project), name))::uuid
$$;
create function pg_temp.race_runs(project integer) returns text language sql as $$
  select pg_temp.race_value(format('select coalesce(string_agg(v.nature || ''.'' || v.number || '':'' || coalesce(x.bottom_level_label, ''-'')
      || (case when x.bottom_level_id is null and x.bottom_level_label is not null then ''(retiré)'' else '''' end) || ''>'' || coalesce(x.top_level_label, ''-'')
      || (case when x.top_level_id is null and x.top_level_label is not null then ''(retiré)'' else '''' end), '','' order by v.rank, x.position), '''')
    from public.takeoff_verticals v left join public.takeoff_vertical_runs x on x.vertical_id = v.id where v.project_id = %L',
    pg_temp.fixture(project)))
$$;
-- The stack of a race affaire as stored, in its writer's payload, through the fixture session.
create function pg_temp.race_stack(project integer, without text default null, swap text[] default null) returns jsonb language sql as $$
  select pg_temp.race_value(format($q$
    select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'building', s.building, 'level', s.level,
        'rank', coalesce((select l2.rank from public.takeoff_building_levels l2 where l2.project_id = s.project_id
          and l2.level = case s.level when %2$L then %3$L when %3$L then %2$L end), s.r - 1),
        'altitude_m', s.altitude_m, 'altitude_nature', s.altitude_nature, 'altitude_datum', s.altitude_datum,
        'altitude_source', s.altitude_source, 'proof', null, 'plans', '[]'::jsonb)), '[]'::jsonb)::text
    from (select l.*, row_number() over (order by l.rank) as r from public.takeoff_building_levels l
      where l.project_id = %1$L and l.level is distinct from %4$L) s$q$, pg_temp.fixture(project), swap[1], swap[2], without))::jsonb
$$;
create temp table vertical_race_pids as select pid from extensions.dblink('vertical_b', 'select pg_backend_pid()') as remote(pid integer);
create function pg_temp.waits(session_pid integer) returns boolean language plpgsql as $$
begin
  for attempt in 1..1000 loop
    if exists (select 1 from pg_catalog.pg_locks l where l.pid = session_pid and not l.granted) then
      return true;
    end if;
    perform pg_catalog.pg_sleep(0.01);
  end loop;
  return false;
end;
$$;

-- 14a. Two first saves, both expecting 0: the second waits on the first's register, then is told of a conflict.
select is(pg_temp.race_begin('vertical_a'), 'SET', '14a the first tab signs in');
select is(pg_temp.race_run('vertical_a', pg_temp.race_register_call(120, 0, 0, jsonb_build_array(pg_temp.vertical('EU', '1',
  jsonb_build_array(pg_temp.run(typed => 3)))))), 'DO', '14a the first tab saves, not yet committed');
select is(pg_temp.race_begin('vertical_b'), 'SET', '14a the second tab signs in');
select is(extensions.dblink_send_query('vertical_b', pg_temp.race_register_sql(120, 0, 0, jsonb_build_array(pg_temp.vertical('EU', '2',
  jsonb_build_array(pg_temp.run(typed => 3)))))), 1, '14a the second tab sends its first save');
select ok(pg_temp.waits((select pid from vertical_race_pids)), '14a the second save waits for the first one''s register');
select is(extensions.dblink_exec('vertical_a', 'commit'), 'COMMIT', '14a the first save commits');
select throws_ok($$select * from extensions.dblink_get_result('vertical_b') as remote(value text)$$, '40001', 'TAKEOFF_VERTICAL_REGISTER_CONFLICT',
  '14a the second is told the rubric was created meanwhile');
select is((select count(*)::integer from extensions.dblink_get_result('vertical_b', false) as remote(value text)), 0, '14a its save is over');
select is(extensions.dblink_exec('vertical_b', 'rollback'), 'ROLLBACK', '14a and rolled back');
select is(pg_temp.race_revisions(120), '1/0', '14a one register at generation 1, no stack');
select is(pg_temp.race_runs(120), 'EU.1:->-', '14a holding the first save''s vertical only');

-- 14b. Two saves at one generation: the second waits, then is told of a conflict.
select is(pg_temp.race_begin('vertical_a'), 'SET', '14b the first tab signs in');
select is(pg_temp.race_run('vertical_a', pg_temp.race_register_call(120, 1, 0, jsonb_build_array(pg_temp.vertical('EU', '3',
  jsonb_build_array(pg_temp.run(typed => 3)))))), 'DO', '14b the first tab saves');
select is(pg_temp.race_begin('vertical_b'), 'SET', '14b the second tab signs in');
select is(extensions.dblink_send_query('vertical_b', pg_temp.race_register_sql(120, 1, 0, jsonb_build_array(pg_temp.vertical('EU', '4',
  jsonb_build_array(pg_temp.run(typed => 3)))))), 1, '14b the second tab saves at the same generation');
select ok(pg_temp.waits((select pid from vertical_race_pids)), '14b the second save waits for the first one''s register');
select is(extensions.dblink_exec('vertical_a', 'commit'), 'COMMIT', '14b the first save commits');
select throws_ok($$select * from extensions.dblink_get_result('vertical_b') as remote(value text)$$, '40001', 'TAKEOFF_VERTICAL_REGISTER_CONFLICT',
  '14b the second is told the rubric changed');
select is((select count(*)::integer from extensions.dblink_get_result('vertical_b', false) as remote(value text)), 0, '14b its save is over');
select is(extensions.dblink_exec('vertical_b', 'rollback'), 'ROLLBACK', '14b and rolled back');
select is(pg_temp.race_revisions(120), '2/0', '14b the register moved once');
select is(pg_temp.race_runs(120), 'EU.3:->-', '14b holding the first save''s rubric');

-- The affaire's stack, saved and committed.
select is(pg_temp.race_begin('vertical_a'), 'SET', '14 the first tab signs in');
select is(pg_temp.race_run('vertical_a', pg_temp.race_stack_call(120, 0, jsonb_build_array(pg_temp.lvl(null, 'RDC', 0, 31.20),
  pg_temp.lvl(null, 'R+1', 1, 34.35), pg_temp.lvl(null, 'R+2', 2, 37.50), pg_temp.lvl(null, 'R+3', 3, 40.65),
  pg_temp.lvl(null, 'R+4', 4, 43.80), pg_temp.lvl(null, 'R+5', 5, 46.95)))), 'DO', '14 a stack is saved');
select is(extensions.dblink_exec('vertical_a', 'commit'), 'COMMIT', '14 and committed');

-- 14d, 14f and 14i prove the lock on the stack's row: the register save names only levels the stack save leaves
-- untouched (not deleted, rank unchanged), so no lock a foreign key takes on a level is shared by the two saves.
-- 14d. The register first, against a stack save that deletes another level: the stack save waits on the stack's row,
--      then goes through.
select is(pg_temp.race_begin('vertical_a'), 'SET', '14d the first tab signs in');
select is(pg_temp.race_run('vertical_a', pg_temp.race_register_call(120, 2, 1, jsonb_build_array(pg_temp.vertical('EU', '5',
  jsonb_build_array(pg_temp.run(pg_temp.race_level(120, 'R+1'), pg_temp.race_level(120, 'R+3'))))))), 'DO',
  '14d the first tab saves a run from R+1 to R+3');
select is(pg_temp.race_begin('vertical_b'), 'SET', '14d the second tab signs in');
select is(extensions.dblink_send_query('vertical_b', pg_temp.race_stack_sql(120, 1, pg_temp.race_stack(120, 'R+5'))), 1,
  '14d the second tab removes R+5 (the top: no other level moves)');
select ok(pg_temp.waits((select pid from vertical_race_pids)), '14d the stack save waits for the register save');
select is(extensions.dblink_exec('vertical_a', 'commit'), 'COMMIT', '14d the register save commits');
select is((select (value::jsonb ->> 'revision') from extensions.dblink_get_result('vertical_b') as remote(value text)), '2',
  '14d then the stack save goes through');
select is((select count(*)::integer from extensions.dblink_get_result('vertical_b', false) as remote(value text)), 0, '14d its save is over');
select is(extensions.dblink_exec('vertical_b', 'commit'), 'COMMIT', '14d and commits');
select is(pg_temp.race_revisions(120), '3/2', '14d both generations moved once');
select is(pg_temp.race_runs(120), 'EU.5:R+1>R+3', '14d the run keeps both its levels');

-- 14e. The stack first, deleting a level, against a register save: the register save waits, then is told of a conflict.
select is(pg_temp.race_begin('vertical_a'), 'SET', '14e the first tab signs in');
select is(pg_temp.race_run('vertical_a', pg_temp.race_stack_call(120, 2, pg_temp.race_stack(120, 'R+1'))), 'DO',
  '14e the first tab removes R+1 from the stack');
select is(pg_temp.race_begin('vertical_b'), 'SET', '14e the second tab signs in');
select is(extensions.dblink_send_query('vertical_b', pg_temp.race_register_sql(120, 3, 2, jsonb_build_array(pg_temp.vertical('EU', '5',
  jsonb_build_array(pg_temp.run(pg_temp.race_level(120, 'R+1'), pg_temp.race_level(120, 'R+3'))))))), 1,
  '14e the second tab saves a run from R+1');
select ok(pg_temp.waits((select pid from vertical_race_pids)), '14e the register save waits for the stack save');
select is(extensions.dblink_exec('vertical_a', 'commit'), 'COMMIT', '14e the stack save commits');
select throws_ok($$select * from extensions.dblink_get_result('vertical_b') as remote(value text)$$, '40001', 'TAKEOFF_VERTICAL_REGISTER_CONFLICT',
  '14e the register save is told the levels changed (no foreign-key error)');
select is((select count(*)::integer from extensions.dblink_get_result('vertical_b', false) as remote(value text)), 0, '14e its save is over');
select is(extensions.dblink_exec('vertical_b', 'rollback'), 'ROLLBACK', '14e and rolled back');
select is(pg_temp.race_revisions(120), '3/3', '14e the stack moved, the register did not');
select is(pg_temp.race_runs(120), 'EU.5:R+1(retiré)>R+3', '14e the stored run is detached from R+1');

-- 14f. The register first, against a stack reorder of other levels (RDC and R+2 swap): the reorder waits on the stack's
--      row, then goes through.
select is(pg_temp.race_begin('vertical_a'), 'SET', '14f the first tab signs in');
select is(pg_temp.race_run('vertical_a', pg_temp.race_register_call(120, 3, 3, jsonb_build_array(pg_temp.vertical('EU', '6',
  jsonb_build_array(pg_temp.run(pg_temp.race_level(120, 'R+3'), pg_temp.race_level(120, 'R+4'))))))), 'DO',
  '14f the first tab saves a run from R+3 to R+4');
select is(pg_temp.race_begin('vertical_b'), 'SET', '14f the second tab signs in');
select is(extensions.dblink_send_query('vertical_b', pg_temp.race_stack_sql(120, 3, pg_temp.race_stack(120, null, array['RDC', 'R+2']))), 1,
  '14f the second tab swaps RDC and R+2 in the stack');
select ok(pg_temp.waits((select pid from vertical_race_pids)), '14f the reorder waits for the register save');
select is(extensions.dblink_exec('vertical_a', 'commit'), 'COMMIT', '14f the register save commits');
select is((select (value::jsonb ->> 'revision') from extensions.dblink_get_result('vertical_b') as remote(value text)), '4',
  '14f then the reorder goes through');
select is((select count(*)::integer from extensions.dblink_get_result('vertical_b', false) as remote(value text)), 0, '14f its save is over');
select is(extensions.dblink_exec('vertical_b', 'commit'), 'COMMIT', '14f and commits');
select is(pg_temp.race_revisions(120), '4/4', '14f both generations moved once');
select is(pg_temp.race_runs(120), 'EU.6:R+3>R+4', '14f the rubric is the register save''s');

-- 14i. The stack reorder first (RDC and R+2 swap back), against a register save naming other levels: the register save
--      waits on the stack's row, then is told of a conflict.
select is(pg_temp.race_begin('vertical_a'), 'SET', '14i the first tab signs in');
select is(pg_temp.race_run('vertical_a', pg_temp.race_stack_call(120, 4, pg_temp.race_stack(120, null, array['RDC', 'R+2']))), 'DO',
  '14i the first tab swaps RDC and R+2 again, not yet committed');
select is(pg_temp.race_begin('vertical_b'), 'SET', '14i the second tab signs in');
select is(extensions.dblink_send_query('vertical_b', pg_temp.race_register_sql(120, 4, 4, jsonb_build_array(pg_temp.vertical('EU', '7',
  jsonb_build_array(pg_temp.run(pg_temp.race_level(120, 'R+3'), pg_temp.race_level(120, 'R+4'))))))), 1,
  '14i the second tab saves a run from R+3 to R+4');
select ok(pg_temp.waits((select pid from vertical_race_pids)), '14i the register save waits for the reorder');
select is(extensions.dblink_exec('vertical_a', 'commit'), 'COMMIT', '14i the reorder commits');
select throws_ok($$select * from extensions.dblink_get_result('vertical_b') as remote(value text)$$, '40001', 'TAKEOFF_VERTICAL_REGISTER_CONFLICT',
  '14i the register save is told the levels changed');
select is((select count(*)::integer from extensions.dblink_get_result('vertical_b', false) as remote(value text)), 0, '14i its save is over');
select is(extensions.dblink_exec('vertical_b', 'rollback'), 'ROLLBACK', '14i and rolled back');
select is(pg_temp.race_revisions(120), '4/5', '14i the stack moved, the register did not');
select is(pg_temp.race_runs(120), 'EU.6:R+3>R+4', '14i the rubric is as it was');

-- 14c. A first stack save against a typed-only register save, on an affaire without a stack: the register save names no
--      level, so it neither waits nor is waited for; both commit, and a later save that saw no stack is refused.
select is(pg_temp.race_begin('vertical_a'), 'SET', '14c the first tab signs in');
select is(pg_temp.race_run('vertical_a', pg_temp.race_stack_call(122, 0, jsonb_build_array(pg_temp.lvl(null, 'RDC', 0, 31.20)))), 'DO',
  '14c the first tab saves the first stack, not yet committed');
select is(pg_temp.race_begin('vertical_b'), 'SET', '14c the second tab signs in');
select is(extensions.dblink_exec('vertical_b', 'set local lock_timeout = ''2s'''), 'SET', '14c a wait would fail after two seconds');
select is(pg_temp.race_run('vertical_b', pg_temp.race_register_call(122, 0, 0, jsonb_build_array(pg_temp.vertical('EU', '1',
  jsonb_build_array(pg_temp.run(typed => 3)))))), 'DO', '14c the typed-only save goes through without waiting');
select is(extensions.dblink_exec('vertical_b', 'commit'), 'COMMIT', '14c and commits');
select is(extensions.dblink_exec('vertical_a', 'commit'), 'COMMIT', '14c the first stack commits');
select is(pg_temp.race_revisions(122), '1/1', '14c both exist at generation 1');
select is(pg_temp.race_runs(122), 'EU.1:->-', '14c the typed-only run is kept');
select is(pg_temp.race_begin('vertical_b'), 'SET', '14c the second tab signs in again');
select throws_ok(format('select pg_temp.race_run(''vertical_b'', %L)', pg_temp.race_register_call(122, 1, 0, '[]')), '40001',
  'TAKEOFF_VERTICAL_REGISTER_CONFLICT', '14c a save that saw no stack is refused once one exists');
select is(extensions.dblink_exec('vertical_b', 'rollback'), 'ROLLBACK', '14c and rolled back');
select is(pg_temp.race_revisions(122), '1/1', '14c nothing moved');

-- 14g. A save racing the affaire's deletion: the deletion locks the affaire first; the save waits, then finds no affaire.
select is(extensions.dblink_exec('vertical_a', $sql$begin; delete from public.estimate_projects where id = 'c7b30000-0000-4000-8000-000000000121'$sql$),
  'DELETE 1', '14g the first tab deletes an affaire, not yet committed');
select is(pg_temp.race_begin('vertical_b'), 'SET', '14g the second tab signs in');
select is(extensions.dblink_send_query('vertical_b', pg_temp.race_register_sql(121, 0, 0, jsonb_build_array(pg_temp.vertical('EU', '1',
  jsonb_build_array(pg_temp.run(typed => 3)))))), 1, '14g the second tab saves a rubric on that affaire');
select ok(pg_temp.waits((select pid from vertical_race_pids)), '14g the save waits for the deletion''s lock on the affaire');
select is(extensions.dblink_exec('vertical_a', 'commit'), 'COMMIT', '14g the deletion commits');
select throws_ok($$select * from extensions.dblink_get_result('vertical_b') as remote(value text)$$, 'P0002', 'TAKEOFF_VERTICAL_REGISTER_NOT_FOUND',
  '14g the save then finds no affaire');
select is((select count(*)::integer from extensions.dblink_get_result('vertical_b', false) as remote(value text)), 0, '14g its save is over');
select is(extensions.dblink_exec('vertical_b', 'rollback'), 'ROLLBACK', '14g and rolled back');
select is(pg_temp.race_revisions(121), '0/0', '14g no register outlives its affaire');

-- 14h. The write right lost during the wait: the affaire is archived while the register is held; the save waits, then
--      is refused.
select is(extensions.dblink_exec('vertical_setup', $sql$begin;
  select 1 from public.takeoff_vertical_registers where project_id = 'c7b30000-0000-4000-8000-000000000120' for update;
  update public.estimate_projects set is_archived = true where id = 'c7b30000-0000-4000-8000-000000000120'$sql$),
  'UPDATE 1', '14h the fixture session holds the register and archives the affaire, not yet committed');
select is(pg_temp.race_begin('vertical_b'), 'SET', '14h the second tab signs in');
select is(extensions.dblink_send_query('vertical_b', pg_temp.race_register_sql(120, 4, 5, '[]')), 1, '14h the second tab saves');
select ok(pg_temp.waits((select pid from vertical_race_pids)), '14h the save waits for the register');
select is(extensions.dblink_exec('vertical_setup', 'commit'), 'COMMIT', '14h the archive commits');
select throws_ok($$select * from extensions.dblink_get_result('vertical_b') as remote(value text)$$, '42501', 'TAKEOFF_VERTICAL_REGISTER_FORBIDDEN',
  '14h the save is refused: the affaire can no longer be written');
select is((select count(*)::integer from extensions.dblink_get_result('vertical_b', false) as remote(value text)), 0, '14h its save is over');
select is(extensions.dblink_exec('vertical_b', 'rollback'), 'ROLLBACK', '14h and rolled back');
select is(pg_temp.race_revisions(120), '4/5', '14h nothing moved');
select is(pg_temp.race_runs(120), 'EU.6:R+3>R+4', '14h the rubric is as it was');

select is(extensions.dblink_exec('vertical_setup', $cleanup$
begin;
delete from public.estimate_projects where id in ('c7b30000-0000-4000-8000-000000000120', 'c7b30000-0000-4000-8000-000000000122');
do $clean$
declare
  -- Include the personal tenant created by the race user's signup trigger.
  targets uuid[] := array(
    select id from public.tenants
    where id = 'c7b30000-0000-4000-8000-000000000110'
      or (created_by = 'c7b30000-0000-4000-8000-000000000101' and slug = 'signup-' || created_by::text)
  );
  entry record;
begin
  for entry in
    select columns.table_schema, columns.table_name
    from information_schema.columns as columns
    join information_schema.tables as tables
      on tables.table_schema = columns.table_schema and tables.table_name = columns.table_name
    where columns.table_schema in ('public', 'private') and columns.column_name = 'tenant_id'
      and tables.table_type = 'BASE TABLE' and not (columns.table_schema = 'public' and columns.table_name = 'tenants')
      and not (columns.table_schema = 'public' and columns.table_name = 'audit_logs')
  loop
    execute format('delete from %I.%I where tenant_id = any($1)', entry.table_schema, entry.table_name) using targets;
  end loop;
  delete from public.audit_logs where tenant_id = any(targets);
  delete from public.tenants where id = any(targets);
end
$clean$;
delete from public.profiles where id = 'c7b30000-0000-4000-8000-000000000101';
delete from auth.users where id = 'c7b30000-0000-4000-8000-000000000101';
commit;
$cleanup$), 'COMMIT', '14 race fixtures removed');
select extensions.dblink_disconnect('vertical_a');
select extensions.dblink_disconnect('vertical_b');
select extensions.dblink_disconnect('vertical_setup');

select * from finish();
rollback;
