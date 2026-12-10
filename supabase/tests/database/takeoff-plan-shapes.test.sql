-- Shapes on a plan, storage (20261210024553_takeoff_plan_shapes.sql): the circles, diamonds and rectangles an estimator
-- poses on a page of a plan, with a short label, linked to a poste or « à rattacher ».
-- 1. Who may read and write: the readers of the affaire read the shapes; an operator of the affaire (its admin, or the
--    engineer who owns it; never on an archived affaire) writes through the one command; nobody writes a table directly.
-- 2. The gestures: an add with or without a poste and a label, a link, an unlink, a relabel, a removal, each journaled;
--    the same intention again answers « replayed », a stale revision « stale », and a gesture that changes nothing writes
--    no event.
-- 3. The command's refusals, each with its code and nothing written: a malformed box, label or command, a copy no reading
--    of the affaire sealed, a page the plan does not have, a geometry other than the page's, a poste foreign to the
--    affaire or removed from the list, an identity reused for another content, a shape of another page or removed.
-- 4. Frozen: a shape is not linked to a poste whose quantity on this plan was sent, and a shape of such a poste no longer
--    changes; a part no longer live frees it.
-- 5. The limits: 50 gestures per command, 300 live shapes per page.
-- 6. The reader, the immutability of what is written, and the test-data purge of an affaire with shapes.
-- Isolation justified: rights under RLS, every refusal of the command and its single transaction are not observable from
-- a journey (no screen calls them yet). Seeds are written in replica mode (the readings, jobs, send parts and removal the
-- command only reads). All values are fictional.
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
  -- The tenant the server gives with the member: the one they work in now, as the application resolves it.
  select set_config('test.shapes_tenant', coalesce((select m.tenant_id::text from public.tenant_memberships m
    join public.tenants t on t.id = m.tenant_id and t.is_active where m.user_id = pg_temp.f(n)
    order by m.is_default desc, m.created_at limit 1), ''), true);
$$;
-- The member and the tenant the server authenticated, as it gives them to the shapes' reader and command.
create function pg_temp.actor() returns uuid language sql stable as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
create function pg_temp.tenant() returns uuid language sql stable as $$
  select nullif(current_setting('test.shapes_tenant', true), '')::uuid
$$;
create function pg_temp.digest(plan integer) returns text language sql immutable as $$
  select encode(sha256(convert_to('plan-formes-fictif-' || plan, 'UTF8')), 'hex')
$$;

-- 1. The objects and what the API roles may do with them: members read nothing directly (the module, which the server's
--    default may turn on, is decided by the server's reader); the reader and the command are the server's.
select table_privs_are('public', relation, 'authenticated', array[]::text[], relation || ': members read nothing directly')
from unnest(array['takeoff_plan_shapes', 'takeoff_plan_shape_page_states', 'takeoff_plan_shape_events',
  'takeoff_plan_shape_commands']) as relation;
select is((select count(*)::integer from pg_catalog.pg_policies where schemaname = 'public'
  and tablename in ('takeoff_plan_shapes', 'takeoff_plan_shape_page_states', 'takeoff_plan_shape_events',
    'takeoff_plan_shape_commands')), 0, 'no policy opens a row to anyone');
select table_privs_are('public', relation, 'anon', array[]::text[], relation || ': anonymous clients see nothing')
from unnest(array['takeoff_plan_shapes', 'takeoff_plan_shape_page_states', 'takeoff_plan_shape_events',
  'takeoff_plan_shape_commands']) as relation;
select ok((select relrowsecurity from pg_class where oid = format('public.%I', relation)::regclass), relation || ': row level security')
from unnest(array['takeoff_plan_shapes', 'takeoff_plan_shape_page_states', 'takeoff_plan_shape_events',
  'takeoff_plan_shape_commands']) as relation;
select is(has_function_privilege('service_role', fn, 'EXECUTE'), true, fn || ': the server calls it')
from unnest(array['public.edit_takeoff_plan_shapes(uuid, uuid, uuid, jsonb, boolean)',
  'public.read_takeoff_plan_shapes(uuid, uuid, uuid, uuid, text, boolean)']) as fn;
select is(has_function_privilege(role_name, fn, 'EXECUTE'), false, fn || ': ' || role_name || ' cannot call it')
from unnest(array['public.edit_takeoff_plan_shapes(uuid, uuid, uuid, jsonb, boolean)',
  'public.read_takeoff_plan_shapes(uuid, uuid, uuid, uuid, text, boolean)']) as fn
cross join unnest(array['authenticated', 'anon']) as role_name;
select is(has_function_privilege(role_name, fn, 'EXECUTE'), false, fn || ': ' || role_name || ' cannot call it')
from unnest(array['private.takeoff_plan_shape_box(jsonb)', 'private.takeoff_plan_shape_label_ok(jsonb)',
  'private.takeoff_plan_shape_item_ok(jsonb)', 'private.takeoff_plan_shape_command_well_formed(jsonb)',
  'private.takeoff_plan_shape_document(public.takeoff_plan_shapes)',
  'private.takeoff_plan_shape_check_item(uuid, uuid, uuid, uuid)', 'private.takeoff_plan_shape_item_listed(uuid, uuid, uuid)',
  'private.takeoff_plan_shape_scope(uuid, uuid, uuid, boolean)']) as fn
cross join unnest(array['authenticated', 'service_role', 'anon']) as role_name;

-- One tenant: the engineer who owns the affaires (1), an engineer who does not (2), a director (3), an admin (4); another
-- tenant's admin (5).
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select pg_temp.f(n), 'plan-shapes-' || n || '@example.test', '{}'::jsonb, now() from generate_series(1, 5) as n;
update public.tenant_memberships set is_default = false where user_id::text like 'd6b00000-%';
insert into public.tenants (id, name, slug) values (pg_temp.f(10), 'Formes sur plan (fictif)', 'plan-shapes-test'),
  (pg_temp.f(11), 'Autre entreprise (fictive)', 'plan-shapes-other-test');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  (pg_temp.f(10), pg_temp.f(1), 'engineer', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(2), 'engineer', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(3), 'director', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(4), 'admin', true, '2020-01-01'),
  (pg_temp.f(11), pg_temp.f(5), 'admin', true, '2020-01-01');
-- The takeoff module is on for the tenant by its flag (the server's default, false here, is not needed).
insert into public.feature_flags (tenant_id, flag_key, enabled) values (pg_temp.f(10), 'TAKEOFF_MODULE_ENABLED', true)
on conflict (tenant_id, flag_key) do update set enabled = true;
-- Affaire 20 is marked up; 21 is archived below; 22 is another affaire of the same owner.
insert into public.estimate_projects (id, tenant_id, user_id, name)
select pg_temp.f(20 + n), pg_temp.f(10), pg_temp.f(1), 'Affaire de formes ' || n || ' (fictive)' from generate_series(0, 2) as n;
insert into public.plan_sets (id, tenant_id, project_id, name)
select pg_temp.f(40 + n), pg_temp.f(10), pg_temp.f(20 + n), 'Plans du dossier' from generate_series(0, 2) as n;
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
select pg_temp.f(100 + n), pg_temp.f(10), pg_temp.f(40 + n), 'plan-' || n || '.pdf',
  concat_ws('/', pg_temp.f(10), pg_temp.f(40 + n), pg_temp.f(100 + n), 'plan-' || n || '.pdf'), 'application/pdf', 8, 9
from generate_series(0, 2) as n;

-- What the command reads and never writes: the postes of the list, the readings that sealed the plan's copy, their
-- takeoffs (1001 applied: sent) and a part of a send by item. Postes of affaire 20: 300 and 301 (removed from the list
-- below), 302 whose current reading was applied, 303 whose entered quantity was sent by item; 310 is affaire 22's, 320
-- affaire 21's.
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
  pg_temp.f(a.item), pg_temp.f(a.plan), pg_temp.f(a.plan), 'generation-fictive-1', pg_temp.digest(a.plan), 'not_found', '{2}',
  '{}', '[{"code": "NOT_FOUND", "by": "model", "text": "Rien lu (fictif).", "chunk_id": null}]'::jsonb, 'NOT_FOUND', 0, 0, 1,
  repeat('c', 64)
from (values (300, 20, 1000, 100), (302, 20, 1001, 100), (303, 20, 1000, 100), (320, 21, 1002, 101), (310, 22, 1003, 102))
  a(item, project, job, plan);
insert into public.takeoff_item_send_parts (tenant_id, project_id, version_id, target_id, receipt_id, job_id, item_id,
  plan_logical_id, kind, answer_id, answer_revision, entry_id, entry_revision, observation_ids, takeoff_item_ids, quantity, unit,
  unit_code, pages)
values (pg_temp.f(10), pg_temp.f(20), pg_temp.f(4000), pg_temp.f(4001), pg_temp.f(4002), pg_temp.f(1000), pg_temp.f(303),
  pg_temp.f(100), 'entered', pg_temp.f(2303), repeat('1', 64), pg_temp.f(4003), 1, '{}', '{}', 3, 'u', 'u', '{2}');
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
create function pg_temp.edit(project integer, command jsonb, module boolean default false) returns jsonb language sql as $$
  select public.edit_takeoff_plan_shapes(pg_temp.tenant(), pg_temp.actor(), pg_temp.f(project), command, module)
$$;
create function pg_temp.read(project integer, plan integer, module boolean default false) returns jsonb language sql stable as $$
  select public.read_takeoff_plan_shapes(pg_temp.tenant(), pg_temp.actor(), pg_temp.f(project), pg_temp.f(plan),
    pg_temp.digest(plan), module)
$$;
create function pg_temp.add(id integer, item integer default null, kind text default 'circle',
  box jsonb default '[0.1, 0.1, 0.2, 0.2]', label text default null) returns jsonb language sql immutable as $$
  select jsonb_build_object('type', 'add', 'id', pg_temp.f(id), 'kind', kind, 'box', box, 'label', label,
    'item_id', case when item is not null then pg_temp.f(item) end)
$$;
create function pg_temp.link(id integer, item integer) returns jsonb language sql immutable as $$
  select jsonb_build_object('type', 'link', 'id', pg_temp.f(id), 'item_id', case when item is not null then pg_temp.f(item) end)
$$;
create function pg_temp.label(id integer, label text) returns jsonb language sql immutable as $$
  select jsonb_build_object('type', 'label', 'id', pg_temp.f(id), 'label', label)
$$;
create function pg_temp.remove(id integer) returns jsonb language sql immutable as $$
  select jsonb_build_object('type', 'remove', 'id', pg_temp.f(id))
$$;
create function pg_temp.state(p_page integer) returns integer language sql stable as $$
  select s.revision from public.takeoff_plan_shape_page_states s join public.takeoff_count_pages g on g.id = s.page_id
  where g.project_id = pg_temp.f(20) and g.page = p_page
$$;
create function pg_temp.events() returns integer language sql stable as $$
  select count(*)::integer from public.takeoff_plan_shape_events where project_id = pg_temp.f(20)
$$;

-- 1 (rights). Those who may not operate the affaire write nothing.
select pg_temp.sign_in(3);
set local role service_role;
select throws_ok($$select pg_temp.edit(20, pg_temp.command(600, 0, jsonb_build_array(pg_temp.add(5000))))$$, '42501',
  'TAKEOFF_SHAPES_FORBIDDEN', 'a director, who reads, poses no shape');
reset role;
select pg_temp.sign_in(2);
set local role service_role;
select throws_ok($$select pg_temp.edit(20, pg_temp.command(600, 0, jsonb_build_array(pg_temp.add(5000))))$$, '42501',
  'TAKEOFF_SHAPES_FORBIDDEN', 'nor an engineer who does not own the affaire');
reset role;
select pg_temp.sign_in(5);
set local role service_role;
select throws_ok($$select pg_temp.edit(20, pg_temp.command(600, 0, jsonb_build_array(pg_temp.add(5000))))$$, '42501',
  'TAKEOFF_SHAPES_FORBIDDEN', 'nor another tenant''s admin');
reset role;
select pg_temp.sign_in(1);
set local role service_role;
select throws_ok($$select pg_temp.edit(21, pg_temp.command(600, 0, jsonb_build_array(pg_temp.add(5000, 320)),
  pg_temp.page(2, plan => 101, file => 101)))$$, '42501', 'TAKEOFF_SHAPES_FORBIDDEN', 'nor the owner, on an archived affaire');
reset role;
select is((select count(*)::integer from public.takeoff_count_pages where project_id in (pg_temp.f(20), pg_temp.f(21))), 0,
  'no page was registered by a refused command');

-- 2. The owner and the admin pose shapes: one « à rattacher », one linked to a poste with a label, one rectangle.
select pg_temp.sign_in(1);
set local role service_role;
select is(pg_temp.edit(20, pg_temp.command(600, 0, jsonb_build_array(pg_temp.add(5000),
    pg_temp.add(5001, 301, 'diamond', '[0.3, 0.3, 0.34, 0.36]', 'Regard EU')))),
  '{"outcome": "applied", "revision": 1}'::jsonb, 'the engineer who owns the affaire poses a circle and a linked diamond');
reset role;
select pg_temp.sign_in(4);
set local role service_role;
select is(pg_temp.edit(20, pg_temp.command(601, 1, jsonb_build_array(pg_temp.add(5002, kind => 'rectangle',
    box => '[0.5, 0.1, 0.9, 0.4]')))), '{"outcome": "applied", "revision": 2}'::jsonb, 'an admin of the tenant poses a rectangle');
reset role;
select results_eq($$select g.page, g.plan_file_id, g.plan_generation, s.revision from public.takeoff_count_pages g
  join public.takeoff_plan_shape_page_states s on s.page_id = g.id where g.project_id = pg_temp.f(20)$$,
  $$values (2, pg_temp.f(100), 'generation-fictive-1'::text, 2)$$,
  'the page of evidence is registered with the sealed copy, and the shapes'' revision counts the commands');
select results_eq($$select id, kind, box, label, item_id, created_by from public.takeoff_plan_shapes
  where project_id = pg_temp.f(20) order by id$$,
  $$values (pg_temp.f(5000), 'circle'::text, '{0.1,0.1,0.2,0.2}'::numeric[], null::text, null::uuid, pg_temp.f(1)),
    (pg_temp.f(5001), 'diamond', '{0.3,0.3,0.34,0.36}', 'Regard EU', pg_temp.f(301), pg_temp.f(1)),
    (pg_temp.f(5002), 'rectangle', '{0.5,0.1,0.9,0.4}', null, null, pg_temp.f(4))$$,
  'each shape keeps its kind, box, label, poste and author');
select results_eq($$select event, shape_id, revision, ordinal, before is null, after ->> 'kind' from public.takeoff_plan_shape_events
  where project_id = pg_temp.f(20) order by revision, ordinal$$,
  $$values ('added'::text, pg_temp.f(5000), 1, 1, true, 'circle'::text), ('added', pg_temp.f(5001), 1, 2, true, 'diamond'),
    ('added', pg_temp.f(5002), 2, 1, true, 'rectangle')$$, 'each add is journaled, in the command''s order');

-- The same intention again, a stale revision.
select pg_temp.sign_in(1);
set local role service_role;
select is(pg_temp.edit(20, pg_temp.command(600, 0, jsonb_build_array(pg_temp.add(5000),
    pg_temp.add(5001, 301, 'diamond', '[0.3, 0.3, 0.34, 0.36]', 'Regard EU')))),
  '{"outcome": "replayed", "revision": 1}'::jsonb, 'the same command again answers its outcome and writes nothing');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(600, 0, jsonb_build_array(pg_temp.add(5003))))$$, '23505',
  'TAKEOFF_SHAPES_INTENT_CONFLICT', 'another content under the same intention key is refused');
select is(pg_temp.edit(20, pg_temp.command(602, 1, jsonb_build_array(pg_temp.label(5000, 'Fourreau')))),
  '{"outcome": "stale", "revision": 2}'::jsonb, 'a stale revision answers the page''s');
reset role;
select pg_temp.sign_in(4);
set local role service_role;
select throws_ok($$select pg_temp.edit(20, pg_temp.command(600, 0, jsonb_build_array(pg_temp.add(5000),
    pg_temp.add(5001, 301, 'diamond', '[0.3, 0.3, 0.34, 0.36]', 'Regard EU'))))$$, '23505', 'TAKEOFF_SHAPES_INTENT_CONFLICT',
  'nor is another member''s intention key replayed');
reset role;
select is(pg_temp.state(2), 2, 'nothing was written by the replay, the conflicts or the stale command');
select is(pg_temp.events(), 3, 'nor journaled');

-- Poste 301 is then removed from the list: its shape stays linked; the reader names it removed.
set local session_replication_role = replica;
insert into public.takeoff_list_item_removals (tenant_id, project_id, item_id, revision_id, revision, label, traces_removed,
  marks_removed, intent_key, gesture_sha256, removed_by)
values (pg_temp.f(10), pg_temp.f(20), pg_temp.f(301), pg_temp.f(3001), 2, 'Regard EU (fictif)', 0, 0, pg_temp.f(3002),
  repeat('e', 64), pg_temp.f(1));
set local session_replication_role = origin;
select pg_temp.sign_in(3);
set local role service_role;
select is(pg_temp.read(20, 100) #> '{pages,0,revision}', '2'::jsonb,
  'a director reads the page''s revision');
select is((select jsonb_agg(s ->> 'id' order by s ->> 'id') from jsonb_array_elements(
    pg_temp.read(20, 100) #> '{pages,0,shapes}') s),
  jsonb_build_array(pg_temp.f(5000), pg_temp.f(5001), pg_temp.f(5002)), 'and its live shapes');
select is(pg_temp.read(20, 100) -> 'removed_item_ids',
  jsonb_build_array(pg_temp.f(301)), 'with the linked postes removed from the list');
select is(pg_temp.read(20, 100) -> 'sent_item_ids',
  jsonb_build_array(pg_temp.f(302), pg_temp.f(303)),
  'and every poste whose quantity on this plan was sent, though none carries a shape (no shape is linked to them)');
reset role;
set local role authenticated;
select throws_ok($$select count(*) from public.takeoff_plan_shapes$$, '42501', null,
  'a reader of the affaire reads no shape directly: only through the server''s reader');
select throws_ok($$select public.read_takeoff_plan_shapes(pg_temp.f(10), pg_temp.f(3), pg_temp.f(20), pg_temp.f(100),
  pg_temp.digest(100), true)$$, '42501', null, 'nor calls the reader, with a module default of its own');
select throws_ok($$select public.edit_takeoff_plan_shapes(pg_temp.f(10), pg_temp.f(3), pg_temp.f(20),
  pg_temp.command(699, 2, jsonb_build_array(pg_temp.add(5999))), true)$$, '42501', null, 'nor the command');
reset role;
select pg_temp.sign_in(5);
set local role service_role;
select is(pg_temp.read(20, 100), null,
  'another tenant''s admin reads nothing through the reader');
reset role;

-- Link, unlink, relabel; a shape of a removed poste is still unlinked.
select pg_temp.sign_in(1);
set local role service_role;
select is(pg_temp.edit(20, pg_temp.command(602, 2, jsonb_build_array(pg_temp.link(5000, 300),
    pg_temp.label(5002, 'Fourreau à créer')))) ->> 'revision', '3', 'a shape is linked to a poste and another relabelled');
select is(pg_temp.edit(20, pg_temp.command(603, 3, jsonb_build_array(pg_temp.link(5001, null), pg_temp.label(5001, null))))
  ->> 'revision', '4', 'the shape of a removed poste is unlinked and its label cleared');
reset role;
select results_eq($$select id, label, item_id, changed_by from public.takeoff_plan_shapes where project_id = pg_temp.f(20)
  order by id$$,
  $$values (pg_temp.f(5000), null::text, pg_temp.f(300), pg_temp.f(1)), (pg_temp.f(5001), null, null, pg_temp.f(1)),
    (pg_temp.f(5002), 'Fourreau à créer', null, pg_temp.f(1))$$, 'each change is kept, with who made it');
select results_eq($$select event, shape_id, revision, before ->> 'item_id', after ->> 'item_id', before ->> 'label', after ->> 'label'
  from public.takeoff_plan_shape_events where project_id = pg_temp.f(20) and revision > 2 order by revision, ordinal$$,
  $$values ('linked'::text, pg_temp.f(5000), 3, null::text, pg_temp.f(300)::text, null::text, null::text),
    ('labelled', pg_temp.f(5002), 3, null, null, null, 'Fourreau à créer'),
    ('linked', pg_temp.f(5001), 4, pg_temp.f(301)::text, null, 'Regard EU', 'Regard EU'),
    ('labelled', pg_temp.f(5001), 4, null, null, 'Regard EU', null)$$, 'each change is journaled, before and after');

-- Gestures that change nothing count a revision and write no event; a removal is soft and final.
select pg_temp.sign_in(1);
set local role service_role;
select is(pg_temp.edit(20, pg_temp.command(604, 4, jsonb_build_array(pg_temp.link(5000, 300),
  pg_temp.label(5002, 'Fourreau à créer')))) ->> 'revision', '5', 'a link to its own poste and the same label are accepted');
select is(pg_temp.events(), 7, 'and journal nothing');
select is(pg_temp.edit(20, pg_temp.command(605, 5, jsonb_build_array(pg_temp.remove(5002)))) ->> 'revision', '6',
  'a shape is removed');
select is(pg_temp.edit(20, pg_temp.command(606, 6, jsonb_build_array(pg_temp.remove(5002)))) ->> 'revision', '7',
  'removing it again changes nothing');
select is(pg_temp.events(), 8, 'only the first removal is journaled');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(607, 7, jsonb_build_array(pg_temp.label(5002, 'Autre'))))$$,
  'P0002', 'TAKEOFF_SHAPES_SHAPE_NOT_FOUND', 'a removed shape is not relabelled');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(607, 7, jsonb_build_array(pg_temp.add(5002, kind => 'rectangle',
  box => '[0.5, 0.1, 0.9, 0.4]'))))$$, '23505', 'TAKEOFF_SHAPES_SHAPE_CONFLICT', 'nor posed again under its identity');
select is(pg_temp.edit(20, pg_temp.command(607, 7, jsonb_build_array(pg_temp.add(5003, 300, 'rectangle', '[0.5, 0.5, 0.7, 0.6]',
  'Zone carrelage')))) ->> 'revision', '8', 'a new shape is posed linked to a poste');
select is(pg_temp.edit(20, pg_temp.command(608, 8, jsonb_build_array(pg_temp.add(5003, 300, 'rectangle', '[0.50, 0.5, 0.7, 0.60]',
  'Zone carrelage')))) ->> 'revision', '9', 'the same add in a new command changes nothing');
select is(pg_temp.events(), 9, 'and journals nothing');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(609, 9, jsonb_build_array(pg_temp.add(5003, 300, 'circle',
  '[0.5, 0.5, 0.7, 0.6]', 'Zone carrelage'))))$$, '23505', 'TAKEOFF_SHAPES_SHAPE_CONFLICT',
  'another content under a live shape''s identity is refused');
select is(pg_temp.read(20, 100) #> '{pages,0,shapes}' @>
  jsonb_build_array(jsonb_build_object('id', pg_temp.f(5002))), false, 'the reader leaves the removed shape out');
reset role;
select results_eq($$select removed_by, removed_command_id is not null from public.takeoff_plan_shapes where id = pg_temp.f(5002)$$,
  $$values (pg_temp.f(1), true)$$, 'the removed shape stays, with who removed it and by which command');

-- 3. The refusals: nothing written.
select pg_temp.sign_in(1);
set local role service_role;
select throws_ok(format('select pg_temp.edit(20, %L::jsonb)', c.command), '22023', 'TAKEOFF_SHAPES_INVALID', c.why)
from (values
  (pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100, box => '[0.3, 0.1, 0.2, 0.2]'))), 'a box whose right is left of its left'),
  (pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100, box => '[0.1, 0.2, 0.2, 0.2]'))), 'a box without height'),
  (pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100, box => '[0, 0, 1.2, 0.5]'))), 'a box outside the page'),
  (pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100, box => '[0.1, 0.1, 0.2]'))), 'a box of three numbers'),
  (pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100, box => '["0.1", 0.1, 0.2, 0.2]'))), 'a box of strings'),
  (pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100, box => ('[0.1, 0.1, 0.2, 0.' || repeat('1', 31) || ']')::jsonb))),
    'a coordinate with more than 30 decimal places'),
  (pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100, kind => 'triangle'))), 'a kind of shape that does not exist'),
  (pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100, label => '   '))), 'a blank label'),
  (pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100, label => ' Regard'))), 'a label with surrounding blanks'),
  (pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100, label => repeat('é', 81)))), 'a label of 81 characters'),
  (pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100) - 'label')), 'an add that does not say its label'),
  (pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100) - 'item_id')), 'an add that does not say its poste'),
  (pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100) || '{"colour": "red"}')), 'a gesture with an unknown field'),
  (pg_temp.command(610, 9, jsonb_build_array(pg_temp.link(5000, 300) - 'item_id')), 'a link that does not say its poste'),
  (pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100), pg_temp.add(5100))), 'two adds of one identity'),
  (pg_temp.command(610, 9, jsonb_build_array(jsonb_build_object('type', 'move', 'id', pg_temp.f(5000)))), 'an unknown gesture'),
  (pg_temp.command(610, 9, '[]'::jsonb), 'a command without gesture'),
  (pg_temp.command(610, 9, (select jsonb_agg(pg_temp.label(5000, 'Regard ' || i)) from generate_series(1, 51) i)),
    'more than 50 gestures'),
  (pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100))) || '{"command_version": 2}', 'another command version'),
  (pg_temp.command(610, 0, jsonb_build_array(pg_temp.add(5100)), pg_temp.page(10)), 'a page the plan does not have'),
  (pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100)), jsonb_set(pg_temp.page(2), '{geometry,width}', '1000')),
    'a geometry whose size is not its box''s')
) c(command, why);
select throws_ok($$select pg_temp.edit(20, pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100)),
  pg_temp.page(2, sha => repeat('e', 64))))$$, 'P0002', 'TAKEOFF_SHAPES_PLAN_NOT_FOUND', 'bytes no reading of the affaire sealed');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100)), pg_temp.page(2, file => 102)))$$,
  'P0002', 'TAKEOFF_SHAPES_PLAN_NOT_FOUND', 'another copy than the one sealed');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(610, 0, jsonb_build_array(pg_temp.add(5100)), pg_temp.page(2, plan => 101,
  file => 101)))$$, 'P0002', 'TAKEOFF_SHAPES_PLAN_NOT_FOUND', 'a plan of another affaire');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100)), pg_temp.page(2, width => 1000)))$$,
  '22023', 'TAKEOFF_SHAPES_PAGE_GEOMETRY_CONFLICT', 'a geometry other than the page''s');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100, 310))))$$,
  'P0002', 'TAKEOFF_SHAPES_ITEM_NOT_FOUND', 'a poste of another affaire');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(610, 9, jsonb_build_array(pg_temp.link(5003, 9999))))$$,
  'P0002', 'TAKEOFF_SHAPES_ITEM_NOT_FOUND', 'a poste that does not exist');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100, 301))))$$,
  '55000', 'TAKEOFF_SHAPES_ITEM_REMOVED', 'no shape is posed on a poste removed from the list');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(610, 9, jsonb_build_array(pg_temp.link(5000, 301))))$$,
  '55000', 'TAKEOFF_SHAPES_ITEM_REMOVED', 'nor linked to it');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(610, 9, jsonb_build_array(pg_temp.link(5999, 300))))$$,
  'P0002', 'TAKEOFF_SHAPES_SHAPE_NOT_FOUND', 'a shape that does not exist');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(610, 9, jsonb_build_array(pg_temp.label(5000, 'Regard'),
  pg_temp.add(5100, 310))))$$, 'P0002', 'TAKEOFF_SHAPES_ITEM_NOT_FOUND', 'one refused gesture refuses the whole command');
reset role;
select is(pg_temp.state(2), 9, 'no refusal counted a revision');
select is(pg_temp.events(), 9, 'nor journaled anything');
select is((select label from public.takeoff_plan_shapes where id = pg_temp.f(5000)), null, 'nor changed a shape');
select is((select count(*)::integer from public.takeoff_count_pages where project_id = pg_temp.f(20)), 1,
  'nor registered a page');

-- 4. Frozen. A poste whose current reading on this plan was applied (302), or whose entered quantity on it was sent by
--    item (303), takes no shape.
select pg_temp.sign_in(1);
set local role service_role;
select throws_ok($$select pg_temp.edit(20, pg_temp.command(610, 9, jsonb_build_array(pg_temp.add(5100, 302))))$$,
  '55000', 'TAKEOFF_SHAPES_PLAN_SENT', 'a poste whose reading of this plan was sent to the estimate');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(610, 9, jsonb_build_array(pg_temp.link(5000, 303))))$$,
  '55000', 'TAKEOFF_SHAPES_PLAN_SENT', 'a poste whose entered quantity on this plan was sent by item');
reset role;
-- Then the quantity of poste 300, which shapes 5000 and 5003 mark, is sent by item.
set local session_replication_role = replica;
insert into public.takeoff_item_send_parts (tenant_id, project_id, version_id, target_id, receipt_id, job_id, item_id,
  plan_logical_id, kind, answer_id, answer_revision, entry_id, entry_revision, observation_ids, takeoff_item_ids, quantity, unit,
  unit_code, pages)
values (pg_temp.f(10), pg_temp.f(20), pg_temp.f(4000), pg_temp.f(4001), pg_temp.f(4002), pg_temp.f(1000), pg_temp.f(300),
  pg_temp.f(100), 'entered', pg_temp.f(2300), repeat('1', 64), pg_temp.f(4004), 1, '{}', '{}', 2, 'u', 'u', '{2}');
set local session_replication_role = origin;
select pg_temp.sign_in(1);
set local role service_role;
select throws_ok($$select pg_temp.edit(20, pg_temp.command(610, 9, jsonb_build_array(pg_temp.remove(5003))))$$,
  '55000', 'TAKEOFF_SHAPES_PLAN_SENT', 'a shape of a sent poste is not removed');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(610, 9, jsonb_build_array(pg_temp.link(5003, null))))$$,
  '55000', 'TAKEOFF_SHAPES_PLAN_SENT', 'nor unlinked');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(610, 9, jsonb_build_array(pg_temp.label(5000, 'Regard'))))$$,
  '55000', 'TAKEOFF_SHAPES_PLAN_SENT', 'nor relabelled');
select is(pg_temp.edit(20, pg_temp.command(610, 9, jsonb_build_array(pg_temp.label(5001, 'Regard à créer')))) ->> 'revision', '10',
  'a shape « à rattacher » on the same page still changes');
select is(pg_temp.read(20, 100) -> 'sent_item_ids',
  jsonb_build_array(pg_temp.f(300), pg_temp.f(302), pg_temp.f(303)), 'the reader names the sent poste with the others');
reset role;
-- The part is replaced by a later send: no longer live, the poste's shapes change again.
set local session_replication_role = replica;
update public.takeoff_item_send_parts set state = 'replaced', replaced_by_receipt_id = pg_temp.f(4005), replaced_at = now()
where item_id = pg_temp.f(300);
set local session_replication_role = origin;
select pg_temp.sign_in(1);
set local role service_role;
select is(pg_temp.edit(20, pg_temp.command(611, 10, jsonb_build_array(pg_temp.remove(5003)))) ->> 'revision', '11',
  'a part no longer live frees its poste''s shapes');
reset role;

-- 5. The limits: 300 live shapes on a page (6 commands of 50 on page 3).
select pg_temp.sign_in(1);
set local role service_role;
-- One command after the other (a volatile call sees the previous one's writes), each called once (materialized).
with posed as materialized (select pg_temp.edit(20, pg_temp.command(700 + b, b,
    (select jsonb_agg(pg_temp.add(10000 + b * 50 + i)) from generate_series(1, 50) i), pg_temp.page(3))) as r
  from generate_series(0, 5) b)
select is((select count(*)::integer from posed where r ->> 'outcome' = 'applied'), 6, '300 shapes are posed on a page');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(706, 6, jsonb_build_array(pg_temp.add(10400)), pg_temp.page(3)))$$,
  '22023', 'TAKEOFF_SHAPES_LIMIT_EXCEEDED', 'not one more');
select is(pg_temp.edit(20, pg_temp.command(706, 6, jsonb_build_array(pg_temp.add(10400), pg_temp.remove(10001)), pg_temp.page(3)))
  ->> 'revision', '7', 'one removed in the same command makes room');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(612, 11, jsonb_build_array(pg_temp.remove(10002))))$$,
  'P0002', 'TAKEOFF_SHAPES_SHAPE_NOT_FOUND', 'a shape of another page is not removed from this one');
reset role;
select is(pg_temp.state(2), 11, 'the pages'' revisions are their own');

-- 5b. The module, the active tenant and the list, decided by the database itself.
-- The module off for the tenant: nothing is written nor read, unless the server's default turns it on.
update public.feature_flags set enabled = false where tenant_id = pg_temp.f(10) and flag_key = 'TAKEOFF_MODULE_ENABLED';
select pg_temp.sign_in(1);
set local role service_role;
select throws_ok($$select pg_temp.edit(20, pg_temp.command(620, 11, jsonb_build_array(pg_temp.add(5200))))$$, '55000',
  'TAKEOFF_SHAPES_DISABLED', 'the module off, the owner poses no shape');
select is(pg_temp.read(20, 100), null, 'nor reads any');
select is(pg_temp.edit(20, pg_temp.command(620, 11, jsonb_build_array(pg_temp.add(5200))), true)
  ->> 'revision', '12', 'the server''s default turns it on');
reset role;
update public.feature_flags set enabled = true where tenant_id = pg_temp.f(10) and flag_key = 'TAKEOFF_MODULE_ENABLED';
-- A member of two tenants (the admin 4, also an admin of tenant 11) working in the other one: the shapes of tenant 10
-- are neither read nor written, by the reader, the writer or the table.
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at)
values (pg_temp.f(11), pg_temp.f(4), 'admin', false, '2021-01-01');
update public.tenant_memberships set is_default = false where user_id = pg_temp.f(4);
update public.tenant_memberships set is_default = true where user_id = pg_temp.f(4) and tenant_id = pg_temp.f(11);
select pg_temp.sign_in(4);
set local role service_role;
select is(pg_temp.tenant(), pg_temp.f(11), 'the admin works in tenant 11');
select is(pg_temp.read(20, 100), null,
  'tenant 10''s shapes are not read from tenant 11');
select throws_ok($$select pg_temp.edit(20, pg_temp.command(621, 12, jsonb_build_array(pg_temp.add(5201))))$$, '42501',
  'TAKEOFF_SHAPES_FORBIDDEN', 'nor written');
-- Nor in the name of tenant 10, which the admin no longer works in (a server that would give a stale tenant).
select is(public.read_takeoff_plan_shapes(pg_temp.f(10), pg_temp.actor(), pg_temp.f(20), pg_temp.f(100), pg_temp.digest(100),
  false), null, 'tenant 10''s shapes are not read in its name either');
select throws_ok($$select public.edit_takeoff_plan_shapes(pg_temp.f(10), pg_temp.actor(), pg_temp.f(20),
  pg_temp.command(621, 12, jsonb_build_array(pg_temp.add(5201))), false)$$, '42501', 'TAKEOFF_SHAPES_FORBIDDEN',
  'nor written in its name');
reset role;
update public.tenant_memberships set is_default = false where user_id = pg_temp.f(4);
update public.tenant_memberships set is_default = true where user_id = pg_temp.f(4) and tenant_id = pg_temp.f(10);
-- A gesture on a page registered names its copy: another file than the page's is refused, whatever the gesture.
select pg_temp.sign_in(1);
set local role service_role;
select throws_ok($$select pg_temp.edit(20, pg_temp.command(622, 12, jsonb_build_array(pg_temp.label(5200, 'Regard')),
  pg_temp.page(2, file => 102)))$$, 'P0002', 'TAKEOFF_SHAPES_PLAN_NOT_FOUND', 'a label sent with another file than the page''s');
reset role;
-- But a copy of the same bytes another reading of the affaire sealed (another file, another generation) is the same plan:
-- a gesture naming it on the page registered with the first copy is accepted (a new reading keeps the page's shapes).
set local session_replication_role = replica;
insert into public.takeoff_item_answers (id, tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id,
  plan_logical_id, plan_generation, plan_content_sha256, outcome, searched_pages, unreadable_pages, reasons, reason_code,
  observation_count, contribution_count, reading_revision, content_sha256)
values (pg_temp.f(2900), pg_temp.f(10), pg_temp.f(20), pg_temp.f(1000), pg_temp.f(3000), pg_temp.f(301), pg_temp.f(103),
  pg_temp.f(100), 'generation-fictive-2', pg_temp.digest(100), 'not_found', '{2}', '{}',
  '[{"code": "NOT_FOUND", "by": "model", "text": "Rien lu (fictif).", "chunk_id": null}]'::jsonb, 'NOT_FOUND', 0, 0, 1,
  repeat('c', 64));
set local session_replication_role = origin;
select pg_temp.sign_in(1);
set local role service_role;
select is(pg_temp.edit(20, pg_temp.command(624, 12, jsonb_build_array(pg_temp.label(5200, 'Regard')),
  pg_temp.page(2, file => 103, generation => 'generation-fictive-2'))) ->> 'revision', '13',
  'a label sent with another sealed copy of the same bytes is applied');
-- A label holds one line.
select throws_ok($$select pg_temp.edit(20, pg_temp.command(625, 13, jsonb_build_array(pg_temp.label(5200, E'Regard\nEU'))))$$,
  '22023', 'TAKEOFF_SHAPES_INVALID', 'a label of two lines is refused');
reset role;
-- A revision of the list accepted that leaves poste 300 out (its identity kept): it takes no new shape, and its shapes
-- are named among the removed postes.
set local session_replication_role = replica;
insert into public.takeoff_list_revisions (id, tenant_id, project_id, revision, cause, sources, item_count, content_sha256,
  gesture_sha256, intent_key, created_by)
values (pg_temp.f(3100), pg_temp.f(10), pg_temp.f(20), 2, 'proposal', '{}', 2, repeat('a', 64), repeat('b', 64), pg_temp.f(3101),
  pg_temp.f(1));
insert into public.takeoff_list_revision_entries (revision_id, tenant_id, project_id, item_id, position, source_key, label,
  origin_kind, origin)
select pg_temp.f(3100), pg_temp.f(10), pg_temp.f(20), pg_temp.f(i), i - 302, 'poste-' || i, 'Poste fictif ' || i, 'manual',
  '{"kind": "manual"}'::jsonb
from unnest(array[302, 303]) i;
set local session_replication_role = origin;
select pg_temp.sign_in(1);
set local role service_role;
select throws_ok($$select pg_temp.edit(20, pg_temp.command(623, 13, jsonb_build_array(pg_temp.link(5200, 300))))$$, '55000',
  'TAKEOFF_SHAPES_ITEM_REMOVED', 'a poste left out of the latest revision takes no shape');
select is(pg_temp.read(20, 100) -> 'removed_item_ids',
  jsonb_build_array(pg_temp.f(300)), 'and its shape is named among the removed postes (5001 was detached from 301)');
reset role;

-- 6. Direct writes are refused, to members and to the service role; what is written does not change.
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$update public.takeoff_plan_shapes set label = 'Direct' where id = pg_temp.f(5000)$$, '42501', null,
  'a member writes no shape directly');
reset role;
set local role service_role;
select throws_ok($$update public.takeoff_plan_shapes set label = 'Direct' where id = pg_temp.f(5000)$$, '42501',
  'TAKEOFF_SHAPES_WRITER_REQUIRED', 'the service role writes no shape directly');
select throws_ok($$delete from public.takeoff_plan_shape_events where project_id = pg_temp.f(20)$$, '42501',
  'TAKEOFF_SHAPES_WRITER_REQUIRED', 'nor deletes the journal');
reset role;
select throws_ok($$update public.takeoff_plan_shapes set kind = 'rectangle' where id = pg_temp.f(5000)$$, '42501',
  'TAKEOFF_SHAPES_IMMUTABLE', 'a shape''s kind never changes');
select throws_ok($$update public.takeoff_plan_shapes set box = '{0.1,0.1,0.3,0.3}' where id = pg_temp.f(5000)$$, '42501',
  'TAKEOFF_SHAPES_IMMUTABLE', 'nor its box');
select throws_ok($$update public.takeoff_plan_shapes set label = 'Autre' where id = pg_temp.f(5003)$$, '42501',
  'TAKEOFF_SHAPES_IMMUTABLE', 'a removed shape never changes again');
select lives_ok($$update public.takeoff_plan_shapes set item_id = null where id = pg_temp.f(5003)$$,
  'but for its poste, which a deleted poste takes away');
select throws_ok($$update public.takeoff_plan_shape_events set actor_id = pg_temp.f(4) where project_id = pg_temp.f(20)$$, '42501',
  'TAKEOFF_SHAPES_IMMUTABLE', 'the journal never changes');
select throws_ok($$update public.takeoff_plan_shape_commands set gesture_count = 2 where project_id = pg_temp.f(20)$$, '42501',
  'TAKEOFF_SHAPES_IMMUTABLE', 'nor the commands');

-- The test-data purge deletes an affaire with shapes, states, commands and journal (the cascade runs past the
-- direct-write refusal as the tables' owner; its postes unlink their shapes on the way).
insert into private.test_data_tenants (tenant_id, label, retention_days) values (pg_temp.f(10), 'Formes sur plan (fictif)', 1);
set local session_replication_role = replica;
update public.estimate_projects set created_at = now() - interval '10 days', updated_at = now() - interval '10 days'
where id = pg_temp.f(20);
set local session_replication_role = origin;
create temp table shaped_pages as select id from public.takeoff_count_pages where project_id = pg_temp.f(20);
set local role service_role;
select results_eq($$select project_id, outcome from public.purge_test_tenant_drafts(false, 50)$$,
  $$values (pg_temp.f(20), 'deleted'::text)$$, 'the purge deletes the stale affaire');
reset role;
select results_eq($$select (select count(*)::integer from public.takeoff_plan_shapes where project_id = pg_temp.f(20)),
  (select count(*)::integer from public.takeoff_plan_shape_page_states where project_id = pg_temp.f(20)),
  (select count(*)::integer from public.takeoff_plan_shape_commands where project_id = pg_temp.f(20)),
  (select count(*)::integer from public.takeoff_plan_shape_events where project_id = pg_temp.f(20)),
  (select count(*)::integer from public.takeoff_count_pages where id in (select id from shaped_pages))$$,
  $$values (0, 0, 0, 0, 0)$$, 'and everything of its shapes with it');

select * from finish();
rollback;
