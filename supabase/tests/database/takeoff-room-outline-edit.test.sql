-- Editing and removing a saved room outline without a SQL function of its own (room-outline-edit-server.ts): the server
-- composes existing pieces, and this file proves that the database behaves as that protocol assumes.
-- The room outlines are created by public.write_takeoff_room_outline itself (completed level-C job on a plan set, a
-- preparation snapshot whose plan source matches the page's plan file and hash, the dossier stamp, the page's scale).
-- Risks covered, written before the fixtures:
-- 1. The service role's metadata write (labels, rule inputs, edit record) misses its token or passes a stale one; it
--    marks the line or its rule peers stale; it is journaled as a decision.
-- 2. The content write (designation, quantity, evidence) through update_takeoff_item_for_review passes a stale token;
--    is not journaled; leaves an accepted line accepted; turns the area into a typed quantity; changes the unit.
-- 3. The geometry write is refused to the service role, or allowed to a signed-in client.
-- 4. A removal is not journaled as an exclusion, or accepts a blank reason; an excluded line still takes metadata.
-- 5. Once the job is sent (applied), the metadata write or the review's save still changes the line.
-- 6. A signed-in client rewrites metadata directly; a member of another tenant, or a viewer of the same tenant (even the
--    affaire's owner downgraded to viewer), saves the line.
-- Within one transaction now() does not move: set_updated_at writes now(), so the test rewinds the line's token before
-- a write to observe that the write moves it. All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.r(n integer) returns uuid language sql immutable as $$
  select ('a7e10000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.room(name text) returns uuid language sql stable as $$
  select nullif(current_setting('test.' || name, true), '')::uuid
$$;
create function pg_temp.sign_in(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.r(n)::text, true);
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.r(n))::text, true);
$$;

-- Tenant A: the engineer who owns the affaire (1), a viewer (2). Tenant B: its admin (3).
insert into auth.users (id, email, raw_user_meta_data)
select pg_temp.r(n), 'room-outline-edit-' || n || '@example.test', '{}'::jsonb from generate_series(1, 4) as n;
update public.tenant_memberships set is_default = false where user_id::text like 'a7e10000-%';
insert into public.tenants (id, name, slug) values
  (pg_temp.r(101), 'Contours de pièces (fictif)', 'room-outline-edit-test'),
  (pg_temp.r(102), 'Autre entreprise (fictive)', 'room-outline-edit-other-test');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  (pg_temp.r(101), pg_temp.r(1), 'engineer', true, '2020-01-01'),
  (pg_temp.r(101), pg_temp.r(2), 'viewer', true, '2020-01-01'),
  (pg_temp.r(101), pg_temp.r(4), 'engineer', true, '2020-01-01'),
  (pg_temp.r(102), pg_temp.r(3), 'admin', true, '2020-01-01');
insert into public.estimate_projects (id, tenant_id, user_id, name)
values (pg_temp.r(201), pg_temp.r(101), pg_temp.r(1), 'Affaire contours (fictive)');
insert into public.estimate_versions (id, calc_engine_version, project_id, version_number) values (pg_temp.r(301), 1, pg_temp.r(201), 1);
insert into public.plan_sets (id, tenant_id, project_id, name)
values (pg_temp.r(401), pg_temp.r(101), pg_temp.r(201), 'Plans du dossier (fictifs)');
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count)
values (pg_temp.r(402), pg_temp.r(101), pg_temp.r(401), 'rdc.pdf',
  concat_ws('/', pg_temp.r(101), pg_temp.r(401), pg_temp.r(402), 'rdc.pdf'), 'application/pdf', 8, 1);
-- Seed a level-C job that completed on its version and attested its plan (as takeoff-vector-geometry.test.sql does).
set local session_replication_role = replica;
insert into public.takeoff_jobs (id, tenant_id, project_id, estimate_version_id, plan_set_id, level, status, created_by,
  source_file_path, preparation_snapshot)
select pg_temp.r(501), tenant_id, pg_temp.r(201), pg_temp.r(301), plan_set_id, 'C', 'completed', pg_temp.r(1), file_path,
  jsonb_build_object('preparation', jsonb_build_object('sources', jsonb_build_array(jsonb_build_object(
    'document_id', id, 'plan_set_id', plan_set_id, 'kind', 'plan', 'active', true, 'confirmed', true,
    'content_hash', 'fictional-room-plan'))))
from public.plan_files where id = pg_temp.r(402);
set local session_replication_role = origin;
insert into public.takeoff_results (id, tenant_id, job_id) values (pg_temp.r(502), pg_temp.r(101), pg_temp.r(501));
insert into public.takeoff_vector_pages (id, tenant_id, job_id, result_id, plan_file_id, source_file_name, source_page,
  reading, schema_version)
values (pg_temp.r(503), pg_temp.r(101), pg_temp.r(501), pg_temp.r(502), pg_temp.r(402), 'rdc.pdf', 1,
  '{"scale":{"status":"calibrated","denominator":50},"location":{"zone":null,"level":null,"source":null}}', 1);
-- A rule peer of the same job and version: a pipe run the rules read with the rooms.
insert into public.takeoff_items (id, tenant_id, job_id, result_id, designation, quantity, unit, evidence, source_page)
values (pg_temp.r(601), pg_temp.r(101), pg_temp.r(501), pg_temp.r(502), 'EF PVC DN 40 (fictif)', 12, 'ml',
  'Tracé localisé', 1);

-- The save of a room as room-outline-server.ts sends it (service role).
create function pg_temp.save_room(p_intent integer, p_designation text, p_polygon jsonb, p_area numeric)
returns jsonb language sql as $$
  select public.write_takeoff_room_outline(pg_temp.r(101), pg_temp.r(501), pg_temp.r(503), pg_temp.r(1),
    takeoff_internal.rule_dossier_revision_stamp(pg_temp.r(101), pg_temp.r(201)), 'fictional-room-plan',
    (select reading -> 'scale' from public.takeoff_vector_pages where id = pg_temp.r(503)),
    pg_temp.r(p_intent), encode(sha256(convert_to(p_designation, 'UTF8')), 'hex'), p_designation, p_area,
    'Contour de pièce validé sur le plan',
    jsonb_build_object(
      'source_document', jsonb_build_object('kind', 'plan_file', 'plan_file_id', pg_temp.r(402)),
      'rule_inputs', jsonb_build_object('version', 2, 'source', 'vector', 'kind', 'surface', 'network', null,
        'material', null, 'dn', null, 'non_observable', null, 'model_quantity', p_area, 'room', p_designation,
        'printed_m2', null),
      'finish_tag', 'LVT-1'),
    jsonb_build_object('schema_version', 1, 'kind', 'surface', 'network', null, 'material', null, 'dn', null,
      'zone', null, 'level', null, 'groups', jsonb_build_array('proposal:piece'), 'segments_m', '[]'::jsonb,
      'polygon_m', p_polygon, 'length_m', null, 'area_m2', p_area, 'transform', null))
$$;
-- Write 1 of an edit (writeRoomOutlineMetadata): metadata only, on the token read, on an included line.
create function pg_temp.write_metadata(p_item uuid, p_token timestamptz, p_patch jsonb)
returns setof timestamptz language sql as $$
  update public.takeoff_items set metadata = metadata || p_patch
  where id = p_item and tenant_id = pg_temp.r(101) and job_id = pg_temp.r(501) and updated_at = p_token
    and is_excluded = false
  returning updated_at
$$;
-- Write 2 (saveThroughReview, updateTakeoffItemWithExpectedTimestamp): the review's save, in the caller's session.
create function pg_temp.review(p_item uuid, p_token timestamptz, p_fields jsonb)
returns setof public.takeoff_items language sql as $$
  select * from public.update_takeoff_item_for_review(pg_temp.r(101), pg_temp.r(501), p_item, p_token, p_fields)
$$;
-- Write 3 (writeRoomOutlineGeometry).
create function pg_temp.write_geometry(p_item uuid, p_geometry jsonb) returns setof uuid language sql as $$
  update public.takeoff_item_geometries set geometry = p_geometry
  where takeoff_item_id = p_item and tenant_id = pg_temp.r(101) and job_id = pg_temp.r(501)
    and vector_page_id = pg_temp.r(503)
  returning takeoff_item_id
$$;
create function pg_temp.geometry(p_polygon jsonb, p_area numeric) returns jsonb language sql immutable as $$
  select jsonb_build_object('schema_version', 1, 'kind', 'surface', 'network', null, 'material', null, 'dn', null,
    'zone', null, 'level', null, 'groups', jsonb_build_array('proposal:piece'), 'segments_m', '[]'::jsonb,
    'polygon_m', p_polygon, 'length_m', null, 'area_m2', p_area, 'transform', null)
$$;
create function pg_temp.token(p_item uuid) returns timestamptz language sql stable as $$
  select updated_at from public.takeoff_items where id = p_item
$$;
create function pg_temp.audit_count() returns bigint language sql stable as $$
  select count(*) from public.audit_logs where table_name = 'takeoff_items' and record_id = pg_temp.r(501)
$$;

-- Two rooms saved by the owner's request: A is edited, B is removed.
set local role service_role;
select set_config('test.room_a', coalesce(pg_temp.save_room(701, 'Bureau 102 (fictif)', '[1,1,5,1,5,5,1,5]', 16)
  ->> 'item_id', ''), true);
select set_config('test.room_b', coalesce(pg_temp.save_room(702, 'Bureau 104 (fictif)', '[6,1,9,1,9,4,6,4]', 9)
  ->> 'item_id', ''), true);
reset role;
select isnt(pg_temp.room('room_a'), null, 'write_takeoff_room_outline saves room A on the fixture');
select isnt(pg_temp.room('room_b'), null, 'write_takeoff_room_outline saves room B on the fixture');
select is((select jsonb_build_array(metadata ->> 'source', unit, quantity, is_excluded, is_verified)
  from public.takeoff_items where id = pg_temp.room('room_a')),
  '["room_outline_proposal", "m2", 16.000, false, false]'::jsonb, 'room A is a saved room outline of 16 m²');
select is((select (geometry -> 'groups') ? 'proposal:piece' from public.takeoff_item_geometries
  where takeoff_item_id = pg_temp.room('room_a') and vector_page_id = pg_temp.r(503)), true,
  'room A carries its outline geometry on the page');

-- The server's recomputation has evaluated the job's rules (fictional pass result on every line).
update public.takeoff_items
set rules_stale = false, rules_evaluated_at = clock_timestamp(),
  rule_results = '[{"rule":"fictional","code":"FICTIONAL_PASS","status":"pass"}]'::jsonb
where job_id = pg_temp.r(501);
select is((select count(*) from public.takeoff_items where job_id = pg_temp.r(501) and not rules_stale), 3::bigint,
  'precondition: the three lines of the job hold fresh rule results');

-- The owner accepts room A in the review.
select set_config('test.token_accept', pg_temp.token(pg_temp.room('room_a'))::text, true);
select pg_temp.sign_in(1);
set local role authenticated;
select is((select is_verified from pg_temp.review(pg_temp.room('room_a'),
  current_setting('test.token_accept')::timestamptz,
  jsonb_build_object('is_verified', true, 'verified_at', clock_timestamp(), 'verified_by', pg_temp.r(1),
    'updated_at', clock_timestamp()))), true, 'precondition: the owner accepts room A');
reset role;

-- 1. Metadata write, service role.
set local session_replication_role = replica;
update public.takeoff_items set updated_at = now() - interval '1 minute' where id = pg_temp.room('room_a');
set local session_replication_role = origin;
select set_config('test.token0', pg_temp.token(pg_temp.room('room_a'))::text, true);
create temporary table rules_before as
  select id, rule_results, rules_stale, rules_stale_at, rules_evaluated_at from public.takeoff_items
  where job_id = pg_temp.r(501);
select set_config('test.audit_before_metadata', pg_temp.audit_count()::text, true);
select set_config('test.metadata_patch', jsonb_build_object(
  'finish_tag', 'LVT-2',
  'rule_inputs', jsonb_build_object('version', 2, 'source', 'vector', 'kind', 'surface', 'network', null,
    'material', null, 'dn', null, 'non_observable', null, 'model_quantity', 20, 'room', 'Bureau 103 (fictif)',
    'printed_m2', null),
  'room_outline_edit_base', jsonb_build_object('designation', 'Bureau 102 (fictif)', 'quantity', 16,
    'evidence', 'Contour de pièce validé sur le plan'),
  'room_outline_edit_target', jsonb_build_object('designation', 'Bureau 103 (fictif)', 'quantity', 20,
    'evidence', 'Contour de pièce validé sur le plan · Repère LVT-2'),
  'room_outline_edit_polygon_m', '[1,1,6,1,6,5,1,5]'::jsonb,
  'room_outline_edit_intent', pg_temp.r(711),
  'room_outline_edit_command_sha256', repeat('c', 64),
  'room_outline_edit_actor', pg_temp.r(1),
  'room_outline_edited_at', '2026-12-08T09:00:00.000Z')::text, true);

set local role service_role;
select is((select count(*) from pg_temp.write_metadata(pg_temp.room('room_a'),
  current_setting('test.token0')::timestamptz + interval '1 microsecond', current_setting('test.metadata_patch')::jsonb)),
  0::bigint, 'metadata write: a token one microsecond off writes nothing');
select set_config('test.metadata_rows', (select coalesce(array_agg(written), '{}')::text
  from pg_temp.write_metadata(pg_temp.room('room_a'), current_setting('test.token0')::timestamptz,
    current_setting('test.metadata_patch')::jsonb) as written), true);
reset role;
select is(cardinality(current_setting('test.metadata_rows')::timestamptz[]), 1,
  'metadata write: the token read writes one row');
select set_config('test.token1', (current_setting('test.metadata_rows')::timestamptz[])[1]::text, true);
select isnt(current_setting('test.token1')::timestamptz, current_setting('test.token0')::timestamptz,
  'metadata write: updated_at moves');
select is(pg_temp.token(pg_temp.room('room_a')), current_setting('test.token1')::timestamptz,
  'metadata write: the returned updated_at is the stored token');
select is((select jsonb_build_array(metadata ->> 'finish_tag', metadata ->> 'room_outline_edit_intent',
    metadata ->> 'source', metadata ->> 'dossier_stamp' is not null, designation, quantity)
  from public.takeoff_items where id = pg_temp.room('room_a')),
  jsonb_build_array('LVT-2', pg_temp.r(711), 'room_outline_proposal', true, 'Bureau 102 (fictif)', 16.000),
  'metadata write: the record lands, the save''s stamps and the content stay');
select is((select count(*) from public.takeoff_items item join rules_before before using (id)
  where (item.rule_results, item.rules_stale, item.rules_stale_at, item.rules_evaluated_at)
    is distinct from (before.rule_results, before.rules_stale, before.rules_stale_at, before.rules_evaluated_at)),
  0::bigint, 'metadata write: the rule state of the line and of its peers stays as it was');
select is(pg_temp.audit_count(), current_setting('test.audit_before_metadata')::bigint,
  'metadata write: nothing is journaled');

-- 2. Content write, the signed-in owner, through the review's save.
create temporary table audit_before_content as select id from public.audit_logs where record_id = pg_temp.r(501);
select set_config('test.content_fields', jsonb_build_object('designation', 'Bureau 103 (fictif)', 'quantity', 20,
  'evidence', 'Contour de pièce validé sur le plan · Repère LVT-2', 'updated_at', clock_timestamp())::text, true);
select pg_temp.sign_in(1);
set local role authenticated;
select is((select count(*) from pg_temp.review(pg_temp.room('room_a'), current_setting('test.token0')::timestamptz,
  current_setting('test.content_fields')::jsonb)), 0::bigint, 'content write: the token before write 1 writes nothing');
select set_config('test.content_rows', (select coalesce(jsonb_agg(to_jsonb(saved)), '[]'::jsonb)::text
  from pg_temp.review(pg_temp.room('room_a'), current_setting('test.token1')::timestamptz,
    current_setting('test.content_fields')::jsonb) as saved), true);
reset role;
select is(jsonb_array_length(current_setting('test.content_rows')::jsonb), 1,
  'content write: the token returned by write 1 saves one row');
select is((select jsonb_build_array(saved ->> 'designation', (saved ->> 'quantity')::numeric, saved ->> 'evidence',
    saved ->> 'unit') from jsonb_array_elements(current_setting('test.content_rows')::jsonb) as saved),
  '["Bureau 103 (fictif)", 20, "Contour de pièce validé sur le plan · Repère LVT-2", "m2"]'::jsonb,
  'content write: designation, quantity and evidence are saved, the unit stays m2');
select is((select jsonb_build_array(is_verified, verified_at, verified_by) from public.takeoff_items
  where id = pg_temp.room('room_a')), '[false, null, null]'::jsonb, 'content write: the accepted line loses its acceptance');
select is((select jsonb_build_array(quantity_entered_by, quantity_entered_at, quantity_entry_category, quantity_entry_note)
  from public.takeoff_items where id = pg_temp.room('room_a')), '[null, null, null, null]'::jsonb,
  'content write: the area is not a typed quantity');
select is((select array_agg(jsonb_build_array(log.action, log.after_data #>> '{metadata,field}',
    log.after_data #> '{metadata,next_value}', log.user_id = pg_temp.r(1))::text
    order by log.after_data #>> '{metadata,field}')
  from public.audit_logs log
  where log.table_name = 'takeoff_items' and log.record_id = pg_temp.r(501)
    and log.after_data #>> '{metadata,item_id}' = pg_temp.room('room_a')::text
    and log.id not in (select id from audit_before_content)),
  array[
    '["takeoff.item.modified", "designation", "Bureau 103 (fictif)", true]',
    '["takeoff.item.modified", "evidence", "Contour de pièce validé sur le plan · Repère LVT-2", true]',
    '["takeoff.item.modified", "is_verified", false, true]',
    '["takeoff.item.modified", "quantity", 20.000, true]'],
  'content write: each change and the withdrawn acceptance are journaled in the owner''s name');
select is((select rules_stale from public.takeoff_items where id = pg_temp.r(601)), true,
  'content write (contrast with write 1): the new quantity marks the rule peer stale');

-- 3. Geometry write.
set local role service_role;
select is((select count(*) from pg_temp.write_geometry(pg_temp.room('room_a'),
  pg_temp.geometry('[1,1,6,1,6,5,1,5]', 20))), 1::bigint, 'geometry write: the service role writes one row');
reset role;
select is((select geometry ->> 'area_m2' from public.takeoff_item_geometries where takeoff_item_id = pg_temp.room('room_a')),
  '20', 'geometry write: the new outline is stored');
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok(format($sql$update public.takeoff_item_geometries set geometry = %L
  where takeoff_item_id = %L and tenant_id = %L and job_id = %L and vector_page_id = %L$sql$,
  pg_temp.geometry('[1,1,7,1,7,5,1,5]', 24), pg_temp.room('room_a'), pg_temp.r(101), pg_temp.r(501), pg_temp.r(503)),
  '42501', null, 'geometry write: the signed-in owner has no privilege on the geometry');
reset role;

-- 4. Removal of room B, the signed-in owner, through the review's save.
select set_config('test.token_b', pg_temp.token(pg_temp.room('room_b'))::text, true);
select set_config('test.audit_before_removal', pg_temp.audit_count()::text, true);
create function pg_temp.remove_room_b(reason text) returns setof public.takeoff_items language sql as $$
  select * from pg_temp.review(pg_temp.room('room_b'), current_setting('test.token_b')::timestamptz,
    jsonb_build_object('is_excluded', true, 'exclusion_reason', reason, 'updated_at', clock_timestamp()))
$$;
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select * from pg_temp.remove_room_b('   ')$$, '23514', 'TAKEOFF_ITEM_EXCLUSION_REASON_REQUIRED',
  'removal: a blank reason is refused');
select is((select count(*) from pg_temp.remove_room_b('Pièce retirée du relevé') where is_excluded), 1::bigint,
  'removal: the line is excluded');
reset role;
select is((select jsonb_build_array(is_excluded, exclusion_reason) from public.takeoff_items where id = pg_temp.room('room_b')),
  '[true, "Pièce retirée du relevé"]'::jsonb, 'removal: the exclusion and its reason are stored');
select is((select jsonb_agg(jsonb_build_array(action, after_data #>> '{metadata,reason}', user_id))
  from public.audit_logs where table_name = 'takeoff_items' and record_id = pg_temp.r(501)
    and after_data #>> '{metadata,item_id}' = pg_temp.room('room_b')::text),
  jsonb_build_array(jsonb_build_array('takeoff.item.excluded', 'Pièce retirée du relevé', pg_temp.r(1))),
  'removal: the exclusion is journaled with its reason in the owner''s name');
set local role service_role;
select is((select count(*) from pg_temp.write_metadata(pg_temp.room('room_b'), pg_temp.token(pg_temp.room('room_b')),
  '{"finish_tag":"LVT-9"}')), 0::bigint, 'removal: the metadata write skips an excluded line');
reset role;

-- 6. Who may not.
select set_config('test.token2', pg_temp.token(pg_temp.room('room_a'))::text, true);
select set_config('test.intrusion', jsonb_build_object('designation', 'Pièce intruse (fictive)', 'quantity', 99,
  'updated_at', clock_timestamp())::text, true);
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok(format($sql$update public.takeoff_items set metadata = metadata || '{"finish_tag":"LVT-X"}'
  where id = %L$sql$, pg_temp.room('room_a')), '42501', 'TAKEOFF_ITEM_TRUSTED_FIELDS_IMMUTABLE',
  'the signed-in owner cannot change metadata directly');
reset role;
select pg_temp.sign_in(3);
set local role authenticated;
select is((select count(*) from pg_temp.review(pg_temp.room('room_a'), current_setting('test.token2')::timestamptz,
  current_setting('test.intrusion')::jsonb)), 0::bigint, 'a member of another tenant saves nothing on the line');
reset role;
select pg_temp.sign_in(2);
set local role authenticated;
select is((select count(*) from pg_temp.review(pg_temp.room('room_a'), current_setting('test.token2')::timestamptz,
  current_setting('test.intrusion')::jsonb)), 0::bigint, 'a viewer of the tenant saves nothing on the line');
reset role;
update public.tenant_memberships set role = 'viewer' where tenant_id = pg_temp.r(101) and user_id = pg_temp.r(1);
select pg_temp.sign_in(1);
set local role authenticated;
select is((select count(*) from public.takeoff_items where id = pg_temp.room('room_a')), 1::bigint,
  'the affaire''s owner downgraded to viewer still reads the line');
select is((select count(*) from pg_temp.review(pg_temp.room('room_a'), current_setting('test.token2')::timestamptz,
  current_setting('test.intrusion')::jsonb)), 0::bigint, 'the owner downgraded to viewer saves nothing on the line');
reset role;
update public.tenant_memberships set role = 'engineer' where tenant_id = pg_temp.r(101) and user_id = pg_temp.r(1);
select is((select jsonb_build_array(designation, quantity, updated_at = current_setting('test.token2')::timestamptz)
  from public.takeoff_items where id = pg_temp.room('room_a')), '["Bureau 103 (fictif)", 20.000, true]'::jsonb,
  'the refused saves left the line as it was');

-- The live command uses the atomic RPC. Keep the tests above as coverage of
-- the review and the old writes, including the state left by an interrupted request.
create function pg_temp.atomic_room_edit(p_actor integer, p_item uuid, p_token timestamptz, p_intent integer,
  p_polygon jsonb, p_area numeric, p_proof_patch jsonb default '{}', p_action text default 'update')
returns jsonb language sql as $$
  select public.edit_takeoff_room_outline(pg_temp.r(101), pg_temp.r(501), pg_temp.r(503), p_item, pg_temp.r(p_actor),
    p_token, jsonb_build_object('action', p_action, 'intent', pg_temp.r(p_intent), 'digest', repeat('e', 64),
      'reason', 'Doublon fictif', 'previous_polygon', g.geometry -> 'polygon_m',
      'changes', jsonb_build_object('designation', i.designation, 'evidence', i.evidence,
        'metadata', i.metadata || jsonb_build_object('rule_inputs', jsonb_set(i.metadata -> 'rule_inputs',
          '{model_quantity}', to_jsonb(p_area), true)))),
    case when p_action = 'update' then pg_temp.geometry(p_polygon, p_area) end,
    jsonb_build_object('scale', page.reading -> 'scale', 'source_hash', 'fictional-room-plan',
      'dossier_stamp', takeoff_internal.rule_dossier_revision_stamp(pg_temp.r(101), pg_temp.r(201))) || p_proof_patch)
  from public.takeoff_items i join public.takeoff_item_geometries g on g.takeoff_item_id = i.id
  join public.takeoff_vector_pages page on page.id = g.vector_page_id where i.id = p_item
$$;

select ok(not has_function_privilege('authenticated',
  'public.edit_takeoff_room_outline(uuid,uuid,uuid,uuid,uuid,timestamptz,jsonb,jsonb,jsonb)', 'execute'),
  'atomic room edit is restricted to the service role');

update public.takeoff_items set rules_stale = false, rules_evaluated_at = clock_timestamp() where job_id = pg_temp.r(501);
select pg_temp.sign_in(1);
set local role authenticated;
select is((select is_verified from pg_temp.review(pg_temp.room('room_a'), pg_temp.token(pg_temp.room('room_a')),
  jsonb_build_object('is_verified', true, 'verified_at', clock_timestamp(), 'verified_by', pg_temp.r(1)))),
  true, 'accepted outline before equal-area move');
reset role;
update public.takeoff_items set rules_stale = false, rules_evaluated_at = clock_timestamp() where job_id = pg_temp.r(501);
set local session_replication_role = replica;
update public.takeoff_items set updated_at = clock_timestamp() - interval '1 minute' where id = pg_temp.room('room_a');
set local session_replication_role = origin;
select set_config('test.atomic_token', pg_temp.token(pg_temp.room('room_a'))::text, true);

set local role service_role;
select is(pg_temp.atomic_room_edit(2, pg_temp.room('room_a'), current_setting('test.atomic_token')::timestamptz,
  721, '[2,1,7,1,7,5,2,5]', 20), null, 'viewer cannot edit a room through the RPC');
select is(pg_temp.atomic_room_edit(4, pg_temp.room('room_a'), current_setting('test.atomic_token')::timestamptz,
  721, '[2,1,7,1,7,5,2,5]', 20), null, 'company engineer cannot edit another engineer’s version through the RPC');
select is(pg_temp.atomic_room_edit(3, pg_temp.room('room_a'), current_setting('test.atomic_token')::timestamptz,
  721, '[2,1,7,1,7,5,2,5]', 20), null, 'member of another company cannot edit a room through the RPC');
select is(pg_temp.atomic_room_edit(1, pg_temp.room('room_a'), current_setting('test.atomic_token')::timestamptz,
  721, '[2,1,7,1,7,5,2,5]', 20, '{"dossier_stamp":"stale"}'), null, 'changed dossier stamp refuses the edit');
select is(pg_temp.atomic_room_edit(1, pg_temp.room('room_a'), current_setting('test.atomic_token')::timestamptz,
  721, '[2,1,7,1,7,5,2,5]', 20, '{"scale":{"status":"calibrated","denominator":20}}'), null, 'changed scale refuses the edit');
select is(pg_temp.atomic_room_edit(1, pg_temp.room('room_a'), current_setting('test.atomic_token')::timestamptz,
  721, '[2,1,7,1,7,5,2,5]', 20, '{"source_hash":"wrong"}'), null, 'changed attested source refuses the edit');
select is(pg_temp.atomic_room_edit(1, pg_temp.room('room_a'), current_setting('test.atomic_token')::timestamptz,
  721, '[2,1,7,1,7,5,2,5]', 20) -> 'changed', 'true'::jsonb, 'equal-area move saves');
select is(pg_temp.atomic_room_edit(1, pg_temp.room('room_a'), current_setting('test.atomic_token')::timestamptz,
  721, '[2,1,7,1,7,5,2,5]', 20) -> 'replayed', 'true'::jsonb, 'same intent still replays with its original token');
select is(pg_temp.atomic_room_edit(1, pg_temp.room('room_a'), current_setting('test.atomic_token')::timestamptz,
  722, '[1,1,7,1,7,5,1,5]', 24), null, 'a stale edit cannot replace the committed geometry');
reset role;
select is((select jsonb_build_array(i.quantity, i.is_verified, i.verified_at, i.verified_by, i.rules_stale,
    i.metadata #> '{rule_inputs,model_quantity}', g.geometry -> 'polygon_m')
  from public.takeoff_items i join public.takeoff_item_geometries g on g.takeoff_item_id = i.id
  where i.id = pg_temp.room('room_a')), '[20,false,null,null,true,20,[2,1,7,1,7,5,2,5]]'::jsonb,
  'equal-area move saves the new contour, revokes approval and marks stale before recompute');
select is((select rules_stale from public.takeoff_items where id = pg_temp.r(601)), true,
  'a contour-only edit invalidates its rule peers');
select is((select count(*) from public.audit_logs where user_id = pg_temp.r(1) and record_id = pg_temp.r(501)
  and after_data #>> '{metadata,field}' = 'polygon_m'
  and after_data #> '{metadata,previous_value}' = '[1,1,6,1,6,5,1,5]'::jsonb
  and after_data #> '{metadata,next_value}' = '[2,1,7,1,7,5,2,5]'::jsonb), 1::bigint,
  'the contour change is recorded once in the checked actor’s name');

-- Force the last write to fail and observe rollback of the item and polygon.
create function pg_temp.reject_room_audit() returns trigger language plpgsql as $$
begin
  raise exception 'fictional audit failure';
end;
$$;
create trigger reject_room_audit before insert on public.audit_logs for each row
  when (new.after_data #>> '{metadata,field}' = 'polygon_m') execute function pg_temp.reject_room_audit();
set local role service_role;
select throws_ok($$select pg_temp.atomic_room_edit(1, pg_temp.room('room_a'), pg_temp.token(pg_temp.room('room_a')),
  723, '[1,1,7,1,7,5,1,5]', 24)$$, 'P0001', 'fictional audit failure', 'failure after geometry rolls back the edit');
reset role;
drop trigger reject_room_audit on public.audit_logs;
select is((select jsonb_build_array(i.quantity, i.metadata #> '{rule_inputs,model_quantity}', g.geometry -> 'polygon_m')
  from public.takeoff_items i join public.takeoff_item_geometries g on g.takeoff_item_id = i.id
  where i.id = pg_temp.room('room_a')), '[20,20,[2,1,7,1,7,5,2,5]]'::jsonb,
  'a failed edit leaves the previous complete measurement');

-- 50 dense geometries leave exactly eight segments available, used by the two saved rooms.
insert into public.takeoff_items (id, tenant_id, job_id, result_id, designation, quantity, unit)
select pg_temp.r(800 + n), pg_temp.r(101), pg_temp.r(501), pg_temp.r(502), 'Tracé fictif', 1, 'ml'
from generate_series(1, 50) n;
insert into public.takeoff_item_geometries (takeoff_item_id, tenant_id, job_id, vector_page_id, geometry, schema_version)
select pg_temp.r(800 + n), pg_temp.r(101), pg_temp.r(501), pg_temp.r(503),
  jsonb_build_object('kind', 'network', 'segments_m', dense.segments), 1
from generate_series(1, 50) n
cross join lateral (select jsonb_agg('[1,1,2,1]'::jsonb) segments
  from generate_series(1, case when n = 50 then 3992 else 4000 end)) dense;
set local role service_role;
select throws_ok($$select pg_temp.atomic_room_edit(1, pg_temp.room('room_a'), pg_temp.token(pg_temp.room('room_a')),
  724, '[2,1,4,1,7,1,7,5,2,5]', 20)$$, '22023', 'TAKEOFF_ROOM_OUTLINE_LIMIT_REACHED',
  'edit cannot grow the stored geometry beyond the job segment budget');
select is(pg_temp.atomic_room_edit(1, pg_temp.room('room_b'), pg_temp.token(pg_temp.room('room_b')),
  725, '[6,1,9,1,9,4,6,4]', 9, '{}', 'remove') -> 'replayed',
  'true'::jsonb, 'already removed room replays irrespective of its intent');
reset role;

-- 5. The job is sent to the quote (seeded as the neighbours do: the send itself requires its apply lock).
set local session_replication_role = replica;
update public.takeoff_jobs set status = 'applied' where id = pg_temp.r(501);
set local session_replication_role = origin;
set local role service_role;
select is(pg_temp.atomic_room_edit(1, pg_temp.room('room_a'), pg_temp.token(pg_temp.room('room_a')),
  726, '[1,1,7,1,7,5,1,5]', 24), null, 'sent job refuses the atomic contour edit before writing');
select throws_ok($$select * from pg_temp.write_metadata(pg_temp.room('room_a'), pg_temp.token(pg_temp.room('room_a')),
  '{"finish_tag":"LVT-3"}')$$, '42501', 'TAKEOFF_ITEM_APPLIED_JOB_IMMUTABLE',
  'sent job: the service role''s metadata write is refused');
reset role;
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select * from pg_temp.review(pg_temp.room('room_a'), pg_temp.token(pg_temp.room('room_a')),
  '{"designation":"Bureau 105 (fictif)"}')$$, '42501', 'TAKEOFF_ITEM_COMPLETED_JOB_REQUIRED',
  'sent job: the review''s save raises before writing (the client field guard requires a completed job)');
reset role;
select is((select jsonb_build_array(designation, metadata ->> 'finish_tag', quantity)
  from public.takeoff_items where id = pg_temp.room('room_a')), '["Bureau 103 (fictif)", "LVT-2", 20]'::jsonb,
  'sent job: the line is unchanged');
-- Documented gap (block comment above updateRoomOutline): nothing on takeoff_item_geometries refuses a sent job; the
-- server's only guard is the job status it read at load.
set local role service_role;
select is((select count(*) from pg_temp.write_geometry(pg_temp.room('room_a'),
  pg_temp.geometry('[1,1,7,1,7,5,1,5]', 24))), 1::bigint,
  'sent job: the service role''s geometry write is not refused by the database');
reset role;

select * from finish();
rollback;
