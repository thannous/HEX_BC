-- The vertical part of a poste (lot 2c, migration …_takeoff_item_vertical_parts.sql) between two sessions: the writer
-- waits on the review's key, the list's key, the stack's and the rubric's rows, then judges what is committed.
-- 1. Two confirmations on one revision of the part: one succeeds, the other is stale; one event.
-- 2. A rubric save, a stack save, a new list revision (the poste's unit changed) committed between the server's
--    computation and the write: the write waits for it, then is stale.
-- 3. A total typed for the whole affaire and a vertical part, in both orders: whichever holds the review's key first
--    goes first; the part is refused under a whole-affaire total, a total typed after the part is written. No deadlock.
-- Isolation justified: two writers interleave only across two sessions, which no journey drives deterministically.
-- All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
create extension if not exists dblink with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create temp table vertical_race_connection as select format('host=%s port=%s dbname=%s user=postgres password=postgres',
  trim(split_part(current_setting('unix_socket_directories'), ',', 1)), current_setting('port'), current_database()) as connection;
select is(extensions.dblink_connect(session.name, (select connection from vertical_race_connection)), 'OK', format('%s connected', session.name))
from (values ('vp_setup'), ('vp_a'), ('vp_b')) as session(name);

-- One engineer who owns one affaire; its list (two postes in ml), its stack and its rubric, each at generation 1.
select is(extensions.dblink_exec('vp_setup', $setup$
begin;
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data, raw_user_meta_data,
  created_at, updated_at, confirmation_token, email_change, email_change_token_new, recovery_token)
values ('00000000-0000-0000-0000-000000000000', 'd5c30000-0000-4000-8000-000000000001', 'authenticated', 'authenticated',
  'vertical-part-race@example.test', '', now(), '{}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', '');
update public.tenant_memberships set role = 'engineer'::public.tenant_role where user_id = 'd5c30000-0000-4000-8000-000000000001';
insert into public.estimate_projects (id, tenant_id, user_id, name, is_archived)
select 'd5c30000-0000-4000-8000-000000000020', m.tenant_id, m.user_id, 'Course de liaisons verticales (fictif)', false
from public.tenant_memberships m where m.user_id = 'd5c30000-0000-4000-8000-000000000001' and m.is_default;
set local session_replication_role = replica;
insert into public.takeoff_list_items (id, tenant_id, project_id, origin_kind, created_in_revision, created_by)
select item.id, m.tenant_id, 'd5c30000-0000-4000-8000-000000000020', 'manual', 1, m.user_id
from public.tenant_memberships m cross join (values ('d5c30000-0000-4000-8000-000000000300'::uuid),
  ('d5c30000-0000-4000-8000-000000000301'::uuid)) as item(id)
where m.user_id = 'd5c30000-0000-4000-8000-000000000001' and m.is_default;
insert into public.takeoff_list_revisions (id, tenant_id, project_id, revision, cause, sources, item_count, content_sha256,
  gesture_sha256, intent_key, created_by)
select 'd5c30000-0000-4000-8000-000000000310', m.tenant_id, 'd5c30000-0000-4000-8000-000000000020', 1, 'item_added', '{}', 2,
  repeat('1', 64), repeat('a', 64), 'd5c30000-0000-4000-8000-000000000311', m.user_id
from public.tenant_memberships m where m.user_id = 'd5c30000-0000-4000-8000-000000000001' and m.is_default;
insert into public.takeoff_list_revision_entries (revision_id, tenant_id, project_id, item_id, position, source_key, label,
  expected_unit, origin_kind, origin)
select 'd5c30000-0000-4000-8000-000000000310', m.tenant_id, 'd5c30000-0000-4000-8000-000000000020', item.id, item.position,
  item.source_key, item.label, 'ml', 'manual', '{"kind":"manual"}'
from public.tenant_memberships m cross join (values ('d5c30000-0000-4000-8000-000000000300'::uuid, 0, 'manual:chute', 'Chute EU (fictive)'),
  ('d5c30000-0000-4000-8000-000000000301'::uuid, 1, 'manual:colonne', 'Colonne EV (fictive)')) as item(id, position, source_key, label)
where m.user_id = 'd5c30000-0000-4000-8000-000000000001' and m.is_default;
set local session_replication_role = origin;
insert into public.takeoff_level_stacks (tenant_id, project_id, revision, created_by, updated_by)
select m.tenant_id, 'd5c30000-0000-4000-8000-000000000020', 1, m.user_id, m.user_id
from public.tenant_memberships m where m.user_id = 'd5c30000-0000-4000-8000-000000000001' and m.is_default;
insert into public.takeoff_vertical_registers (tenant_id, project_id, revision, created_by, updated_by)
select m.tenant_id, 'd5c30000-0000-4000-8000-000000000020', 1, m.user_id, m.user_id
from public.tenant_memberships m where m.user_id = 'd5c30000-0000-4000-8000-000000000001' and m.is_default;
commit;
$setup$), 'COMMIT', 'fixtures committed');

create temp table race_scope as select m.tenant_id as tenant, 'd5c30000-0000-4000-8000-000000000020'::uuid as project,
  'd5c30000-0000-4000-8000-000000000001'::uuid as actor
from public.tenant_memberships m where m.user_id = 'd5c30000-0000-4000-8000-000000000001' and m.is_default;
create temp table race_pids(label text primary key, pid integer);
insert into race_pids
select session.name, (select backend.pid from extensions.dblink(session.name, 'select pg_backend_pid()') as backend(pid integer))
from (values ('vp_setup'), ('vp_a'), ('vp_b')) as session(name);
select is(extensions.dblink_exec(session.name, 'set role service_role'), 'SET', format('%s acts as the server', session.name))
from (values ('vp_a'), ('vp_b')) as session(name);

-- The writer's call, as the server sends it.
create function pg_temp.call(key integer, item integer, expected integer, quantity numeric, reg integer, stack integer,
  list integer, unit text default 'ml') returns text language sql stable as $$
  select format('select public.set_takeoff_item_vertical_part(%L, %L, %L, %L::jsonb)::text', s.tenant, s.project, s.actor,
    jsonb_build_object('intent_key', ('d5c30000-0000-4000-8000-' || lpad(key::text, 12, '0'))::uuid,
      'item_id', ('d5c30000-0000-4000-8000-' || lpad(item::text, 12, '0'))::uuid, 'gesture', 'set', 'expected_revision', expected,
      'part', jsonb_build_object('measure', 'length', 'quantity', quantity, 'unit', unit, 'scope_kind', 'all', 'shaft_id', null,
        'shaft_number', null, 'shaft_label', null, 'lines',
        '[{"nature":"EU","material_key":"pvc","diameter_key":"ø:100","material":"PVC","diameter":"Ø100"}]'::jsonb,
        'verticals_count', 4, 'left_out_count', 0, 'register_revision', reg, 'stack_revision', stack, 'list_revision', list)))
  from race_scope s
$$;
create function pg_temp.waits(label text) returns boolean language sql as $$
  select exists (select 1 from pg_catalog.pg_locks l where not l.granted and l.pid = (select pid from race_pids where race_pids.label = waits.label))
$$;
create function pg_temp.waits_on_review(label text) returns boolean language sql as $$
  select exists (select 1 from pg_catalog.pg_locks l where l.locktype = 'advisory' and not l.granted
    and l.pid = (select pid from race_pids where race_pids.label = waits_on_review.label)
    and ((l.classid::bigint << 32) | l.objid::bigint) = pg_catalog.hashtextextended('takeoff-item-review:' || (select project from race_scope), 0))
$$;
create function pg_temp.events(item integer) returns integer language sql as $$
  select count(*)::integer from public.takeoff_item_vertical_part_events
  where item_id = ('d5c30000-0000-4000-8000-' || lpad(item::text, 12, '0'))::uuid
$$;

-- 1. Two confirmations on one revision (none yet): the first holds the review's key, the second waits, then is stale.
select is(extensions.dblink_exec('vp_a', 'begin'), 'BEGIN', 'a first confirmation starts');
select is((select (x.part::jsonb ->> 'revision')::integer from extensions.dblink('vp_a', pg_temp.call(601, 300, 0, 352.4, 1, 1, 1))
  as x(part text)), 1, 'it writes the part, not yet committed');
select is(extensions.dblink_send_query('vp_b', pg_temp.call(602, 300, 0, 361.9, 1, 1, 1)), 1, 'a second one on the same revision');
select pg_sleep(0.3);
select ok(extensions.dblink_is_busy('vp_b') = 1 and pg_temp.waits_on_review('vp_b'), 'it waits on the review''s key');
select is(extensions.dblink_exec('vp_a', 'commit'), 'COMMIT', 'the first commits');
select is((select count(*)::integer from extensions.dblink_get_result('vp_b', false) as x(part text)), 0, 'the second writes nothing');
select ok(extensions.dblink_error_message('vp_b') like '%TAKEOFF_VERTICAL_PART_STALE%', 'the second is stale');
select is((select count(*)::integer from extensions.dblink_get_result('vp_b', false) as x(part text)), 0, 'the second is done');
select is(pg_temp.events(300), 1, 'one event');
select is((select quantity from public.takeoff_item_vertical_parts where item_id = 'd5c30000-0000-4000-8000-000000000300'), 352.4,
  'the first figure stands');

-- 2. A rubric save committed while the write waits: stale.
select is(extensions.dblink_exec('vp_setup', 'begin'), 'BEGIN', 'a rubric save starts');
select is(extensions.dblink_exec('vp_setup', $$update public.takeoff_vertical_registers set revision = revision + 1
  where project_id = 'd5c30000-0000-4000-8000-000000000020'$$), 'UPDATE 1', 'it moves the rubric one generation on');
select is(extensions.dblink_send_query('vp_a', pg_temp.call(611, 300, 1, 361.9, 1, 1, 1)), 1, 'a part computed on the generation before');
select pg_sleep(0.3);
select ok(extensions.dblink_is_busy('vp_a') = 1 and pg_temp.waits('vp_a'), 'waits for the rubric''s row');
select is(extensions.dblink_exec('vp_setup', 'commit'), 'COMMIT', 'the rubric save commits');
select is((select count(*)::integer from extensions.dblink_get_result('vp_a', false) as x(part text)), 0, 'nothing written');
select ok(extensions.dblink_error_message('vp_a') like '%TAKEOFF_VERTICAL_PART_STALE%', 'stale: the rubric changed');
select is((select count(*)::integer from extensions.dblink_get_result('vp_a', false) as x(part text)), 0, 'done');

-- A stack save the same way.
select is(extensions.dblink_exec('vp_setup', 'begin'), 'BEGIN', 'a stack save starts');
select is(extensions.dblink_exec('vp_setup', $$update public.takeoff_level_stacks set revision = revision + 1
  where project_id = 'd5c30000-0000-4000-8000-000000000020'$$), 'UPDATE 1', 'it moves the stack one generation on');
select is(extensions.dblink_send_query('vp_a', pg_temp.call(612, 300, 1, 361.9, 2, 1, 1)), 1, 'a part computed on the stack before');
select pg_sleep(0.3);
select ok(extensions.dblink_is_busy('vp_a') = 1 and pg_temp.waits('vp_a'), 'waits for the stack''s row');
select is(extensions.dblink_exec('vp_setup', 'commit'), 'COMMIT', 'the stack save commits');
select is((select count(*)::integer from extensions.dblink_get_result('vp_a', false) as x(part text)), 0, 'nothing written');
select ok(extensions.dblink_error_message('vp_a') like '%TAKEOFF_VERTICAL_PART_STALE%', 'stale: the levels changed');
select is((select count(*)::integer from extensions.dblink_get_result('vp_a', false) as x(part text)), 0, 'done');

-- A new list revision under the list's key, the poste now counted in m: stale.
select is(extensions.dblink_exec('vp_setup', 'begin'), 'BEGIN', 'a list revision starts');
select is(extensions.dblink_exec('vp_setup', $q$do $do$ begin perform private.lock_takeoff_item_list('d5c30000-0000-4000-8000-000000000020'); end $do$$q$),
  'DO', 'under the list''s key');
select is(extensions.dblink_exec('vp_setup', $list$
set local session_replication_role = replica;
insert into public.takeoff_list_revisions (id, tenant_id, project_id, revision, cause, sources, item_count, content_sha256,
  gesture_sha256, intent_key, created_by)
select 'd5c30000-0000-4000-8000-000000000312', r.tenant_id, r.project_id, 2, 'proposal', '{}', 2, repeat('2', 64), repeat('b', 64),
  'd5c30000-0000-4000-8000-000000000313', r.created_by from public.takeoff_list_revisions r where r.id = 'd5c30000-0000-4000-8000-000000000310';
insert into public.takeoff_list_revision_entries (revision_id, tenant_id, project_id, item_id, position, source_key, label,
  expected_unit, origin_kind, origin)
select 'd5c30000-0000-4000-8000-000000000312', e.tenant_id, e.project_id, e.item_id, e.position, e.source_key, e.label,
  case when e.item_id = 'd5c30000-0000-4000-8000-000000000300' then 'm' else e.expected_unit end, e.origin_kind, e.origin
from public.takeoff_list_revision_entries e where e.revision_id = 'd5c30000-0000-4000-8000-000000000310';
set local session_replication_role = origin;
$list$), 'SET', 'the chute is now counted in m');
select is(extensions.dblink_send_query('vp_a', pg_temp.call(613, 300, 1, 361.9, 2, 2, 1)), 1, 'a part computed in ml on list 1');
select pg_sleep(0.3);
select ok(extensions.dblink_is_busy('vp_a') = 1 and pg_temp.waits('vp_a'), 'waits for the list''s key');
select is(extensions.dblink_exec('vp_setup', 'commit'), 'COMMIT', 'the list revision commits');
select is((select count(*)::integer from extensions.dblink_get_result('vp_a', false) as x(part text)), 0, 'nothing written');
select ok(extensions.dblink_error_message('vp_a') like '%TAKEOFF_VERTICAL_PART_STALE%', 'stale: the poste''s unit changed');
select is((select count(*)::integer from extensions.dblink_get_result('vp_a', false) as x(part text)), 0, 'done');
select is(pg_temp.events(300), 1, 'still one event');

-- 3. A whole-affaire total first: a review command holds the key and types it; the part waits, then is refused.
select is(extensions.dblink_exec('vp_setup', 'begin'), 'BEGIN', 'a review command starts');
select is(extensions.dblink_exec('vp_setup', $q$do $do$ begin perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
  'takeoff-item-review:d5c30000-0000-4000-8000-000000000020', 0)); end $do$$q$), 'DO', 'it holds the review''s key');
select is(extensions.dblink_exec('vp_setup', $entry$
set local session_replication_role = replica;
insert into public.takeoff_item_entries (tenant_id, project_id, item_id, plan_logical_id, quantity, unit, category, note, included,
  revision, actor_id, entered_at, command_id)
select r.tenant_id, r.project_id, 'd5c30000-0000-4000-8000-000000000301', null, 80, 'ml', 'documented_calculation', null, true, 1,
  r.created_by, now(), 'd5c30000-0000-4000-8000-000000000390' from public.takeoff_list_revisions r
where r.id = 'd5c30000-0000-4000-8000-000000000310';
set local session_replication_role = origin;
$entry$), 'SET', 'and types a total for the whole affaire on the colonne');
select is(extensions.dblink_send_query('vp_a', pg_temp.call(621, 301, 0, 120, 2, 2, 2)), 1, 'a part on the colonne meanwhile');
select pg_sleep(0.3);
select ok(extensions.dblink_is_busy('vp_a') = 1 and pg_temp.waits_on_review('vp_a'), 'waits on the review''s key');
select is(extensions.dblink_exec('vp_setup', 'commit'), 'COMMIT', 'the total commits');
select is((select count(*)::integer from extensions.dblink_get_result('vp_a', false) as x(part text)), 0, 'no part written');
select ok(extensions.dblink_error_message('vp_a') like '%TAKEOFF_VERTICAL_PART_WHOLE_ENTRY%', 'refused under the total');
select is((select count(*)::integer from extensions.dblink_get_result('vp_a', false) as x(part text)), 0, 'done');

-- The part first: it holds the key; the review command waits, then types its total (which replaces the part).
select is(extensions.dblink_exec('vp_a', 'begin'), 'BEGIN', 'a part on the chute starts');
select is((select (x.part::jsonb ->> 'unit') from extensions.dblink('vp_a', pg_temp.call(631, 300, 1, 361.9, 2, 2, 2, 'm'))
  as x(part text)), 'm', 'written in the poste''s unit now, not committed');
select is(extensions.dblink_exec('vp_setup', 'begin'), 'BEGIN', 'a review command starts');
select is(extensions.dblink_send_query('vp_setup', $$select pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
  'takeoff-item-review:d5c30000-0000-4000-8000-000000000020', 0))::text$$), 1, 'it asks for the review''s key');
select pg_sleep(0.3);
select ok(extensions.dblink_is_busy('vp_setup') = 1 and pg_temp.waits_on_review('vp_setup'), 'it waits for the part');
select is(extensions.dblink_exec('vp_a', 'commit'), 'COMMIT', 'the part commits');
select is((select count(*)::integer from extensions.dblink_get_result('vp_setup') as x(locked text)), 1, 'the review command goes on');
select is((select count(*)::integer from extensions.dblink_get_result('vp_setup') as x(locked text)), 0, 'its wait is over');
select is(extensions.dblink_exec('vp_setup', $entry$
set local session_replication_role = replica;
insert into public.takeoff_item_entries (tenant_id, project_id, item_id, plan_logical_id, quantity, unit, category, note, included,
  revision, actor_id, entered_at, command_id)
select r.tenant_id, r.project_id, 'd5c30000-0000-4000-8000-000000000300', null, 500, 'm', 'documented_calculation', null, true, 1,
  r.created_by, now(), 'd5c30000-0000-4000-8000-000000000391' from public.takeoff_list_revisions r
where r.id = 'd5c30000-0000-4000-8000-000000000310';
set local session_replication_role = origin;
$entry$), 'SET', 'it types a total for the whole affaire on the chute');
select is(extensions.dblink_exec('vp_setup', 'commit'), 'COMMIT', 'and commits: no deadlock');
select ok((select active and revision = 2 from public.takeoff_item_vertical_parts
  where item_id = 'd5c30000-0000-4000-8000-000000000300'), 'the part stays, hidden by the total (the poste says so)');

-- Clean the committed synthetic fixtures of this disposable database, as takeoff-dpgf-accumulation-race.test.sql does.
select is(extensions.dblink_exec('vp_setup', $cleanup$
begin;
set local session_replication_role = replica;
do $clean$
declare
  target uuid := (select tenant_id from public.tenant_memberships
    where user_id = 'd5c30000-0000-4000-8000-000000000001' and is_default);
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
    execute format('delete from %I.%I where tenant_id = $1', entry.table_schema, entry.table_name) using target;
  end loop;
  delete from public.audit_logs where tenant_id = target;
  delete from public.tenants where id = target;
end
$clean$;
delete from public.profiles where id = 'd5c30000-0000-4000-8000-000000000001';
delete from auth.users where id = 'd5c30000-0000-4000-8000-000000000001';
commit;
$cleanup$), 'COMMIT', 'synthetic fixtures cleaned');
select is((select count(*)::integer from public.takeoff_item_vertical_parts where project_id = 'd5c30000-0000-4000-8000-000000000020'), 0,
  'no fixture part is left');
select is(extensions.dblink_disconnect(session.name), 'OK', format('%s disconnected', session.name))
from (values ('vp_setup'), ('vp_a'), ('vp_b')) as session(name);
select * from finish();
rollback;
