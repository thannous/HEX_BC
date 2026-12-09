-- The common band of two sheets of one level (20261209002400_takeoff_sheet_bands.sql): the member's word on the band the
-- server found, and on two count marks of two sheets it would count once.
-- 1. Who may read and write: the readers of the affaire read the decisions; an operator of the affaire (its admin, or the
--    engineer who owns it; never on an archived affaire, never another tenant) writes through the two writers; nobody
--    writes a table directly.
-- 2. The band: confirmed with its translation and band, changed to refused, cleared; two sheets in the wrong order, a
--    malformed band or a sheet no reading of the affaire sealed are refused, nothing written.
-- 3. Two marks kept apart: recorded once in one order whatever the order given, joined again; a mark of another affaire,
--    or two marks of one page, are refused; a mark's deletion forgets the pair.
-- 4. The test-data purge deletes an affaire with its decisions.
-- 5. The anchors only the band reads: written by the service role alone (the worker, or for an operator of the page's
--    affaire), read where the vector page is read, gone with the page.
-- Isolation justified: the rights under RLS and every refusal of the writers are not observable from a journey. Seeds are
-- written in replica mode (the readings and marks the writers only read). All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('d6b00000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.sign_in(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.f(n)::text, true);
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.f(n))::text, true);
$$;
create function pg_temp.digest(plan integer) returns text language sql immutable as $$
  select encode(sha256(convert_to('feuille-fictive-' || plan, 'UTF8')), 'hex')
$$;
create function pg_temp.sheet(plan integer, page integer default 1) returns jsonb language sql immutable as $$
  select jsonb_build_object('plan_logical_id', pg_temp.f(plan), 'plan_content_sha256', pg_temp.digest(plan), 'page', page)
$$;
create function pg_temp.decide(project integer, decision text, first jsonb default pg_temp.sheet(100),
  second jsonb default pg_temp.sheet(101), dx numeric default 45.5, dy numeric default 11.5,
  band numeric[] default array[59.2, 13.0, 70.6, 38.9]) returns jsonb language sql as $$
  select public.decide_takeoff_sheet_band(pg_temp.f(project), first, second, decision, dx, dy, band)
$$;
create function pg_temp.separate(project integer, mark integer, other integer, apart boolean default true) returns jsonb
language sql as $$
  select public.separate_takeoff_band_marks(pg_temp.f(project), pg_temp.f(mark), pg_temp.f(other), apart)
$$;

-- 1. The objects and what the API roles may do with them.
select table_privs_are('public', relation, 'authenticated', array['SELECT'], relation || ': members only read')
from unnest(array['takeoff_sheet_band_decisions', 'takeoff_sheet_band_distinct_marks']) as relation;
select table_privs_are('public', relation, 'anon', array[]::text[], relation || ': anonymous clients see nothing')
from unnest(array['takeoff_sheet_band_decisions', 'takeoff_sheet_band_distinct_marks']) as relation;
select ok((select relrowsecurity from pg_class where oid = format('public.%I', relation)::regclass), relation || ': row level security')
from unnest(array['takeoff_sheet_band_decisions', 'takeoff_sheet_band_distinct_marks']) as relation;
select is(has_function_privilege('authenticated', fn, 'EXECUTE'), true, fn || ': a member''s session calls it')
from unnest(array['public.decide_takeoff_sheet_band(uuid, jsonb, jsonb, text, numeric, numeric, numeric[])',
  'public.separate_takeoff_band_marks(uuid, uuid, uuid, boolean)']) as fn;
select is(has_function_privilege(role_name, fn, 'EXECUTE'), false, fn || ': ' || role_name || ' cannot call it')
from unnest(array['public.decide_takeoff_sheet_band(uuid, jsonb, jsonb, text, numeric, numeric, numeric[])',
  'public.separate_takeoff_band_marks(uuid, uuid, uuid, boolean)']) as fn
cross join unnest(array['service_role', 'anon']) as role_name;
select table_privs_are('public', 'takeoff_sheet_band_anchors', 'authenticated', array['SELECT'], 'members only read the band''s anchors');
select ok((select relrowsecurity from pg_class where oid = 'public.takeoff_sheet_band_anchors'::regclass), 'the anchors: row level security');
select is(has_function_privilege('service_role', 'public.write_takeoff_sheet_band_anchors(uuid, uuid, jsonb, uuid)', 'EXECUTE'), true,
  'the service role writes the band''s anchors');
select is(has_function_privilege(role_name, 'public.write_takeoff_sheet_band_anchors(uuid, uuid, jsonb, uuid)', 'EXECUTE'), false,
  'write_takeoff_sheet_band_anchors: ' || role_name || ' cannot call it')
from unnest(array['authenticated', 'anon']) as role_name;
select is(has_function_privilege(role_name, 'private.takeoff_sheet_band_sheet_sealed(uuid, uuid, uuid, text, integer)', 'EXECUTE'),
  false, 'private.takeoff_sheet_band_sheet_sealed: ' || role_name || ' cannot call it')
from unnest(array['authenticated', 'service_role', 'anon']) as role_name;

-- One tenant: the engineer who owns the affaires (1), an engineer who does not (2), a director (3), an admin (4); another
-- tenant's admin (5).
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select pg_temp.f(n), 'sheet-bands-' || n || '@example.test', '{}'::jsonb, now() from generate_series(1, 5) as n;
update public.tenant_memberships set is_default = false where user_id::text like 'd6b00000-%';
insert into public.tenants (id, name, slug) values (pg_temp.f(10), 'Bande commune (fictif)', 'sheet-bands-test'),
  (pg_temp.f(11), 'Autre entreprise (fictive)', 'sheet-bands-other-test');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  (pg_temp.f(10), pg_temp.f(1), 'engineer', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(2), 'engineer', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(3), 'director', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(4), 'admin', true, '2020-01-01'),
  (pg_temp.f(11), pg_temp.f(5), 'admin', true, '2020-01-01');
-- Affaire 20 has two sheets of one level; 21 is archived below; 22 is another affaire of the same owner.
insert into public.estimate_projects (id, tenant_id, user_id, name)
select pg_temp.f(20 + n), pg_temp.f(10), pg_temp.f(1), 'Affaire à deux zones ' || n || ' (fictive)' from generate_series(0, 2) as n;

-- What the writers read and never write: the readings that sealed the sheets (an answer names a copy, its digest and its
-- pages) and the count marks of the sheets. Sheets 100 (Z1) and 101 (Z2) of affaire 20, read on page 1; 102 of affaire 22.
set local session_replication_role = replica;
insert into public.takeoff_item_answers (id, tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id,
  plan_logical_id, plan_generation, plan_content_sha256, outcome, searched_pages, unreadable_pages, reasons, reason_code,
  observation_count, contribution_count, reading_revision, content_sha256)
select pg_temp.f(2000 + a.plan), pg_temp.f(10), pg_temp.f(a.project), pg_temp.f(1000 + a.plan), pg_temp.f(3000), pg_temp.f(300),
  pg_temp.f(a.plan), pg_temp.f(a.plan), 'generation-fictive-1', pg_temp.digest(a.plan), 'not_found', '{1}'::integer[],
  '{}'::integer[], '[{"code": "NOT_FOUND", "by": "model", "text": "Aucun repère lu (fictif).", "chunk_id": null}]'::jsonb,
  'NOT_FOUND', 0, 0, 1, repeat('c', 64)
from (values (100, 20), (101, 20), (102, 22)) a(plan, project);
insert into public.takeoff_count_pages (id, tenant_id, project_id, plan_logical_id, plan_file_id, plan_content_sha256, page,
  geometry_version, view_box, rotation, user_unit, width, height)
select pg_temp.f(500 + p.plan), pg_temp.f(10), pg_temp.f(p.project), pg_temp.f(p.plan), pg_temp.f(p.plan), pg_temp.digest(p.plan),
  1, 1, array[0, 0, 5669.29, 2409.45]::numeric[], 0, 1, 5669.29, 2409.45
from (values (100, 20), (101, 20), (102, 22)) p(plan, project);
-- Marks 700 and 701 on Z1, 710 on Z2, 720 on affaire 22's sheet.
insert into public.takeoff_count_marks (id, tenant_id, project_id, page_id, origin, x, y, position_revision, created_by)
select pg_temp.f(m.mark), pg_temp.f(10), pg_temp.f(m.project), pg_temp.f(500 + m.plan), 'manual', m.x, 0.5, 1, pg_temp.f(1)
from (values (700, 100, 20, 0.66), (701, 100, 20, 0.67), (710, 101, 20, 0.1), (720, 102, 22, 0.2)) m(mark, plan, project, x);
-- A reading of sheet 100 (job 1100, result 1200) and its vector page 1300; job 1121 reads a page of the archived affaire.
insert into public.takeoff_jobs (id, tenant_id, project_id, level, status, source_file_name, created_by)
values (pg_temp.f(1100), pg_temp.f(10), pg_temp.f(20), 'C', 'completed', 'feuille-z1.pdf', pg_temp.f(1)),
  (pg_temp.f(1121), pg_temp.f(10), pg_temp.f(21), 'C', 'completed', 'feuille-archivee.pdf', pg_temp.f(1));
insert into public.takeoff_results (id, tenant_id, job_id) values (pg_temp.f(1200), pg_temp.f(10), pg_temp.f(1100)),
  (pg_temp.f(1221), pg_temp.f(10), pg_temp.f(1121));
insert into public.takeoff_vector_pages (id, tenant_id, job_id, result_id, plan_file_id, source_file_name, source_page, reading,
  schema_version)
values (pg_temp.f(1300), pg_temp.f(10), pg_temp.f(1100), pg_temp.f(1200), pg_temp.f(100), 'feuille-z1.pdf', 1, '{}'::jsonb, 1),
  (pg_temp.f(1321), pg_temp.f(10), pg_temp.f(1121), pg_temp.f(1221), null, 'feuille-archivee.pdf', 1, '{}'::jsonb, 1);
set local session_replication_role = origin;
update public.estimate_projects set is_archived = true where id = pg_temp.f(21);

-- 1 (rights). Those who may not operate the affaire write nothing.
select pg_temp.sign_in(3);
set local role authenticated;
select throws_ok($$select pg_temp.decide(20, 'confirmed')$$, '42501', 'TAKEOFF_SHEET_BAND_FORBIDDEN',
  'a director, who reads, confirms no band');
select throws_ok($$select pg_temp.separate(20, 700, 710)$$, '42501', 'TAKEOFF_SHEET_BAND_FORBIDDEN',
  'nor keeps two marks apart');
reset role;
select pg_temp.sign_in(2);
set local role authenticated;
select throws_ok($$select pg_temp.decide(20, 'confirmed')$$, '42501', 'TAKEOFF_SHEET_BAND_FORBIDDEN',
  'nor an engineer who does not own the affaire');
reset role;
select pg_temp.sign_in(5);
set local role authenticated;
select throws_ok($$select pg_temp.decide(20, 'confirmed')$$, '42501', 'TAKEOFF_SHEET_BAND_FORBIDDEN',
  'nor another tenant''s admin');
reset role;
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select pg_temp.decide(21, 'confirmed')$$, '42501', 'TAKEOFF_SHEET_BAND_FORBIDDEN',
  'nor the owner, on an archived affaire');
reset role;
set local role service_role;
select throws_ok($$insert into public.takeoff_sheet_band_decisions (tenant_id, project_id, first_plan_logical_id,
  first_plan_content_sha256, first_page, second_plan_logical_id, second_plan_content_sha256, second_page, decision, dx, dy, band,
  decided_by) values (pg_temp.f(10), pg_temp.f(20), pg_temp.f(100), pg_temp.digest(100), 1, pg_temp.f(101), pg_temp.digest(101), 1,
  'confirmed', 1, 1, array[0, 0, 1, 1], pg_temp.f(1))$$, '42501', 'TAKEOFF_SHEET_BAND_WRITER_REQUIRED',
  'the service role writes no decision directly');
reset role;
select is((select count(*)::integer from public.takeoff_sheet_band_decisions), 0, 'nothing written by a refused call');

-- 2. The band, confirmed by the owner, then refused by an admin, then cleared.
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.decide(20, 'confirmed') - 'decided_at',
  jsonb_build_object('decision', 'confirmed', 'dx', 45.5, 'dy', 11.5, 'decided_by', pg_temp.f(1)),
  'the engineer who owns the affaire confirms the band with its translation');
select results_eq($$select decision, dx, dy, band, decided_by from public.takeoff_sheet_band_decisions$$,
  $$values ('confirmed'::text, 45.5::numeric, 11.5::numeric, array[59.2, 13.0, 70.6, 38.9]::numeric[], pg_temp.f(1))$$,
  'the affaire''s readers read it');
reset role;
select pg_temp.sign_in(3);
set local role authenticated;
select is((select count(*)::integer from public.takeoff_sheet_band_decisions), 1, 'a director reads the decision');
reset role;
select pg_temp.sign_in(5);
set local role authenticated;
select is((select count(*)::integer from public.takeoff_sheet_band_decisions), 0, 'another tenant reads nothing');
reset role;
select pg_temp.sign_in(4);
set local role authenticated;
select is(pg_temp.decide(20, 'rejected', dx => 45.6) ->> 'decision', 'rejected', 'an admin refuses it');
select results_eq($$select decision, dx, decided_by from public.takeoff_sheet_band_decisions$$,
  $$values ('rejected'::text, 45.6::numeric, pg_temp.f(4))$$, 'one current decision per pair, replaced');
select is(pg_temp.decide(20, 'cleared', dx => null, dy => null, band => null), '{"decision": null}'::jsonb, 'and clears it');
select is((select count(*)::integer from public.takeoff_sheet_band_decisions), 0, 'the pair is undecided again');

-- 2 (refusals). Each with its code, nothing written.
select throws_ok($$select pg_temp.decide(20, 'confirmed', pg_temp.sheet(101), pg_temp.sheet(100))$$, '22023',
  'TAKEOFF_SHEET_BAND_INVALID', 'the first sheet comes first');
select throws_ok($$select pg_temp.decide(20, 'confirmed', pg_temp.sheet(100), pg_temp.sheet(100))$$, '22023',
  'TAKEOFF_SHEET_BAND_INVALID', 'a sheet has no band with itself');
select throws_ok($$select pg_temp.decide(20, 'maybe')$$, '22023', 'TAKEOFF_SHEET_BAND_INVALID', 'a decision is one of three');
select throws_ok($$select pg_temp.decide(20, 'confirmed', band => array[70.6, 13.0, 59.2, 38.9])$$, '22023',
  'TAKEOFF_SHEET_BAND_INVALID', 'a band is a box');
select throws_ok($$select pg_temp.decide(20, 'confirmed', band => array[59.2, 13.0, 70.6])$$, '22023',
  'TAKEOFF_SHEET_BAND_INVALID', 'of four numbers');
select throws_ok($$select pg_temp.decide(20, 'confirmed', dx => null)$$, '22023', 'TAKEOFF_SHEET_BAND_INVALID',
  'a confirmation names its translation');
select throws_ok($$select pg_temp.decide(20, 'confirmed', second => jsonb_build_object('plan_logical_id', 'pas un uuid',
  'plan_content_sha256', pg_temp.digest(101), 'page', 1))$$, '22023', 'TAKEOFF_SHEET_BAND_INVALID', 'a sheet is well formed');
select throws_ok($$select pg_temp.decide(20, 'confirmed', second => pg_temp.sheet(101, 2))$$, 'P0002',
  'TAKEOFF_SHEET_BAND_NOT_FOUND', 'a page no reading of the affaire sealed');
select throws_ok($$select pg_temp.decide(20, 'confirmed', second => pg_temp.sheet(102))$$, 'P0002',
  'TAKEOFF_SHEET_BAND_NOT_FOUND', 'nor another affaire''s sheet');
select is((select count(*)::integer from public.takeoff_sheet_band_decisions), 0, 'nothing written by a refusal');

-- 3. Two marks kept apart, in one order whatever the order given; joined again.
select is(pg_temp.separate(20, 710, 700), '{"distinct": true}'::jsonb, 'Z2''s mark and Z1''s are two objects');
select is(pg_temp.separate(20, 700, 710), '{"distinct": true}'::jsonb, 'said again, nothing changes');
select results_eq($$select mark_id, other_mark_id, recorded_by from public.takeoff_sheet_band_distinct_marks$$,
  $$values (pg_temp.f(700), pg_temp.f(710), pg_temp.f(4))$$, 'one pair, the smaller identifier first');
select is(pg_temp.separate(20, 700, 710, false), '{"distinct": false}'::jsonb, 'joined again');
select is((select count(*)::integer from public.takeoff_sheet_band_distinct_marks), 0, 'the pair is forgotten');
select throws_ok($$select pg_temp.separate(20, 700, 701)$$, '22023', 'TAKEOFF_SHEET_BAND_INVALID',
  'two marks of one page are not a band''s');
select throws_ok($$select pg_temp.separate(20, 700, 720)$$, 'P0002', 'TAKEOFF_SHEET_BAND_NOT_FOUND',
  'a mark of another affaire');
select throws_ok($$select pg_temp.separate(20, 700, 700)$$, '22023', 'TAKEOFF_SHEET_BAND_INVALID', 'a mark and itself');
reset role;

-- A mark's deletion forgets its pairs (the cascade runs past the direct-write refusal as the tables' owner).
select pg_temp.sign_in(1);
set local role authenticated;
select ok(pg_temp.separate(20, 700, 710) ->> 'distinct' = 'true', 'the pair kept apart again');
select ok(pg_temp.separate(20, 701, 710) ->> 'distinct' = 'true', 'and another pair');
select is(pg_temp.decide(20, 'confirmed') ->> 'decision', 'confirmed', 'and the band confirmed again');
reset role;
delete from public.takeoff_count_marks where id = pg_temp.f(710);
select is((select count(*)::integer from public.takeoff_sheet_band_distinct_marks), 0, 'a mark gone takes its pairs');

-- 5. The anchors only the band reads.
create function pg_temp.anchors(texts integer default 1) returns jsonb language sql immutable as $$
  select jsonb_build_object('version', 1, 'texts', (select coalesce(jsonb_agg(jsonb_build_array('Bureau ' || i, i, i)), '[]'::jsonb)
    from generate_series(1, texts) i), 'lines', jsonb_build_array(jsonb_build_array(0, 0, 10, 0)))
$$;
set local role service_role;
select is(public.write_takeoff_sheet_band_anchors(pg_temp.f(10), pg_temp.f(1300), pg_temp.anchors(), null),
  jsonb_build_object('vector_page_id', pg_temp.f(1300)), 'the worker writes a page''s band anchors');
select is(public.write_takeoff_sheet_band_anchors(pg_temp.f(10), pg_temp.f(1300), pg_temp.anchors(2), pg_temp.f(4)) ->> 'vector_page_id',
  pg_temp.f(1300)::text, 'an admin of the affaire has them recomputed, replacing them');
select throws_ok($$select public.write_takeoff_sheet_band_anchors(pg_temp.f(10), pg_temp.f(1300), pg_temp.anchors(), pg_temp.f(3))$$,
  '42501', 'TAKEOFF_SHEET_BAND_FORBIDDEN', 'never for a director');
select throws_ok($$select public.write_takeoff_sheet_band_anchors(pg_temp.f(10), pg_temp.f(1321), pg_temp.anchors(), pg_temp.f(1))$$,
  '42501', 'TAKEOFF_SHEET_BAND_FORBIDDEN', 'nor on an archived affaire');
select throws_ok($$select public.write_takeoff_sheet_band_anchors(pg_temp.f(11), pg_temp.f(1300), pg_temp.anchors(), null)$$,
  'P0002', 'TAKEOFF_SHEET_BAND_NOT_FOUND', 'nor for another tenant''s page');
select throws_ok($$select public.write_takeoff_sheet_band_anchors(pg_temp.f(10), pg_temp.f(1300), '{"texts": []}'::jsonb, null)$$,
  '22023', 'TAKEOFF_SHEET_BAND_INVALID', 'anchors have texts and lines');
select throws_ok($$select public.write_takeoff_sheet_band_anchors(pg_temp.f(10), pg_temp.f(1300), pg_temp.anchors(12000), null)$$,
  '22023', 'TAKEOFF_SHEET_BAND_INVALID', 'within the size of a page''s rule anchors');
select throws_ok($$insert into public.takeoff_sheet_band_anchors (vector_page_id, tenant_id, anchors, source)
  values (pg_temp.f(1321), pg_temp.f(10), pg_temp.anchors(), 'worker')$$, '42501', 'TAKEOFF_SHEET_BAND_WRITER_REQUIRED',
  'nor written directly');
reset role;
select results_eq($$select source, computed_by, jsonb_array_length(anchors -> 'texts') from public.takeoff_sheet_band_anchors$$,
  $$values ('recompute'::text, pg_temp.f(4), 2)$$, 'one row per page, the last write''s');
select pg_temp.sign_in(3);
set local role authenticated;
select is((select count(*)::integer from public.takeoff_sheet_band_anchors), 1, 'a reader of the affaire reads them');
reset role;
select pg_temp.sign_in(5);
set local role authenticated;
select is((select count(*)::integer from public.takeoff_sheet_band_anchors), 0, 'another tenant does not');
reset role;
delete from public.takeoff_vector_pages where id = pg_temp.f(1300);
select is((select count(*)::integer from public.takeoff_sheet_band_anchors), 0, 'they go with their vector page');

-- 4. The test-data purge deletes an affaire with its decisions.
insert into private.test_data_tenants (tenant_id, label, retention_days) values (pg_temp.f(10), 'Bande commune (fictif)', 1);
set local session_replication_role = replica;
update public.estimate_projects set created_at = now() - interval '10 days', updated_at = now() - interval '10 days'
where id = pg_temp.f(20);
set local session_replication_role = origin;
set local role service_role;
select ok((select count(*) > 0 from public.purge_test_tenant_drafts(false, 50) where project_id = pg_temp.f(20) and outcome = 'deleted'),
  'the purge deletes the stale affaire');
reset role;
select is((select count(*)::integer from public.takeoff_sheet_band_decisions where project_id = pg_temp.f(20)), 0,
  'and its band decisions with it');

select * from finish();
rollback;
