-- TI-741. Explicit company copies use the publication and the DPGF generation
-- they presented. The seal holds the DPGF generation of explicit copies.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('b7420000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.definition(title text) returns jsonb language sql immutable as $$
  select jsonb_build_object('contract', 1, 'title', title, 'families', jsonb_build_array(jsonb_build_object(
    'id', 'sanitaires', 'title', 'Sanitaires', 'lines', jsonb_build_array(jsonb_build_object(
      'id', 'lavabo', 'label', 'Lavabo', 'expectedUnit', 'u', 'measurementBasis', null,
      'qualifiers', '{}'::jsonb, 'synonyms', '[]'::jsonb)))))
$$;
create function pg_temp.entry(id integer, source_key text, label text, origin jsonb) returns jsonb
language sql immutable as $$
  select jsonb_build_object('item_id', pg_temp.fx(id), 'source_key', source_key, 'label', label,
    'expected_unit', 'u', 'measurement_basis', null, 'qualifiers', '{}'::jsonb, 'sections', '[]'::jsonb,
    'synonyms', '[]'::jsonb, 'origin', origin, 'reference_quantity', null)
$$;
create function pg_temp.manual_entry() returns jsonb language sql immutable as $$
  select pg_temp.entry(50, 'manual:existant', 'Poste déjà relevé', jsonb_build_object(
    'kind', 'manual', 'addedBy', pg_temp.fx(1), 'addedAt', '2026-12-03T08:00:00Z', 'addedInRevision', 1))
$$;
create function pg_temp.company_entry(project integer, edition integer, publication uuid) returns jsonb
language sql immutable as $$
  select pg_temp.entry(100 + project, 'template:plomberie:lavabo', 'Lavabo', jsonb_build_object(
    'kind', 'template', 'templateId', 'plomberie', 'version', edition, 'publicationId', publication,
    'familyId', 'sanitaires', 'lineId', 'lavabo'))
$$;
create function pg_temp.copy_company(project integer, expected integer, intent integer, edition integer,
  publication uuid default null, generation uuid default '00000000-0000-0000-0000-000000000000',
  company integer default 10, actor integer default 1)
returns table (revision_id uuid, revision integer, content_sha256 text, replayed boolean)
language sql as $$
  select * from public.record_takeoff_company_template_list_revision(
    p_tenant_id => pg_temp.fx(company), p_project_id => pg_temp.fx(project), p_actor => pg_temp.fx(actor),
    p_expected_revision => expected, p_intent_key => pg_temp.fx(intent), p_gesture_sha256 => repeat('a', 64),
    p_cause => case when expected = 0 then 'initial' else 'proposal' end,
    p_sources => jsonb_build_object('kind', 'template', 'templateScope', 'company', 'templateKey', 'plomberie',
      'title', 'Sanitaires entreprise v' || edition, 'version', edition, 'publicationId', publication, 'fallback', true),
    p_entries => case when project = 30 then jsonb_build_array(pg_temp.manual_entry(), pg_temp.company_entry(project, edition, publication))
      else jsonb_build_array(pg_temp.company_entry(project, edition, publication)) end,
    p_continuities => '[]', p_template_key => 'plomberie', p_template_version => edition,
    p_dpgf_generation => generation, p_template_publication_id => publication
  )
$$;
create function pg_temp.publish(company integer, base_version integer, intent integer)
returns uuid language plpgsql as $$
declare
  draft_token uuid;
begin
  select d.token into draft_token from public.save_takeoff_item_template_draft(
    pg_temp.fx(company), pg_temp.fx(2), 'plomberie', null, base_version,
    pg_temp.definition('Sanitaires entreprise v' || (base_version + 1)), array['lavabo']
  ) d;
  return (select p.version_id from public.publish_takeoff_item_template(
    pg_temp.fx(company), pg_temp.fx(2), 'plomberie', draft_token, pg_temp.fx(intent), array['lavabo']
  ) p);
end;
$$;

insert into auth.users(id, email, raw_user_meta_data)
select pg_temp.fx(n), 'company-template-copy-' || n || '@example.test', '{}'::jsonb from generate_series(1, 3) n;
update public.tenant_memberships set is_default = false where user_id::text like 'b7420000-%';
insert into public.tenants(id, name, slug) values
  (pg_temp.fx(10), 'Entreprise des sanitaires', 'company-template-copy-10'),
  (pg_temp.fx(11), 'Entreprise des réseaux', 'company-template-copy-11');
insert into public.tenant_memberships(tenant_id, user_id, role, is_default) values
  (pg_temp.fx(10), pg_temp.fx(1), 'engineer', true),
  (pg_temp.fx(11), pg_temp.fx(1), 'engineer', false),
  (pg_temp.fx(10), pg_temp.fx(2), 'admin', true),
  (pg_temp.fx(11), pg_temp.fx(2), 'admin', false),
  (pg_temp.fx(10), pg_temp.fx(3), 'engineer', true);
insert into public.estimate_projects(id, tenant_id, user_id, name) values
  (pg_temp.fx(30), pg_temp.fx(10), pg_temp.fx(1), 'Affaire avec un poste'),
  (pg_temp.fx(31), pg_temp.fx(11), pg_temp.fx(1), 'Affaire de la seconde entreprise'),
  (pg_temp.fx(32), pg_temp.fx(10), pg_temp.fx(1), 'Affaire avec publication et DPGF'),
  (pg_temp.fx(33), pg_temp.fx(10), pg_temp.fx(1), 'Affaire historique'),
  (pg_temp.fx(34), pg_temp.fx(10), pg_temp.fx(1), 'Affaire avec copie personnelle'),
  (pg_temp.fx(35), pg_temp.fx(10), pg_temp.fx(1), 'Affaire historique à admettre');
create temporary table publications (company integer, edition integer, id uuid not null, primary key (company, edition)) on commit drop;
grant select, insert on publications to service_role;

select set_config('request.jwt.claim.sub', pg_temp.fx(1)::text, true);
set local role authenticated;
select throws_ok($$ select * from pg_temp.copy_company(30, 0, 60, 1) $$, '42501', null,
  'an authenticated browser cannot invoke the privileged company recorder');
reset role;

set local role service_role;
select throws_ok($$ select * from pg_temp.copy_company(31, 0, 60, 1, company => 11) $$, '42501',
  'TAKEOFF_ITEM_LIST_FORBIDDEN', 'an engineer of two companies cannot write in their inactive company');
select throws_ok($$ select * from pg_temp.copy_company(32, 0, 60, 1, actor => 3) $$, '42501',
  'TAKEOFF_ITEM_LIST_FORBIDDEN', 'another engineer cannot write the owner''s list');
select revision from public.record_takeoff_list_revision(pg_temp.fx(10), pg_temp.fx(30), pg_temp.fx(1), 0,
  pg_temp.fx(61), repeat('0', 64), 'initial', '{"kind":"manual"}', jsonb_build_array(pg_temp.manual_entry()), '[]');
select results_eq($$ select revision, replayed from pg_temp.copy_company(30, 1, 62, 1) $$,
  $$ values (2, false) $$, 'the shipped definition can extend a list when the company has not published');
select results_eq($$ select entry.item_id, entry.label, entry.origin_kind
  from public.takeoff_list_revision_entries entry
  join public.takeoff_list_revisions revision on revision.id = entry.revision_id
  where revision.project_id = pg_temp.fx(30) and revision.revision = 2 order by entry.position $$,
  $$ values (pg_temp.fx(50), 'Poste déjà relevé', 'manual'), (pg_temp.fx(130), 'Lavabo', 'template') $$,
  'the copied company line uses the same item registry and preserves the existing item');

insert into publications values (10, 2, pg_temp.publish(10, 1, 70)), (11, 2, pg_temp.publish(11, 1, 71));
select throws_ok($$ select * from pg_temp.copy_company(32, 0, 63, 1) $$, '40001', 'TAKEOFF_ITEM_TEMPLATE_STALE',
  'a first publication invalidates an earlier preview of the shipped definition');
select throws_ok($$ select * from pg_temp.copy_company(32, 0, 63, 2,
  (select id from publications where company = 11 and edition = 2)) $$,
  '40001', 'TAKEOFF_ITEM_TEMPLATE_STALE', 'the same version number from another company is refused');
select results_eq($$ select revision, replayed from pg_temp.copy_company(32, 0, 63, 2,
  (select id from publications where company = 10 and edition = 2)) $$,
  $$ values (1, false) $$, 'the current company publication records a new list');
select results_eq($$ select sources ->> 'templateScope', sources -> 'version', sources ->> 'publicationId'
  from public.takeoff_list_revisions where project_id = pg_temp.fx(32) $$,
  $$ select 'company'::text, '2'::jsonb, id::text from publications where company = 10 and edition = 2 $$,
  'the recorded list keeps the identity and version of the chosen publication');

insert into publications values (10, 3, pg_temp.publish(10, 2, 72));
select throws_ok($$ select * from pg_temp.copy_company(32, 1, 64, 2,
  (select id from publications where company = 10 and edition = 2)) $$,
  '40001', 'TAKEOFF_ITEM_TEMPLATE_STALE', 'a new publication invalidates the previously presented edition');
select results_eq($$ select revision, replayed from pg_temp.copy_company(32, 0, 63, 2,
  (select id from publications where company = 10 and edition = 2)) $$,
  $$ values (1, true) $$, 'replaying the completed intent returns the earlier company receipt');

select revision from public.record_takeoff_list_revision(pg_temp.fx(10), pg_temp.fx(33), pg_temp.fx(1), 0,
  pg_temp.fx(65), repeat('1', 64), 'initial', '{"kind":"template","fallback":true}',
  jsonb_build_array(pg_temp.company_entry(33, 1, null)), '[]');
select revision from public.record_takeoff_list_revision(pg_temp.fx(10), pg_temp.fx(34), pg_temp.fx(1), 0,
  pg_temp.fx(66), repeat('2', 64), 'initial', '{"kind":"template","templateScope":"personal","fallback":true}',
  jsonb_build_array(pg_temp.company_entry(34, 1, null)), '[]');
select revision from public.record_takeoff_list_revision(pg_temp.fx(10), pg_temp.fx(35), pg_temp.fx(1), 0,
  pg_temp.fx(67), repeat('3', 64), 'initial', '{"kind":"template","fallback":true}',
  jsonb_build_array(pg_temp.company_entry(35, 1, null)), '[]');
reset role;

-- Exercise the seal that persists a per-plan admission. This fixture uses
-- one fictitious plan and never creates an analysis job.
create function pg_temp.selection() returns jsonb language sql immutable as $$
  select jsonb_build_object('profileId', 'profil-fictif', 'model', 'modele-fictif', 'reasoningEffort', null,
    'hostId', 'urn:uuid:' || pg_temp.fx(97), 'authorizationId', 'autorisation-fictive')
$$;
create function pg_temp.snapshot() returns jsonb language sql immutable as $$
  select jsonb_build_object('schema_version', 1, 'confirmed_by', pg_temp.fx(1), 'execution_selection', pg_temp.selection(),
    'readiness', jsonb_build_object('can_launch', true), 'preparation', jsonb_build_object(
      'processing', '{"level":"C","provider":"chatgpt"}'::jsonb, 'destination', '{"kind":"analysis_only"}'::jsonb,
      'sources', jsonb_build_array(jsonb_build_object('document_id', pg_temp.fx(96), 'document_name', 'Plan fictif.pdf',
        'active', true, 'kind', 'plan', 'content_hash', repeat('e', 64), 'pages', '[]'::jsonb))))
$$;
create function pg_temp.manifest(p_project integer, p_generation uuid default null) returns jsonb language sql stable as $$
  select jsonb_build_object('format_version', 2, 'intent', 'initial', 'dispatch', '{"order":"display_name","version":1}'::jsonb,
    'order', jsonb_build_object('kind', 'item_list', 'version', 2, 'list', jsonb_build_object(
      'revision_id', r.id, 'revision', r.revision, 'content_sha256', r.content_sha256, 'item_count', r.item_count))
      || case when p_generation is not null then jsonb_build_object('dpgf_generation', p_generation) else '{}'::jsonb end,
    'units', jsonb_build_array(jsonb_build_object('key', 'plan:' || pg_temp.fx(96), 'ordinal', 1,
      'plans', jsonb_build_array(pg_temp.fx(96)), 'pages', '[]'::jsonb, 'page_count', 1, 'vector_pages', 0,
      'budget', '{"tokens":1000,"cost_cents":0}'::jsonb)),
    'plans', jsonb_build_array(jsonb_build_object('entry_key', pg_temp.fx(96), 'plan_file_id', pg_temp.fx(96),
      'logical_id', pg_temp.fx(96), 'name', 'Plan fictif.pdf', 'content_sha256', repeat('e', 64), 'pages', '[]'::jsonb, 'page_count', 1)),
    'budget', '{"tokens":1000,"cost_cents":0}'::jsonb)
  from public.takeoff_list_revisions r where r.project_id = pg_temp.fx(p_project) order by r.revision desc limit 1
$$;
create function pg_temp.request(project integer) returns public.takeoff_launch_requests language sql stable as $$
  select * from public.takeoff_launch_requests where id = pg_temp.fx(800 + project)
$$;
insert into private.takeoff_launch_activation (active_from) values (now() - interval '1 minute');
insert into private.takeoff_completion_activation (active_from) values (now() - interval '1 minute');
insert into private.takeoff_plan_dispatch_activation (active_from) values (now() - interval '1 minute');
insert into private.takeoff_item_list_order_activation (active_from) values (now() - interval '1 minute');
set local session_replication_role = replica;
insert into public.takeoff_launch_requests (id, tenant_id, project_id, origin, intent, intent_key, state, payer_id,
  mandate_kind, mandated_at, execution_host_id, mandate_selection)
select pg_temp.fx(800 + project), pg_temp.fx(10), pg_temp.fx(project), 'automatic', 'initial', pg_temp.fx(800 + project),
  'evaluating', pg_temp.fx(1), 'confirmation', now(), pg_temp.selection() ->> 'hostId', pg_temp.selection()
from unnest(array[30,32,33,34,35]) project;
set local session_replication_role = origin;

select throws_ok($$ select private.seal_takeoff_launch_request(pg_temp.request(34), pg_temp.manifest(34), pg_temp.snapshot(), 0) $$,
  '22023', 'TAKEOFF_LAUNCH_SEAL_INVALID', 'a new admission of a personal copy requires the DPGF generation');
select results_eq($$ select state, item_list_revision_id from private.seal_takeoff_launch_request(
  pg_temp.request(33), pg_temp.manifest(33), pg_temp.snapshot(), 0) $$,
  $$ select 'admitted'::text, id from public.takeoff_list_revisions where project_id = pg_temp.fx(33) $$,
  'a historical unmarked template still seals its list without a generation');
select results_eq($$ select state, item_list_revision_id from private.seal_takeoff_launch_request(
  pg_temp.request(30), pg_temp.manifest(30, public.read_takeoff_item_list_dpgf_generation(pg_temp.fx(10), pg_temp.fx(30))),
  pg_temp.snapshot(), 0) $$,
  $$ select 'admitted'::text, id from public.takeoff_list_revisions where project_id = pg_temp.fx(30) and revision = 2 $$,
  'a current DPGF generation seals the company copy even after another template publication');
create temporary table before_dpgf as select project,
  public.read_takeoff_item_list_dpgf_generation(pg_temp.fx(10), pg_temp.fx(project)) generation
from unnest(array[32,35]) project;
grant select on before_dpgf to service_role;

-- Between preparing the order and sealing it, a DPGF becomes usable.
insert into public.dpgf_imports (id, tenant_id, project_id, user_id, filename, source_format, status, row_count, parse_mode)
select pg_temp.fx(200 + project), pg_temp.fx(10), pg_temp.fx(project), pg_temp.fx(1), 'dpgf-fictive.csv',
  'csv', 'completed', 1, 'server'
from unnest(array[30,32,33,35]) project;
insert into public.dpgf_mappings (tenant_id, import_id, status, required_fields_present, column_mapping)
select pg_temp.fx(10), pg_temp.fx(200 + project), 'validated', true, '{"Designation":"designation","Unite":"unit","Qte":"quantity"}'
from unnest(array[30,32,33,35]) project;
insert into public.dpgf_rows_raw (id, tenant_id, import_id, row_index, payload)
select pg_temp.fx(300 + project), pg_temp.fx(10), pg_temp.fx(200 + project), 0, '{}' from unnest(array[30,32,33,35]) project;
insert into public.dpgf_rows_mapped (tenant_id, import_id, raw_row_id, payload, status)
select pg_temp.fx(10), pg_temp.fx(200 + project), pg_temp.fx(300 + project),
  '{"mapped_row":{"designation":"Lavabo DPGF","unit":"u","quantity":1}}', 'mapped' from unnest(array[30,32,33,35]) project;

set local role service_role;
select throws_ok($$ select * from pg_temp.copy_company(32, 1, 64, 3,
  (select id from publications where company = 10 and edition = 3), (select generation from before_dpgf where project = 32)) $$,
  '40001', 'TAKEOFF_ITEM_LIST_DPGF_CHANGED', 'the earlier DPGF generation cannot record another company copy');
reset role;
select throws_ok($$ select private.seal_takeoff_launch_request(pg_temp.request(32),
  pg_temp.manifest(32, (select generation from before_dpgf where project = 32)), pg_temp.snapshot(), 0) $$,
  '40001', 'TAKEOFF_LAUNCH_DOSSIER_CHANGED', 'the seal refuses a company order when the DPGF became usable after evaluation');
select results_eq($$ select state, manifest, item_list_revision_id from public.takeoff_launch_requests where id = pg_temp.fx(832) $$,
  $$ values ('evaluating'::text, null::jsonb, null::uuid) $$, 'a stale DPGF generation persists neither the order nor a sealed revision');
select results_eq($$ select state, manifest #>> '{order,dpgf_generation}', item_list_revision_id from public.takeoff_launch_requests
  where id = pg_temp.fx(830) $$,
  $$ select 'admitted'::text, '00000000-0000-0000-0000-000000000000'::text,
     id from public.takeoff_list_revisions where project_id = pg_temp.fx(30) and revision = 2 $$,
  'the already admitted order retains its original generation and revision after a DPGF is added');
select throws_ok($$ select private.seal_takeoff_launch_request(pg_temp.request(35),
  pg_temp.manifest(35, (select generation from before_dpgf where project = 35)), pg_temp.snapshot(), 0) $$,
  '40001', 'TAKEOFF_LAUNCH_DOSSIER_CHANGED', 'a new evaluation of a historical template refuses a stale DPGF generation');
select results_eq($$ select state, manifest, item_list_revision_id from public.takeoff_launch_requests where id = pg_temp.fx(835) $$,
  $$ values ('evaluating'::text, null::jsonb, null::uuid) $$, 'a stale historical evaluation seals nothing');
select results_eq($$ select state, manifest #>> '{order,dpgf_generation}', item_list_revision_id
  from public.takeoff_launch_requests where id = pg_temp.fx(833) $$,
  $$ select 'admitted'::text, null::text, id from public.takeoff_list_revisions where project_id = pg_temp.fx(33) $$,
  'an already sealed historical order keeps its original revision after a DPGF is added');

-- A line's reference in the costing bible on the company path: saved in a draft, published as written, refused with
-- whitespace around it. A company of its own, so that the publications above stay as they are.
insert into public.tenants(id, name, slug) values (pg_temp.fx(12), 'Entreprise de la bible', 'company-template-copy-12');
insert into public.tenant_memberships(tenant_id, user_id, role, is_default) values (pg_temp.fx(12), pg_temp.fx(2), 'admin', false);
create function pg_temp.referenced(reference jsonb) returns jsonb language sql immutable as $$
  select jsonb_set(pg_temp.definition('Sanitaires référencés'), '{families,0,lines,0,reference}', reference)
$$;
create function pg_temp.save_referenced(reference jsonb) returns uuid language sql as $$
  select d.token from public.save_takeoff_item_template_draft(pg_temp.fx(12), pg_temp.fx(2), 'plomberie', null, 1,
    pg_temp.referenced(reference), array['lavabo']) d
$$;
create temp table bible_tokens (token uuid);
select throws_ok($$ select pg_temp.save_referenced(to_jsonb(E'Car.bri.250\t'::text)) $$, '22023', 'TAKEOFF_ITEM_TEMPLATE_INVALID',
  'a draft refuses a reference ending with a tab');
select throws_ok($$ select pg_temp.save_referenced(to_jsonb(E'\nCar.bri.250'::text)) $$, '22023', 'TAKEOFF_ITEM_TEMPLATE_INVALID',
  'a draft refuses a reference starting with a new line');
select throws_ok($$ select pg_temp.save_referenced(to_jsonb(repeat('K', 65))) $$, '22023', 'TAKEOFF_ITEM_TEMPLATE_INVALID',
  'a draft refuses a reference of 65 characters');
insert into bible_tokens select pg_temp.save_referenced('"K_LavCer_60"');
create temp table bible_versions (version_id uuid, version integer, replayed boolean);
insert into bible_versions select * from public.publish_takeoff_item_template(pg_temp.fx(12), pg_temp.fx(2), 'plomberie',
  (select token from bible_tokens), pg_temp.fx(990), array['lavabo']);
select results_eq($$ select b.version, v.definition #>> '{families,0,lines,0,reference}'
  from bible_versions b join public.takeoff_item_template_versions v on v.id = b.version_id $$,
  $$ values (2, 'K_LavCer_60') $$, 'a draft with a reference is published with the reference as written');

select * from finish();
rollback;
