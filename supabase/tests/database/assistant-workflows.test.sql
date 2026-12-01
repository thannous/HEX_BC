begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

\ir ../fixtures/order-items-estimate.sql

select pg_temp.ro29_version('29500000-0000-4000-8000-000000000010', '29500000-0000-4000-8000-000000000101',
  jsonb_build_array(
    pg_temp.ro29_section('29500000-0000-4000-8100-000000000010', null, 1, 'Lot'),
    pg_temp.ro29_line('29500000-0000-4000-8100-000000000011', '29500000-0000-4000-8100-000000000010', 1, 'Support')));
insert into private.estimate_source_reviews(id, tenant_id, project_id, version_id)
values ('29500000-0000-4000-8000-000000000601', current_setting('test.tenant_id')::uuid,
  '29500000-0000-4000-8000-000000000010', '29500000-0000-4000-8000-000000000101');
insert into private.estimate_source_coverage_requirements(id, review_id, revision, prescription, expected_service, scope, archived)
select ('29500000-0000-4000-8000-00000000061' || entry.n)::uuid, '29500000-0000-4000-8000-000000000601',
  1, entry.prescription, 'Pose', '{}', entry.archived
from (values (1, 'Calfeutrement', false), (2, 'Support', false), (3, 'Repérage', false), (4, 'Habillage', true))
  as entry(n, prescription, archived);
insert into private.estimate_source_coverage_links(id, requirement_id, kind, item_id, justification, target_key)
values (gen_random_uuid(), '29500000-0000-4000-8000-000000000612', 'line',
  '29500000-0000-4000-8100-000000000011', 'Repris au devis', 'line:29500000-0000-4000-8100-000000000011');
insert into private.estimate_source_reference_copies (
  id, review_id, actor_id, preparation_key, canonical_request, source_document_identity, source_upload_identity,
  source_metadata, object_path, state, storage_object_id, sha256, byte_size, page_count, verified_at
) values ('29500000-0000-4000-8000-000000000651', '29500000-0000-4000-8000-000000000601',
  '29500000-0000-4000-8000-000000000001', gen_random_uuid(), '{}', gen_random_uuid(), gen_random_uuid(),
  '{"file_name":"CCTP lot 12.pdf"}', 'assistant-fixture/cctp.pdf', 'verified', gen_random_uuid(), repeat('a',64), 100, 4, now());
insert into private.estimate_source_coverage_citations(id, requirement_id, copy_id, page, excerpt)
values
  (gen_random_uuid(), '29500000-0000-4000-8000-000000000611', '29500000-0000-4000-8000-000000000651', 3, 'Calfeutrer les réservations.'),
  (gen_random_uuid(), '29500000-0000-4000-8000-000000000613', '29500000-0000-4000-8000-000000000651', 5, 'Page hors copie.');
insert into public.material_request_technicians (id, tenant_id, name) values
  ('29500000-0000-4000-8000-000000000701', current_setting('test.tenant_id')::uuid, 'Alex Martin');

select is(pg_temp.ro29_call('29500000-0000-4000-8000-000000000001', $$
  select public.read_assistant_unlinked_cctp_requirements('29500000-0000-4000-8000-000000000101', null, 1)
$$)::jsonb, '{
  "items":[{"id":"29500000-0000-4000-8000-000000000611","prescription":"Calfeutrement",
    "citation":{"copyId":"29500000-0000-4000-8000-000000000651","page":3,"excerpt":"Calfeutrer les réservations."}}],
  "nextAfterId":"29500000-0000-4000-8000-000000000611"
}'::jsonb, 'the first unlinked CCTP result gives its physical PDF page and the cursor');
select is(pg_temp.ro29_call('29500000-0000-4000-8000-000000000001', $$
  select public.read_assistant_unlinked_cctp_requirements('29500000-0000-4000-8000-000000000101',
    '29500000-0000-4000-8000-000000000611', 1)
$$)::jsonb, '{
  "items":[{"id":"29500000-0000-4000-8000-000000000613","prescription":"Repérage","citation":null}],
  "nextAfterId":null
}'::jsonb, 'the next page skips linked and archived requirements and omits out-of-bounds citations');
-- This member is an admin in both companies. Their active membership determines which CCTP the RPC reads.
update public.tenant_memberships set is_default = false
  where user_id = '29500000-0000-4000-8000-000000000002';
update public.tenant_memberships set is_default = true
  where user_id = '29500000-0000-4000-8000-000000000002' and tenant_id <> current_setting('test.tenant_id')::uuid;
select is(pg_temp.ro29_call('29500000-0000-4000-8000-000000000002', $$
  select public.read_assistant_unlinked_cctp_requirements('29500000-0000-4000-8000-000000000101')
$$), '42501 SOURCE_COVERAGE_ACCESS_DENIED', 'membership in the inactive company does not allow access to its CCTP');
update public.tenant_memberships set is_default = false
  where user_id in ('29500000-0000-4000-8000-000000000002', '29500000-0000-4000-8000-000000000004');
update public.tenant_memberships set is_default = true
  where user_id in ('29500000-0000-4000-8000-000000000002', '29500000-0000-4000-8000-000000000004')
    and tenant_id = current_setting('test.tenant_id')::uuid;
select is(pg_temp.ro29_call('29500000-0000-4000-8000-000000000002', $$
  select public.read_assistant_unlinked_cctp_requirements('29500000-0000-4000-8000-000000000101')->'items'->0->>'id'
$$), '29500000-0000-4000-8000-000000000611', 'the same member reads the requirement after switching the active company');

-- Requirements to arbitrate: the current treatment is the last decision's, « unresolved » without one. 615 has no
-- link and was arbitrated « Exclu »; 616 was explicitly left « Non arbitré »; 612 is linked to a line but undecided.
insert into private.estimate_source_coverage_requirements(id, review_id, revision, prescription, expected_service, scope)
values ('29500000-0000-4000-8000-000000000615', '29500000-0000-4000-8000-000000000601', 1, 'Isolation', 'Pose', '{}'),
  ('29500000-0000-4000-8000-000000000616', '29500000-0000-4000-8000-000000000601', 1, 'Raccords', 'Pose', '{}');
insert into private.estimate_source_coverage_events(id, project_id, review_id, version_identity, requirement_id, entity_id,
  entity_revision, operation_key, operation, canonical_request, decision, reason, actor_id)
select ('29500000-0000-4000-8000-00000000062' || entry.n)::uuid, '29500000-0000-4000-8000-000000000010',
  '29500000-0000-4000-8000-000000000601', '29500000-0000-4000-8000-000000000101',
  ('29500000-0000-4000-8000-00000000061' || entry.n)::uuid, ('29500000-0000-4000-8000-00000000061' || entry.n)::uuid,
  2, gen_random_uuid(), 'decision', '{}', jsonb_build_object('treatment', entry.treatment), 'Recette',
  '29500000-0000-4000-8000-000000000001'
from (values (5, 'excluded'), (6, 'unresolved')) as entry(n, treatment);
update private.estimate_source_coverage_requirements
  set revision = 2, last_decision_id = ('29500000-0000-4000-8000-00000000062' || right(id::text, 1))::uuid
  where id in ('29500000-0000-4000-8000-000000000615', '29500000-0000-4000-8000-000000000616');

create function pg_temp.to_arbitrate(p_actor uuid, p_after uuid default null, p_limit integer default 10) returns text
language sql as $$
  select pg_temp.ro29_call(p_actor, format(
    'select public.read_assistant_cctp_requirements_to_arbitrate(%L, %L, %s)',
    '29500000-0000-4000-8000-000000000101', p_after, p_limit));
$$;
select is((select jsonb_agg(item->>'id') from jsonb_array_elements(
    pg_temp.to_arbitrate('29500000-0000-4000-8000-000000000001')::jsonb->'items') item),
  '["29500000-0000-4000-8000-000000000611","29500000-0000-4000-8000-000000000612",
    "29500000-0000-4000-8000-000000000613","29500000-0000-4000-8000-000000000616"]'::jsonb,
  'an excluded requirement without a link is left out; a linked or explicitly unresolved one is listed');
select is(pg_temp.to_arbitrate('29500000-0000-4000-8000-000000000001', null, 2)::jsonb, '{
  "items":[{"id":"29500000-0000-4000-8000-000000000611","prescription":"Calfeutrement",
    "citation":{"copyId":"29500000-0000-4000-8000-000000000651","page":3,"excerpt":"Calfeutrer les réservations.",
      "fileName":"CCTP lot 12.pdf"}},
    {"id":"29500000-0000-4000-8000-000000000612","prescription":"Support","citation":null}],
  "nextAfterId":"29500000-0000-4000-8000-000000000612","canDecide":true
}'::jsonb, 'the owning engineer reads a page with the copy name of its citation, the cursor and the right to decide');
select is(pg_temp.to_arbitrate('29500000-0000-4000-8000-000000000001', '29500000-0000-4000-8000-000000000612', 2)::jsonb
  - 'canDecide', '{
  "items":[{"id":"29500000-0000-4000-8000-000000000613","prescription":"Repérage","citation":null},
    {"id":"29500000-0000-4000-8000-000000000616","prescription":"Raccords","citation":null}],
  "nextAfterId":null
}'::jsonb, 'the last page skips the archived and arbitrated requirements and has no cursor');
select is(pg_temp.to_arbitrate('29500000-0000-4000-8000-000000000001', null, 11),
  '22023 SOURCE_COVERAGE_INVALID_INPUT', 'a page holds 10 requirements at most');
select is(pg_temp.to_arbitrate('29500000-0000-4000-8000-000000000004'),
  '42501 SOURCE_COVERAGE_ACCESS_DENIED', 'a viewer of the company cannot read the requirements of an affaire');
update public.tenant_memberships set is_default = false where user_id = '29500000-0000-4000-8000-000000000003';
update public.tenant_memberships set role = 'director', is_default = true
  where user_id = '29500000-0000-4000-8000-000000000003' and tenant_id = current_setting('test.tenant_id')::uuid;
select is(pg_temp.to_arbitrate('29500000-0000-4000-8000-000000000003')::jsonb->'canDecide', 'false'::jsonb,
  'a director reads the requirements but may not decide them');
update public.tenant_memberships set is_default = false where user_id = '29500000-0000-4000-8000-000000000002';
update public.tenant_memberships set is_default = true
  where user_id = '29500000-0000-4000-8000-000000000002' and tenant_id <> current_setting('test.tenant_id')::uuid;
select is(pg_temp.to_arbitrate('29500000-0000-4000-8000-000000000002'),
  '42501 SOURCE_COVERAGE_ACCESS_DENIED', 'an admin whose active company is another one cannot read them');
update public.tenant_memberships set is_default = false where user_id = '29500000-0000-4000-8000-000000000002';
update public.tenant_memberships set is_default = true
  where user_id = '29500000-0000-4000-8000-000000000002' and tenant_id = current_setting('test.tenant_id')::uuid;
-- The emission workflow is not what is tested here: its triggers are set aside for this status change only.
set local session_replication_role = replica;
update public.estimate_versions set status = 'sent' where id = '29500000-0000-4000-8000-000000000101';
set local session_replication_role = origin;
select is(pg_temp.to_arbitrate('29500000-0000-4000-8000-000000000002')::jsonb->'canDecide', 'false'::jsonb,
  'back in the company, the admin reads them but may not decide on an estimate that is no longer a draft');
set local session_replication_role = replica;
update public.estimate_versions set status = 'draft' where id = '29500000-0000-4000-8000-000000000101';
set local session_replication_role = origin;

-- Only the last decision counts. 617 was arbitrated « Exclu », then set back to « Non arbitré »: it is listed again.
-- 618 was left « Non arbitré », then arbitrated « Exclu »: it leaves the list.
insert into private.estimate_source_coverage_requirements(id, review_id, revision, prescription, expected_service, scope)
values ('29500000-0000-4000-8000-000000000617', '29500000-0000-4000-8000-000000000601', 1, 'Ventilation', 'Pose', '{}'),
  ('29500000-0000-4000-8000-000000000618', '29500000-0000-4000-8000-000000000601', 1, 'Peinture', 'Pose', '{}');
insert into private.estimate_source_coverage_events(id, project_id, review_id, version_identity, requirement_id, entity_id,
  entity_revision, operation_key, operation, canonical_request, decision, reason, actor_id)
select entry.event_id::uuid, '29500000-0000-4000-8000-000000000010',
  '29500000-0000-4000-8000-000000000601', '29500000-0000-4000-8000-000000000101',
  entry.requirement_id::uuid, entry.requirement_id::uuid, entry.revision, gen_random_uuid(), 'decision', '{}',
  jsonb_build_object('treatment', entry.treatment), 'Recette', '29500000-0000-4000-8000-000000000001'
from (values
  ('29500000-0000-4000-8000-000000000671', '29500000-0000-4000-8000-000000000617', 2, 'excluded'),
  ('29500000-0000-4000-8000-000000000672', '29500000-0000-4000-8000-000000000617', 3, 'unresolved'),
  ('29500000-0000-4000-8000-000000000681', '29500000-0000-4000-8000-000000000618', 2, 'unresolved'),
  ('29500000-0000-4000-8000-000000000682', '29500000-0000-4000-8000-000000000618', 3, 'excluded')
) as entry(event_id, requirement_id, revision, treatment);
update private.estimate_source_coverage_requirements
  set revision = 3, last_decision_id = ('29500000-0000-4000-8000-0000000006' || right(id::text, 1) || '2')::uuid
  where id in ('29500000-0000-4000-8000-000000000617', '29500000-0000-4000-8000-000000000618');
select is((select jsonb_agg(item->>'id') from jsonb_array_elements(
    pg_temp.to_arbitrate('29500000-0000-4000-8000-000000000001', '29500000-0000-4000-8000-000000000616')::jsonb->'items') item),
  '["29500000-0000-4000-8000-000000000617"]'::jsonb,
  'excluded then set back to unresolved is listed again; unresolved then excluded leaves the list');

create function pg_temp.assistant_save(p_id uuid, p_actor uuid, p_quantity numeric) returns text language sql as $$
  select pg_temp.ro29_call(p_actor, format(
    'select public.save_assistant_material_draft(%L,%L,%L,%L,%L,%L,%L,%L)',
    p_id, '29500000-0000-4000-8000-000000000010', '29500000-0000-4000-8000-000000000701',
    'Coude', p_quantity, 'pièce', 'DN 50', '2026-12-03'));
$$;
select is(pg_temp.assistant_save('29500000-0000-4000-8000-000000000801', '29500000-0000-4000-8000-000000000001', 12),
  '29500000-0000-4000-8000-000000000801', 'the affaire owner can submit the material draft');
select results_eq($$
  select request.technician_id, request.needed_on, request.source_text, line.position, line.product_type,
    line.quantity, line.unit, line.dimension, line.status, line.original_text
  from public.material_requests request join public.material_request_lines line on line.request_id = request.id
  where request.id = '29500000-0000-4000-8000-000000000801'
$$, $$values ('29500000-0000-4000-8000-000000000701'::uuid, date '2026-12-03', null::text,
  1, 'Coude', 12::numeric, 'pièce', 'DN 50', 'draft', null::text)$$, 'the saved request contains the confirmed draft line without keeping the words dictated');
select is(pg_temp.assistant_save('29500000-0000-4000-8000-000000000801', '29500000-0000-4000-8000-000000000001', 12),
  '29500000-0000-4000-8000-000000000801', 'retrying the same confirmation returns the existing request');
select is(pg_temp.assistant_save('29500000-0000-4000-8000-000000000801', '29500000-0000-4000-8000-000000000001', 13),
  '23505 ASSISTANT_MATERIAL_DRAFT_CONFLICT', 'the same confirmation ID cannot overwrite a draft');
select matches(pg_temp.assistant_save('29500000-0000-4000-8000-000000000802', '29500000-0000-4000-8000-000000000004', 12),
  '^42501 ', 'a reader cannot submit a material draft');

-- A duplicate line ID forces an error after header insertion. The header must roll back.
insert into public.material_request_lines(id, request_id, position, product_type)
values ('29500000-0000-4000-8000-000000000803', '29500000-0000-4000-8000-000000000801', 2, 'Raccord');
select matches(pg_temp.assistant_save('29500000-0000-4000-8000-000000000803', '29500000-0000-4000-8000-000000000001', 12),
  '^23505 ', 'a line insertion failure is surfaced');
select is((select count(*) from public.material_requests where id in (
  '29500000-0000-4000-8000-000000000802', '29500000-0000-4000-8000-000000000803')),
  0::bigint, 'denied and failed saves leave no empty requests');

-- TI-744: one confirmation saves a request and all its dictated lines, or nothing.
insert into public.material_request_technicians (id, tenant_id, name, is_active) values
  ('29500000-0000-4000-8000-000000000702', current_setting('test.tenant_id')::uuid, 'Camille Richard', false),
  ('29500000-0000-4000-8000-000000000703', (select tenant_id from public.tenant_memberships
    where user_id = '29500000-0000-4000-8000-000000000005' limit 1), 'Alex Martin', true);
create function pg_temp.material_lines(p_count integer) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('product_type', 'Article ' || n, 'quantity', n, 'unit', 'u', 'dimension', null) order by n)
  from generate_series(1, p_count) n
$$;
create function pg_temp.save_request(p_id uuid, p_actor uuid, p_lines jsonb,
  p_technician uuid default '29500000-0000-4000-8000-000000000701', p_urgent boolean default true) returns text language sql as $$
  select pg_temp.ro29_call(p_actor, format(
    'select public.save_assistant_material_request(p_id => %L, p_project_id => %L, p_lines => %L::jsonb, '
      'p_technician_id => %L, p_needed_on => %L, p_is_urgent => %L)',
    p_id, '29500000-0000-4000-8000-000000000010', p_lines, p_technician, '2026-12-03', p_urgent));
$$;
create temporary table dictated as select '[
  {"product_type":"Coude cuivre","quantity":12,"unit":"u","dimension":"42"},
  {"product_type":" Vanne à sphère ","quantity":6,"unit":"u","dimension":"DN 50"},
  {"product_type":"Tube cuivre","quantity":30.5,"unit":"m","dimension":" 42×1,5 "}
]'::jsonb as lines;

select is(pg_temp.save_request('29500000-0000-4000-8000-000000000811', '29500000-0000-4000-8000-000000000001',
  (select lines from dictated)), '29500000-0000-4000-8000-000000000811', 'the affaire owner saves a request of three lines');
select results_eq($$
  select request.technician_id, request.needed_on, request.is_urgent, request.source_text, line.position, line.product_type,
    line.quantity, line.unit, line.dimension, line.status, line.quantity_doubtful, line.original_text
  from public.material_requests request join public.material_request_lines line on line.request_id = request.id
  where request.id = '29500000-0000-4000-8000-000000000811' order by line.position
$$, $$values
  ('29500000-0000-4000-8000-000000000701'::uuid, date '2026-12-03', true, null::text, 1, 'Coude cuivre', 12::numeric, 'u', '42', 'draft', false, null::text),
  ('29500000-0000-4000-8000-000000000701'::uuid, date '2026-12-03', true, null::text, 2, 'Vanne à sphère', 6::numeric, 'u', 'DN 50', 'draft', false, null::text),
  ('29500000-0000-4000-8000-000000000701'::uuid, date '2026-12-03', true, null::text, 3, 'Tube cuivre', 30.5::numeric, 'm', '42×1,5', 'draft', false, null::text)
$$, 'the request keeps the technician, the date, the urgency and the lines in the dictated order, without the dictated words');
select is(pg_temp.save_request('29500000-0000-4000-8000-000000000811', '29500000-0000-4000-8000-000000000001',
  (select lines from dictated)), '29500000-0000-4000-8000-000000000811', 'resending the same confirmation returns the saved request');
select results_eq($$
  select pg_temp.save_request('29500000-0000-4000-8000-000000000811', '29500000-0000-4000-8000-000000000001', variant.lines,
    variant.technician, variant.urgent)
  from (values
    (1, (select jsonb_set(lines, '{1,quantity}', '8') from dictated), '29500000-0000-4000-8000-000000000701'::uuid, true),
    (2, (select lines - 2 from dictated), '29500000-0000-4000-8000-000000000701'::uuid, true),
    (3, (select jsonb_build_array(lines->1, lines->0, lines->2) from dictated), '29500000-0000-4000-8000-000000000701'::uuid, true),
    (4, (select lines from dictated), '29500000-0000-4000-8000-000000000701'::uuid, false),
    (5, (select lines from dictated), null::uuid, true)
  ) as variant(n, lines, technician, urgent) order by variant.n
$$, $$values ('23505 ASSISTANT_MATERIAL_DRAFT_CONFLICT'), ('23505 ASSISTANT_MATERIAL_DRAFT_CONFLICT'),
  ('23505 ASSISTANT_MATERIAL_DRAFT_CONFLICT'), ('23505 ASSISTANT_MATERIAL_DRAFT_CONFLICT'), ('23505 ASSISTANT_MATERIAL_DRAFT_CONFLICT')$$,
  'a resend that changes a quantity, a line, the order, the urgency or the technician is a conflict');
select results_eq($$
  select count(*), sum(line.quantity) from public.material_request_lines line
  where line.request_id = '29500000-0000-4000-8000-000000000811'
$$, $$values (3::bigint, 48.5::numeric)$$, 'resends and conflicts leave the saved lines as they were');

select is(pg_temp.save_request('29500000-0000-4000-8000-000000000812', '29500000-0000-4000-8000-000000000001',
  pg_temp.material_lines(50), null), '29500000-0000-4000-8000-000000000812', 'fifty lines without a technician are saved');
select is((select count(*) from public.material_request_lines where request_id = '29500000-0000-4000-8000-000000000812'),
  50::bigint, 'the fiftieth line is saved');
select is(pg_temp.save_request('29500000-0000-4000-8000-000000000813', '29500000-0000-4000-8000-000000000001',
  pg_temp.material_lines(51)), '22023 ASSISTANT_MATERIAL_DRAFT_LINE_LIMIT', 'a dictated request holds fifty lines at most');
select is(pg_temp.save_request('29500000-0000-4000-8000-000000000814', '29500000-0000-4000-8000-000000000001',
  (select jsonb_set(lines, '{1,quantity}', '0') from dictated)), '22023 ASSISTANT_MATERIAL_DRAFT_INVALID',
  'an invalid line in the middle refuses the whole request');
select matches(pg_temp.save_request('29500000-0000-4000-8000-000000000815', '29500000-0000-4000-8000-000000000004',
  (select lines from dictated)), '^42501 ',
  'a member who cannot write the affaire''s requests saves nothing');
-- A director reads the affaire and its requests but writes none: the project check passes, the insert is refused.
update public.tenant_memberships set is_default = false where user_id = '29500000-0000-4000-8000-000000000003';
update public.tenant_memberships set role = 'director'::public.tenant_role, is_default = true
  where user_id = '29500000-0000-4000-8000-000000000003' and tenant_id = current_setting('test.tenant_id')::uuid;
select is(pg_temp.ro29_call('29500000-0000-4000-8000-000000000003', $$
  select count(*)::text from public.estimate_projects where id = '29500000-0000-4000-8000-000000000010'
$$), '1', 'the director reads the affaire');
select is(pg_temp.save_request('29500000-0000-4000-8000-000000000819', '29500000-0000-4000-8000-000000000003',
  (select lines from dictated)), '42501 new row violates row-level security policy for table "material_requests"',
  'a member who reads the affaire without writing its requests saves nothing');
select results_eq($$
  select pg_temp.save_request(('29500000-0000-4000-8000-00000000081' || n)::uuid, '29500000-0000-4000-8000-000000000001',
    (select lines from dictated), technician)
  from (values (6, '29500000-0000-4000-8000-000000000703'::uuid), (7, '29500000-0000-4000-8000-000000000702'::uuid))
    as candidate(n, technician) order by n
$$, $$values ('22023 ASSISTANT_MATERIAL_DRAFT_TECHNICIAN'), ('22023 ASSISTANT_MATERIAL_DRAFT_TECHNICIAN')$$,
  'a technician of another company or an inactive one is refused');
update public.tenant_memberships set is_default = false where user_id = '29500000-0000-4000-8000-000000000002';
update public.tenant_memberships set is_default = true
  where user_id = '29500000-0000-4000-8000-000000000002' and tenant_id <> current_setting('test.tenant_id')::uuid;
select is(pg_temp.save_request('29500000-0000-4000-8000-000000000818', '29500000-0000-4000-8000-000000000002',
  (select lines from dictated), null), '42501 ASSISTANT_MATERIAL_DRAFT_AFFAIRE',
  'an admin of both companies cannot save into the affaire of the inactive one');
select is((select count(*) from public.material_requests where id between
  '29500000-0000-4000-8000-000000000813' and '29500000-0000-4000-8000-000000000819'), 0::bigint,
  'no refusal leaves a request');

select * from finish();
rollback;
