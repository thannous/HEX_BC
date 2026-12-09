-- Hand measures on a plan, storage (20261208032108_takeoff_plan_traces.sql): the tracés laid by hand on a page of a plan for a poste.
-- 1. Who may read and write: the readers of the affaire read the tracés; an operator of the affaire (its admin, or the
--    engineer who owns it; never on an archived affaire) writes through the one command; nobody writes a table directly.
-- 2. The command's refusals, each with its code and nothing written: malformed points and commands, a copy no reading of
--    the affaire sealed, a poste foreign to the affaire, a geometry other than the page's, an identity reused for another
--    content, an intention key reused for another content; a stale revision answers « stale » and writes nothing; the
--    same intention again answers « replayed » and writes nothing.
-- 3. The soft removal, the hand scale (set, replaced, cleared) and the journal of each.
-- 4. The limits: 50 gestures per command, 300 live tracés and 20,000 points per page.
-- 5. Frozen: a poste's tracés on a plan sent to the estimate for that poste (its current reading applied, or a live part
--    of a send by item) are neither added nor removed, and the page's hand scale does not change under them; a part no
--    longer live, or a newer reading not applied, frees them again.
-- 6. Review of the lot: a new page is a page the plan has (its sealed page count, else its row's, else the pages its
--    readings covered), recorded with the reading's copy and generation; a page the worker attested keeps its frame; only
--    what places something new needs a sealed copy; a coordinate's precision is bounded; an identity is unique across
--    affaires; a suspended tenant writes nothing; the scales and states follow the read rule; the test-data purge deletes
--    an affaire with tracés.
-- Isolation justified: rights under RLS, every refusal of the command and its single transaction are not observable from
-- a journey (no screen calls them yet). Seeds are written in replica mode (the readings, jobs and send parts the command
-- only reads). All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('d6a00000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.sign_in(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.f(n)::text, true);
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.f(n))::text, true);
$$;
create function pg_temp.digest(plan integer) returns text language sql immutable as $$
  select encode(sha256(convert_to('plan-fictif-' || plan, 'UTF8')), 'hex')
$$;

-- 1. The objects and what the API roles may do with them.
select table_privs_are('public', relation, 'authenticated', array['SELECT'], relation || ': members only read')
from unnest(array['takeoff_plan_traces', 'takeoff_plan_trace_scales', 'takeoff_plan_trace_page_states',
  'takeoff_plan_trace_events']) as relation;
select table_privs_are('public', 'takeoff_plan_trace_commands', 'authenticated', array[]::text[],
  'members never read the commands (their intention keys)');
select table_privs_are('public', relation, 'anon', array[]::text[], relation || ': anonymous clients see nothing')
from unnest(array['takeoff_plan_traces', 'takeoff_plan_trace_scales', 'takeoff_plan_trace_page_states',
  'takeoff_plan_trace_events', 'takeoff_plan_trace_commands']) as relation;
select ok((select relrowsecurity from pg_class where oid = format('public.%I', relation)::regclass), relation || ': row level security')
from unnest(array['takeoff_plan_traces', 'takeoff_plan_trace_scales', 'takeoff_plan_trace_page_states',
  'takeoff_plan_trace_events', 'takeoff_plan_trace_commands']) as relation;
select is(has_function_privilege('authenticated', fn, 'EXECUTE'), true, fn || ': a member''s session calls it')
from unnest(array['public.edit_takeoff_plan_traces(uuid, jsonb)', 'public.read_takeoff_plan_traces(uuid, uuid, text, uuid)']) as fn;
select is(has_function_privilege(role_name, fn, 'EXECUTE'), false, fn || ': ' || role_name || ' cannot call it')
from unnest(array['public.edit_takeoff_plan_traces(uuid, jsonb)', 'public.read_takeoff_plan_traces(uuid, uuid, text, uuid)']) as fn
cross join unnest(array['service_role', 'anon']) as role_name;
select is(has_function_privilege(role_name, fn, 'EXECUTE'), false, fn || ': ' || role_name || ' cannot call it')
from unnest(array['private.takeoff_plan_trace_item_sent(uuid, uuid, uuid, uuid)',
  'private.takeoff_plan_trace_sealed_copy(uuid, uuid, uuid, uuid, text, text)',
  'private.takeoff_plan_trace_last_page(uuid, uuid, uuid, uuid, text)', 'private.takeoff_plan_trace_precise(jsonb)',
  'private.takeoff_plan_trace_command_well_formed(jsonb)', 'private.takeoff_plan_trace_points(jsonb, text)']) as fn
cross join unnest(array['authenticated', 'service_role', 'anon']) as role_name;

-- One tenant: the engineer who owns the affaires (1), an engineer who does not (2), a director (3), an admin (4); another
-- tenant's admin (5).
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select pg_temp.f(n), 'plan-traces-' || n || '@example.test', '{}'::jsonb, now() from generate_series(1, 5) as n;
update public.tenant_memberships set is_default = false where user_id::text like 'd6a00000-%';
insert into public.tenants (id, name, slug) values (pg_temp.f(10), 'Tracés à la main (fictif)', 'plan-traces-test'),
  (pg_temp.f(11), 'Autre entreprise (fictive)', 'plan-traces-other-test');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  (pg_temp.f(10), pg_temp.f(1), 'engineer', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(2), 'engineer', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(3), 'director', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(4), 'admin', true, '2020-01-01'),
  (pg_temp.f(11), pg_temp.f(5), 'admin', true, '2020-01-01');
-- Affaire 20 is measured by hand; 21 is archived below; 22 is another affaire of the same owner.
insert into public.estimate_projects (id, tenant_id, user_id, name)
select pg_temp.f(20 + n), pg_temp.f(10), pg_temp.f(1), 'Affaire de tracés ' || n || ' (fictive)' from generate_series(0, 2) as n;
insert into public.plan_sets (id, tenant_id, project_id, name)
select pg_temp.f(40 + n), pg_temp.f(10), pg_temp.f(20 + n), 'Plans du dossier' from generate_series(0, 2) as n;
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
select pg_temp.f(100 + n), pg_temp.f(10), pg_temp.f(40 + n), 'plan-' || n || '.pdf',
  concat_ws('/', pg_temp.f(10), pg_temp.f(40 + n), pg_temp.f(100 + n), 'plan-' || n || '.pdf'), 'application/pdf', 8, 9
from generate_series(0, 2) as n;
-- A second plan of affaire 20 whose row records no page count (103).
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
values (pg_temp.f(103), pg_temp.f(10), pg_temp.f(40), 'plan-3.pdf', concat_ws('/', pg_temp.f(10), pg_temp.f(40), pg_temp.f(103), 'plan-3.pdf'),
  'application/pdf', 8, null);

-- What the command reads and never writes: the postes of the list, the readings that sealed the plan's copy (an answer
-- names its logical identity, copy, generation and digest), their takeoffs (1001 applied: sent) and a part of a send by
-- item. Postes of affaire 20: 300 and 301 measured by hand, 302 whose current reading was applied, 303 whose entered
-- quantity was sent by item; 310 is affaire 22's, 320 affaire 21's.
set local session_replication_role = replica;
insert into public.takeoff_list_items (id, tenant_id, project_id, origin_kind, created_in_revision, created_by)
select pg_temp.f(i), pg_temp.f(10), pg_temp.f(case when i < 310 then 20 when i < 320 then 22 else 21 end), 'manual', 1, pg_temp.f(1)
from unnest(array[300, 301, 302, 303, 310, 320]) i;
insert into public.takeoff_jobs (id, tenant_id, project_id, plan_set_id, level, status, source_file_name, created_by)
values (pg_temp.f(1000), pg_temp.f(10), pg_temp.f(20), pg_temp.f(40), 'C', 'completed', 'plan-0.pdf', pg_temp.f(1)),
  (pg_temp.f(1001), pg_temp.f(10), pg_temp.f(20), pg_temp.f(40), 'C', 'applied', 'plan-0.pdf', pg_temp.f(1)),
  (pg_temp.f(1002), pg_temp.f(10), pg_temp.f(21), pg_temp.f(41), 'C', 'completed', 'plan-1.pdf', pg_temp.f(1)),
  (pg_temp.f(1003), pg_temp.f(10), pg_temp.f(22), pg_temp.f(42), 'C', 'completed', 'plan-2.pdf', pg_temp.f(1));
insert into public.takeoff_item_answers (id, tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id,
  plan_logical_id, plan_generation, plan_content_sha256, outcome, searched_pages, unreadable_pages, reasons, reason_code,
  observation_count, contribution_count, reading_revision, content_sha256)
select pg_temp.f(2000 + a.item + a.plan % 100 * 1000), pg_temp.f(10), pg_temp.f(a.project), pg_temp.f(a.job), pg_temp.f(3000),
  pg_temp.f(a.item), pg_temp.f(a.plan), pg_temp.f(a.plan), 'generation-fictive-1', pg_temp.digest(a.plan),
  case when cardinality(a.unreadable) > 0 then 'uncertain' else 'not_found' end, a.searched,
  a.unreadable, '[{"code": "NOT_FOUND", "by": "model", "text": "Aucun tracé lu (fictif).", "chunk_id": null}]'::jsonb, 'NOT_FOUND',
  0, 0, 1, repeat('c', 64)
from (values (300, 20, 1000, 100, '{2}'::integer[], '{}'::integer[]), (302, 20, 1001, 100, '{2}', '{}'),
  (303, 20, 1000, 100, '{2}', '{}'), (320, 21, 1002, 101, '{2}', '{}'), (310, 22, 1003, 102, '{2}', '{}'),
  -- Plan 103 was searched on its pages 2 and 5 and could not be read on page 7 (an uncertain answer, as the table's
  -- rule wants for an unreadable page).
  (301, 20, 1000, 103, '{2,5}', '{7}')) a(item, project, job, plan, searched, unreadable);
insert into public.takeoff_item_send_parts (tenant_id, project_id, version_id, target_id, receipt_id, job_id, item_id,
  plan_logical_id, kind, answer_id, answer_revision, entry_id, entry_revision, observation_ids, takeoff_item_ids, quantity, unit,
  unit_code, pages)
values (pg_temp.f(10), pg_temp.f(20), pg_temp.f(4000), pg_temp.f(4001), pg_temp.f(4002), pg_temp.f(1000), pg_temp.f(303),
  pg_temp.f(100), 'entered', pg_temp.f(2303), repeat('1', 64), pg_temp.f(4003), 1, '{}', '{}', 12, 'ml', 'ml', '{2}');
set local session_replication_role = origin;
update public.estimate_projects set is_archived = true where id = pg_temp.f(21);

-- The command's pieces.
create function pg_temp.geometry(width numeric default 1190.55) returns jsonb language sql immutable as $$
  select jsonb_build_object('version', 1, 'view_box', jsonb_build_array(0, 0, width, 841.89), 'rotation', 0, 'user_unit', 1,
    'width', width, 'height', 841.89)
$$;
create function pg_temp.page(page integer, width numeric default 1190.55, plan integer default 100,
  file integer default 100, generation text default 'generation-fictive-1', sha text default null) returns jsonb
language sql immutable as $$
  select jsonb_build_object('plan_logical_id', pg_temp.f(plan), 'plan_file_id', pg_temp.f(file), 'plan_generation', generation,
    'plan_content_sha256', coalesce(sha, pg_temp.digest(plan)), 'page', page, 'geometry', pg_temp.geometry(width))
$$;
create function pg_temp.command(intent integer, seen integer, gestures jsonb, page jsonb default pg_temp.page(2)) returns jsonb
language sql immutable as $$
  select jsonb_build_object('command_version', 1, 'intent_key', pg_temp.f(intent), 'page', page, 'seen_revision', seen,
    'gestures', gestures)
$$;
create function pg_temp.edit(project integer, command jsonb) returns jsonb language sql as $$
  select public.edit_takeoff_plan_traces(pg_temp.f(project), command)
$$;
create function pg_temp.run(n integer) returns jsonb language sql immutable as $$
  select jsonb_agg(jsonb_build_object('x', (0.1 + 0.8 * i / greatest(n - 1, 1))::float8, 'y', 0.25) order by i)
  from generate_series(0, n - 1) i
$$;
create function pg_temp.add(id integer, item integer default 300, kind text default 'length', points jsonb default null,
  origin text default 'hand') returns jsonb language sql immutable as $$
  select jsonb_build_object('type', 'add', 'id', pg_temp.f(id), 'item_id', pg_temp.f(item), 'kind', kind, 'origin', origin,
    'points', coalesce(points, case kind when 'length' then pg_temp.run(2)
      else '[{"x": 0.1, "y": 0.1}, {"x": 0.4, "y": 0.1}, {"x": 0.4, "y": 0.3}]'::jsonb end))
$$;
create function pg_temp.remove(id integer) returns jsonb language sql immutable as $$
  select jsonb_build_object('type', 'remove', 'id', pg_temp.f(id))
$$;
create function pg_temp.scale(length numeric, unit text default 'm') returns jsonb language sql immutable as $$
  select jsonb_build_object('type', 'set_scale', 'from', jsonb_build_object('x', 0.1, 'y', 0.9),
    'to', jsonb_build_object('x', 0.3, 'y', 0.9), 'length', length, 'unit', unit)
$$;
create function pg_temp.state(p_page integer) returns integer language sql stable as $$
  select s.revision from public.takeoff_plan_trace_page_states s join public.takeoff_count_pages g on g.id = s.page_id
  where g.project_id = pg_temp.f(20) and g.page = p_page
$$;

-- 2 (rights). Those who may not operate the affaire write nothing.
select pg_temp.sign_in(3);
set local role authenticated;
select throws_ok($$select pg_temp.edit(20, pg_temp.command(600, 0, jsonb_build_array(pg_temp.add(5000))))$$, '42501',
  'TAKEOFF_TRACES_FORBIDDEN', 'a director, who reads, writes no tracé');
reset role;
select pg_temp.sign_in(2);
set local role authenticated;
select throws_ok($$select pg_temp.edit(20, pg_temp.command(600, 0, jsonb_build_array(pg_temp.add(5000))))$$, '42501',
  'TAKEOFF_TRACES_FORBIDDEN', 'nor an engineer who does not own the affaire');
reset role;
select pg_temp.sign_in(5);
set local role authenticated;
select throws_ok($$select pg_temp.edit(20, pg_temp.command(600, 0, jsonb_build_array(pg_temp.add(5000))))$$, '42501',
  'TAKEOFF_TRACES_FORBIDDEN', 'nor another tenant''s admin');
reset role;
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select pg_temp.edit(21, pg_temp.command(600, 0, jsonb_build_array(pg_temp.add(5000, 320)),
  pg_temp.page(2, plan => 101, file => 101)))$$, '42501', 'TAKEOFF_TRACES_FORBIDDEN', 'nor the owner, on an archived affaire');
reset role;
select is((select count(*)::integer from public.takeoff_count_pages where project_id in (pg_temp.f(20), pg_temp.f(21))), 0,
  'no page was registered by a refused command');

-- The owner and the admin write.
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.edit(20, pg_temp.command(600, 0, jsonb_build_array(pg_temp.add(5000), pg_temp.add(5001, 301, 'surface')))),
  '{"outcome": "applied", "revision": 1}'::jsonb, 'the engineer who owns the affaire lays a length and a surface');
reset role;
select pg_temp.sign_in(4);
set local role authenticated;
select is(pg_temp.edit(20, pg_temp.command(601, 1, jsonb_build_array(pg_temp.add(5002, origin => 'drawing')))),
  '{"outcome": "applied", "revision": 2}'::jsonb, 'an admin of the tenant lays one snapped on a stroke of the PDF');
reset role;
select results_eq($$select g.page, g.plan_file_id, g.plan_generation, g.width, s.revision from public.takeoff_count_pages g
  join public.takeoff_plan_trace_page_states s on s.page_id = g.id where g.project_id = pg_temp.f(20)$$,
  $$values (2, pg_temp.f(100), 'generation-fictive-1'::text, 1190.55::numeric, 2)$$,
  'the page of evidence is the counted marks'' one, registered with its geometry, at revision 2');
select results_eq($$select id, item_id, kind, origin, jsonb_array_length(points), created_by, removed_at is null
  from public.takeoff_plan_traces order by id$$,
  $$values (pg_temp.f(5000), pg_temp.f(300), 'length'::text, 'hand'::text, 2, pg_temp.f(1), true),
    (pg_temp.f(5001), pg_temp.f(301), 'surface', 'hand', 3, pg_temp.f(1), true),
    (pg_temp.f(5002), pg_temp.f(300), 'length', 'drawing', 2, pg_temp.f(4), true)$$, 'three tracés, their authors');
select results_eq($$select c.intent_key, c.actor_id, c.seen_revision, c.revision, c.gesture_count
  from public.takeoff_plan_trace_commands c order by c.revision$$,
  $$values (pg_temp.f(600), pg_temp.f(1), 0, 1, 2), (pg_temp.f(601), pg_temp.f(4), 1, 2, 1)$$, 'one command each, recorded');

-- 2 (refusals). Each with its code, nothing written.
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, '[]'::jsonb))$$, '22023', 'TAKEOFF_TRACES_INVALID',
  'a command has one gesture at least');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, (select jsonb_agg(pg_temp.add(6000 + i))
  from generate_series(1, 51) i)))$$, '22023', 'TAKEOFF_TRACES_INVALID', 'and 50 at most');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(6000))) || '{"command_version": 2}')$$,
  '22023', 'TAKEOFF_TRACES_INVALID', 'a command of another version is refused');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(6000))) || '{"value_m": 12}')$$,
  '22023', 'TAKEOFF_TRACES_INVALID', 'a command never states a value');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(6000) || '{"length_m": 12}')))$$,
  '22023', 'TAKEOFF_TRACES_INVALID', 'nor does a tracé');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(6000,
  points => '[{"x": 0.1, "y": 0.1}, {"x": 1.5, "y": 0.1}]'))))$$, '22023', 'TAKEOFF_TRACES_INVALID',
  'a point outside the page is refused');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(6000,
  points => '[{"x": 0.1, "y": 0.1}, {"x": 0.5}]'))))$$, '22023', 'TAKEOFF_TRACES_INVALID', 'a point without its y');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(6000,
  points => '[{"x": 0.1, "y": 0.1}, {"x": 0.5, "y": "0.2"}]'))))$$, '22023', 'TAKEOFF_TRACES_INVALID', 'a coordinate in words');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(6000,
  points => '[{"x": 0.1, "y": 0.1, "z": 0}, {"x": 0.5, "y": 0.2}]'))))$$, '22023', 'TAKEOFF_TRACES_INVALID',
  'a point with anything else');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(6000, points => pg_temp.run(1)))))$$,
  '22023', 'TAKEOFF_TRACES_INVALID', 'a length of one point');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(6000, kind => 'surface',
  points => pg_temp.run(2)))))$$, '22023', 'TAKEOFF_TRACES_INVALID', 'a surface of two points');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(6000, points => pg_temp.run(1001)))))$$,
  '22023', 'TAKEOFF_TRACES_INVALID', 'a tracé of 1,001 points');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(6000, kind => 'ink'))))$$,
  '22023', 'TAKEOFF_TRACES_INVALID', 'ink and notes are not stored here');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(6000, origin => 'model'))))$$,
  '22023', 'TAKEOFF_TRACES_INVALID', 'a tracé is laid by hand or snapped on a stroke, never by a model');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(6000), pg_temp.add(6000, 301))))$$,
  '22023', 'TAKEOFF_TRACES_INVALID', 'one add per identity');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.scale(0))))$$,
  '22023', 'TAKEOFF_TRACES_INVALID', 'a hand scale of no length');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.scale(100001))))$$,
  '22023', 'TAKEOFF_TRACES_INVALID', 'a hand scale over 100 km');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.scale(5, 'km'))))$$,
  '22023', 'TAKEOFF_TRACES_INVALID', 'a hand scale in another unit');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.scale(5) || '{"to": {"x": 0.1, "y": 0.9}}')))$$,
  '22023', 'TAKEOFF_TRACES_INVALID', 'a hand scale between one point and itself');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(6000)),
  pg_temp.page(2) || '{"geometry": {"version": 1, "view_box": [0, 0, 100, 100], "rotation": 0, "user_unit": 1, "width": 90, "height": 100}}'))$$,
  '22023', 'TAKEOFF_TRACES_INVALID', 'a geometry whose size is not its box''s');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(6000)), pg_temp.page(2, sha => repeat('e', 64))))$$,
  'P0002', 'TAKEOFF_TRACES_PLAN_NOT_FOUND', 'bytes no reading of the affaire sealed');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(6000)), pg_temp.page(2, file => 102)))$$,
  'P0002', 'TAKEOFF_TRACES_PLAN_NOT_FOUND', 'another copy than the one sealed');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(6000)),
  pg_temp.page(2, generation => 'generation-fictive-2')))$$, 'P0002', 'TAKEOFF_TRACES_PLAN_NOT_FOUND', 'another generation');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 0, jsonb_build_array(pg_temp.add(6000)), pg_temp.page(2, plan => 101, file => 101)))$$,
  'P0002', 'TAKEOFF_TRACES_PLAN_NOT_FOUND', 'a plan of another affaire');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(6000, 9999))))$$,
  'P0002', 'TAKEOFF_TRACES_ITEM_NOT_FOUND', 'a poste that does not exist');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(6000, 310))))$$,
  'P0002', 'TAKEOFF_TRACES_ITEM_NOT_FOUND', 'a poste of another affaire');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(6000)), pg_temp.page(2, 1190.56)))$$,
  '22023', 'TAKEOFF_TRACES_PAGE_GEOMETRY_CONFLICT', 'a geometry other than the page''s registered one');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(5000, points => pg_temp.run(3)))))$$,
  '23505', 'TAKEOFF_TRACES_TRACE_CONFLICT', 'an identity already laid with another content');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.add(5000, 301))))$$,
  '23505', 'TAKEOFF_TRACES_TRACE_CONFLICT', 'or for another poste');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.remove(6999))))$$,
  'P0002', 'TAKEOFF_TRACES_TRACE_NOT_FOUND', 'removing a tracé that does not exist');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(602, 0, jsonb_build_array(pg_temp.remove(5000)), pg_temp.page(3)))$$,
  'P0002', 'TAKEOFF_TRACES_TRACE_NOT_FOUND', 'or that lies on another page');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(600, 2, jsonb_build_array(pg_temp.add(6000))))$$,
  '23505', 'TAKEOFF_TRACES_INTENT_CONFLICT', 'an intention key already used for another content');
reset role;
select pg_temp.sign_in(4);
set local role authenticated;
select throws_ok($$select pg_temp.edit(20, pg_temp.command(600, 0, jsonb_build_array(pg_temp.add(5000), pg_temp.add(5001, 301, 'surface'))))$$,
  '23505', 'TAKEOFF_TRACES_INTENT_CONFLICT', 'or by another member, even with the same content');
reset role;
select pg_temp.sign_in(1);
set local role authenticated;
-- The revision seen and the replay.
select is(pg_temp.edit(20, pg_temp.command(602, 1, jsonb_build_array(pg_temp.add(6000)))),
  '{"outcome": "stale", "revision": 2}'::jsonb, 'a command on a revision since passed is stale and says the page''s');
select is(pg_temp.edit(20, pg_temp.command(603, 4, jsonb_build_array(pg_temp.add(6000)), pg_temp.page(3))),
  '{"outcome": "stale", "revision": 0}'::jsonb, 'a page without tracés is at revision 0');
select is(pg_temp.edit(20, pg_temp.command(600, 0, jsonb_build_array(pg_temp.add(5000), pg_temp.add(5001, 301, 'surface')))),
  '{"outcome": "replayed", "revision": 1}'::jsonb, 'the same intention with the same content answers its revision again');
reset role;
select results_eq($$select (select count(*)::integer from public.takeoff_plan_traces), (select count(*)::integer from public.takeoff_plan_trace_commands),
  (select count(*)::integer from public.takeoff_plan_trace_events), (select count(*)::integer from public.takeoff_count_pages
    where project_id = pg_temp.f(20)), pg_temp.state(2)$$, $$values (3, 2, 3, 1, 2)$$,
  'every refusal, a stale command and a replay wrote nothing (not even the page of a stale one)');

-- 3. A resent add of the same tracé changes nothing but the revision; a removal is soft and journalled; a second one
--    changes nothing.
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.edit(20, pg_temp.command(604, 2, jsonb_build_array(pg_temp.add(5000)))),
  '{"outcome": "applied", "revision": 3}'::jsonb, 'the same tracé laid again is the same tracé');
-- Two commands that saw the same revision of a page (two screens, or a take sent twice): the second is stale, and lays
-- nothing.
select is(pg_temp.edit(20, pg_temp.command(608, 2, jsonb_build_array(pg_temp.add(6200)))),
  '{"outcome": "stale", "revision": 3}'::jsonb, 'a second command on the revision the first one already passed is stale');
select is(pg_temp.edit(20, pg_temp.command(605, 3, jsonb_build_array(pg_temp.remove(5002)))),
  '{"outcome": "applied", "revision": 4}'::jsonb, 'the owner removes the admin''s tracé');
select is(pg_temp.edit(20, pg_temp.command(606, 4, jsonb_build_array(pg_temp.remove(5002)))),
  '{"outcome": "applied", "revision": 5}'::jsonb, 'removing it again changes nothing');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(607, 5, jsonb_build_array(pg_temp.add(5002, origin => 'drawing'))))$$,
  '23505', 'TAKEOFF_TRACES_TRACE_CONFLICT', 'a removed tracé is not laid again under its identity');
reset role;
select results_eq($$select removed_by, removed_at is not null, points from public.takeoff_plan_traces where id = pg_temp.f(5002)$$,
  $$values (pg_temp.f(1), true, pg_temp.run(2))$$, 'the tracé stays, removed, with who removed it');
select results_eq($$select c.revision, e.ordinal, e.event, e.trace_id, e.item_id, e.before ->> 'origin', e.after ? 'removed_at', e.actor_id
  from public.takeoff_plan_trace_events e join public.takeoff_plan_trace_commands c on c.id = e.command_id
  where c.revision >= 3 order by c.revision, e.ordinal$$,
  $$values (4, 1, 'removed'::text, pg_temp.f(5002), pg_temp.f(300), 'drawing'::text, true, pg_temp.f(1))$$,
  'only the first removal is journalled, with the tracé as it was');

-- 3 (scale). Set, replaced, cleared; the journal keeps each.
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.edit(20, pg_temp.command(610, 5, jsonb_build_array(pg_temp.scale(5)))),
  '{"outcome": "applied", "revision": 6}'::jsonb, 'a scale posed by hand on a dimension of 5 m');
select is(pg_temp.edit(20, pg_temp.command(611, 6, jsonb_build_array(pg_temp.scale(500, 'cm') || '{"to": {"x": 0.35, "y": 0.9}}'))),
  '{"outcome": "applied", "revision": 7}'::jsonb, 'replaced by another');
select results_eq($$select r #>> '{pages,0,hand_scale,length}', r #>> '{pages,0,hand_scale,unit}', r #>> '{pages,0,hand_scale,to,x}',
  r #>> '{pages,0,hand_scale,set_by}' from (select public.read_takeoff_plan_traces(pg_temp.f(20), pg_temp.f(100), pg_temp.digest(100)) r) x$$,
  $$values ('500'::text, 'cm'::text, '0.35'::text, pg_temp.f(1)::text)$$, 'the reader gives the current one');
select is(pg_temp.edit(20, pg_temp.command(612, 7, jsonb_build_array(jsonb_build_object('type', 'clear_scale')))),
  '{"outcome": "applied", "revision": 8}'::jsonb, 'then cleared');
select is(pg_temp.edit(20, pg_temp.command(613, 8, jsonb_build_array(jsonb_build_object('type', 'clear_scale')))),
  '{"outcome": "applied", "revision": 9}'::jsonb, 'clearing it again changes nothing');
select is(public.read_takeoff_plan_traces(pg_temp.f(20), pg_temp.f(100), pg_temp.digest(100)) #> '{pages,0,hand_scale}', 'null'::jsonb,
  'the page has no hand scale any more');
reset role;
select results_eq($$select c.revision, e.event, e.before ->> 'length', e.before ->> 'unit', e.after ->> 'length', e.after ->> 'unit'
  from public.takeoff_plan_trace_events e join public.takeoff_plan_trace_commands c on c.id = e.command_id
  where e.event like 'scale%' order by c.revision$$,
  $$values (6, 'scale_set'::text, null::text, null::text, '5'::text, 'm'::text), (7, 'scale_set', '5', 'm', '500', 'cm'),
    (8, 'scale_cleared', '500', 'cm', null, null)$$, 'the journal keeps every scale, replaced and cleared');
select is((select count(*)::integer from public.takeoff_plan_trace_scales), 0, 'and no current one');

-- 1 (reading). The readers of the affaire read the live tracés; nobody else does.
select pg_temp.sign_in(3);
set local role authenticated;
select results_eq($$select (p ->> 'page')::integer, (p ->> 'revision')::integer, p #>> '{geometry,width}', p ->> 'plan_file_id',
  jsonb_array_length(p -> 'traces'), p #>> '{traces,0,id}', p #>> '{traces,1,kind}', p #> '{traces,0,points}'
  from jsonb_array_elements(public.read_takeoff_plan_traces(pg_temp.f(20), pg_temp.f(100), pg_temp.digest(100)) -> 'pages') p$$,
  $$values (2, 9, '1190.55'::text, pg_temp.f(100)::text, 2, pg_temp.f(5000)::text, 'surface'::text, pg_temp.run(2))$$,
  'a director reads the page, its geometry and revision, and its two live tracés in the order they were laid');
select is((select count(*)::integer from public.takeoff_plan_traces), 3, 'and every tracé through the table, removed included');
select is((select count(*)::integer from public.takeoff_plan_trace_events), 7, 'and the journal');
select is(public.read_takeoff_plan_traces(pg_temp.f(20), pg_temp.f(100), repeat('e', 64)) -> 'pages', '[]'::jsonb,
  'another copy''s bytes have no tracés');
reset role;
select pg_temp.sign_in(2);
set local role authenticated;
select is(public.read_takeoff_plan_traces(pg_temp.f(20), pg_temp.f(100), pg_temp.digest(100)), null,
  'an engineer who does not own the affaire reads nothing');
select is((select count(*)::integer from public.takeoff_plan_traces), 0, 'not even through the table');
reset role;
select pg_temp.sign_in(5);
set local role authenticated;
select is(public.read_takeoff_plan_traces(pg_temp.f(20), pg_temp.f(100), pg_temp.digest(100)), null, 'another tenant reads nothing');
select is((select count(*)::integer from public.takeoff_plan_trace_events), 0, 'nor its journal');
reset role;

-- 1 (direct writes). Nobody writes a table but the command.
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$insert into public.takeoff_plan_traces (id, tenant_id, project_id, page_id, item_id, kind, origin, points,
  created_by, added_command_id) select pg_temp.f(6100), tenant_id, project_id, page_id, item_id, kind, origin, points, created_by,
  added_command_id from public.takeoff_plan_traces where id = pg_temp.f(5000)$$, '42501', null, 'a member inserts no tracé');
select throws_ok($$update public.takeoff_plan_traces set points = pg_temp.run(3) where id = pg_temp.f(5000)$$, '42501', null,
  'nor updates one');
select throws_ok($$delete from public.takeoff_plan_traces where id = pg_temp.f(5000)$$, '42501', null, 'nor deletes one');
select throws_ok($$delete from public.takeoff_plan_trace_scales$$, '42501', null, 'nor a hand scale');
reset role;
set local role service_role;
select throws_ok($$insert into public.takeoff_plan_trace_page_states (page_id, tenant_id, project_id, revision, last_command_id)
  select page_id, tenant_id, project_id, 99, last_command_id from public.takeoff_plan_trace_page_states limit 1
  on conflict (page_id) do nothing$$, '42501', 'TAKEOFF_TRACES_WRITER_REQUIRED', 'the service role inserts nothing either');
select throws_ok($$update public.takeoff_plan_trace_page_states set revision = 99$$, '42501', 'TAKEOFF_TRACES_WRITER_REQUIRED',
  'nor updates a revision');
select throws_ok($$delete from public.takeoff_plan_trace_events$$, '42501', 'TAKEOFF_TRACES_WRITER_REQUIRED', 'nor deletes the journal');
select throws_ok($$update public.takeoff_plan_traces set points = pg_temp.run(3) where id = pg_temp.f(5000)$$, '42501', null,
  'nor moves a tracé');
reset role;
select throws_ok($$update public.takeoff_plan_traces set points = pg_temp.run(3) where id = pg_temp.f(5000)$$, '42501',
  'TAKEOFF_TRACES_IMMUTABLE', 'even as their owner, a tracé''s facts never change');
select throws_ok($$update public.takeoff_plan_traces set removed_at = null, removed_by = null, removed_command_id = null
  where id = pg_temp.f(5002)$$, '42501', 'TAKEOFF_TRACES_IMMUTABLE', 'and a removal is never undone');
select throws_ok($$update public.takeoff_plan_trace_events set actor_id = pg_temp.f(2)$$, '42501', 'TAKEOFF_TRACES_IMMUTABLE',
  'nor is the journal rewritten');

-- 4. The limits of a page: 300 live tracés, 20,000 points.
select pg_temp.sign_in(1);
set local role authenticated;
select is((select array_agg(pg_temp.edit(20, pg_temp.command(700 + k, k, (select jsonb_agg(pg_temp.add(10000 + 50 * k + i))
  from generate_series(1, 50) i), pg_temp.page(4))) ->> 'outcome' order by k) from generate_series(0, 5) k),
  array['applied', 'applied', 'applied', 'applied', 'applied', 'applied'], '300 tracés on a page, by commands of 50');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(706, 6, jsonb_build_array(pg_temp.add(10400)), pg_temp.page(4)))$$,
  '22023', 'TAKEOFF_TRACES_LIMIT_EXCEEDED', 'not one more');
select is(pg_temp.edit(20, pg_temp.command(707, 6, jsonb_build_array(pg_temp.remove(10001), pg_temp.add(10400)), pg_temp.page(4))),
  '{"outcome": "applied", "revision": 7}'::jsonb, 'unless one is removed: the limit counts live tracés');
select is(pg_temp.edit(20, pg_temp.command(710, 0, (select jsonb_agg(pg_temp.add(11000 + i, points => pg_temp.run(1000)))
  from generate_series(1, 20) i), pg_temp.page(5))), '{"outcome": "applied", "revision": 1}'::jsonb,
  '20 runs of 1,000 points on a page');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(711, 1, jsonb_build_array(pg_temp.add(11100)), pg_temp.page(5)))$$,
  '22023', 'TAKEOFF_TRACES_LIMIT_EXCEEDED', 'not one point more');
reset role;
select results_eq($$select g.page, count(*)::integer, sum(jsonb_array_length(t.points))::integer from public.takeoff_plan_traces t
  join public.takeoff_count_pages g on g.id = t.page_id where t.removed_at is null and g.page in (4, 5) group by g.page order by g.page$$,
  $$values (4, 300, 600), (5, 20, 20000)$$, 'the refused commands left both pages at their limit');

-- 5. Frozen. A poste whose current reading on this plan was applied (302), or whose entered quantity on it was sent by
--    item (303), gets no tracé there.
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select pg_temp.edit(20, pg_temp.command(800, 0, jsonb_build_array(pg_temp.add(12000, 302)), pg_temp.page(6)))$$,
  '55000', 'TAKEOFF_TRACES_PLAN_SENT', 'a poste whose reading of this plan was sent to the estimate');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(800, 0, jsonb_build_array(pg_temp.add(12000, 303)), pg_temp.page(6)))$$,
  '55000', 'TAKEOFF_TRACES_PLAN_SENT', 'a poste whose entered quantity on this plan was sent by item');
select is(pg_temp.edit(20, pg_temp.command(801, 0, jsonb_build_array(pg_temp.add(12001), pg_temp.add(12002), pg_temp.add(12003, 301),
  pg_temp.scale(5)), pg_temp.page(6))), '{"outcome": "applied", "revision": 1}'::jsonb, 'the other postes are measured on page 6');
reset role;
-- Then the quantity of poste 300 on this plan is sent by item.
set local session_replication_role = replica;
insert into public.takeoff_item_send_parts (tenant_id, project_id, version_id, target_id, receipt_id, job_id, item_id,
  plan_logical_id, kind, answer_id, answer_revision, entry_id, entry_revision, observation_ids, takeoff_item_ids, quantity, unit,
  unit_code, pages)
values (pg_temp.f(10), pg_temp.f(20), pg_temp.f(4000), pg_temp.f(4001), pg_temp.f(4002), pg_temp.f(1000), pg_temp.f(300),
  pg_temp.f(100), 'entered', pg_temp.f(2300), repeat('1', 64), pg_temp.f(4004), 1, '{}', '{}', 7.5, 'ml', 'ml', '{6}');
set local session_replication_role = origin;
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select pg_temp.edit(20, pg_temp.command(802, 1, jsonb_build_array(pg_temp.remove(12001)), pg_temp.page(6)))$$,
  '55000', 'TAKEOFF_TRACES_PLAN_SENT', 'its tracés are the proof of the quantity sent: none is removed');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(802, 1, jsonb_build_array(pg_temp.add(12004)), pg_temp.page(6)))$$,
  '55000', 'TAKEOFF_TRACES_PLAN_SENT', 'none is added');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(802, 1, jsonb_build_array(pg_temp.scale(6)), pg_temp.page(6)))$$,
  '55000', 'TAKEOFF_TRACES_PLAN_SENT', 'and the hand scale that gives their value does not change');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(802, 1, jsonb_build_array(jsonb_build_object('type', 'clear_scale')),
  pg_temp.page(6)))$$, '55000', 'TAKEOFF_TRACES_PLAN_SENT', 'nor is it cleared');
select is(pg_temp.edit(20, pg_temp.command(803, 1, jsonb_build_array(pg_temp.remove(12003)), pg_temp.page(6))),
  '{"outcome": "applied", "revision": 2}'::jsonb, 'another poste''s tracé on the same page is still removed');
select is(pg_temp.edit(20, pg_temp.command(801, 0, jsonb_build_array(pg_temp.add(12001), pg_temp.add(12002), pg_temp.add(12003, 301),
  pg_temp.scale(5)), pg_temp.page(6))), '{"outcome": "replayed", "revision": 1}'::jsonb,
  'the intention that laid them still answers its receipt after the send');
reset role;
select pg_temp.sign_in(3);
set local role authenticated;
select results_eq($$select r -> 'sent_item_ids' from (select public.read_takeoff_plan_traces(pg_temp.f(20), pg_temp.f(100),
  pg_temp.digest(100), pg_temp.f(302)) r) x$$,
  $$values (jsonb_build_array(pg_temp.f(300), pg_temp.f(302)))$$,
  'the reader names the postes whose tracés are frozen: those with a tracé on this plan, and the poste asked');
select is(public.read_takeoff_plan_traces(pg_temp.f(20), pg_temp.f(100), pg_temp.digest(100), pg_temp.f(303)) -> 'sent_item_ids',
  jsonb_build_array(pg_temp.f(300), pg_temp.f(303)), 'an entered quantity sent by item freezes its poste too');
reset role;

-- The journal of a command: one event per gesture that changed something, in its order, at the revision it gave.
select results_eq($$select e.ordinal, e.event, e.trace_id, e.item_id, e.after #>> '{points,1,x}', e.after ->> 'unit'
  from public.takeoff_plan_trace_events e join public.takeoff_plan_trace_commands c on c.id = e.command_id
  where c.intent_key = pg_temp.f(801) order by e.ordinal$$,
  $$values (1, 'added'::text, pg_temp.f(12001), pg_temp.f(300), '0.9'::text, null::text), (2, 'added', pg_temp.f(12002), pg_temp.f(300), '0.9', null),
    (3, 'added', pg_temp.f(12003), pg_temp.f(301), '0.9', null), (4, 'scale_set', null, null, null, 'm')$$,
  'four gestures, four events in their order');
select is((select count(distinct e.revision)::integer from public.takeoff_plan_trace_events e
  join public.takeoff_plan_trace_commands c on c.id = e.command_id where c.intent_key = pg_temp.f(801)), 1,
  'all at the revision the command gave');

-- 5 (unfreeze). What the predicate really does when the send's facts change: a part replaced by a later send is no longer
--    live, and a newer reading of the poste on the plan, not applied, is its current reading.
set local session_replication_role = replica;
update public.takeoff_item_send_parts set state = 'replaced', replaced_by_receipt_id = pg_temp.f(4005), replaced_at = now()
where item_id = pg_temp.f(303);
insert into public.takeoff_item_answers (id, tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id,
  plan_logical_id, plan_generation, plan_content_sha256, outcome, searched_pages, unreadable_pages, reasons, reason_code,
  observation_count, contribution_count, reading_revision, content_sha256)
values (pg_temp.f(2402), pg_temp.f(10), pg_temp.f(20), pg_temp.f(1000), pg_temp.f(3000), pg_temp.f(302), pg_temp.f(100),
  pg_temp.f(100), 'generation-fictive-1', pg_temp.digest(100), 'not_found', '{2}', '{}',
  '[{"code": "NOT_FOUND", "by": "model", "text": "Relu, rien trouvé (fictif).", "chunk_id": null}]'::jsonb, 'NOT_FOUND', 0, 0, 2,
  repeat('d', 64));
set local session_replication_role = origin;
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.edit(20, pg_temp.command(820, 2, jsonb_build_array(pg_temp.add(12010, 303)), pg_temp.page(6))),
  '{"outcome": "applied", "revision": 3}'::jsonb, 'a part of a send by item replaced since is no longer live: the poste is free again');
select is(pg_temp.edit(20, pg_temp.command(821, 3, jsonb_build_array(pg_temp.add(12011, 302)), pg_temp.page(6))),
  '{"outcome": "applied", "revision": 4}'::jsonb,
  'a newer reading of the poste, not applied, is its current reading: the plan is no longer sent for it');
select is(public.read_takeoff_plan_traces(pg_temp.f(20), pg_temp.f(100), pg_temp.digest(100), pg_temp.f(302)) -> 'sent_item_ids',
  jsonb_build_array(pg_temp.f(300)), 'only the poste whose part is still live stays frozen');
reset role;

-- 6 (pages). A page the worker attested (the counted marks' registrar, from the original file's frame) keeps its frame.
select is((select source_id from public.takeoff_plan_location_sources where plan_file_id = pg_temp.f(100)), pg_temp.f(100),
  'the copy is recorded as its own source in the affaire (an upload to the plan set)');
set local role service_role;
select lives_ok($$select public.attest_takeoff_count_mark_pages(pg_temp.f(10), pg_temp.f(20), pg_temp.f(100), pg_temp.f(100),
  pg_temp.digest(100), jsonb_build_array(jsonb_build_object('page', 7, 'geometry', pg_temp.geometry()))) $$,
  'the worker attests page 7 of the copy');
reset role;
select is((select count(*)::integer from private.takeoff_attested_count_pages a join public.takeoff_count_pages g on g.id = a.page_id
  where g.project_id = pg_temp.f(20) and g.page = 7), 1, 'the page is registered and attested');
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select pg_temp.edit(20, pg_temp.command(830, 0, jsonb_build_array(pg_temp.add(13000, 301)), pg_temp.page(7, 1190.56)))$$,
  '22023', 'TAKEOFF_TRACES_PAGE_GEOMETRY_CONFLICT', 'a tracé on an attested page with another frame is refused');
select is(pg_temp.edit(20, pg_temp.command(830, 0, jsonb_build_array(pg_temp.add(13000, 301)), pg_temp.page(7))),
  '{"outcome": "applied", "revision": 1}'::jsonb, 'with its frame, it is laid on the page the marks registered');
-- The page must be one the plan has: plan 100's row records 9 pages; its readings searched page 2 only.
select throws_ok($$select pg_temp.edit(20, pg_temp.command(831, 0, jsonb_build_array(pg_temp.add(13001, 301)), pg_temp.page(10)))$$,
  '22023', 'TAKEOFF_TRACES_INVALID', 'a page beyond the plan''s last page is refused');
select is(pg_temp.edit(20, pg_temp.command(831, 0, jsonb_build_array(pg_temp.add(13001, 301)), pg_temp.page(9, generation => null))),
  '{"outcome": "applied", "revision": 1}'::jsonb, 'its last page is accepted, though no reading searched it, and without a generation');
reset role;
select results_eq($$select plan_file_id, plan_generation from public.takeoff_count_pages where project_id = pg_temp.f(20) and page = 9$$,
  $$values (pg_temp.f(100), 'generation-fictive-1'::text)$$, 'the new page records the reading''s copy and generation, not the client''s null');
-- Plan 103 records no page count: its readings covered pages 2, 5 and 7 (unreadable).
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select pg_temp.edit(20, pg_temp.command(832, 0, jsonb_build_array(pg_temp.add(13002, 301)), pg_temp.page(8, plan => 103,
  file => 103)))$$, '22023', 'TAKEOFF_TRACES_INVALID', 'without a page count, a page past those its readings covered is refused');
select is(pg_temp.edit(20, pg_temp.command(832, 0, jsonb_build_array(pg_temp.add(13002, 301), pg_temp.scale(5)),
  pg_temp.page(7, plan => 103, file => 103))), '{"outcome": "applied", "revision": 1}'::jsonb,
  'the last of them, unreadable to the reading, is measured by hand');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(833, 1, jsonb_build_array(pg_temp.add(13003, 301)), pg_temp.page(7, plan => 103,
  file => 100)))$$, 'P0002', 'TAKEOFF_TRACES_PLAN_NOT_FOUND', 'an add naming another copy than the sealed one is refused');
reset role;

-- 6 (sealing). Only what places something new needs the sealed copy: once its readings are gone, a removal and a cleared
--    scale still work on the page already registered; an add or a new page does not.
set local session_replication_role = replica;
delete from public.takeoff_item_answers where plan_file_id = pg_temp.f(103);
set local session_replication_role = origin;
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select pg_temp.edit(20, pg_temp.command(834, 1, jsonb_build_array(pg_temp.add(13004, 301)), pg_temp.page(7, plan => 103,
  file => 103)))$$, 'P0002', 'TAKEOFF_TRACES_PLAN_NOT_FOUND', 'no add on a copy no reading seals any more');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(834, 0, jsonb_build_array(jsonb_build_object('type', 'clear_scale')),
  pg_temp.page(5, plan => 103, file => 103)))$$, 'P0002', 'TAKEOFF_TRACES_PLAN_NOT_FOUND', 'nor a new page of it');
select is(pg_temp.edit(20, pg_temp.command(835, 1, jsonb_build_array(pg_temp.remove(13002)), pg_temp.page(7, plan => 103, file => 103))),
  '{"outcome": "applied", "revision": 2}'::jsonb, 'a tracé of it is still removed');
select is(pg_temp.edit(20, pg_temp.command(836, 2, jsonb_build_array(jsonb_build_object('type', 'clear_scale')),
  pg_temp.page(7, plan => 103, file => 103))), '{"outcome": "applied", "revision": 3}'::jsonb, 'and its hand scale cleared');
reset role;
select is((select count(*)::integer from public.takeoff_plan_trace_scales s join public.takeoff_count_pages g on g.id = s.page_id
  where g.plan_logical_id = pg_temp.f(103)), 0, 'the scale is gone');

-- 6 (precision). A coordinate keeps at most 30 decimal places; a hand scale's length too.
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select pg_temp.edit(20, pg_temp.command(840, 1, jsonb_build_array(pg_temp.add(13010, 301,
  points => '[{"x": 0.1234567890123456789012345678901, "y": 0.1}, {"x": 0.5, "y": 0.1}]')), pg_temp.page(9)))$$,
  '22023', 'TAKEOFF_TRACES_INVALID', 'a coordinate with 31 decimal places is refused');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(840, 1, jsonb_build_array(pg_temp.add(13010, 301,
  points => (select jsonb_agg(jsonb_build_object('x', ('0.' || repeat('1', 5000))::numeric, 'y', 0.5)) from generate_series(1, 2)))),
  pg_temp.page(9)))$$, '22023', 'TAKEOFF_TRACES_INVALID', 'a coordinate of 5,000 digits cannot reach the journal');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(840, 1, jsonb_build_array(pg_temp.scale(('5.' || repeat('1', 31))::numeric)),
  pg_temp.page(9)))$$, '22023', 'TAKEOFF_TRACES_INVALID', 'nor a hand scale''s length');
select is(pg_temp.edit(20, pg_temp.command(840, 1, jsonb_build_array(pg_temp.add(13010, 301,
  points => (select jsonb_agg(jsonb_build_object('x', ('0.' || repeat('1', 30))::numeric, 'y', ('0.' || repeat('2', 30))::numeric))
    from generate_series(1, 1000))), pg_temp.scale(5)), pg_temp.page(9))), '{"outcome": "applied", "revision": 2}'::jsonb,
  '1,000 points of 30 decimal places each are kept, and journalled');
reset role;
select ok((select octet_length(e.after::text) < 131072 from public.takeoff_plan_trace_events e where e.trace_id = pg_temp.f(13010)),
  'its journal row fits');

-- 6 (identity). An identity is one tracé across affaires: laid in affaire 22, it is refused in affaire 20.
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.edit(22, pg_temp.command(850, 0, jsonb_build_array(pg_temp.add(13020, 310)), pg_temp.page(2, plan => 102, file => 102))),
  '{"outcome": "applied", "revision": 1}'::jsonb, 'a tracé laid in affaire 22');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(851, 2, jsonb_build_array(pg_temp.add(13020, 301)), pg_temp.page(9)))$$,
  '23505', 'TAKEOFF_TRACES_TRACE_CONFLICT', 'its identity is refused in affaire 20, by its key');
reset role;

-- 6 (rights). The scales and the page states follow the read rule; a suspended tenant writes and reads nothing.
select is((select count(*)::integer from public.takeoff_plan_trace_scales where project_id = pg_temp.f(20)), 2,
  'pages 6 and 9 carry a hand scale');
select pg_temp.sign_in(3);
set local role authenticated;
select results_eq($$select (select count(*)::integer from public.takeoff_plan_trace_scales),
  (select count(*)::integer from public.takeoff_plan_trace_page_states where project_id = pg_temp.f(20))$$, $$values (2, 7)$$,
  'a director reads the scales and the states of the affaire');
reset role;
select pg_temp.sign_in(2);
set local role authenticated;
select results_eq($$select (select count(*)::integer from public.takeoff_plan_trace_scales),
  (select count(*)::integer from public.takeoff_plan_trace_page_states)$$, $$values (0, 0)$$,
  'an engineer who does not own the affaire reads neither');
reset role;
select pg_temp.sign_in(5);
set local role authenticated;
select results_eq($$select (select count(*)::integer from public.takeoff_plan_trace_scales),
  (select count(*)::integer from public.takeoff_plan_trace_page_states)$$, $$values (0, 0)$$, 'nor does another tenant');
reset role;
update public.tenants set is_active = false where id in (select tenant_id from public.tenant_memberships where user_id = pg_temp.f(1));
select pg_temp.sign_in(1);
set local role authenticated;
select is(public.current_tenant_id(), null::uuid, 'every tenant of the owner is suspended: no active tenant');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(860, 2, jsonb_build_array(pg_temp.add(13030)), pg_temp.page(9)))$$,
  '42501', 'TAKEOFF_TRACES_FORBIDDEN', 'a suspended operator writes nothing');
select is(public.read_takeoff_plan_traces(pg_temp.f(20), pg_temp.f(100), pg_temp.digest(100)), null, 'and reads nothing');
reset role;
update public.tenants set is_active = true where id in (select tenant_id from public.tenant_memberships where user_id = pg_temp.f(1));

-- Surface overlap at the authenticated writer. Page 8 is square here so the coordinates
-- below are exact paper points on a 1024-point sheet. The same request can remove and add.
create function pg_temp.rect(x1 int, y1 int, x2 int, y2 int) returns jsonb language sql immutable as $$
  select jsonb_agg(jsonb_build_object('x', x / 1024.0, 'y', y / 1024.0) order by n)
  from (values (1,x1,y1),(2,x2,y1),(3,x2,y2),(4,x1,y2)) v(n,x,y)
$$;
create function pg_temp.surfaces(intent int, revision int, variadic gestures jsonb[]) returns jsonb language sql as $$
  select pg_temp.edit(20, pg_temp.command(intent, revision, to_jsonb(gestures), pg_temp.page(8) ||
    '{"geometry":{"version":1,"view_box":[0,0,1024,1024],"width":1024,"height":1024,"rotation":0,"user_unit":1}}'::jsonb))
$$;
select ok(not has_schema_privilege(r, 'takeoff_geo', 'USAGE'), r || ' has no spatial schema access')
from unnest(array['anon','authenticated','service_role']) r;
select ok(not has_function_privilege(r, f, 'EXECUTE'), r || ' cannot invoke ' || f)
from unnest(array['anon','authenticated','service_role']) r cross join unnest(array[
  'private.takeoff_trace_polygon(jsonb,float8,float8,boolean)',
  'private.takeoff_trace_surface_overlap(uuid,uuid,uuid,uuid,float8,float8)']) f;

-- Fresh postes: earlier cases have already sent some of their measurements.
insert into public.takeoff_list_items (id, tenant_id, project_id, origin_kind, created_in_revision, created_by)
select pg_temp.f(i), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1) from unnest(array[304,305]) i;

-- This admin belongs to both companies, with the other one active.
insert into public.tenant_memberships (tenant_id,user_id,role,is_default) values (pg_temp.f(10),pg_temp.f(5),'admin',false);
select pg_temp.sign_in(5);
set local role authenticated;
select throws_ok($$select pg_temp.surfaces(920,0,pg_temp.add(14000,304,'surface',pg_temp.rect(0,0,256,256)))$$,
  '42501','TAKEOFF_TRACES_FORBIDDEN','inactive company forbids the direct writer even for its admin');
reset role;
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.surfaces(920,0,pg_temp.add(14000,304,'surface',pg_temp.rect(0,0,256,256))) ->> 'outcome',
  'applied','first hand surface');
select throws_ok($$select pg_temp.surfaces(921,1,pg_temp.add(14001,304,'surface',pg_temp.rect(0,0,256,256),'drawing'))$$,
  '22023','TAKEOFF_TRACES_FILL_OVERLAP','identical outline of the same poste, even from the drawing');
select is(pg_temp.surfaces(921,1,pg_temp.add(14001,305,'surface',pg_temp.rect(0,0,256,256))) ->> 'outcome',
  'applied','identical outline of a different poste still allowed');
select is(pg_temp.surfaces(922,2,pg_temp.add(14002,304,'surface',pg_temp.rect(251,0,280,256))) ->> 'outcome',
  'applied','5-point band ignored even above ten percent of the smaller surface');
select throws_ok($$select pg_temp.surfaces(923,3,pg_temp.add(14003,304,'surface',pg_temp.rect(5,5,10,10)))$$,
  '22023','TAKEOFF_TRACES_FILL_OVERLAP','a narrow part covering most of the smaller surface counts');
select is(pg_temp.surfaces(923,3,pg_temp.add(14003,304,'surface',pg_temp.rect(0,0,256,256)),pg_temp.remove(14000)) ->> 'outcome',
  'applied','a replacement can precede its removal in the same command');
select throws_ok($$select pg_temp.surfaces(924,4,pg_temp.add(14004,304,'surface',pg_temp.rect(512,0,640,128)),
  pg_temp.add(14005,304,'surface',pg_temp.rect(512,0,640,128)))$$,
  '22023','TAKEOFF_TRACES_FILL_OVERLAP','overlapping new surfaces in one batch roll it back');
select is(pg_temp.state(8),4,'refused batch leaves revision intact');
select is(pg_temp.surfaces(924,4,pg_temp.add(14004,304,'surface',pg_temp.rect(512,0,712,200)),
  pg_temp.add(14005,304,'surface',pg_temp.rect(512,360,712,560))) ->> 'outcome','applied','two separate measured surfaces');
select throws_ok($$select pg_temp.surfaces(925,5,pg_temp.add(14006,304,'surface',pg_temp.rect(512,185,712,375)))$$,
  '22023','TAKEOFF_TRACES_FILL_OVERLAP','two 15-point strips together cover over ten percent of the new surface');
select throws_ok($$select pg_temp.surfaces(925,5,pg_temp.add(14006,305,'surface',pg_temp.rect(256,280,456,480)),
  pg_temp.add(14007,305,'surface',pg_temp.rect(436,280,636,480)))$$,
  '22023','TAKEOFF_TRACES_FILL_OVERLAP','exactly ten percent of the smaller area counts');
select is(pg_temp.surfaces(925,5,pg_temp.add(14006,305,'surface',pg_temp.rect(256,280,456,480)),
  pg_temp.add(14007,305,'surface',pg_temp.rect(437,280,637,480))) ->> 'outcome','applied','just below ten percent');
-- A U with a 32-point notch. Four points along either side of the notch make over 10% together;
-- each intersection component is a thin band and covers less than half of either surface.
select is(pg_temp.surfaces(926,6,pg_temp.add(14008,305,'surface',
  '[{"x":0,"y":0.5},{"x":0.5,"y":0.5},{"x":0.5,"y":1},{"x":0.28125,"y":1},{"x":0.28125,"y":0.625},
    {"x":0.25,"y":0.625},{"x":0.25,"y":1},{"x":0,"y":1}]'), pg_temp.add(14009,305,'surface',pg_temp.rect(252,800,292,864)))
  ->> 'outcome','applied','disconnected wall bands of a concave outline are tested individually');
select is(pg_temp.surfaces(927,7,pg_temp.add(14010,304,'surface',pg_temp.rect(700,800,706,806)),
  pg_temp.add(14011,304,'surface',pg_temp.rect(703,800,709,806))) ->> 'outcome','applied','a thin piece of exactly half counts as a band');
reset role;

-- 6 (deletion). The test-data purge deletes an affaire with tracés, scales, states, commands and journal (the cascade runs
--    past the direct-write refusal as the tables' owner).
insert into private.test_data_tenants (tenant_id, label, retention_days) values (pg_temp.f(10), 'Tracés à la main (fictif)', 1);
set local session_replication_role = replica;
update public.estimate_projects set created_at = now() - interval '10 days', updated_at = now() - interval '10 days'
where id = pg_temp.f(20);
set local session_replication_role = origin;
create temp table traced_pages as select id from public.takeoff_count_pages where project_id = pg_temp.f(20);
select ok((select count(*) > 0 from public.takeoff_plan_trace_events where project_id = pg_temp.f(20)), 'affaire 20 has a journal');
set local role service_role;
select results_eq($$select project_id, outcome from public.purge_test_tenant_drafts(false, 50)$$,
  $$values (pg_temp.f(20), 'deleted'::text)$$, 'the purge deletes the stale affaire');
reset role;
select results_eq($$select (select count(*)::integer from public.takeoff_plan_traces where project_id = pg_temp.f(20)),
  (select count(*)::integer from public.takeoff_plan_trace_scales where project_id = pg_temp.f(20)),
  (select count(*)::integer from public.takeoff_plan_trace_page_states where project_id = pg_temp.f(20)),
  (select count(*)::integer from public.takeoff_plan_trace_commands where project_id = pg_temp.f(20)),
  (select count(*)::integer from public.takeoff_plan_trace_events where project_id = pg_temp.f(20)),
  (select count(*)::integer from public.takeoff_count_pages where id in (select id from traced_pages))$$,
  $$values (0, 0, 0, 0, 0, 0)$$, 'and everything of its tracés with it');
select is((select count(*)::integer from public.takeoff_plan_traces where project_id = pg_temp.f(22)), 1,
  'another affaire''s tracés stay');

select * from finish();
rollback;
