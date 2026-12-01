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

select * from finish();
rollback;
