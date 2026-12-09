-- The levels of each building of an affaire (cadrage, lot 1 of the vertical links): the stack, its levels and their
-- plan pages, the server's reading proposal and the one writer.
-- Isolation justified: the rights of the writer, its compare-and-set under the stack's row lock, the proposal it checks
-- a reading against, the deferred uniqueness of a swap and two first saves at once are only reproducible in SQL; the
-- journey e2e/army/critical/cadrage-building-levels.e2e.ts covers the screen.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.fixture(n integer) returns uuid language sql immutable as $$
  select ('c7b10000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.digest(label text) returns text language sql immutable as $$
  select encode(pg_catalog.sha256(convert_to(label, 'UTF8')), 'hex')
$$;
create function pg_temp.sign_in(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.fixture(n)::text, true);
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.fixture(n))::text, true);
$$;
-- A plan page the server saw: a plan file (fixture n) at the digest of « label », one page.
create function pg_temp.sheet(file integer, label text, page integer) returns jsonb language sql immutable as $$
  select jsonb_build_object('source_kind', 'plan_file', 'source_id', pg_temp.fixture(file), 'content_hash', pg_temp.digest(label),
    'page', page, 'document_name', 'PLB-' || file || '.pdf', 'plan_revision', 'B')
$$;
-- A line the server read on that page.
create function pg_temp.item(level text, altitude numeric, nature text, datum text, file integer, label text, page integer,
  line text) returns jsonb language sql immutable as $$
  select jsonb_build_object('level', level, 'altitude_m', altitude, 'altitude_nature', nature, 'altitude_datum', datum,
    'source_kind', 'plan_file', 'source_id', pg_temp.fixture(file), 'content_hash', pg_temp.digest(label), 'page', page,
    'text', line, 'document_name', 'PLB-' || file || '.pdf')
$$;
create function pg_temp.proof(file integer, label text, page integer, line text) returns jsonb language sql immutable as $$
  select jsonb_build_object('source_kind', 'plan_file', 'source_id', pg_temp.fixture(file), 'content_hash', pg_temp.digest(label),
    'page', page, 'text', line)
$$;
create function pg_temp.link(file integer, label text, page integer, basis text default 'printed', zone text default null)
returns jsonb language sql immutable as $$
  select jsonb_build_object('source_kind', 'plan_file', 'source_id', pg_temp.fixture(file), 'content_hash', pg_temp.digest(label),
    'page', page, 'zone', zone, 'basis', basis)
$$;
create function pg_temp.level(id uuid, building text, level text, rank integer, altitude numeric, nature text, datum text,
  source text, proof jsonb default null, plans jsonb default '[]') returns jsonb language sql immutable as $$
  select jsonb_build_object('id', id, 'building', building, 'level', level, 'rank', rank, 'altitude_m', altitude,
    'altitude_nature', nature, 'altitude_datum', datum, 'altitude_source', source, 'proof', proof, 'plans', plans)
$$;
-- The server's proposal, recorded as its service role does (a security-definer helper of this test), for the
-- signed-in member unless another is named.
create function pg_temp.propose(items jsonb, sheets jsonb, project integer default 20, actor uuid default null,
  tenant integer default 10) returns uuid language sql security definer as $$
  select (public.record_takeoff_level_reading_proposal(pg_temp.fixture(tenant), coalesce(actor, (select auth.uid())),
    pg_temp.fixture(project), items, sheets) ->> 'id')::uuid
$$;
create function pg_temp.save(expected integer, levels jsonb, proposal uuid default null, project integer default 20)
returns jsonb language sql as $$
  select public.save_takeoff_level_stack(pg_temp.fixture(project), expected, levels, proposal)
$$;
create function pg_temp.level_id(name text, project integer default 20) returns uuid language sql as $$
  select id from public.takeoff_building_levels where project_id = pg_temp.fixture(project) and level = name
$$;

-- The objects and what the API roles may do with them.
select ok((select relrowsecurity from pg_catalog.pg_class where oid = 'public.takeoff_level_stacks'::regclass), 'stacks have row level security');
select ok((select relrowsecurity from pg_catalog.pg_class where oid = 'public.takeoff_building_levels'::regclass), 'levels have row level security');
select ok((select relrowsecurity from pg_catalog.pg_class where oid = 'public.takeoff_level_plans'::regclass), 'level plans have row level security');
select table_privs_are('public', 'takeoff_level_stacks', 'authenticated', array['SELECT'], 'members only read stacks');
select table_privs_are('public', 'takeoff_building_levels', 'authenticated', array['SELECT'], 'members only read levels');
select table_privs_are('public', 'takeoff_level_plans', 'authenticated', array['SELECT'], 'members only read level plans');
select table_privs_are('public', 'takeoff_level_stacks', 'anon', array[]::text[], 'anonymous clients see no stack');
select table_privs_are('public', 'takeoff_building_levels', 'anon', array[]::text[], 'nor any level');
select is(has_table_privilege('authenticated', 'private.takeoff_level_reading_proposals', 'SELECT')
  or has_table_privilege('authenticated', 'private.takeoff_level_reading_proposals', 'INSERT')
  or has_table_privilege('service_role', 'private.takeoff_level_reading_proposals', 'SELECT'), false,
  'no Data API role reads or writes the proposals');
select is(has_function_privilege('authenticated', 'public.record_takeoff_level_reading_proposal(uuid, uuid, uuid, jsonb, jsonb)', 'EXECUTE'),
  false, 'a member''s session records no proposal');
select is(has_function_privilege('service_role', 'public.record_takeoff_level_reading_proposal(uuid, uuid, uuid, jsonb, jsonb)', 'EXECUTE'),
  true, 'the application server records what it read');
select is(has_function_privilege('authenticated', 'public.save_takeoff_level_stack(uuid, integer, jsonb, uuid)', 'EXECUTE'),
  true, 'members call the writer, which checks their rights');
select is(has_function_privilege('anon', 'public.save_takeoff_level_stack(uuid, integer, jsonb, uuid)', 'EXECUTE')
  or has_function_privilege('service_role', 'public.save_takeoff_level_stack(uuid, integer, jsonb, uuid)', 'EXECUTE'),
  false, 'neither anonymous clients nor the service role call the writer');
select is(has_function_privilege('authenticated', 'private.takeoff_level_stack_payload_ok(jsonb)', 'EXECUTE'),
  false, 'the payload check is internal');

-- Tenant 10: an engineer who owns affaire 20 (1), an engineer who does not (2), a director (3), an admin of tenant 10
-- whose active tenant is 11 where they are admin too (6: a member of two companies). Tenant 11's admin (4).
insert into auth.users(id, email, raw_user_meta_data)
select pg_temp.fixture(n), 'level-stack-' || n || '@example.test', '{}'::jsonb from generate_series(1, 6) as n;
update public.tenant_memberships set is_default = false where user_id::text like 'c7b10000-%';
insert into public.tenants(id, name, slug) values
  (pg_temp.fixture(10), 'Niveaux (fictif)', 'level-stack-test'),
  (pg_temp.fixture(11), 'Autre entreprise (fictif)', 'level-stack-other-test');
insert into public.tenant_memberships(tenant_id, user_id, role, is_default, created_at) values
  (pg_temp.fixture(10), pg_temp.fixture(1), 'engineer', true, '2020-01-01'),
  (pg_temp.fixture(10), pg_temp.fixture(2), 'engineer', true, '2020-01-01'),
  (pg_temp.fixture(10), pg_temp.fixture(3), 'director', true, '2020-01-01'),
  (pg_temp.fixture(10), pg_temp.fixture(6), 'admin', false, '2020-01-01'),
  (pg_temp.fixture(11), pg_temp.fixture(6), 'admin', true, '2020-01-01'),
  (pg_temp.fixture(11), pg_temp.fixture(4), 'admin', true, '2020-01-01');
insert into public.estimate_projects(id, tenant_id, user_id, name) values
  (pg_temp.fixture(20), pg_temp.fixture(10), pg_temp.fixture(1), 'Résidence des Tilleuls (fictif)'),
  (pg_temp.fixture(21), pg_temp.fixture(10), pg_temp.fixture(1), 'Affaire à supprimer (fictif)'),
  (pg_temp.fixture(23), pg_temp.fixture(10), pg_temp.fixture(1), 'Résidence des Ormes (fictif)'),
  (pg_temp.fixture(22), pg_temp.fixture(11), pg_temp.fixture(4), 'Affaire de l''autre entreprise (fictif)');

-- The sheets of a fictional set: SS1 (brut) on plan 50 page 1, R+1 on two zones (plans 51 and 52), R+7 on plan 53,
-- and on the SS1 sheet a second line for a half level SS2-bis.
create temp table level_fixture as select
  jsonb_build_array(pg_temp.sheet(50, 'ss1', 1), pg_temp.sheet(51, 'r1-z1', 1), pg_temp.sheet(52, 'r1-z2', 1),
    pg_temp.sheet(53, 'r7', 1)) as sheets,
  jsonb_build_array(
    pg_temp.item('SS1', 28.40, 'brut', 'NGF', 50, 'ss1', 1, 'Niveau brut NGF SS1 : 28.40'),
    pg_temp.item('SS2-bis', 24.85, 'fini', null, 50, 'ss1', 1, 'SS2-bis - NIVEAU FINI 24,85 m'),
    pg_temp.item('R+1', 34.35, 'fini', 'NGF', 51, 'r1-z1', 1, 'Niveau fini NGF R+1 : 34.35'),
    pg_temp.item('R+1', 34.35, 'fini', 'NGF', 52, 'r1-z2', 1, 'Niveau fini NGF R+1 : 34.35'),
    pg_temp.item('R+7', 52.95, 'fini', 'NGF', 53, 'r7', 1, 'Niveau fini NGF R+7 : 52.95')) as items;
grant select on level_fixture to authenticated;

-- The proposal is checked whole by the server's own call.
select throws_ok($$select pg_temp.propose('[{"level": "R+1"}]'::jsonb, '[]'::jsonb)$$, '22023', 'TAKEOFF_LEVEL_PROPOSAL_INVALID',
  'a proposal with a malformed item is refused');
select throws_ok($$select pg_temp.propose(jsonb_build_array(pg_temp.item('R+1', 34.35, 'fini', 'NGF', 59, 'elsewhere', 1, 'R+1 : 34.35')),
  (select sheets from level_fixture), 20, pg_temp.fixture(1))$$, '22023', 'TAKEOFF_LEVEL_PROPOSAL_INVALID',
  'a line read on a sheet the proposal does not list is refused');

select pg_temp.sign_in(1);
set local role authenticated;
-- A member's session cannot record a proposal of its own.
select throws_ok($$select public.record_takeoff_level_reading_proposal(pg_temp.fixture(10), pg_temp.fixture(1), pg_temp.fixture(20),
  '[]'::jsonb, '[]'::jsonb)$$, '42501', null, 'a member''s session cannot record a proposal');
reset role;
create temp table level_proposals(label text primary key, id uuid);
grant select, insert on level_proposals to authenticated;
insert into level_proposals values ('owner', pg_temp.propose((select items from level_fixture), (select sheets from level_fixture), 20, pg_temp.fixture(1)));
set local role authenticated;

-- 1. The first save expects generation 0 and creates the stack at 1. A reading that matches an item of the proposal is
--    kept as a reading, with the document name the server recorded.
select is((pg_temp.save(0, jsonb_build_array(
    pg_temp.level(null, '', 'SS1', 0, 28.40, 'brut', 'NGF', 'reading', pg_temp.proof(50, 'ss1', 1, 'Niveau brut NGF SS1 : 28.40'),
      jsonb_build_array(pg_temp.link(50, 'ss1', 1))),
    pg_temp.level(null, '', 'R+1', 1, 34.35, 'fini', 'NGF', 'reading', pg_temp.proof(51, 'r1-z1', 1, 'Niveau fini NGF R+1 : 34.35'),
      jsonb_build_array(pg_temp.link(51, 'r1-z1', 1, 'printed', 'Z1'), pg_temp.link(52, 'r1-z2', 1, 'printed', 'Z2'))),
    pg_temp.level(null, '', 'R+7', 2, 52.95, 'fini', 'NGF', 'reading', pg_temp.proof(53, 'r7', 1, 'Niveau fini NGF R+7 : 52.95'),
      jsonb_build_array(pg_temp.link(53, 'r7', 1)))),
  (select id from level_proposals where label = 'owner')) ->> 'revision')::integer, 1, '1 the first save creates the stack at generation 1');
select results_eq($$select level, rank, altitude_m, altitude_nature, altitude_datum, altitude_source, proof_document_name, set_by
  from public.takeoff_building_levels where project_id = pg_temp.fixture(20) order by rank$$,
  $$values ('SS1'::text, 0, 28.400::numeric, 'brut'::text, 'NGF'::text, 'reading'::text, 'PLB-50.pdf'::text, pg_temp.fixture(1)),
    ('R+1', 1, 34.350, 'fini', 'NGF', 'reading', 'PLB-51.pdf', pg_temp.fixture(1)),
    ('R+7', 2, 52.950, 'fini', 'NGF', 'reading', 'PLB-53.pdf', pg_temp.fixture(1))$$,
  '1 the readings are stored with their proof');
select results_eq($$select p.zone, p.basis, p.document_name, p.plan_revision from public.takeoff_level_plans p
  where p.level_id = pg_temp.level_id('R+1') order by p.zone$$,
  $$values ('Z1'::text, 'printed'::text, 'PLB-51.pdf'::text, 'B'::text), ('Z2', 'printed', 'PLB-52.pdf', 'B')$$,
  '1 a level printed on two zones keeps both plan pages, named as the server read them');

-- 2. A stale generation is refused, whatever it carries, and changes nothing.
select throws_ok($$select pg_temp.save(0, '[]'::jsonb)$$, '40001', 'TAKEOFF_LEVEL_STACK_CONFLICT', '2 a second creation expecting 0 is refused');
select throws_ok($$select pg_temp.save(5, '[]'::jsonb)$$, '40001', 'TAKEOFF_LEVEL_STACK_CONFLICT', '2 a generation never reached is refused');
select is((select count(*)::integer from public.takeoff_building_levels where project_id = pg_temp.fixture(20)), 3, '2 nothing was deleted');

-- 3. A malformed payload is refused before anything is deleted.
select throws_ok($$select pg_temp.save(1, null)$$, '22023', 'TAKEOFF_LEVEL_STACK_INVALID', '3 a null payload is refused');
select throws_ok($$select pg_temp.save(1, '{"levels": []}'::jsonb)$$, '22023', 'TAKEOFF_LEVEL_STACK_INVALID', '3 an object instead of a list is refused');
select throws_ok($$select pg_temp.save(1, jsonb_build_array(pg_temp.level(null, '', 'R+1', 0, null, 'fini', null, 'value')))$$,
  '22023', 'TAKEOFF_LEVEL_STACK_INVALID', '3 a typed value without an altitude is refused');
select throws_ok($$select pg_temp.save(1, jsonb_build_array(pg_temp.level(null, '', 'R+1', 1, 50, 'fini', null, 'value')))$$,
  '22023', 'TAKEOFF_LEVEL_STACK_INVALID', '3 ranks that do not start at 0 are refused');
select throws_ok($$select pg_temp.save(1, jsonb_build_array(pg_temp.level(null, '', 'R+1', 0, 50, 'fini', null, 'value'),
  pg_temp.level(null, '', 'R+1', 1, 53, 'fini', null, 'value')))$$, '22023', 'TAKEOFF_LEVEL_STACK_INVALID',
  '3 two levels of one building with the same label are refused');
select throws_ok($$select pg_temp.save(1, jsonb_build_array(pg_temp.level(null, '', 'R+1', 0, 50.0001, 'fini', null, 'value')))$$,
  '22023', 'TAKEOFF_LEVEL_STACK_INVALID', '3 an altitude finer than the millimetre is refused');
select throws_ok($$select pg_temp.save(1, jsonb_build_array(pg_temp.level(null, '', 'R+1', 0, 50, 'fini', null, 'value') || '{"extra": 1}'))$$,
  '22023', 'TAKEOFF_LEVEL_STACK_INVALID', '3 an unknown key is refused');
-- '' and named buildings together.
select throws_ok($$select pg_temp.save(1, jsonb_build_array(pg_temp.level(null, '', 'R+1', 0, 50, 'fini', null, 'value'),
  pg_temp.level(null, 'B', 'R+1', 0, 50, 'fini', null, 'value')))$$, '22023', 'TAKEOFF_LEVEL_STACK_INVALID',
  '3 the affaire''s only building and a named building are refused together');
select is((select count(*)::integer from public.takeoff_building_levels where project_id = pg_temp.fixture(20)), 3, '3 nothing was deleted');
select is((select revision from public.takeoff_level_stacks where project_id = pg_temp.fixture(20)), 1, '3 the generation did not move');

-- 4. A reading nobody read is refused: without a proposal, with a proof the proposal does not hold, with a proposal
--    of another member or another affaire, or an expired one.
select throws_ok($$select pg_temp.save(1, jsonb_build_array(pg_temp.level(null, '', 'R+2', 0, 37.50, 'fini', 'NGF', 'reading',
  pg_temp.proof(53, 'r7', 1, 'Niveau fini NGF R+2 : 37.50'))), (select id from level_proposals where label = 'owner'))$$,
  '42501', 'TAKEOFF_LEVEL_READING_NOT_ATTESTED', '4 a forged reading is refused');
select throws_ok($$select pg_temp.save(1, jsonb_build_array(pg_temp.level(null, '', 'SS1', 0, 28.40, 'brut', 'NGF', 'reading',
  pg_temp.proof(50, 'ss1', 1, 'Niveau brut NGF SS1 : 28.40'))))$$,
  '42501', 'TAKEOFF_LEVEL_READING_NOT_ATTESTED', '4 a new reading without a proposal is refused');
reset role;
insert into level_proposals values
  ('other member', pg_temp.propose((select items from level_fixture), (select sheets from level_fixture), 20, pg_temp.fixture(2))),
  ('other affaire', pg_temp.propose((select items from level_fixture), (select sheets from level_fixture), 21, pg_temp.fixture(1))),
  ('expired', pg_temp.propose((select items from level_fixture), (select sheets from level_fixture), 20, pg_temp.fixture(1)));
update private.takeoff_level_reading_proposals set created_at = now() - interval '3 hours', expires_at = now() - interval '1 hour'
where id = (select id from level_proposals where label = 'expired');
set local role authenticated;
select throws_ok($$select pg_temp.save(1, '[]'::jsonb, (select id from level_proposals where label = 'other member'))$$,
  '42501', 'TAKEOFF_LEVEL_PROPOSAL_EXPIRED', '4 another member''s proposal is refused');
select throws_ok($$select pg_temp.save(1, '[]'::jsonb, (select id from level_proposals where label = 'other affaire'))$$,
  '42501', 'TAKEOFF_LEVEL_PROPOSAL_EXPIRED', '4 another affaire''s proposal is refused');
select throws_ok($$select pg_temp.save(1, '[]'::jsonb, (select id from level_proposals where label = 'expired'))$$,
  '42501', 'TAKEOFF_LEVEL_PROPOSAL_EXPIRED', '4 an expired proposal is refused');
select is((select count(*)::integer from public.takeoff_building_levels where project_id = pg_temp.fixture(20)), 3, '4 nothing was deleted');

-- 5. A link to a page the proposal did not see (and the stack does not link) is refused.
select throws_ok($$select pg_temp.save(1, jsonb_build_array(pg_temp.level(pg_temp.level_id('R+7'), '', 'R+7', 0, 52.95, 'fini', 'NGF',
  'reading', pg_temp.proof(53, 'r7', 1, 'Niveau fini NGF R+7 : 52.95'),
  jsonb_build_array(pg_temp.link(53, 'r7', 1), pg_temp.link(53, 'r7', 2)))), (select id from level_proposals where label = 'owner'))$$,
  '42501', 'TAKEOFF_LEVEL_PLAN_NOT_READ', '5 a link to a page absent from the proposal is refused');
select throws_ok($$select pg_temp.save(1, jsonb_build_array(pg_temp.level(null, '', 'R+3', 0, 40.65, 'fini', null, 'value',
  jsonb_build_object('source_kind', 'plan_file', 'source_id', pg_temp.fixture(59), 'page', 1))), (select id from level_proposals where label = 'owner'))$$,
  '42501', 'TAKEOFF_LEVEL_PLAN_NOT_READ', '5 a typed value cannot name a sheet the server never saw');

-- 6. Without a proposal (the cadrage reopened, nothing read again), the stored stack is saved again with its readings,
--    an intermediate level added with a typed altitude and the R+7 sheet, already linked, standing for it. Ids stay; an
--    unchanged level and an unchanged link keep their author.
reset role;
update public.takeoff_building_levels set set_at = '2026-01-01T00:00:00Z' where project_id = pg_temp.fixture(20);
update public.takeoff_level_plans set set_at = '2026-01-01T00:00:00Z' where project_id = pg_temp.fixture(20);
create temp table level_ids as select level, id from public.takeoff_building_levels where project_id = pg_temp.fixture(20);
grant select on level_ids to authenticated;
set local role authenticated;
select is((pg_temp.save(1, jsonb_build_array(
    pg_temp.level(pg_temp.level_id('SS1'), '', 'SS1', 0, 28.40, 'brut', 'NGF', 'reading', pg_temp.proof(50, 'ss1', 1, 'Niveau brut NGF SS1 : 28.40'),
      jsonb_build_array(pg_temp.link(50, 'ss1', 1))),
    pg_temp.level(pg_temp.level_id('R+1'), '', 'R+1', 1, 34.35, 'fini', 'NGF', 'reading', pg_temp.proof(51, 'r1-z1', 1, 'Niveau fini NGF R+1 : 34.35'),
      jsonb_build_array(pg_temp.link(51, 'r1-z1', 1, 'printed', 'Z1'), pg_temp.link(52, 'r1-z2', 1, 'printed', 'Z2'))),
    pg_temp.level(null, '', 'R+2', 2, 37.50, 'fini', 'NGF', 'value', jsonb_build_object('document_name', 'Coupe AA'),
      jsonb_build_array(pg_temp.link(53, 'r7', 1, 'stands_for'))),
    pg_temp.level(pg_temp.level_id('R+7'), '', 'R+7', 3, 52.95, 'fini', 'NGF', 'reading', pg_temp.proof(53, 'r7', 1, 'Niveau fini NGF R+7 : 52.95'),
      jsonb_build_array(pg_temp.link(53, 'r7', 1))))) ->> 'revision')::integer, 2,
  '6 a save of the stored readings needs no proposal and moves the generation once');
select results_eq($$select level, rank, altitude_source, set_at = '2026-01-01T00:00:00Z' from public.takeoff_building_levels
  where project_id = pg_temp.fixture(20) order by rank$$,
  $$values ('SS1'::text, 0, 'reading'::text, true), ('R+1', 1, 'reading', true), ('R+2', 2, 'value', false), ('R+7', 3, 'reading', true)$$,
  '6 the unchanged levels keep their date, the new one is the member''s');
select is((select count(*)::integer from public.takeoff_building_levels l join level_ids i on i.id = l.id), 3, '6 the stored levels keep their ids');
select results_eq($$select basis, document_name from public.takeoff_level_plans where level_id = pg_temp.level_id('R+2')$$,
  $$values ('stands_for'::text, 'PLB-53.pdf'::text)$$, '6 a stored page links an intermediate level it stands for');
select is((select proof_document_name from public.takeoff_building_levels where level = 'R+2' and project_id = pg_temp.fixture(20)),
  'Coupe AA', '6 a typed value keeps the drawing the member names');
select is((select count(*)::integer from public.takeoff_level_plans where project_id = pg_temp.fixture(20) and set_at = '2026-01-01T00:00:00Z'),
  4, '6 the unchanged links keep their date');

-- 7. An edited reading is stored as a typed value, its sheet kept as its reference; renamed and moved levels keep their
--    ids; two levels swap their labels in one save (deferred uniqueness).
select is((pg_temp.save(2, jsonb_build_array(
    pg_temp.level(pg_temp.level_id('SS1'), '', 'SS1', 0, 28.41, 'brut', 'NGF', 'reading', pg_temp.proof(50, 'ss1', 1, 'Niveau brut NGF SS1 : 28.40'),
      jsonb_build_array(pg_temp.link(50, 'ss1', 1))),
    pg_temp.level(pg_temp.level_id('R+2'), '', 'R+1', 1, 37.50, 'fini', 'NGF', 'value', null),
    pg_temp.level(pg_temp.level_id('R+1'), '', 'R+2', 2, 34.35, 'fini', 'NGF', 'value', null),
    pg_temp.level(pg_temp.level_id('R+7'), '', 'TOITURE', 3, 52.95, 'fini', 'NGF', 'value', null))) ->> 'revision')::integer, 3,
  '7 the swap is saved');
select results_eq($$select l.level, l.rank, l.altitude_m, l.altitude_source, l.proof_source_id, l.proof_page, l.proof_content_hash, l.proof_text, i.level
  from public.takeoff_building_levels l join level_ids i on i.id = l.id order by l.rank$$,
  $$values ('SS1'::text, 0, 28.410::numeric, 'value'::text, pg_temp.fixture(50), 1, null::text, null::text, 'SS1'::text),
    ('R+2', 2, 34.350, 'value', null, null, null, null, 'R+1'),
    ('TOITURE', 3, 52.950, 'value', null, null, null, null, 'R+7')$$,
  '7 an edited reading becomes a typed value referenced to its sheet; renamed levels keep their ids');

-- 8. Another member's or company's session.
reset role;
select pg_temp.sign_in(2);
set local role authenticated;
select is((select count(*)::integer from public.takeoff_building_levels where project_id = pg_temp.fixture(20)), 0,
  '8 an engineer reads the levels of their own affaires only, as the affaire itself');
select throws_ok($$select pg_temp.save(3, '[]'::jsonb)$$, '42501', 'TAKEOFF_LEVEL_STACK_FORBIDDEN', '8 nor saves another engineer''s stack');
reset role;
select pg_temp.sign_in(3);
set local role authenticated;
select is((select count(*)::integer from public.takeoff_building_levels where project_id = pg_temp.fixture(20)), 4,
  '8 a director reads the affaire''s levels');
select throws_ok($$select pg_temp.save(3, '[]'::jsonb)$$, '42501', 'TAKEOFF_LEVEL_STACK_FORBIDDEN', '8 but cannot save them');
reset role;
select pg_temp.sign_in(6);
set local role authenticated;
select is((select count(*)::integer from public.takeoff_building_levels where project_id = pg_temp.fixture(20))
  + (select count(*)::integer from public.takeoff_level_plans where project_id = pg_temp.fixture(20))
  + (select count(*)::integer from public.takeoff_level_stacks where project_id = pg_temp.fixture(20)), 0,
  '8 a member of two companies reads nothing of the inactive one, where they are admin');
select throws_ok($$select pg_temp.save(3, '[]'::jsonb)$$, '42501', 'TAKEOFF_LEVEL_STACK_FORBIDDEN',
  '8 nor saves into the inactive one');
reset role;
update public.tenant_memberships set is_default = false where user_id = pg_temp.fixture(6);
update public.tenant_memberships set is_default = true where user_id = pg_temp.fixture(6) and tenant_id = pg_temp.fixture(10);
set local role authenticated;
select is((select count(*)::integer from public.takeoff_building_levels where project_id = pg_temp.fixture(20)), 4,
  '8 once it is active, they read its levels');
select is((select count(*)::integer from public.takeoff_building_levels where project_id = pg_temp.fixture(22)), 0,
  '8 and nothing of the other company');
-- Named buildings: the empty stack first (the row stays), then two buildings.
select is((pg_temp.save(3, '[]'::jsonb) ->> 'revision')::integer, 4, '8 an admin of the company empties the stack');
select is((select revision from public.takeoff_level_stacks where project_id = pg_temp.fixture(20)), 4, '8 the empty stack keeps its generation');
select is((pg_temp.save(4, jsonb_build_array(pg_temp.level(null, 'A', 'RDC', 0, 31.2, 'fini', null, 'value'),
  pg_temp.level(null, 'B', 'RDC', 0, 31.5, 'fini', null, 'value'))) ->> 'revision')::integer, 5,
  '8 two named buildings each start at rank 0');
reset role;

-- 9. Deleting an affaire deletes its stack, levels, links and proposals.
select pg_temp.sign_in(1);
set local role authenticated;
reset role;
insert into level_proposals values ('to delete', pg_temp.propose((select items from level_fixture), (select sheets from level_fixture), 21, pg_temp.fixture(1)));
set local role authenticated;
select is((pg_temp.save(0, jsonb_build_array(pg_temp.level(null, '', 'R+1', 0, 34.35, 'fini', 'NGF', 'reading',
  pg_temp.proof(51, 'r1-z1', 1, 'Niveau fini NGF R+1 : 34.35'), jsonb_build_array(pg_temp.link(51, 'r1-z1', 1)))),
  (select id from level_proposals where label = 'to delete'), 21) ->> 'revision')::integer, 1, '9 the affaire to delete has a stack');
reset role;
delete from public.estimate_projects where id = pg_temp.fixture(21);
select is((select count(*)::integer from public.takeoff_level_stacks where project_id = pg_temp.fixture(21))
  + (select count(*)::integer from public.takeoff_building_levels where project_id = pg_temp.fixture(21))
  + (select count(*)::integer from public.takeoff_level_plans where project_id = pg_temp.fixture(21))
  + (select count(*)::integer from private.takeoff_level_reading_proposals where project_id = pg_temp.fixture(21)), 0,
  '9 its stack, levels, links and proposals are deleted with it');

-- 11. One line read proves one level; a save keeping only stored readings needs no proposal, even once it expired;
--     a stored reading moved to another building becomes a typed value; recording a proposal clears the affaire's
--     expired ones, whoever read them.
reset role;
select pg_temp.sign_in(1);
insert into level_proposals values
  ('ormes', pg_temp.propose((select items from level_fixture), (select sheets from level_fixture), 23, pg_temp.fixture(1)));
set local role authenticated;
select throws_ok($$select pg_temp.save(0, jsonb_build_array(
    pg_temp.level(null, 'A', 'R+1', 0, 34.35, 'fini', 'NGF', 'reading', pg_temp.proof(51, 'r1-z1', 1, 'Niveau fini NGF R+1 : 34.35')),
    pg_temp.level(null, 'B', 'R+1', 0, 34.35, 'fini', 'NGF', 'reading', pg_temp.proof(51, 'r1-z1', 1, 'Niveau fini NGF R+1 : 34.35'))),
  (select id from level_proposals where label = 'ormes'), 23)$$, '22023', 'TAKEOFF_LEVEL_READING_REUSED',
  '11 one line read cannot be the reading of two levels');
select is((select count(*)::integer from public.takeoff_level_stacks where project_id = pg_temp.fixture(23)), 0, '11 nothing was saved');
select is((pg_temp.save(0, jsonb_build_array(
    pg_temp.level(null, '', 'R+1', 0, 34.35, 'fini', 'NGF', 'reading', pg_temp.proof(51, 'r1-z1', 1, 'Niveau fini NGF R+1 : 34.35'),
      jsonb_build_array(pg_temp.link(51, 'r1-z1', 1)))),
  (select id from level_proposals where label = 'ormes'), 23) ->> 'revision')::integer, 1, '11 a reading kept on one level is saved');
reset role;
update private.takeoff_level_reading_proposals set created_at = now() - interval '3 hours', expires_at = now() - interval '1 hour'
where id = (select id from level_proposals where label = 'ormes');
set local role authenticated;
select throws_ok($$select pg_temp.save(1, jsonb_build_array(
    pg_temp.level(pg_temp.level_id('R+1', 23), '', 'R+1', 0, 34.35, 'fini', 'NGF', 'reading', pg_temp.proof(51, 'r1-z1', 1, 'Niveau fini NGF R+1 : 34.35'),
      jsonb_build_array(pg_temp.link(51, 'r1-z1', 1))),
    pg_temp.level(null, '', 'R+2', 1, 34.35, 'fini', 'NGF', 'reading', pg_temp.proof(51, 'r1-z1', 1, 'Niveau fini NGF R+1 : 34.35'))), null, 23)$$,
  '42501', 'TAKEOFF_LEVEL_READING_NOT_ATTESTED', '11 a stored proof copied onto a new level needs a live proposal');
select is((pg_temp.save(1, jsonb_build_array(
    pg_temp.level(pg_temp.level_id('R+1', 23), '', 'R+1', 0, 34.35, 'fini', 'NGF', 'reading', pg_temp.proof(51, 'r1-z1', 1, 'Niveau fini NGF R+1 : 34.35'),
      jsonb_build_array(pg_temp.link(51, 'r1-z1', 1))),
    pg_temp.level(null, '', 'R+2', 1, 37.50, 'fini', 'NGF', 'value', null)), null, 23) ->> 'revision')::integer, 2,
  '11 once the proposal expired, a save that keeps the stored reading and adds a typed value is accepted');
select is((select altitude_source from public.takeoff_building_levels where id = pg_temp.level_id('R+1', 23)), 'reading',
  '11 the stored reading stays a reading');
select throws_ok($$select pg_temp.save(2, '[]'::jsonb, (select id from level_proposals where label = 'ormes'), 23)$$,
  '42501', 'TAKEOFF_LEVEL_PROPOSAL_EXPIRED', '11 naming the expired proposal is still refused');
select is((pg_temp.save(2, jsonb_build_array(
    pg_temp.level(pg_temp.level_id('R+1', 23), 'A', 'R+1', 0, 34.35, 'fini', 'NGF', 'reading', pg_temp.proof(51, 'r1-z1', 1, 'Niveau fini NGF R+1 : 34.35'),
      jsonb_build_array(pg_temp.link(51, 'r1-z1', 1))),
    pg_temp.level(pg_temp.level_id('R+2', 23), 'A', 'R+2', 1, 37.50, 'fini', 'NGF', 'value', null)), null, 23) ->> 'revision')::integer, 3,
  '11 the levels move to building A');
select results_eq($$select building, altitude_source, altitude_m, proof_source_id, proof_content_hash, proof_text from public.takeoff_building_levels
  where id = pg_temp.level_id('R+1', 23)$$,
  $$values ('A'::text, 'value'::text, 34.350::numeric, pg_temp.fixture(51), null::text, null::text)$$,
  '11 a stored reading moved to another building becomes a typed value referenced to its sheet');
reset role;
insert into level_proposals values
  ('ormes other member', pg_temp.propose((select items from level_fixture), (select sheets from level_fixture), 23, pg_temp.fixture(2)));
update private.takeoff_level_reading_proposals set created_at = now() - interval '3 hours', expires_at = now() - interval '1 hour'
where id = (select id from level_proposals where label = 'ormes other member');
insert into level_proposals values
  ('ormes again', pg_temp.propose((select items from level_fixture), (select sheets from level_fixture), 23, pg_temp.fixture(1)));
select is((select count(*)::integer from private.takeoff_level_reading_proposals where project_id = pg_temp.fixture(23)), 1,
  '11 a new proposal clears the affaire''s expired ones, another member''s too');
select is((select count(*)::integer from private.takeoff_level_reading_proposals
    where id = (select id from level_proposals where label = 'expired')), 1,
  '11 the purge leaves the other affaire''s expired proposal alone');

-- 10. Two first saves at once, both expecting 0: one creates the stack at 1, the other is told of a conflict.
create temp table level_race_connection as select format('host=%s port=%s dbname=%s user=postgres password=postgres',
  trim(split_part(current_setting('unix_socket_directories'), ',', 1)), current_setting('port'), current_database()) as connection;
select is(extensions.dblink_connect('level_setup', (select connection from level_race_connection)), 'OK', '10 fixture session connected');
select is(extensions.dblink_connect('level_a', (select connection from level_race_connection)), 'OK', '10 first tab connected');
select is(extensions.dblink_connect('level_b', (select connection from level_race_connection)), 'OK', '10 second tab connected');
select is(extensions.dblink_exec('level_setup', $setup$
begin;
insert into auth.users(id, email, raw_user_meta_data) values ('c7b10000-0000-4000-8000-000000000101', 'level-stack-race@example.test', '{}');
update public.tenant_memberships set is_default = false where user_id = 'c7b10000-0000-4000-8000-000000000101';
insert into public.tenants(id, name, slug) values ('c7b10000-0000-4000-8000-000000000110', 'Niveaux course (fictif)', 'level-stack-race-test');
insert into public.tenant_memberships(tenant_id, user_id, role, is_default, created_at) values
  ('c7b10000-0000-4000-8000-000000000110', 'c7b10000-0000-4000-8000-000000000101', 'engineer', true, '2020-01-01');
insert into public.estimate_projects(id, tenant_id, user_id, name) values
  ('c7b10000-0000-4000-8000-000000000120', 'c7b10000-0000-4000-8000-000000000110', 'c7b10000-0000-4000-8000-000000000101', 'Course (fictif)'),
  ('c7b10000-0000-4000-8000-000000000121', 'c7b10000-0000-4000-8000-000000000110', 'c7b10000-0000-4000-8000-000000000101', 'Course suppression (fictif)');
commit;
$setup$), 'COMMIT', '10 race fixtures committed');
create function pg_temp.race_save(session text, building text) returns text language sql as $$
  select extensions.dblink_exec(session, format($sql$begin;
    set local role authenticated;
    set local request.jwt.claim.sub = 'c7b10000-0000-4000-8000-000000000101';
    set local request.jwt.claims = '{"role": "authenticated", "sub": "c7b10000-0000-4000-8000-000000000101"}';
    do $do$ begin perform public.save_takeoff_level_stack('c7b10000-0000-4000-8000-000000000120', 0,
      jsonb_build_array(jsonb_build_object('id', null, 'building', %L, 'level', 'RDC', 'rank', 0, 'altitude_m', 31.2,
        'altitude_nature', 'fini', 'altitude_datum', null, 'altitude_source', 'value', 'proof', null, 'plans', '[]'::jsonb)), null); end $do$;$sql$,
    building))
$$;
create temp table level_race_pids as select pid from extensions.dblink('level_b', 'select pg_backend_pid()') as remote(pid integer);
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
select is(pg_temp.race_save('level_a', 'A'), 'DO', '10 the first tab creates the stack, not yet committed');
select is(extensions.dblink_exec('level_b', $sql$begin;
    set local role authenticated;
    set local request.jwt.claim.sub = 'c7b10000-0000-4000-8000-000000000101';
    set local request.jwt.claims = '{"role": "authenticated", "sub": "c7b10000-0000-4000-8000-000000000101"}'$sql$),
  'SET', '10 the second tab signs in');
select is(extensions.dblink_send_query('level_b', $sql$select public.save_takeoff_level_stack('c7b10000-0000-4000-8000-000000000120', 0,
      jsonb_build_array(jsonb_build_object('id', null, 'building', 'B', 'level', 'RDC', 'rank', 0, 'altitude_m', 31.5,
        'altitude_nature', 'fini', 'altitude_datum', null, 'altitude_source', 'value', 'proof', null, 'plans', '[]'::jsonb)), null)$sql$),
  1, '10 the second tab sends its first save');
select ok(pg_temp.waits((select pid from level_race_pids)), '10 the second save waits for the first one''s stack');
select is(extensions.dblink_exec('level_a', 'commit'), 'COMMIT', '10 the first save commits');
select throws_ok($$select * from extensions.dblink_get_result('level_b') as remote(value jsonb)$$, '40001', 'TAKEOFF_LEVEL_STACK_CONFLICT',
  '10 the second one is told the stack was created meanwhile');
select is((select count(*)::integer from extensions.dblink_get_result('level_b', false) as remote(value text)), 0, '10 its save is over');
select is(extensions.dblink_exec('level_b', 'rollback'), 'ROLLBACK', '10 and rolled back');
select is((select revision from extensions.dblink('level_setup',
  'select revision from public.takeoff_level_stacks where project_id = ''c7b10000-0000-4000-8000-000000000120''') as remote(revision integer)),
  1, '10 one stack, at generation 1');
select is((select string_agg(building, ',') from extensions.dblink('level_setup',
  'select building from public.takeoff_building_levels where project_id = ''c7b10000-0000-4000-8000-000000000120''') as remote(building text)),
  'A', '10 holding the first save''s level only');
-- A save racing the affaire's deletion: the deletion locks the affaire first; the save waits on it, then finds no
-- affaire and writes nothing (the save and the cascade take the affaire's row first, never the stack's).
select is(extensions.dblink_exec('level_a', $sql$begin; delete from public.estimate_projects where id = 'c7b10000-0000-4000-8000-000000000121'$sql$),
  'DELETE 1', '10 the first tab deletes the other affaire, not yet committed');
select is(extensions.dblink_exec('level_b', $sql$begin;
    set local role authenticated;
    set local request.jwt.claim.sub = 'c7b10000-0000-4000-8000-000000000101';
    set local request.jwt.claims = '{"role": "authenticated", "sub": "c7b10000-0000-4000-8000-000000000101"}'$sql$),
  'SET', '10 the second tab signs in again');
select is(extensions.dblink_send_query('level_b', $sql$select public.save_takeoff_level_stack('c7b10000-0000-4000-8000-000000000121', 0,
      jsonb_build_array(jsonb_build_object('id', null, 'building', '', 'level', 'RDC', 'rank', 0, 'altitude_m', 31.2,
        'altitude_nature', 'fini', 'altitude_datum', null, 'altitude_source', 'value', 'proof', null, 'plans', '[]'::jsonb)), null)$sql$),
  1, '10 the second tab saves a stack on that affaire');
select ok(pg_temp.waits((select pid from level_race_pids)), '10 the save waits for the deletion''s lock on the affaire');
select is(extensions.dblink_exec('level_a', 'commit'), 'COMMIT', '10 the deletion commits');
select throws_ok($$select * from extensions.dblink_get_result('level_b') as remote(value jsonb)$$, 'P0002', 'TAKEOFF_LEVEL_STACK_NOT_FOUND',
  '10 the save then finds no affaire');
select is((select count(*)::integer from extensions.dblink_get_result('level_b', false) as remote(value text)), 0, '10 that save is over');
select is(extensions.dblink_exec('level_b', 'rollback'), 'ROLLBACK', '10 and rolled back');
select is((select count(*)::integer from extensions.dblink('level_setup',
  'select 1 from public.takeoff_level_stacks where project_id = ''c7b10000-0000-4000-8000-000000000121''') as remote(one integer)), 0,
  '10 no stack outlives its affaire');
select is(extensions.dblink_exec('level_setup', $cleanup$
begin;
delete from public.estimate_projects where id = 'c7b10000-0000-4000-8000-000000000120';
do $clean$
declare
  -- Include the personal tenant created by the race user's signup trigger.
  targets uuid[] := array(
    select id from public.tenants
    where id = 'c7b10000-0000-4000-8000-000000000110'
      or (created_by = 'c7b10000-0000-4000-8000-000000000101' and slug = 'signup-' || created_by::text)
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
delete from public.profiles where id = 'c7b10000-0000-4000-8000-000000000101';
delete from auth.users where id = 'c7b10000-0000-4000-8000-000000000101';
commit;
$cleanup$), 'COMMIT', '10 race fixtures removed');
select extensions.dblink_disconnect('level_a');
select extensions.dblink_disconnect('level_b');
select extensions.dblink_disconnect('level_setup');

select * from finish();
rollback;
