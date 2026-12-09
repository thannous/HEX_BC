-- The vertical part of a poste (lot 2c, migration …_takeoff_item_vertical_parts.sql): the table of parts and its journal,
-- their rights, and the one writer the application server calls with the actor of the session.
-- 1. Objects and grants: members only read (in the company they work in now), nobody writes directly, the writer is the
--    service role's.
-- 2. Rights of the explicit actor: a member of two companies writes only in the one active; a third party, an engineer
--    who does not own the affaire, a viewer, a suspended company, an archived affaire are refused; a poste or a gaine of
--    another affaire too.
-- 3. Identity and replays: set, update, withdraw, set again keep one row and one id, with revisions that only grow; a
--    command received answers its first result even after the rubric changed; the same intent with another content or
--    another author is a conflict; a gaine without label, renamed (its label compared by none: a snapshot), removed and
--    its number reused.
-- 4. What a set requires under lock: the generations named, the poste's unit, no total typed for the whole affaire;
--    what a withdrawal does not require. A stale refusal says in its detail which fact moved: the rubric or the poste.
-- 5. The automatic DPGF proposal is refused on a poste holding an active part, offered again once it is withdrawn.
-- Isolation justified: the rights of an explicit actor, the compare-and-set under the review's key and the replay of a
-- receipt are the database's own guarantees; the two-session cases are in takeoff-item-vertical-parts-race.test.sql. The
-- poste's screen is covered by e2e/army/takeoff/poste-vertical-links.e2e.ts. All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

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
create function pg_temp.stored(item integer) returns public.takeoff_item_vertical_parts language sql stable as $$
  select * from public.takeoff_item_vertical_parts where item_id = pg_temp.f(item)
$$;
create function pg_temp.events(item integer) returns bigint language sql stable as $$
  select count(*) from public.takeoff_item_vertical_part_events where item_id = pg_temp.f(item)
$$;
-- What a stale refusal says moved (its detail), null when the command is written or refused otherwise.
create function pg_temp.stale_cause(command jsonb) returns text language plpgsql as $$
declare
  cause text;
begin
  perform pg_temp.write(1, command);
  return null;
exception when sqlstate '40001' then
  get stacked diagnostics cause = pg_exception_detail;
  return coalesce(cause, '(none)');
end;
$$;

-- 1. Objects and grants.
select table_privs_are('public', relation, 'authenticated', array['SELECT'], relation || ': members only read')
from unnest(array['takeoff_item_vertical_parts', 'takeoff_item_vertical_part_events']) as relation;
select table_privs_are('public', relation, 'anon', array[]::text[], relation || ': anonymous clients see nothing')
from unnest(array['takeoff_item_vertical_parts', 'takeoff_item_vertical_part_events']) as relation;
select table_privs_are('public', relation, 'service_role', array['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  relation || ': the service role keeps its table rights, never truncate')
from unnest(array['takeoff_item_vertical_parts', 'takeoff_item_vertical_part_events']) as relation;
select ok((select relrowsecurity from pg_class where oid = format('public.%I', relation)::regclass), relation || ': row level security')
from unnest(array['takeoff_item_vertical_parts', 'takeoff_item_vertical_part_events']) as relation;
select is(has_function_privilege(role_, 'public.set_takeoff_item_vertical_part(uuid, uuid, uuid, jsonb)', 'EXECUTE'), allowed,
  format('the writer: %s %s', role_, case when allowed then 'calls it' else 'cannot' end))
from (values ('service_role', true), ('authenticated', false), ('anon', false)) as v(role_, allowed);
select is(has_function_privilege('service_role', fn, 'EXECUTE'), false, fn || ': private')
from unnest(array['private.takeoff_item_actor_writer(uuid, uuid, uuid)', 'private.takeoff_item_vertical_part_lines_ok(jsonb)',
  'private.takeoff_item_vertical_part_command_ok(jsonb)']) as fn;

-- 2. Rights. Member 1 works in A: a part in A is written, one in B is refused.
set local role service_role;
select is((pg_temp.write(1, pg_temp.cmd('set', 501, 300, 0, pg_temp.part())) ->> 'revision')::integer, 1,
  'the owner writes a part in the company they work in');
select throws_ok($$select pg_temp.write(1, pg_temp.cmd('set', 502, 330, 0, pg_temp.part(project => 21)), 11, 21)$$,
  '42501', 'TAKEOFF_VERTICAL_PART_FORBIDDEN', 'not in the other company of the same member');
reset role;
select pg_temp.sign_in(1);
set local role authenticated;
select is((select count(*) from public.takeoff_item_vertical_parts)::integer, 1, 'member 1 reads the part of A');
select is((select count(*) from public.takeoff_item_vertical_part_events)::integer, 1, 'and its event');
reset role;
-- Then B becomes the company member 1 works in: the reverse.
update public.tenant_memberships set is_default = false where user_id = pg_temp.f(1);
update public.tenant_memberships set is_default = true where user_id = pg_temp.f(1) and tenant_id = pg_temp.f(11);
set local role service_role;
select is((pg_temp.write(1, pg_temp.cmd('set', 503, 330, 0, pg_temp.part(project => 21)), 11, 21) ->> 'revision')::integer, 1,
  'once B is chosen, member 1 writes there');
select throws_ok($$select pg_temp.write(1, pg_temp.cmd('set', 504, 302, 0, pg_temp.part()))$$, '42501',
  'TAKEOFF_VERTICAL_PART_FORBIDDEN', 'and no longer in A');
reset role;
select pg_temp.sign_in(1);
set local role authenticated;
select is((select array_agg(item_id) from public.takeoff_item_vertical_parts), array[pg_temp.f(330)],
  'member 1 reads only the part of B now');
reset role;
update public.tenant_memberships set is_default = false where user_id = pg_temp.f(1);
update public.tenant_memberships set is_default = true where user_id = pg_temp.f(1) and tenant_id = pg_temp.f(10);

set local role service_role;
select throws_ok($$select pg_temp.write(4, pg_temp.cmd('set', 505, 302, 0, pg_temp.part()))$$, '42501',
  'TAKEOFF_VERTICAL_PART_FORBIDDEN', 'an administrator of another company is refused');
select throws_ok($$select pg_temp.write(2, pg_temp.cmd('set', 506, 302, 0, pg_temp.part()))$$, '42501',
  'TAKEOFF_VERTICAL_PART_FORBIDDEN', 'an engineer who does not own the affaire is refused');
select throws_ok($$select pg_temp.write(3, pg_temp.cmd('set', 507, 302, 0, pg_temp.part()))$$, '42501',
  'TAKEOFF_VERTICAL_PART_FORBIDDEN', 'a viewer is refused');
select throws_ok($$select pg_temp.write(9, pg_temp.cmd('set', 508, 302, 0, pg_temp.part()))$$, '42501',
  'TAKEOFF_VERTICAL_PART_FORBIDDEN', 'someone who is no member is refused');
reset role;
update public.tenants set is_active = false where id = pg_temp.f(10);
set local role service_role;
select throws_ok($$select pg_temp.write(1, pg_temp.cmd('set', 509, 302, 0, pg_temp.part()))$$, '42501',
  'TAKEOFF_VERTICAL_PART_FORBIDDEN', 'a suspended company is refused');
reset role;
update public.tenants set is_active = true where id = pg_temp.f(10);
update public.estimate_projects set is_archived = true where id = pg_temp.f(20);
set local role service_role;
select throws_ok($$select pg_temp.write(1, pg_temp.cmd('set', 510, 302, 0, pg_temp.part()))$$, '42501',
  'TAKEOFF_VERTICAL_PART_FORBIDDEN', 'an archived affaire is refused');
reset role;
update public.estimate_projects set is_archived = false where id = pg_temp.f(20);
set local role service_role;
select throws_ok($$select pg_temp.write(1, pg_temp.cmd('set', 511, 320, 0, pg_temp.part()))$$, 'P0002',
  'TAKEOFF_VERTICAL_PART_NOT_FOUND', 'a poste of another affaire is not in this one');
select throws_ok($$select pg_temp.write(1, pg_temp.cmd('set', 512, 302, 0, pg_temp.part(scope => pg_temp.gaine(402, 1, null))))$$,
  '40001', 'TAKEOFF_VERTICAL_PART_STALE', 'a gaine of another affaire is refused');
select is((pg_temp.write(5, pg_temp.cmd('set', 513, 302, 0, pg_temp.part(quantity => 12.5))) ->> 'set_by')::uuid, pg_temp.f(5),
  'an administrator of the company writes, in their own name');

-- Nobody writes the tables directly: not the service role (the writer's checks), not a member.
select throws_ok($$insert into public.takeoff_item_vertical_parts (tenant_id, project_id, item_id, active, revision, measure,
  quantity, unit, scope_kind, lines, verticals_count, left_out_count, register_revision, stack_revision, list_revision, set_by, set_at)
  values (pg_temp.f(10), pg_temp.f(20), pg_temp.f(301), true, 1, 'slabs', 104, 'u', 'all', pg_temp.lines(), 1, 0, 3, 2, 1,
  pg_temp.f(1), now())$$, '42501', 'TAKEOFF_VERTICAL_PART_WRITER_REQUIRED', 'the service role cannot insert a part');
select throws_ok($$update public.takeoff_item_vertical_parts set quantity = 1$$, '42501', 'TAKEOFF_VERTICAL_PART_WRITER_REQUIRED',
  'nor change one');
select throws_ok($$delete from public.takeoff_item_vertical_part_events$$, '42501', 'TAKEOFF_VERTICAL_PART_WRITER_REQUIRED',
  'nor delete the journal');
select throws_ok($$truncate public.takeoff_item_vertical_parts$$, '42501', null, 'nor truncate');
reset role;
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$update public.takeoff_item_vertical_parts set quantity = 1$$, '42501', null, 'a member cannot write a part');
select throws_ok($$select public.set_takeoff_item_vertical_part(pg_temp.f(10), pg_temp.f(20), pg_temp.f(1),
  pg_temp.cmd('set', 514, 301, 0, pg_temp.part(104, 'u', 'slabs')))$$, '42501', null, 'nor call the writer');
reset role;

-- 3. Identity and replays, on poste 300 (set by command 501 at revision 1).
set local role service_role;
create temp table first_part as select pg_temp.stored(300) as part;
select is((pg_temp.write(1, pg_temp.cmd('set', 521, 300, 1, pg_temp.part(361.9))) ->> 'action'), 'updated', 'an update');
select is((pg_temp.stored(300)).id, (select (part).id from first_part), 'keeps the id');
select is((pg_temp.write(1, pg_temp.cmd('withdraw', 522, 300, 2)) ->> 'action'), 'withdrawn', 'a withdrawal');
select ok(not (pg_temp.stored(300)).active and (pg_temp.stored(300)).revision = 3 and (pg_temp.stored(300)).quantity = 361.9,
  'keeps the row and its last content, one revision on');
select is((select before ->> 'quantity' from public.takeoff_item_vertical_part_events where intent_key = pg_temp.f(522)), '361.9',
  'its event still holds the quantity withdrawn');
select throws_ok($$select pg_temp.write(1, pg_temp.cmd('withdraw', 523, 300, 3))$$, '40001', 'TAKEOFF_VERTICAL_PART_STALE',
  'a part withdrawn is not withdrawn twice');
select is(pg_temp.stale_cause(pg_temp.cmd('withdraw', 523, 300, 3)), 'poste', 'the poste moved, not the rubric');
select is((pg_temp.write(1, pg_temp.cmd('set', 524, 300, 3, pg_temp.part(352.4))) ->> 'action'), 'set', 'added again');
select ok((pg_temp.stored(300)).id = (select (part).id from first_part) and (pg_temp.stored(300)).revision = 4
  and (pg_temp.stored(300)).active, 'on the same row, revision 4');
select is((select array_agg(revision order by id) from public.takeoff_item_vertical_part_events where item_id = pg_temp.f(300)),
  array[1, 2, 3, 4], 'one event per revision, strictly increasing');
select is((select array_agg(action order by id) from public.takeoff_item_vertical_part_events where item_id = pg_temp.f(300)),
  array['set', 'updated', 'withdrawn', 'set'], 'added, updated, withdrawn, added');
select throws_ok($$select pg_temp.write(1, pg_temp.cmd('set', 525, 300, 0, pg_temp.part()))$$, '40001',
  'TAKEOFF_VERTICAL_PART_STALE', '« never created » is not the revision of a part withdrawn');

-- The receipt answers first: after the rubric changed, command 501 again gives its first result and writes nothing.
reset role;
update public.takeoff_vertical_registers set revision = 4 where project_id = pg_temp.f(20);
set local role service_role;
select is(pg_temp.write(1, pg_temp.cmd('set', 501, 300, 0, pg_temp.part(reg => 3, stack => 2, list => 1))) - 'replayed',
  (select after || jsonb_build_object('action', 'set') from public.takeoff_item_vertical_part_events where intent_key = pg_temp.f(501)),
  'a command received answers its first result, the rubric changed since');
select is(pg_temp.events(300), 4::bigint, 'and writes no event');
select throws_ok($$select pg_temp.write(1, pg_temp.cmd('set', 501, 300, 0, pg_temp.part(353, reg => 3, stack => 2, list => 1)))$$,
  '23505', 'TAKEOFF_VERTICAL_PART_INTENT_CONFLICT', 'the same intent with another content is a conflict');
select throws_ok($$select pg_temp.write(5, pg_temp.cmd('set', 501, 300, 0, pg_temp.part(reg => 3, stack => 2, list => 1)))$$,
  '23505', 'TAKEOFF_VERTICAL_PART_INTENT_CONFLICT', 'so is the same command by another author');

-- Gaines. A gaine without label is valid.
select is((pg_temp.write(1, pg_temp.cmd('set', 531, 301, 0, pg_temp.part(104, 'u', 'slabs', pg_temp.gaine(401, 2, null))))
  ->> 'shaft_number')::integer, 2, 'a gaine without label');
-- Renamed (the rubric's generation moves with it): read before, the part is refused for its generation; read again, it
-- is written. The label is compared by none: stored with a double space, it is the same gaine, by its id and number,
-- and the part keeps the label the server read as its snapshot.
reset role;
update public.takeoff_vertical_shafts set label = 'Palier  renommé' where id = pg_temp.f(400);
update public.takeoff_vertical_registers set revision = 5 where project_id = pg_temp.f(20);
set local role service_role;
select throws_ok($$select pg_temp.write(1, pg_temp.cmd('set', 532, 302, 1, pg_temp.part(scope => pg_temp.gaine(400, 1, 'Palier fictif'), reg => 4)))$$,
  '40001', 'TAKEOFF_VERTICAL_PART_STALE', 'a gaine renamed since the read is refused: the rubric moved');
select is((pg_temp.write(1, pg_temp.cmd('set', 533, 302, 1, pg_temp.part(scope => pg_temp.gaine(400, 1, 'Palier renommé'))))
  ->> 'shaft_label'), 'Palier renommé', 'read again, it is written, its label as the server read it (a double space is no other gaine)');
-- Removed, its number taken by a new gaine: the stored part still names the gaine it was computed in.
reset role;
delete from public.takeoff_vertical_shafts where id = pg_temp.f(401);
insert into public.takeoff_vertical_shafts (id, tenant_id, project_id, number, label) values (pg_temp.f(403), pg_temp.f(10), pg_temp.f(20), 2, null);
update public.takeoff_vertical_registers set revision = 6 where project_id = pg_temp.f(20);
set local role service_role;
select ok((pg_temp.stored(301)).shaft_id = pg_temp.f(401) and (pg_temp.stored(301)).shaft_number = 2,
  'the part keeps the gaine it was computed in, its id and number');
select throws_ok($$select pg_temp.write(1, pg_temp.cmd('set', 534, 301, 1, pg_temp.part(104, 'u', 'slabs', pg_temp.gaine(401, 2, null))))$$,
  '40001', 'TAKEOFF_VERTICAL_PART_STALE', 'the gaine removed is no longer named');
select is(pg_temp.stale_cause(pg_temp.cmd('set', 534, 301, 1, pg_temp.part(104, 'u', 'slabs', pg_temp.gaine(401, 2, null)))),
  'rubric', 'the rubric moved');
select throws_ok($$select pg_temp.write(1, pg_temp.cmd('set', 536, 301, 1, pg_temp.part(104, 'u', 'slabs', pg_temp.gaine(403, 3, null))))$$,
  '40001', 'TAKEOFF_VERTICAL_PART_STALE', 'a gaine named by its id with another number is refused');
select is((pg_temp.write(1, pg_temp.cmd('set', 535, 301, 1, pg_temp.part(96, 'u', 'slabs', pg_temp.gaine(403, 2, null))))
  ->> 'shaft_id')::uuid, pg_temp.f(403), 'the new gaine of that number is another one');

-- 4. What a set requires under lock: every generation named and the poste's unit.
select throws_ok($$select pg_temp.write(1, pg_temp.cmd('set', 541, 300, 4, pg_temp.part(reg => 5)))$$, '40001',
  'TAKEOFF_VERTICAL_PART_STALE', 'another rubric generation');
select throws_ok($$select pg_temp.write(1, pg_temp.cmd('set', 542, 300, 4, pg_temp.part(stack => 1)))$$, '40001',
  'TAKEOFF_VERTICAL_PART_STALE', 'another stack generation');
select throws_ok($$select pg_temp.write(1, pg_temp.cmd('set', 543, 300, 4, pg_temp.part(list => 2)))$$, '40001',
  'TAKEOFF_VERTICAL_PART_STALE', 'another list revision');
select throws_ok($$select pg_temp.write(1, pg_temp.cmd('set', 544, 300, 4, pg_temp.part(unit => 'm')))$$, '40001',
  'TAKEOFF_VERTICAL_PART_STALE', 'another unit than the poste''s');
select throws_ok($$select pg_temp.write(1, pg_temp.cmd('set', 545, 300, 3, pg_temp.part()))$$, '40001',
  'TAKEOFF_VERTICAL_PART_STALE', 'another revision of the part');
-- Which fact moved, in the refusal's detail: the rubric's generations, or the poste (its list revision, its unit, its part).
select is(pg_temp.stale_cause(c), cause, 'the stale refusal names what moved: ' || label)
from (values
  ('another rubric generation', pg_temp.cmd('set', 541, 300, 4, pg_temp.part(reg => 5)), 'rubric'),
  ('another stack generation', pg_temp.cmd('set', 542, 300, 4, pg_temp.part(stack => 1)), 'rubric'),
  ('another list revision', pg_temp.cmd('set', 543, 300, 4, pg_temp.part(list => 2)), 'poste'),
  ('another unit than the poste''s', pg_temp.cmd('set', 544, 300, 4, pg_temp.part(unit => 'm')), 'poste'),
  ('another revision of the part', pg_temp.cmd('set', 545, 300, 3, pg_temp.part()), 'poste')
) as v(label, c, cause);
-- A total typed for the whole affaire (an hypothesis not included counts as one): no part added under it, a withdrawal
-- still possible.
reset role;
set local session_replication_role = replica;
insert into public.takeoff_item_entries (tenant_id, project_id, item_id, plan_logical_id, quantity, unit, category, note, included,
  revision, actor_id, entered_at, command_id)
values (pg_temp.f(10), pg_temp.f(20), pg_temp.f(302), null, 40, 'ml', 'hypothesis', 'Hypothèse fictive pour toute l''affaire',
  false, 1, pg_temp.f(1), now(), pg_temp.f(590));
set local session_replication_role = origin;
set local role service_role;
select throws_ok($$select pg_temp.write(1, pg_temp.cmd('set', 546, 302, 2, pg_temp.part()))$$, '55000',
  'TAKEOFF_VERTICAL_PART_WHOLE_ENTRY', 'no part under a total typed for the whole affaire');
select is((pg_temp.write(1, pg_temp.cmd('withdraw', 547, 302, 2)) ->> 'active')::boolean, false,
  'a part it hides is still withdrawn');

-- Malformed commands, refused before anything is read.
select throws_ok(format('select pg_temp.write(1, %L::jsonb)', c), '22023', 'TAKEOFF_VERTICAL_PART_INVALID', 'malformed: ' || label)
from (values
  ('lines out of order', pg_temp.cmd('set', 551, 300, 4, pg_temp.part(lines => '[{"nature":"EV","material_key":"pvc","diameter_key":"ø:100","material":"PVC","diameter":"Ø100"},{"nature":"EU","material_key":"pvc","diameter_key":"ø:100","material":"PVC","diameter":"Ø100"}]'))),
  ('a line twice', pg_temp.cmd('set', 552, 300, 4, pg_temp.part(lines => '[{"nature":"EU","material_key":"pvc","diameter_key":"ø:100","material":"PVC","diameter":"Ø100"},{"nature":"EU","material_key":"pvc","diameter_key":"ø:100","material":"pvc","diameter":"Ø 100"}]'))),
  ('a material named under « not given »', pg_temp.cmd('set', 553, 300, 4, pg_temp.part(lines => '[{"nature":"EU","material_key":"","diameter_key":"ø:100","material":"PVC","diameter":"Ø100"}]'))),
  ('a material key without its spelling', pg_temp.cmd('set', 554, 300, 4, pg_temp.part(lines => '[{"nature":"EU","material_key":"pvc","diameter_key":"","material":null,"diameter":""}]'))),
  ('a key too many in a line', pg_temp.cmd('set', 555, 300, 4, pg_temp.part(lines => '[{"nature":"EU","material_key":"","diameter_key":"","material":null,"diameter":null,"x":1}]'))),
  ('no line', pg_temp.cmd('set', 556, 300, 4, pg_temp.part(lines => '[]'))),
  ('a nature in lower case', pg_temp.cmd('set', 557, 300, 4, pg_temp.part(lines => '[{"nature":"eu","material_key":"","diameter_key":"","material":null,"diameter":null}]'))),
  ('four decimals', pg_temp.cmd('set', 558, 300, 4, pg_temp.part(352.4001))),
  ('half a slab', pg_temp.cmd('set', 559, 301, 2, pg_temp.part(104.5, 'u', 'slabs'))),
  ('nothing', pg_temp.cmd('set', 560, 300, 4, pg_temp.part(0))),
  ('a gaine outside a gaine scope', pg_temp.cmd('set', 561, 300, 4, pg_temp.part(scope => '{"scope_kind":"all","shaft_id":null,"shaft_number":1,"shaft_label":null}'))),
  ('a set without its part', pg_temp.cmd('set', 562, 300, 4)),
  ('a withdrawal with a part', pg_temp.cmd('withdraw', 563, 300, 4, pg_temp.part())),
  ('another gesture', pg_temp.cmd('replace', 564, 300, 4, pg_temp.part())),
  ('a key too many', pg_temp.cmd('withdraw', 565, 300, 4) || '{"note":"x"}')
) as v(label, c);
select is(pg_temp.events(300), 4::bigint, 'nothing refused was journaled');
reset role;

-- Lines keep « DN 100 », « Ø100 » and « 100 » apart, and « not given » apart from any text.
select ok(private.takeoff_item_vertical_part_lines_ok(('[' ||
  '{"nature":"EU","material_key":"","diameter_key":"","material":null,"diameter":null},' ||
  '{"nature":"EU","material_key":"pvc","diameter_key":"100","material":"PVC","diameter":"100"},' ||
  '{"nature":"EU","material_key":"pvc","diameter_key":"dn:100","material":"PVC","diameter":"DN 100"},' ||
  '{"nature":"EU","material_key":"pvc","diameter_key":"ø:100","material":"PVC","diameter":"Ø100"}]')::jsonb),
  'three diameter families and « not given » are four lines');

-- 5. The automatic DPGF proposal (« poste sans quantité ») is refused on a poste holding an active part.
create function pg_temp.proposal(key integer) returns jsonb language sql immutable as $$
  select jsonb_build_object('command_version', 1, 'intent_key', pg_temp.f(key), 'gesture', 'enter_quantity',
    'scope', '{"kind":"affaire"}'::jsonb,
    'targets', jsonb_build_array(jsonb_build_object('item_id', pg_temp.f(303), 'entry_revision', 0, 'answers', '[]'::jsonb)),
    'apply', jsonb_build_array(pg_temp.f(303)), 'skipped', '[]'::jsonb,
    'values', jsonb_build_array(jsonb_build_object('item_id', pg_temp.f(303), 'quantity', 12, 'unit', 'ml')),
    'entry', jsonb_build_object('category', 'dpgf_cctp', 'note', 'Source DPGF · 1.1'),
    'dpgf_proposal', jsonb_build_object('quantity', 12, 'unit', 'ml', 'reference', '1.1'))
$$;
select pg_temp.sign_in(1);
set local role authenticated;
select lives_ok($$select public.review_takeoff_items(pg_temp.f(10), pg_temp.f(20), pg_temp.proposal(571))$$,
  'without a part, the proposal reaches the review command');
reset role;
set local role service_role;
select is((pg_temp.write(1, pg_temp.cmd('set', 572, 303, 0, pg_temp.part(2))) ->> 'active')::boolean, true, 'a part on the DPGF poste');
reset role;
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select public.review_takeoff_items(pg_temp.f(10), pg_temp.f(20), pg_temp.proposal(573))$$, '40001',
  'TAKEOFF_DPGF_REFERENCE_CHANGED', 'with an active part, the poste is no longer « sans quantité »');
reset role;
set local role service_role;
select is((pg_temp.write(1, pg_temp.cmd('withdraw', 574, 303, 1)) ->> 'active')::boolean, false, 'the part withdrawn');
reset role;
select pg_temp.sign_in(1);
set local role authenticated;
select lives_ok($$select public.review_takeoff_items(pg_temp.f(10), pg_temp.f(20), pg_temp.proposal(575))$$,
  'withdrawn, the part adds nothing: the proposal reaches the review command again');
reset role;

-- Cascades: an affaire deleted takes its postes' parts and their journal.
set local role service_role;
select is((pg_temp.write(1, pg_temp.cmd('set', 581, 320, 0, pg_temp.part(project => 22)), 10, 22) ->> 'revision')::integer, 1,
  'a part in affaire 22');
reset role;
delete from public.estimate_projects where id = pg_temp.f(22);
select is((select count(*) from public.takeoff_item_vertical_parts where project_id = pg_temp.f(22))::integer, 0,
  'the affaire deleted, its parts go');
select is((select count(*) from public.takeoff_item_vertical_part_events where project_id = pg_temp.f(22))::integer, 0,
  'and their events');

select * from finish();
rollback;
