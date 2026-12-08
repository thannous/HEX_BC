-- TI-741. Exercise the same roles and RPCs as the Data API on fictional rows.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('b7410000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.sign_in(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.fx(n)::text, true);
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.fx(n))::text, true);
$$;
create function pg_temp.definition(title text) returns jsonb language sql immutable as $$
  select jsonb_build_object('contract', 1, 'title', title, 'families', jsonb_build_array(jsonb_build_object(
    'id', 'sanitaires', 'title', 'Sanitaires', 'lines', jsonb_build_array(jsonb_build_object(
      'id', 'lavabo', 'label', 'Lavabo', 'expectedUnit', 'u', 'measurementBasis', null,
      'qualifiers', '{}'::jsonb, 'synonyms', '[]'::jsonb
    ))
  )))
$$;

insert into auth.users(id, email, raw_user_meta_data)
select pg_temp.fx(n), 'personal-template-' || n || '@example.test', '{}'::jsonb from generate_series(1, 4) n;
update public.tenant_memberships set is_default = false where user_id::text like 'b7410000-%';
insert into public.tenants(id, name, slug) values
  (pg_temp.fx(10), 'Entreprise des sanitaires', 'personal-template-10'),
  (pg_temp.fx(11), 'Entreprise des réseaux', 'personal-template-11');
insert into public.tenant_memberships(id, tenant_id, user_id, role, is_default) values
  (pg_temp.fx(21), pg_temp.fx(10), pg_temp.fx(1), 'engineer', true),
  (pg_temp.fx(22), pg_temp.fx(11), pg_temp.fx(1), 'engineer', false),
  (pg_temp.fx(23), pg_temp.fx(10), pg_temp.fx(2), 'engineer', true),
  (pg_temp.fx(24), pg_temp.fx(10), pg_temp.fx(3), 'admin', true),
  (pg_temp.fx(25), pg_temp.fx(10), pg_temp.fx(4), 'viewer', true);
insert into public.estimate_projects(id, tenant_id, user_id, name) values
  (pg_temp.fx(30), pg_temp.fx(10), pg_temp.fx(1), 'Affaire sanitaire fictive'),
  (pg_temp.fx(31), pg_temp.fx(11), pg_temp.fx(1), 'Affaire réseaux fictive'),
  (pg_temp.fx(32), pg_temp.fx(10), pg_temp.fx(1), 'Affaire avec une DPGF en préparation');

create temporary table template_refs (label text primary key, id uuid not null) on commit drop;
grant select, insert on template_refs to authenticated;
grant select on template_refs to service_role;

select pg_temp.sign_in(1);
set local role authenticated;
select is(public.create_takeoff_personal_item_template(pg_temp.fx(10), pg_temp.fx(50),
  pg_temp.definition('Gabarit sanitaires')), true, 'the first creation records a new template');
insert into template_refs select 'first', id from public.takeoff_personal_item_templates;
select results_eq($$ select tenant_id, owner_id, revision, definition ->> 'title'
  from public.takeoff_personal_item_templates where id = (select id from template_refs where label = 'first') $$,
  $$ values (pg_temp.fx(10), pg_temp.fx(1), 1, 'Gabarit sanitaires') $$,
  'creation assigns the active company, member and first revision and the member can read it');
select is(public.create_takeoff_personal_item_template(pg_temp.fx(10), pg_temp.fx(50),
  pg_temp.definition('Gabarit sanitaires')), false, 'a creation replay returns the original receipt');
select throws_ok($$ select public.create_takeoff_personal_item_template(pg_temp.fx(10), pg_temp.fx(50),
  pg_temp.definition('Autre geste')) $$, '23505', 'TAKEOFF_PERSONAL_ITEM_TEMPLATE_CREATION_CONFLICT',
  'a creation intent cannot be reused for a different definition');

select is((select public.create_takeoff_personal_item_template(pg_temp.fx(10), pg_temp.fx(51),
  jsonb_set(definition, '{title}', '"Copie sanitaires"'))
  from public.takeoff_personal_item_templates where id = (select id from template_refs where label = 'first')),
  true, 'the source definition can be copied into a new private template');
insert into template_refs select 'copy', id from public.takeoff_personal_item_templates
where definition ->> 'title' = 'Copie sanitaires';
select results_eq($$ select revision, definition ->> 'title', definition #>> '{families,0,lines,0,label}'
  from public.takeoff_personal_item_templates where id = (select id from template_refs where label = 'copy') $$,
  $$ values (1, 'Copie sanitaires', 'Lavabo') $$, 'a duplicate copies the content to a distinct first revision');

select results_eq($$ select revision, definition ->> 'title' from public.update_takeoff_personal_item_template(
  (select id from template_refs where label = 'first'), 1, pg_temp.definition('Sanitaires corrigés')
) $$, $$ values (2, 'Sanitaires corrigés') $$, 'the edit advances one revision and saves the corrected template');
select is(public.create_takeoff_personal_item_template(pg_temp.fx(10), pg_temp.fx(50),
  pg_temp.definition('Gabarit sanitaires')), false, 'the original definition still replays after an edit');
select throws_ok($$ select * from public.update_takeoff_personal_item_template(
  (select id from template_refs where label = 'first'), 1, pg_temp.definition('Ancien onglet')
) $$, '40001', 'TAKEOFF_PERSONAL_ITEM_TEMPLATE_STALE', 'an edit based on an older revision refuses');
select throws_ok($$ select public.delete_takeoff_personal_item_template(
  (select id from template_refs where label = 'first'), 1
) $$, '40001', 'TAKEOFF_PERSONAL_ITEM_TEMPLATE_STALE', 'a delete based on an older revision refuses');
select throws_ok($$ select public.create_takeoff_personal_item_template(pg_temp.fx(10), pg_temp.fx(52),
  pg_temp.definition('Sans base') #- '{families,0,lines,0,measurementBasis}') $$,
  '22023', 'TAKEOFF_ITEM_TEMPLATE_INVALID', 'an incomplete definition cannot be created');
select throws_ok($$ select * from public.update_takeoff_personal_item_template(
  (select id from template_refs where label = 'first'), 2,
  jsonb_set(pg_temp.definition('Poste invalide'), '{families,0,lines,0,id}', '123')
) $$, '22023', 'TAKEOFF_ITEM_TEMPLATE_INVALID', 'an update validates the same definition contract as creation');
select throws_ok($$ select public.create_takeoff_personal_item_template(pg_temp.fx(11), pg_temp.fx(50),
  pg_temp.definition('Autre entreprise')) $$, '42501', 'TAKEOFF_PERSONAL_ITEM_TEMPLATE_FORBIDDEN',
  'the member can create in the active company only');
select throws_ok($$ insert into public.takeoff_personal_item_templates(tenant_id, owner_id, definition)
  values (pg_temp.fx(10), pg_temp.fx(1), pg_temp.definition('Sans intention')) $$,
  '42501', null, 'direct table creation cannot avoid the receipt');
select throws_ok($$ update public.takeoff_personal_item_templates set definition = pg_temp.definition('Sans révision')
  where id = (select id from template_refs where label = 'first') $$,
  '42501', null, 'the table endpoint cannot update a private template outside revision checks');
select throws_ok($$ delete from public.takeoff_personal_item_templates
  where id = (select id from template_refs where label = 'first') $$,
  '42501', null, 'the table endpoint cannot delete a private template outside revision checks');
-- A line's reference in the costing bible: optional, case kept, a trimmed string of 64 characters at most.
select is(public.create_takeoff_personal_item_template(pg_temp.fx(10), pg_temp.fx(53),
  jsonb_set(pg_temp.definition('Sanitaires référencés'), '{families,0,lines,0,reference}', '"K_LavCer_60"')),
  true, 'a line may carry its reference in the costing bible');
insert into template_refs select 'referenced', id from public.takeoff_personal_item_templates
where definition ->> 'title' = 'Sanitaires référencés';
select results_eq($$ select definition #>> '{families,0,lines,0,reference}' from public.takeoff_personal_item_templates
  where id = (select id from template_refs where label = 'referenced') $$,
  $$ values ('K_LavCer_60') $$, 'the reference is stored as given, its case kept');
select throws_ok($$ select public.create_takeoff_personal_item_template(pg_temp.fx(10), pg_temp.fx(54),
  jsonb_set(pg_temp.definition('Référence longue'), '{families,0,lines,0,reference}', to_jsonb(repeat('K', 65)))) $$,
  '22023', 'TAKEOFF_ITEM_TEMPLATE_INVALID', 'a reference holds 64 characters at most');
select throws_ok($$ select public.create_takeoff_personal_item_template(pg_temp.fx(10), pg_temp.fx(54),
  jsonb_set(pg_temp.definition('Référence non nettoyée'), '{families,0,lines,0,reference}', '" Car.bri.250"')) $$,
  '22023', 'TAKEOFF_ITEM_TEMPLATE_INVALID', 'a reference is stored trimmed');
select throws_ok($$ select public.create_takeoff_personal_item_template(pg_temp.fx(10), pg_temp.fx(54),
  jsonb_set(pg_temp.definition('Référence avec tabulation'), '{families,0,lines,0,reference}', to_jsonb(E'Car.bri.250\t'::text))) $$,
  '22023', 'TAKEOFF_ITEM_TEMPLATE_INVALID', 'a reference ending with a tab is refused');
select throws_ok($$ select public.create_takeoff_personal_item_template(pg_temp.fx(10), pg_temp.fx(54),
  jsonb_set(pg_temp.definition('Référence avec saut de ligne'), '{families,0,lines,0,reference}', to_jsonb(E'\nCar.bri.250'::text))) $$,
  '22023', 'TAKEOFF_ITEM_TEMPLATE_INVALID', 'a reference starting with a new line is refused');
select throws_ok($$ select public.create_takeoff_personal_item_template(pg_temp.fx(10), pg_temp.fx(54),
  jsonb_set(pg_temp.definition('Référence nulle'), '{families,0,lines,0,reference}', 'null')) $$,
  '22023', 'TAKEOFF_ITEM_TEMPLATE_INVALID', 'a line without a reference omits the key');
select lives_ok($$ select public.delete_takeoff_personal_item_template(
  (select id from template_refs where label = 'referenced'), 1) $$, 'the referenced template is deleted like any other');
reset role;

select pg_temp.sign_in(2);
set local role authenticated;
select is((select count(*) from public.takeoff_personal_item_templates), 0::bigint,
  'a second member of the same company cannot list the owner''s templates');
select throws_ok($$ select * from public.update_takeoff_personal_item_template(
  (select id from template_refs where label = 'first'), 2, pg_temp.definition('Autre membre')
) $$, 'P0002', 'TAKEOFF_PERSONAL_ITEM_TEMPLATE_NOT_FOUND', 'another member cannot edit a known template');
reset role;

select pg_temp.sign_in(3);
set local role authenticated;
select is((select definition from public.takeoff_personal_item_templates
  where id = (select id from template_refs where label = 'first')), null::jsonb,
  'a company administrator cannot read the private template by identifier');
select throws_ok($$ select public.delete_takeoff_personal_item_template(
  (select id from template_refs where label = 'first'), 2
) $$, 'P0002', 'TAKEOFF_PERSONAL_ITEM_TEMPLATE_NOT_FOUND', 'a company administrator cannot delete another member''s template');
reset role;

select pg_temp.sign_in(4);
set local role authenticated;
select is(public.create_takeoff_personal_item_template(pg_temp.fx(10), pg_temp.fx(50),
  pg_temp.definition('Gabarit lecteur')), true, 'a viewer can create a template using another member''s intent value');
insert into template_refs select 'viewer', id from public.takeoff_personal_item_templates;
select results_eq($$ select owner_id, definition ->> 'title' from public.takeoff_personal_item_templates $$,
  $$ values (pg_temp.fx(4), 'Gabarit lecteur') $$, 'a viewer can read their own template');
select results_eq($$ select definition ->> 'title' from public.update_takeoff_personal_item_template(
  (select id from template_refs where label = 'viewer'), 1, pg_temp.definition('Gabarit lecteur corrigé')
) $$, $$ values ('Gabarit lecteur corrigé') $$, 'a viewer can edit their own private template without a project writer role');
reset role;

select pg_temp.sign_in(1);
-- Set the active memberships as test fixtures. The existing switch endpoint
-- limits the interactive switch to administrators.
update public.tenant_memberships set is_default = false where id = pg_temp.fx(21);
update public.tenant_memberships set is_default = true where id = pg_temp.fx(22);
set local role authenticated;
select is(public.create_takeoff_personal_item_template(pg_temp.fx(11), pg_temp.fx(50),
  pg_temp.definition('Gabarit réseaux')), true, 'a creation intent can be used independently in the second company');
select results_eq($$ select tenant_id, definition ->> 'title' from public.takeoff_personal_item_templates $$,
  $$ values (pg_temp.fx(11), 'Gabarit réseaux') $$, 'the same member reads only templates in the newly active company');
select throws_ok($$ select * from public.update_takeoff_personal_item_template(
  (select id from template_refs where label = 'first'), 2, pg_temp.definition('Ancienne entreprise')
) $$, 'P0002', 'TAKEOFF_PERSONAL_ITEM_TEMPLATE_NOT_FOUND', 'the edit requires the template company to be active');
reset role;
update public.tenant_memberships set is_default = false where id = pg_temp.fx(22);
update public.tenant_memberships set is_default = true where id = pg_temp.fx(21);
set local role authenticated;
select results_eq($$ select revision, definition ->> 'title' from public.takeoff_personal_item_templates
  order by revision $$, $$ values (1, 'Copie sanitaires'), (2, 'Sanitaires corrigés') $$,
  'returning to the first company restores the two saved definitions and the failed edits changed neither');
reset role;

create function pg_temp.record_personal_list(actor integer, template_revision integer, title text default 'Sanitaires corrigés',
  company integer default 10, project integer default 30,
  generation uuid default '00000000-0000-0000-0000-000000000000')
returns table (revision_id uuid, revision integer, content_sha256 text, replayed boolean)
language sql as $$
  select * from public.record_takeoff_personal_template_list_revision(
    pg_temp.fx(company), pg_temp.fx(project), pg_temp.fx(actor), 0, pg_temp.fx(40), repeat('a', 64), 'initial',
    jsonb_build_object('kind', 'template', 'templateScope', 'personal', 'title', title,
      'version', template_revision, 'fallback', true),
    jsonb_build_array(jsonb_build_object('item_id', pg_temp.fx(41), 'source_key', 'template:sanitaire-projet:lavabo',
      'label', 'Lavabo', 'expected_unit', 'u', 'measurement_basis', null,
      'qualifiers', '{}'::jsonb, 'sections', '[]'::jsonb, 'synonyms', '[]'::jsonb,
      'origin', jsonb_build_object('kind', 'template', 'templateId', 'sanitaire-projet', 'templateVersion', 2,
        'familyId', 'sanitaires', 'lineId', 'lavabo'),
      'reference_quantity', null)),
    '[]'::jsonb, (select id from template_refs where label = 'first'), template_revision, generation
  )
$$;

set local role authenticated;
select throws_ok($$ select * from pg_temp.record_personal_list(1, 2) $$, '42501', null,
  'the affair recording RPC cannot be called by the authenticated client directly');
reset role;

set local role service_role;
select throws_ok($$ select * from pg_temp.record_personal_list(2, 2) $$, '42501', 'TAKEOFF_ITEM_LIST_FORBIDDEN',
  'a non-owner engineer cannot write this affair through the personal-template path');
select throws_ok($$ select * from pg_temp.record_personal_list(1, 2, company => 11, project => 31) $$,
  '42501', 'TAKEOFF_ITEM_LIST_FORBIDDEN', 'an actor cannot record a list for a company they have not selected');
select throws_ok($$ select * from pg_temp.record_personal_list(3, 2) $$, 'P0002', 'TAKEOFF_PERSONAL_ITEM_TEMPLATE_NOT_FOUND',
  'a company administrator who may write the affair still cannot select another member''s private template');
select throws_ok($$ select * from pg_temp.record_personal_list(1, 1) $$, '40001', 'TAKEOFF_PERSONAL_ITEM_TEMPLATE_STALE',
  'a list cannot be recorded from a personal template revision that changed');
select throws_ok($$ select * from pg_temp.record_personal_list(1, 2, 'Titre inexact') $$, '22023', 'TAKEOFF_ITEM_LIST_INVALID',
  'a list cannot attest a title different from the selected template revision');
reset role;

create temporary table observed_dpgf_generation (label text primary key, generation uuid not null) on commit drop;
grant select, insert on observed_dpgf_generation to service_role;
set local role service_role;
insert into observed_dpgf_generation values
  ('late-dpgf', public.read_takeoff_item_list_dpgf_generation(pg_temp.fx(10), pg_temp.fx(32)));
reset role;

-- A canonical usable source: one complete import, one validated mapping, and
-- one raw/mapped pair for a labelled line with a unit and a quantity.
insert into public.dpgf_imports (id, tenant_id, project_id, user_id, filename, source_format, status, row_count, parse_mode)
values (pg_temp.fx(60), pg_temp.fx(10), pg_temp.fx(32), pg_temp.fx(1), 'dpgf-fictive.csv', 'csv', 'completed', 1, 'server');
insert into public.dpgf_mappings (id, tenant_id, import_id, status, required_fields_present, column_mapping)
values (pg_temp.fx(61), pg_temp.fx(10), pg_temp.fx(60), 'validated', true,
  '{"Designation":"designation","Unite":"unit","Qte":"quantity"}');
insert into public.dpgf_rows_raw (id, tenant_id, import_id, row_index, payload)
values (pg_temp.fx(62), pg_temp.fx(10), pg_temp.fx(60), 0, '{}');
insert into public.dpgf_rows_mapped (id, tenant_id, import_id, raw_row_id, payload, status)
values (pg_temp.fx(63), pg_temp.fx(10), pg_temp.fx(60), pg_temp.fx(62),
  '{"mapped_row":{"designation":"Lavabo DPGF","unit":"u","quantity":1}}', 'mapped');
set local role service_role;
select throws_ok($$ select * from pg_temp.record_personal_list(1, 2, project => 32, generation =>
  (select generation from observed_dpgf_generation where label = 'late-dpgf')) $$, '40001', 'TAKEOFF_ITEM_LIST_DPGF_CHANGED',
  'a DPGF completed after the source reading makes recording a personal template refuse');
select is((select count(*) from public.takeoff_list_revisions where project_id = pg_temp.fx(32)), 0::bigint,
  'the competing DPGF leaves the personal-template list unwritten');
insert into observed_dpgf_generation values
  ('before-remap', public.read_takeoff_item_list_dpgf_generation(pg_temp.fx(10), pg_temp.fx(32)));
reset role;

update public.dpgf_rows_mapped set payload = '{"mapped_row":{"designation":"Lavabo corrigé","unit":"u","quantity":1}}'
where id = pg_temp.fx(63);
set local role service_role;
select throws_ok($$ select * from pg_temp.record_personal_list(1, 2, project => 32, generation =>
  (select generation from observed_dpgf_generation where label = 'before-remap')) $$, '40001', 'TAKEOFF_ITEM_LIST_DPGF_CHANGED',
  'a mapped value changing in place also invalidates the reading');
select results_eq($$ select revision, replayed from pg_temp.record_personal_list(1, 2) $$,
  $$ values (1, false) $$, 'an eligible writer can freeze a template in a project unaffected by a neighbouring DPGF');
insert into observed_dpgf_generation values
  ('move-source', public.read_takeoff_item_list_dpgf_generation(pg_temp.fx(10), pg_temp.fx(32))),
  ('move-destination', public.read_takeoff_item_list_dpgf_generation(pg_temp.fx(10), pg_temp.fx(30)));
reset role;

update public.dpgf_imports set project_id = pg_temp.fx(30) where id = pg_temp.fx(60);
set local role service_role;
select isnt(public.read_takeoff_item_list_dpgf_generation(pg_temp.fx(10), pg_temp.fx(32)),
  (select generation from observed_dpgf_generation where label = 'move-source'), 'moving an import invalidates the old project');
select isnt(public.read_takeoff_item_list_dpgf_generation(pg_temp.fx(10), pg_temp.fx(30)),
  (select generation from observed_dpgf_generation where label = 'move-destination'),
  'moving an import also invalidates the destination project');
reset role;

select results_eq($$ select revision.sources, entry.label, entry.origin ->> 'templateId'
  from public.takeoff_list_revisions revision
  join public.takeoff_list_revision_entries entry on entry.revision_id = revision.id
  where revision.project_id = pg_temp.fx(30) $$,
  $$ values ('{"kind":"template","templateScope":"personal","title":"Sanitaires corrigés","version":2,"fallback":true}'::jsonb,
    'Lavabo', 'sanitaire-projet') $$, 'the affair stores a snapshot with its own origin rather than the private row identifier');

set local role authenticated;
select is(public.delete_takeoff_personal_item_template((select id from template_refs where label = 'first'), 2), true,
  'the owner can delete the current private template');
select is(public.create_takeoff_personal_item_template(pg_temp.fx(10), pg_temp.fx(50),
  pg_temp.definition('Gabarit sanitaires')), false, 'the original creation replays after deletion without restoring the template');
select results_eq($$ select definition ->> 'title', definition #>> '{families,0,lines,0,label}'
  from public.takeoff_personal_item_templates $$,
  $$ values ('Copie sanitaires', 'Lavabo') $$, 'the original stays deleted and the independent duplicate remains');
reset role;

set local role service_role;
select results_eq($$ select revision, replayed from pg_temp.record_personal_list(1, 2) $$,
  $$ values (1, true) $$, 'the same committed gesture replays after deletion of the private template');
reset role;

select is((select label from public.takeoff_list_revision_entries where project_id = pg_temp.fx(30)), 'Lavabo',
  'the committed affair entry remains readable from its snapshot');

set local role anon;
select throws_ok($$ select * from public.takeoff_personal_item_templates $$,
  '42501', null, 'an anonymous client cannot read the private templates');
reset role;

select * from finish();
rollback;
