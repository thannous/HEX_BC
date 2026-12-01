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
  '{}', 'assistant-fixture/cctp.pdf', 'verified', gen_random_uuid(), repeat('a',64), 100, 4, now());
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
