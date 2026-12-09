-- Hand measures on a plan no reading answered (20261209055226_takeoff_plan_trace_confirmed_copy.sql): the copy the
-- affaire's confirmed takeoff preparation names serves as the copy a tracé is laid on.
-- 1. Rights: the new helper is no API role's; the writer's operator rule is unchanged on a confirmed copy.
-- 2. A copy confirmed in the preparation, without any answer: a tracé is added on it, the new page records the copy and
--    its own generation; its last page is the preparation's page count, else the one a launch of the affaire sealed for
--    these bytes, else the copy's row's; beyond it, refused.
-- 3. Refused with TAKEOFF_TRACES_PLAN_NOT_FOUND, nothing written: a copy the preparation names unconfirmed or inactive, a
--    copy it does not name, other bytes, another generation, another logical identity, a copy of another affaire or of
--    another company named in this affaire's preparation, and an affaire whose preparation is not confirmed.
-- 4. Unchanged when an answer names the copy: the answer's generation and last page, first.
-- 5. The preparation as the command reads it: invalidated (confirmation cleared), no add on its copies; confirmed again,
--    traced on. A command that depends on it holds its row for share until the commit (a save waits for it); a copy an
--    answer names does not take that lock. No preparation row when the command looked: no copy, though a confirmation
--    commits before the copy is resolved.
-- 6. A copy the dossier replaced (a new generation of its piece) takes no tracé, though the file and the preparation's
--    snapshot still name it.
-- 7. A member operator in two companies writes only in the active one's affaires, either way round.
-- Isolation justified: the writer's refusals and the copy it records are not observable from a journey. Seeds are written
-- in replica mode (the preparation, the copies and their recorded sources, the launches and answers the writer only
-- reads). All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('d6a10000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.sign_in(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.f(n)::text, true);
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.f(n))::text, true);
$$;
create function pg_temp.digest(plan integer) returns text language sql immutable as $$
  select encode(sha256(convert_to('plan-confirme-fictif-' || plan, 'UTF8')), 'hex')
$$;

-- 1. The helper is the writer's own.
select is(has_function_privilege(role_name, 'private.takeoff_plan_trace_confirmed_copy(uuid, uuid, integer, uuid, uuid, text)',
  'EXECUTE'), false, 'private.takeoff_plan_trace_confirmed_copy: ' || role_name || ' cannot call it')
from unnest(array['authenticated', 'service_role', 'anon']) as role_name;

-- One company (10): the engineer who owns the affaires (1) and a director (3); another company (11) and its admin (5).
-- Member 1 is also an admin of company 11 (not its active company until section 7).
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select pg_temp.f(n), 'plan-traces-confirmed-' || n || '@example.test', '{}'::jsonb, now() from unnest(array[1, 3, 5]) as n;
update public.tenant_memberships set is_default = false where user_id::text like 'd6a10000-%';
insert into public.tenants (id, name, slug) values (pg_temp.f(10), 'Plans confirmés (fictif)', 'plan-traces-confirmed-test'),
  (pg_temp.f(11), 'Autre entreprise (fictive)', 'plan-traces-confirmed-other-test');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  (pg_temp.f(10), pg_temp.f(1), 'engineer', true, '2020-01-01'),
  (pg_temp.f(10), pg_temp.f(3), 'director', true, '2020-01-01'),
  (pg_temp.f(11), pg_temp.f(5), 'admin', true, '2020-01-01'),
  (pg_temp.f(11), pg_temp.f(1), 'admin', false, '2020-01-02');
-- Affaire 20 measured by hand; 22 another affaire of the same company; 23 an affaire whose preparation is not confirmed;
-- 24 where the preparation's lock is observed; 25 the other company's; 26 an affaire without a preparation row.
insert into public.estimate_projects (id, tenant_id, user_id, name) values
  (pg_temp.f(20), pg_temp.f(10), pg_temp.f(1), 'Affaire au plan sans lecture (fictive)'),
  (pg_temp.f(22), pg_temp.f(10), pg_temp.f(1), 'Autre affaire (fictive)'),
  (pg_temp.f(23), pg_temp.f(10), pg_temp.f(1), 'Affaire au cadrage modifié (fictive)'),
  (pg_temp.f(24), pg_temp.f(10), pg_temp.f(1), 'Affaire au verrou observé (fictive)'),
  (pg_temp.f(25), pg_temp.f(11), pg_temp.f(5), 'Affaire de l''autre entreprise (fictive)'),
  (pg_temp.f(26), pg_temp.f(10), pg_temp.f(1), 'Affaire sans préparation (fictive)');

set local session_replication_role = replica;
insert into public.plan_sets (id, tenant_id, project_id, name) values
  (pg_temp.f(40), pg_temp.f(10), pg_temp.f(20), 'Plans du dossier'), (pg_temp.f(42), pg_temp.f(10), pg_temp.f(22), 'Plans du dossier'),
  (pg_temp.f(43), pg_temp.f(10), pg_temp.f(23), 'Plans du dossier'), (pg_temp.f(44), pg_temp.f(10), pg_temp.f(24), 'Plans du dossier'),
  (pg_temp.f(45), pg_temp.f(11), pg_temp.f(25), 'Plans du dossier'), (pg_temp.f(46), pg_temp.f(10), pg_temp.f(26), 'Plans du dossier');
-- Copies (file n, piece 200 + n, generation f(700 + n), each the current copy of its piece; an upload has neither piece
-- nor generation):
--   100 a piece's copy confirmed, no page count anywhere but a launch's manifest (3 pages);
--   101 an upload confirmed with its page count (2);
--   102 confirmed in the preparation as « not confirmed »; 103 inactive; 104 not named by the preparation;
--   105 affaire 22's copy, 106 the other company's copy, both named by affaire 20's preparation;
--   107 confirmed (9 pages) and answered by a reading (generation « generation-de-lecture », page 2 searched);
--   108 confirmed with its row's page count only (4); 109 affaire 23's, whose preparation is no longer confirmed;
--   110 affaire 24's copy its preparation confirms, 111 affaire 24's copy a reading answered;
--   112 affaire 26's copy, which no preparation names yet.
insert into public.plan_files (id, tenant_id, plan_set_id, file_name, file_path, file_type, file_size_bytes, page_count, metadata)
select pg_temp.f(c.file), pg_temp.f(c.tenant), pg_temp.f(c.plan_set), 'plan-' || c.file || '.pdf',
  concat_ws('/', pg_temp.f(c.tenant), pg_temp.f(c.plan_set), pg_temp.f(c.file), 'plan-' || c.file || '.pdf'), 'application/pdf', 8,
  c.page_count, case when c.upload then '{}'::jsonb
    else jsonb_build_object('source', 'affaire-intake', 'intake_generation', pg_temp.f(700 + c.file),
      'intake_document_id', pg_temp.f(200 + c.file), 'intake_storage_path', 'dossier/plan-' || c.file || '.pdf') end
from (values (100, 10, 40, null::integer, false), (101, 10, 40, null, true), (102, 10, 40, null, false), (103, 10, 40, null, false),
  (104, 10, 40, 5, false), (105, 10, 42, 5, false), (106, 11, 45, 5, false), (107, 10, 40, null, false), (108, 10, 40, 4, false),
  (109, 10, 43, 5, false), (110, 10, 44, 5, false), (111, 10, 44, 5, false), (112, 10, 46, 5, false))
  c(file, tenant, plan_set, page_count, upload);
-- The pieces of the dossier, at the generation of their copy (what the plan-location resolver calls the current copy).
insert into public.affaire_intake_documents (id, tenant_id, project_id, upload_id, file_name, upload_status,
  classification_status, document_kind, document_priority, plan_copy_generation, storage_path, mime_type)
select (f.metadata ->> 'intake_document_id')::uuid, f.tenant_id, s.project_id, gen_random_uuid(), f.file_name, 'uploaded',
  'classified', 'plans', 'secondary', (f.metadata ->> 'intake_generation')::uuid, f.metadata ->> 'intake_storage_path',
  'application/pdf'
from public.plan_files f join public.plan_sets s on s.id = f.plan_set_id where f.id::text like 'd6a10000-%' and f.metadata ? 'source';
insert into public.takeoff_plan_location_sources (plan_file_id, plan_set_id, tenant_id, project_id, source_kind, source_id)
select f.id, f.plan_set_id, f.tenant_id, s.project_id,
  case when f.metadata ? 'source' then 'intake_document' else 'plan_file' end,
  case when f.metadata ? 'source' then (f.metadata ->> 'intake_document_id')::uuid else f.id end
from public.plan_files f join public.plan_sets s on s.id = f.plan_set_id where f.tenant_id in (pg_temp.f(10), pg_temp.f(11))
  and f.id::text like 'd6a10000-%';

create function pg_temp.source(file integer, plan_set integer, confirmed boolean default true, active boolean default true,
  page_count integer default null) returns jsonb language sql immutable as $$
  select jsonb_build_object('document_id', pg_temp.f(file), 'document_name', 'plan-' || file || '.pdf', 'kind', 'plan',
    'revision', null, 'source_version', 'version-fictive', 'pages', '[]'::jsonb, 'active', active, 'confirmed', confirmed,
    'plan_set_id', upper(pg_temp.f(plan_set)::text), 'page_count', page_count, 'content_hash', upper(pg_temp.digest(file)))
$$;
create function pg_temp.snapshot(sources jsonb) returns jsonb language sql immutable as $$
  select jsonb_build_object('schema_version', 1, 'preparation_revision', 1, 'confirmed_by', pg_temp.f(1),
    'confirmed_at', '2026-12-01T08:00:00Z', 'preparation', jsonb_build_object('sources', sources))
$$;
insert into public.takeoff_preparations (tenant_id, project_id, revision, draft, confirmed_snapshot, confirmed_at, confirmed_by,
  updated_by)
values (pg_temp.f(10), pg_temp.f(20), 1, '{}'::jsonb, pg_temp.snapshot(jsonb_build_array(pg_temp.source(100, 40),
    pg_temp.source(101, 40, page_count => 2), pg_temp.source(102, 40, confirmed => false), pg_temp.source(103, 40, active => false),
    pg_temp.source(105, 42), pg_temp.source(106, 45), pg_temp.source(107, 40, page_count => 9), pg_temp.source(108, 40))),
    '2026-12-01T08:00:00Z', pg_temp.f(1), pg_temp.f(1)),
  -- Affaire 23: confirmed once, then changed (the confirmation cleared).
  (pg_temp.f(10), pg_temp.f(23), 2, jsonb_build_object('sources', jsonb_build_array(pg_temp.source(109, 43))), null, null, null,
    pg_temp.f(1)),
  (pg_temp.f(10), pg_temp.f(24), 1, '{}'::jsonb, pg_temp.snapshot(jsonb_build_array(pg_temp.source(110, 44))),
    '2026-12-01T08:00:00Z', pg_temp.f(1), pg_temp.f(1)),
  (pg_temp.f(11), pg_temp.f(25), 1, '{}'::jsonb, pg_temp.snapshot(jsonb_build_array(pg_temp.source(106, 45))),
    '2026-12-01T08:00:00Z', pg_temp.f(5), pg_temp.f(5));
-- A launch of affaire 20 that sealed copy 100 with 3 pages (its analysis then failed: no answer), and one of affaire 22
-- that names it with 7 pages, which affaire 20 does not read.
insert into public.takeoff_launch_requests (id, tenant_id, project_id, origin, intent, intent_key, state, manifest)
values (pg_temp.f(500), pg_temp.f(10), pg_temp.f(20), 'automatic', 'initial', pg_temp.f(500), 'evaluating',
    jsonb_build_object('plans', jsonb_build_array(jsonb_build_object('plan_file_id', pg_temp.f(100), 'content_sha256',
      pg_temp.digest(100), 'page_count', 3)))),
  (pg_temp.f(502), pg_temp.f(10), pg_temp.f(22), 'automatic', 'initial', pg_temp.f(502), 'evaluating',
    jsonb_build_object('plans', jsonb_build_array(jsonb_build_object('plan_file_id', pg_temp.f(100), 'content_sha256',
      pg_temp.digest(100), 'page_count', 7))));
-- The postes (300 of affaire 20, 323, 324, 325 and 326 of affaires 23 to 26), and readings that answered poste 300 on copy
-- 107 and poste 324 on copy 111.
insert into public.takeoff_list_items (id, tenant_id, project_id, origin_kind, created_in_revision, created_by)
values (pg_temp.f(300), pg_temp.f(10), pg_temp.f(20), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(323), pg_temp.f(10), pg_temp.f(23), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(324), pg_temp.f(10), pg_temp.f(24), 'manual', 1, pg_temp.f(1)),
  (pg_temp.f(325), pg_temp.f(11), pg_temp.f(25), 'manual', 1, pg_temp.f(5)),
  (pg_temp.f(326), pg_temp.f(10), pg_temp.f(26), 'manual', 1, pg_temp.f(1));
insert into public.takeoff_jobs (id, tenant_id, project_id, plan_set_id, level, status, source_file_name, created_by)
values (pg_temp.f(1000), pg_temp.f(10), pg_temp.f(20), pg_temp.f(40), 'C', 'completed', 'plan-107.pdf', pg_temp.f(1)),
  (pg_temp.f(1001), pg_temp.f(10), pg_temp.f(24), pg_temp.f(44), 'C', 'completed', 'plan-111.pdf', pg_temp.f(1));
insert into public.takeoff_item_answers (id, tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id,
  plan_logical_id, plan_generation, plan_content_sha256, outcome, searched_pages, unreadable_pages, reasons, reason_code,
  observation_count, contribution_count, reading_revision, content_sha256)
values (pg_temp.f(2000), pg_temp.f(10), pg_temp.f(20), pg_temp.f(1000), pg_temp.f(3000), pg_temp.f(300), pg_temp.f(107),
  pg_temp.f(307), 'generation-de-lecture', pg_temp.digest(107), 'not_found', '{2}', '{}',
  '[{"code": "NOT_FOUND", "by": "model", "text": "Aucun tracé lu (fictif).", "chunk_id": null}]'::jsonb, 'NOT_FOUND', 0, 0, 1,
  repeat('c', 64)),
  (pg_temp.f(2001), pg_temp.f(10), pg_temp.f(24), pg_temp.f(1001), pg_temp.f(3001), pg_temp.f(324), pg_temp.f(111),
  pg_temp.f(311), pg_temp.f(811)::text, pg_temp.digest(111), 'not_found', '{1}', '{}',
  '[{"code": "NOT_FOUND", "by": "model", "text": "Aucun tracé lu (fictif).", "chunk_id": null}]'::jsonb, 'NOT_FOUND', 0, 0, 1,
  repeat('c', 64));
set local session_replication_role = origin;

-- The command's pieces: a page of copy `file` (its piece as logical identity, or the copy itself for the upload 101).
create function pg_temp.page(file integer, page integer default 1, generation text default null, sha text default null,
  logical integer default null) returns jsonb language sql immutable as $$
  select jsonb_build_object('plan_logical_id', pg_temp.f(coalesce(logical, case when file = 101 then 101 else 200 + file end)),
    'plan_file_id', pg_temp.f(file), 'plan_generation', generation, 'plan_content_sha256', coalesce(sha, pg_temp.digest(file)),
    'page', page, 'geometry', jsonb_build_object('version', 1, 'view_box', jsonb_build_array(0, 0, 5669.29, 2409.45),
      'rotation', 0, 'user_unit', 1, 'width', 5669.29, 'height', 2409.45))
$$;
create function pg_temp.add(intent integer, page jsonb, item integer default 300) returns jsonb language sql immutable as $$
  select jsonb_build_object('command_version', 1, 'intent_key', pg_temp.f(intent), 'page', page, 'seen_revision', 0,
    'gestures', jsonb_build_array(jsonb_build_object('type', 'add', 'id', pg_temp.f(intent + 1000), 'item_id', pg_temp.f(item),
      'kind', 'length', 'origin', 'hand', 'points', '[{"x": 0.1, "y": 0.5}, {"x": 0.6, "y": 0.5}]'::jsonb)))
$$;
create function pg_temp.edit(project integer, command jsonb) returns jsonb language sql as $$
  select public.edit_takeoff_plan_traces(pg_temp.f(project), command)
$$;

-- 1 (rights). A director reads the affaire but does not trace, on a confirmed copy as on a read one.
select pg_temp.sign_in(3);
set local role authenticated;
select throws_ok($$select pg_temp.edit(20, pg_temp.add(600, pg_temp.page(100)))$$, '42501', 'TAKEOFF_TRACES_FORBIDDEN',
  'a director writes no tracé on a confirmed copy');
reset role;

-- 2. A copy confirmed in the preparation, no answer: traced on.
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.edit(20, pg_temp.add(601, pg_temp.page(100))) ->> 'outcome', 'applied',
  'a tracé is laid on a piece''s copy the preparation confirmed, which no reading answered');
select is(pg_temp.edit(20, pg_temp.add(602, pg_temp.page(100, page => 3, generation => pg_temp.f(800)::text))) ->> 'outcome', 'applied',
  'on its last page, the one a launch of the affaire sealed, naming its own generation');
select throws_ok($$select pg_temp.edit(20, pg_temp.add(603, pg_temp.page(100, page => 4)))$$, '22023', 'TAKEOFF_TRACES_INVALID',
  'not beyond it (affaire 22''s launch, which says 7 pages, is not this affaire''s)');
select is(pg_temp.edit(20, pg_temp.add(604, pg_temp.page(101, page => 2))) ->> 'outcome', 'applied',
  'an upload confirmed in the preparation, up to the page count the preparation gives');
select throws_ok($$select pg_temp.edit(20, pg_temp.add(605, pg_temp.page(101, page => 3)))$$, '22023', 'TAKEOFF_TRACES_INVALID',
  'and not beyond');
select is(pg_temp.edit(20, pg_temp.add(606, pg_temp.page(108, page => 4))) ->> 'outcome', 'applied',
  'a copy with neither preparation nor launch page count: its row''s');
reset role;
select results_eq($$select g.page, g.plan_file_id, g.plan_generation from public.takeoff_count_pages g
    where g.project_id = pg_temp.f(20) order by g.plan_file_id, g.page$$,
  $$values (1, pg_temp.f(100), pg_temp.f(800)::text), (3, pg_temp.f(100), pg_temp.f(800)::text), (2, pg_temp.f(101), null),
    (4, pg_temp.f(108), pg_temp.f(808)::text)$$,
  'each new page records the confirmed copy and its own generation (none for an upload)');
select is((select count(*)::integer from public.takeoff_plan_traces where project_id = pg_temp.f(20) and removed_at is null), 4,
  'four tracés laid');
select pg_temp.sign_in(1);
set local role authenticated;
select is(jsonb_array_length(public.read_takeoff_plan_traces(pg_temp.f(20), pg_temp.f(300), pg_temp.digest(100)) -> 'pages'), 2,
  'the reader gives the confirmed copy''s pages');

-- 3. Refused, nothing written.
select throws_ok($$select pg_temp.edit(20, pg_temp.add(610, pg_temp.page(102)))$$, 'P0002', 'TAKEOFF_TRACES_PLAN_NOT_FOUND',
  'a copy the preparation names but does not confirm');
select throws_ok($$select pg_temp.edit(20, pg_temp.add(611, pg_temp.page(103)))$$, 'P0002', 'TAKEOFF_TRACES_PLAN_NOT_FOUND',
  'a copy the preparation leaves inactive');
select throws_ok($$select pg_temp.edit(20, pg_temp.add(612, pg_temp.page(104)))$$, 'P0002', 'TAKEOFF_TRACES_PLAN_NOT_FOUND',
  'a copy of the dossier the preparation does not name');
select throws_ok($$select pg_temp.edit(20, pg_temp.add(613, pg_temp.page(100, sha => repeat('a', 64))))$$, 'P0002',
  'TAKEOFF_TRACES_PLAN_NOT_FOUND', 'other bytes than the ones confirmed');
select throws_ok($$select pg_temp.edit(20, pg_temp.add(614, pg_temp.page(100, page => 2, generation => 'generation-autre')))$$,
  'P0002', 'TAKEOFF_TRACES_PLAN_NOT_FOUND', 'another generation than the copy''s');
select throws_ok($$select pg_temp.edit(20, pg_temp.add(615, pg_temp.page(100, page => 2, logical => 100)))$$, 'P0002',
  'TAKEOFF_TRACES_PLAN_NOT_FOUND', 'another logical identity than the copy''s piece');
select throws_ok($$select pg_temp.edit(20, pg_temp.add(616, pg_temp.page(105)))$$, 'P0002', 'TAKEOFF_TRACES_PLAN_NOT_FOUND',
  'another affaire''s copy, though this affaire''s preparation names it');
select throws_ok($$select pg_temp.edit(20, pg_temp.add(617, pg_temp.page(106)))$$, 'P0002', 'TAKEOFF_TRACES_PLAN_NOT_FOUND',
  'another company''s copy, though this affaire''s preparation names it');
select throws_ok($$select pg_temp.edit(23, pg_temp.add(618, pg_temp.page(109), item => 323))$$, 'P0002',
  'TAKEOFF_TRACES_PLAN_NOT_FOUND', 'an affaire whose preparation is no longer confirmed');
reset role;
select pg_temp.sign_in(5);
set local role authenticated;
select throws_ok($$select pg_temp.edit(20, pg_temp.add(619, pg_temp.page(100, page => 2)))$$, '42501', 'TAKEOFF_TRACES_FORBIDDEN',
  'the other company''s admin writes nothing in this affaire');
reset role;
select is((select count(*)::integer from public.takeoff_plan_trace_commands where tenant_id = pg_temp.f(10)), 4,
  'no refused command left a trace');
select is((select count(*)::integer from public.takeoff_count_pages where plan_file_id in (pg_temp.f(102), pg_temp.f(103),
  pg_temp.f(104), pg_temp.f(105), pg_temp.f(106), pg_temp.f(109))), 0, 'nor a page');

-- 4. A copy an answer names: the answer's generation and last page, first (its piece's copy is also confirmed, with its
--    own generation and 9 pages).
select results_eq($$select plan_file_id, plan_generation from private.takeoff_plan_trace_sealed_copy(pg_temp.f(10), pg_temp.f(20),
    pg_temp.f(307), pg_temp.f(107), null, pg_temp.digest(107))$$,
  $$values (pg_temp.f(107), 'generation-de-lecture'::text)$$, 'the answer''s copy and generation');
select is(private.takeoff_plan_trace_last_page(pg_temp.f(10), pg_temp.f(20), pg_temp.f(307), pg_temp.f(107), pg_temp.digest(107)),
  2, 'the last page its answers know, not the preparation''s');
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.edit(20, pg_temp.add(620, pg_temp.page(107, page => 2))) ->> 'outcome', 'applied', 'a tracé on the answered copy');
select throws_ok($$select pg_temp.edit(20, pg_temp.add(621, pg_temp.page(107, page => 3)))$$, '22023', 'TAKEOFF_TRACES_INVALID',
  'not beyond the page its answers know');
select throws_ok($$select pg_temp.edit(20, pg_temp.add(622, pg_temp.page(107, page => 2, generation => pg_temp.f(807)::text)))$$,
  'P0002', 'TAKEOFF_TRACES_PLAN_NOT_FOUND', 'nor under the generation the preparation''s copy would give');
reset role;
select is((select plan_generation from public.takeoff_count_pages where plan_file_id = pg_temp.f(107) and page = 2),
  'generation-de-lecture', 'its page records the answer''s generation');

-- 5. The preparation as the command reads it.
-- 5a. The lock, in affaire 24, whose preparation row no command of this test touched before: a command on a copy an answer
--     names leaves it without a locker; an add on the copy the preparation confirms holds it (for share) until the commit,
--     so that a save of the preparation, which updates the row, waits for this transaction.
create function pg_temp.preparation_locked(project integer) returns boolean language sql stable as $$
  select xmax = pg_current_xact_id()::xid from public.takeoff_preparations where project_id = pg_temp.f(project)
$$;
select is(pg_temp.preparation_locked(24), false, 'affaire 24''s preparation has no locker yet');
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.edit(24, pg_temp.add(625, pg_temp.page(111), item => 324)) ->> 'outcome', 'applied',
  'a tracé on the copy a reading answered');
reset role;
select is(pg_temp.preparation_locked(24), false, 'does not hold the preparation');
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.edit(24, pg_temp.add(626, pg_temp.page(110), item => 324)) ->> 'outcome', 'applied',
  'a tracé on the copy the preparation confirms');
reset role;
select is(pg_temp.preparation_locked(24), true, 'holds the preparation''s row until the commit');
-- 5b. A save that clears affaire 20's confirmation leaves no copy to trace on; confirmed again, the copy takes tracés.
create temp table confirmed_twenty as
  select confirmed_snapshot, confirmed_at, confirmed_by from public.takeoff_preparations where project_id = pg_temp.f(20);
set local session_replication_role = replica;
update public.takeoff_preparations set revision = 2, confirmed_snapshot = null, confirmed_at = null, confirmed_by = null
where project_id = pg_temp.f(20);
set local session_replication_role = origin;
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select pg_temp.edit(20, pg_temp.add(630, pg_temp.page(100, page => 2)))$$, 'P0002',
  'TAKEOFF_TRACES_PLAN_NOT_FOUND', 'once the confirmation is cleared, its copy takes no tracé');
select is(pg_temp.edit(20, pg_temp.add(631, pg_temp.page(107))) ->> 'outcome', 'applied', 'a copy an answer names still does');
reset role;
set local session_replication_role = replica;
update public.takeoff_preparations p set revision = 3, confirmed_snapshot = c.confirmed_snapshot || '{"preparation_revision": 3}',
  confirmed_at = c.confirmed_at, confirmed_by = c.confirmed_by
from confirmed_twenty c where p.project_id = pg_temp.f(20);
set local session_replication_role = origin;
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.edit(20, pg_temp.add(632, pg_temp.page(100, page => 2))) ->> 'outcome', 'applied',
  'confirmed again, its copy takes a tracé');
reset role;
-- 5c. No preparation row when the command looks: no copy but the answers', even when a confirmation commits before the
--     copy is resolved. That commit, by another session between the command's lock and its resolution, is simulated in
--     this transaction: the command checks the right once before its locks and once after them; for this section only,
--     a wrapper around the right (whose answer it keeps) confirms affaire 26's preparation at that second check, and
--     counts it in a sequence, which a refused command's rollback does not undo.
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select pg_temp.edit(26, pg_temp.add(660, pg_temp.page(112), item => 326))$$, 'P0002',
  'TAKEOFF_TRACES_PLAN_NOT_FOUND', 'an affaire without a preparation has no copy to trace on');
reset role;
-- A confirmation as the preparation's guard accepts it from the affaire's engineer (no replica mode needed).
create temp table late_preparation as
  select pg_temp.f(10) as tenant_id, pg_temp.f(26) as project_id, 1 as revision,
    jsonb_build_object('sources', jsonb_build_array(pg_temp.source(112, 46))) as draft,
    pg_temp.snapshot(jsonb_build_array(pg_temp.source(112, 46))) || '{"readiness": {"can_launch": true}}' as confirmed_snapshot,
    '2026-12-01T08:00:00Z'::timestamptz as confirmed_at, pg_temp.f(1) as confirmed_by, pg_temp.f(1) as updated_by;
create temp sequence late_confirmations;
alter function private.can_access_takeoff_scope(uuid, uuid, uuid, boolean) rename to can_access_takeoff_scope_under_test;
create function private.can_access_takeoff_scope(p_tenant uuid, p_project uuid, p_item uuid, p_operator boolean)
returns boolean language plpgsql volatile security definer set search_path = '' as $$
begin
  if pg_catalog.current_setting('test.late_preparation', true) = 'before the locks' then
    perform pg_catalog.set_config('test.late_preparation', 'after the locks', true);
  elsif pg_catalog.current_setting('test.late_preparation', true) = 'after the locks' then
    perform pg_catalog.set_config('test.late_preparation', 'confirmed', true);
    insert into public.takeoff_preparations (tenant_id, project_id, revision, draft, confirmed_snapshot, confirmed_at,
      confirmed_by, updated_by)
    select l.tenant_id, l.project_id, l.revision, l.draft, l.confirmed_snapshot, l.confirmed_at, l.confirmed_by, l.updated_by
    from pg_temp.late_preparation l;
    perform pg_catalog.nextval('pg_temp.late_confirmations');
  end if;
  return private.can_access_takeoff_scope_under_test(p_tenant, p_project, p_item, p_operator);
end;
$$;
select set_config('test.late_preparation', 'before the locks', true);
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select pg_temp.edit(26, pg_temp.add(661, pg_temp.page(112), item => 326))$$, 'P0002',
  'TAKEOFF_TRACES_PLAN_NOT_FOUND', 'a preparation confirmed after the command found none names no copy to it');
reset role;
select is((select case when is_called then last_value else 0 end from late_confirmations), 1::bigint,
  'the preparation was confirmed between the lock and the copy''s resolution');
select set_config('test.late_preparation', '', true);
drop function private.can_access_takeoff_scope(uuid, uuid, uuid, boolean);
alter function private.can_access_takeoff_scope_under_test(uuid, uuid, uuid, boolean) rename to can_access_takeoff_scope;
-- Confirmed before the next command looks: that one traces on the copy.
insert into public.takeoff_preparations (tenant_id, project_id, revision, draft, confirmed_snapshot, confirmed_at, confirmed_by,
  updated_by)
select tenant_id, project_id, revision, draft, confirmed_snapshot, confirmed_at, confirmed_by, updated_by from late_preparation;
select pg_temp.sign_in(1);
set local role authenticated;
select is(pg_temp.edit(26, pg_temp.add(662, pg_temp.page(112), item => 326)) ->> 'outcome', 'applied',
  'the next command, which holds the confirmed preparation, traces on its copy');
reset role;

-- 6. A copy the dossier replaced: the piece moves to a new generation (its new copy not yet made); copy 100's file and the
--    preparation's snapshot stay, naming it.
set local session_replication_role = replica;
update public.affaire_intake_documents set plan_copy_generation = pg_temp.f(950) where id = pg_temp.f(300);
set local session_replication_role = origin;
select ok(exists (select 1 from public.plan_files where id = pg_temp.f(100))
  and (select confirmed_snapshot::text like '%' || pg_temp.f(100) || '%' from public.takeoff_preparations
    where project_id = pg_temp.f(20)), 'the replaced copy''s file and the snapshot that names it remain');
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select pg_temp.edit(20, pg_temp.add(640, pg_temp.page(100)))$$, 'P0002', 'TAKEOFF_TRACES_PLAN_NOT_FOUND',
  'a copy its piece no longer has as current takes no tracé, on a page already registered');
select throws_ok($$select pg_temp.edit(20, pg_temp.add(641, pg_temp.page(100, page => 2, generation => pg_temp.f(800)::text)))$$,
  'P0002', 'TAKEOFF_TRACES_PLAN_NOT_FOUND', 'nor on a new page, naming its old generation');
reset role;

-- 7. Member 1 is an operator of company 10 (engineer, owner of its affaires) and of company 11 (admin). With 10 active,
--    nothing is written in company 11's affaire; with 11 active, the reverse.
select pg_temp.sign_in(1);
set local role authenticated;
select throws_ok($$select pg_temp.edit(25, pg_temp.add(650, pg_temp.page(106), item => 325))$$, '42501',
  'TAKEOFF_TRACES_FORBIDDEN', 'company 10 active: no tracé in company 11''s affaire, though its preparation confirms the copy');
reset role;
update public.tenant_memberships set is_default = false where user_id = pg_temp.f(1);
update public.tenant_memberships set is_default = true where user_id = pg_temp.f(1) and tenant_id = pg_temp.f(11);
select pg_temp.sign_in(1);
set local role authenticated;
select is(public.current_tenant_id(), pg_temp.f(11), 'company 11 is now member 1''s active company');
select is(pg_temp.edit(25, pg_temp.add(651, pg_temp.page(106), item => 325)) ->> 'outcome', 'applied',
  'a tracé on the copy company 11''s preparation confirms');
select throws_ok($$select pg_temp.edit(20, pg_temp.add(652, pg_temp.page(108, page => 4)))$$, '42501', 'TAKEOFF_TRACES_FORBIDDEN',
  'and none in company 10''s affaire');
reset role;
select results_eq($$select t.project_id, t.created_by from public.takeoff_plan_traces t
    join public.takeoff_count_pages g on g.id = t.page_id where g.plan_file_id = pg_temp.f(106)$$,
  $$values (pg_temp.f(25), pg_temp.f(1))$$, 'the one tracé on company 11''s copy, in its affaire');

select * from finish();
rollback;
