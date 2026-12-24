-- The CCTP requirements read a line's unit where its engine stores it (issue 1744): `unit_code` on engine 3, `description`
-- on engine 1. Isolation: a decision recorded before the correction, the engine 1 twin of each case, and the refusal of a
-- line without a unit cannot all be set up from a journey.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.cu(n integer) returns uuid language sql immutable as $$
  select ('17440000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.cu_as(p_role text) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('role', p_role,
    'sub', case when p_role = 'authenticated' then pg_temp.cu(1) end)::text, true) $$;

insert into auth.users (id, email, raw_user_meta_data) values (pg_temp.cu(1), 'coverage-units@example.invalid', '{}');
update public.tenant_memberships set is_default = false where user_id = pg_temp.cu(1);
insert into public.tenants (id, name, slug) values (pg_temp.cu(2), 'Coverage units', 'coverage-units');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default) values (pg_temp.cu(2), pg_temp.cu(1), 'engineer', true);
insert into public.labor_roles (id, tenant_id, user_id, name, hourly_rate_cents)
values (pg_temp.cu(3), pg_temp.cu(2), pg_temp.cu(1), 'Pose', 4000);
insert into public.estimate_projects (id, tenant_id, user_id, name) values
  (pg_temp.cu(100), pg_temp.cu(2), pg_temp.cu(1), 'Coverage units, engine 1'),
  (pg_temp.cu(300), pg_temp.cu(2), pg_temp.cu(1), 'Coverage units, engine 3');
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version)
values (pg_temp.cu(101), pg_temp.cu(2), pg_temp.cu(100), 1, 1);
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version, margin_mode, margin_multiplier,
  sale_coefficient_fo, sale_coefficient_mo, gross_ht_cents, discount_applied_cents, commercial_rounding_cents, total_ht_cents)
values (pg_temp.cu(301), pg_temp.cu(2), pg_temp.cu(300), 1, 3, 'fixed', 1, 1, 1, 0, 0, 0, 0);

-- The database admits engine 3 lines from its own writer only; it stays declared for the whole file.
select set_config('miaouffrage.estimate_v3_writer', pg_temp.cu(301)::text, true);
insert into public.estimate_items (id, version_id, item_type, title, position) values
  (pg_temp.cu(110), pg_temp.cu(101), 'section', 'Lot', 1), (pg_temp.cu(310), pg_temp.cu(301), 'section', 'Lot', 1);
-- Engine 1: the unit, a blank one, and a mention in its place.
insert into public.estimate_items (id, version_id, parent_id, item_type, title, description, quantity, unit_price_ht_cents, k_fo, h_mo,
  k_mo, tax_rate_bp, position, line_nature, labor_role_id, pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents)
values
  (pg_temp.cu(111), pg_temp.cu(101), pg_temp.cu(110), 'line', 'Calorifuge', 'm', 4, 1000, 1, 1, 1, 2000, 1, 'supply_and_labor', pg_temp.cu(3), 0, 0, 0, 0),
  (pg_temp.cu(112), pg_temp.cu(101), pg_temp.cu(110), 'line', 'Sans unité', '  ', 4, 1000, 1, 1, 1, 2000, 2, 'supply_and_labor', pg_temp.cu(3), 0, 0, 0, 0),
  (pg_temp.cu(114), pg_temp.cu(101), pg_temp.cu(110), 'line', 'Mise en service', 'compris', 0, 0, 1, 0, 1, 2000, 4, 'supply_only', null, 0, 0, 0, 0),
  (pg_temp.cu(113), pg_temp.cu(101), pg_temp.cu(110), 'line', 'Essais', 'compris', 1, 0, 1, 0, 1, 2000, 3, 'supply_only', null, 0, 0, 0, 0),
  (pg_temp.cu(115), pg_temp.cu(101), pg_temp.cu(110), 'line', 'Ouvrage appliqué', 'm', 120, 1000, 1, 7, 1, 2000, 5, 'supply_and_labor', pg_temp.cu(3), 0, 0, 0, 0);
-- Engine 3: no description, a free one, no unit beside a description that looks like one, and a status in place of the unit.
insert into public.estimate_items (id, version_id, parent_id, item_type, title, description, unit_code, pricing_status, quantity,
  unit_price_ht_cents, k_fo, h_mo_per_unit, k_mo, tax_rate_bp, position, line_nature, labor_role_id, pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents)
values
  (pg_temp.cu(311), pg_temp.cu(301), pg_temp.cu(310), 'line', 'Calorifuge', null, 'ml', 'priced', 4, 1000, 1, 0.25, 1, 2000, 1, 'supply_and_labor', pg_temp.cu(3), 0, 0, 0, 0),
  (pg_temp.cu(312), pg_temp.cu(301), pg_temp.cu(310), 'line', 'Peinture', 'Deux couches, teinte au choix', 'm2', 'priced', 4, 1000, 1, 0.25, 1, 2000, 2, 'supply_and_labor', pg_temp.cu(3), 0, 0, 0, 0),
  (pg_temp.cu(313), pg_temp.cu(301), pg_temp.cu(310), 'line', 'Sans unité', 'm', null, 'priced', 4, 1000, 1, 0.25, 1, 2000, 3, 'supply_and_labor', pg_temp.cu(3), 0, 0, 0, 0),
  (pg_temp.cu(314), pg_temp.cu(301), pg_temp.cu(310), 'line', 'Essais', null, null, 'included', 1, 0, 1, 0, 1, 2000, 4, 'supply_only', null, 0, 0, 0, 0),
  (pg_temp.cu(315), pg_temp.cu(301), pg_temp.cu(310), 'line', 'Ouvrage appliqué', 'm', 'ml', 'priced', 120, 1000, 1, 0.0583, 1, 2000, 5, 'supply_and_labor', pg_temp.cu(3), 0, 0, 0, 0),
  (pg_temp.cu(316), pg_temp.cu(301), pg_temp.cu(310), 'line', 'Vanne', null, 'u', 'priced', 2, 1000, 1, 0, 1, 2000, 6, 'supply_only', null, 0, 0, 0, 0),
  (pg_temp.cu(317), pg_temp.cu(301), pg_temp.cu(310), 'line', 'Raccords', 'ml', 'ml', 'included', 4, 0, 1, 0, 1, 2000, 7, 'supply_only', null, 0, 0, 0, 0),
  (pg_temp.cu(318), pg_temp.cu(301), pg_temp.cu(310), 'line', 'Mise en service', null, null, 'included', 0, 0, 1, 0, 1, 2000, 8, 'supply_only', null, 0, 0, 0, 0),
  (pg_temp.cu(319), pg_temp.cu(301), pg_temp.cu(310), 'line', 'Sans quantité', null, 'ml', 'priced', 0, 1000, 1, 0, 1, 2000, 9, 'supply_only', null, 0, 0, 0, 0);

-- One applied composition per engine: 7 h over 120 m, which engine 3 keeps as 0,0583 h a metre (6,996 h).
insert into public.estimate_generated_ouvrage_drafts (id, tenant_id, project_id, target_version_id, created_by, source_kind, status)
select pg_temp.cu(n + 20), pg_temp.cu(2), pg_temp.cu(n), pg_temp.cu(n + 1), pg_temp.cu(1), 'cctp_excerpt', 'applied' from unnest(array[100, 300]) n;
insert into public.estimate_generated_ouvrage_candidates (id, tenant_id, project_id, target_version_id, draft_id, candidate_order,
  designation, normalized_designation, unit, quantity, confidence, ai_status, resolution_status)
select pg_temp.cu(n + 21), pg_temp.cu(2), pg_temp.cu(n), pg_temp.cu(n + 1), pg_temp.cu(n + 20), 0, 'Ouvrage appliqué', 'ouvrage applique',
  'm', 120, 1, 'certain', 'inserted' from unnest(array[100, 300]) n;
insert into public.estimate_generated_ouvrage_applications (id, tenant_id, draft_id, candidate_id, target_version_id, estimate_item_id, applied_payload)
select pg_temp.cu(n + 22), pg_temp.cu(2), pg_temp.cu(n + 20), pg_temp.cu(n + 21), pg_temp.cu(n + 1), pg_temp.cu(n + 15),
  jsonb_build_object('designation', 'Ouvrage appliqué', 'unit', 'm', 'quantity', 120,
    'estimate_item_mapping', jsonb_build_object('hMo', 7, 'laborRoleId', pg_temp.cu(3))) from unnest(array[100, 300]) n;
insert into public.estimate_generated_ouvrage_work_snapshots (id, tenant_id, project_id, target_version_id, draft_id, parent_work_id,
  estimate_item_id, summary, components, metadata)
select pg_temp.cu(n + 23), pg_temp.cu(2), pg_temp.cu(n), pg_temp.cu(n + 1), pg_temp.cu(n + 20), pg_temp.cu(n + 21), pg_temp.cu(n + 15), '{}',
  '[{"componentId":"C1","designation":"Coquille 30 mm","unit":"m","quantity":120,"costType":"material"}]',
  jsonb_build_object('estimate_item_mapping', jsonb_build_object('hMo', 7, 'laborRoleId', pg_temp.cu(3))) from unnest(array[100, 300]) n;

-- The reference of each estimate: a verified copy, confirmed.
insert into public.affaire_intake_uploads (id, tenant_id, project_id, status)
select pg_temp.cu(n + 30), pg_temp.cu(2), pg_temp.cu(n), 'ready' from unnest(array[100, 300]) n;
insert into public.affaire_intake_documents (id, tenant_id, project_id, upload_id, file_name, mime_type, size_bytes, upload_status, document_kind, storage_path)
select pg_temp.cu(n + 31), pg_temp.cu(2), pg_temp.cu(n), pg_temp.cu(n + 30), 'CCTP.pdf', 'application/pdf', 1234, 'uploaded', 'cctp',
  concat_ws('/', pg_temp.cu(2), pg_temp.cu(n), pg_temp.cu(n + 30), pg_temp.cu(n + 31), 'CCTP.pdf') from unnest(array[100, 300]) n;
insert into storage.buckets (id, name, public) values ('estimate-source-references', 'estimate-source-references', false) on conflict (id) do nothing;
do $$
declare
  n integer;
  ticket jsonb;
begin
  foreach n in array array[100, 300] loop
    perform pg_temp.cu_as('authenticated');
    ticket := public.reserve_estimate_source_reference_copy(pg_temp.cu(n + 1), pg_temp.cu(n + 31), 0, pg_temp.cu(n + 32));
    insert into storage.objects (bucket_id, name, metadata)
    values ('estimate-source-references', ticket -> 'destination_locator' ->> 'path', '{"size":1234,"mimetype":"application/pdf"}');
    perform pg_temp.cu_as('service_role');
    perform public.complete_estimate_source_reference_copy((ticket ->> 'copy_id')::uuid, repeat('a', 64), 1234, 3);
    perform public.confirm_estimate_source_reference(pg_temp.cu(1), pg_temp.cu(n + 1), (ticket ->> 'copy_id')::uuid, 0, pg_temp.cu(n + 33),
      repeat('a', 64), 'Référence relue');
    perform set_config('test.copy_' || n, ticket ->> 'copy_id', true);
  end loop;
end $$;

-- p_line is the identity of the line; a requirement and its citation derive theirs from it.
create function pg_temp.cu_require(p_line integer, p_component boolean default false) returns void language plpgsql as $$
declare
  base integer := p_line / 100 * 100;
begin
  perform pg_temp.cu_as('authenticated');
  perform public.mutate_estimate_source_requirement(pg_temp.cu(base + 1), pg_temp.cu(p_line + 1000), 0, 1, pg_temp.cu(p_line + 2000), 'create',
    jsonb_build_object('prescription', 'Prescription', 'expectedService', 'Prestation', 'completeness', 'complete',
      'completenessReason', 'Relue', 'scope', '{"mode":"whole_project","zoneId":null,"networkId":null,"dpgfLotId":null}'::jsonb,
      'citations', jsonb_build_array(jsonb_build_object('id', pg_temp.cu(p_line + 3000), 'copyId', current_setting('test.copy_' || base),
        'page', 2, 'folio', null, 'excerpt', 'Clause')),
      'links', jsonb_build_array(jsonb_build_object('id', pg_temp.cu(p_line + 4000), 'itemId', pg_temp.cu(p_line), 'justification', 'Même prestation')
        || case when p_component then jsonb_build_object('kind', 'component', 'applicationId', pg_temp.cu(base + 22),
          'snapshotId', pg_temp.cu(base + 23), 'componentId', 'C1') else '{"kind":"line"}'::jsonb end)));
  perform pg_temp.cu_as('service_role');
  perform public.verify_estimate_source_requirement_citation(pg_temp.cu(1), pg_temp.cu(base + 1), pg_temp.cu(p_line + 1000), pg_temp.cu(p_line + 3000),
    1, 1, repeat('a', 64), pg_temp.cu(p_line + 5000));
end $$;
create function pg_temp.cu_decide(p_line integer) returns void language plpgsql as $$
declare
  version uuid := pg_temp.cu(p_line / 100 * 100 + 1);
  preview jsonb;
begin
  perform pg_temp.cu_as('authenticated');
  preview := public.preview_estimate_source_coverage_decision(version, pg_temp.cu(p_line + 1000));
  perform pg_temp.cu_as('service_role');
  perform public.decide_estimate_source_requirement(pg_temp.cu(1), version, pg_temp.cu(p_line + 1000), (preview ->> 'requirementRevision')::bigint,
    (preview ->> 'referenceRevision')::bigint, (preview ->> 'contentRevision')::bigint, preview ->> 'reviewedFingerprint', gen_random_uuid(),
    '{"treatment":"priced","reason":"Traitée","otherLot":null,"uncertainty":null,"completeness":"complete"}');
end $$;
create function pg_temp.cu_read(p_line integer) returns jsonb language plpgsql as $$
begin
  perform pg_temp.cu_as('authenticated');
  return public.get_estimate_source_coverage(pg_temp.cu(p_line / 100 * 100 + 1), pg_temp.cu(p_line + 1000)) -> 'selectedRequirement';
end $$;
-- What the member sees of a decision: its validity, and the unit of the linked line.
create function pg_temp.cu_state(p_line integer) returns text language sql as $$
  select concat_ws(' | ', r ->> 'validity', r #>> '{targets,0,state}', coalesce(r #>> '{targets,0,fact,parent,unit}', r #>> '{targets,0,fact,unit}', 'sans unité'))
  from pg_temp.cu_read(p_line) r $$;
create function pg_temp.cu_listed(p_line integer) returns jsonb language plpgsql as $$
begin
  perform pg_temp.cu_as('authenticated');
  return (select entry -> 'fact' -> 'unit' from jsonb_array_elements(
    public.get_estimate_source_coverage_targets(pg_temp.cu(p_line / 100 * 100 + 1), 'line') -> 'items') entry where entry ->> 'id' = pg_temp.cu(p_line)::text);
end $$;

-- 1. What a link accepts, and the unit it shows ---------------------------------------------

select is(pg_temp.cu_listed(311), '"ml"', 'engine 3: the picker shows the unit of a line without description');
select is(pg_temp.cu_listed(312), '"m²"', 'engine 3: a free description is never shown as the unit');
select is(pg_temp.cu_listed(313), 'null', 'engine 3: a line without a unit has none, whatever its description says');
select is(pg_temp.cu_listed(314), '"inclus"', 'engine 3: the status of a line set aside stands in place of its unit');
select is(pg_temp.cu_listed(317), '"inclus"', 'engine 3: the status of a line set aside is shown before the unit that it keeps');
select is(pg_temp.cu_listed(111), '"m"', 'engine 1: the description is the unit');
select is(pg_temp.cu_listed(112), 'null', 'engine 1: a blank description is no unit');

select lives_ok('select pg_temp.cu_require(311)', 'engine 3: a requirement links a line without description');
select lives_ok('select pg_temp.cu_require(312)', 'engine 3: a requirement links a line with a free description');
select throws_ok('select pg_temp.cu_require(313)', 'SOURCE_COVERAGE_INVALID_TARGET', 'engine 3: a priced line without a unit is incomplete');
select lives_ok('select pg_temp.cu_require(314)', 'engine 3: a line set aside is complete without a unit');
select lives_ok('select pg_temp.cu_require(316)', 'engine 3: a requirement links a line of supply alone');
select lives_ok('select pg_temp.cu_require(317)', 'engine 3: a requirement links a line set aside that keeps its unit');
select lives_ok('select pg_temp.cu_require(318)', 'engine 3: a line set aside is complete without a quantity');
select throws_ok('select pg_temp.cu_require(319)', 'SOURCE_COVERAGE_INVALID_TARGET', 'engine 3: a priced line without a quantity is incomplete');
select throws_ok('select pg_temp.cu_require(114)', 'SOURCE_COVERAGE_INVALID_TARGET', 'engine 1: a mention without a quantity stays incomplete');
select lives_ok('select pg_temp.cu_require(111)', 'engine 1: a requirement links a line with its unit');
select throws_ok('select pg_temp.cu_require(112)', 'SOURCE_COVERAGE_INVALID_TARGET', 'engine 1: a line without a unit stays incomplete');
select lives_ok('select pg_temp.cu_require(113)', 'engine 1: a mention in place of the unit stays accepted');

-- 2. What invalidates a decision -------------------------------------------------------------

select pg_temp.cu_decide(n) from unnest(array[311, 312, 314, 316, 317, 318, 111, 113]) n;
select is(pg_temp.cu_state(311), 'current | available | ml', 'engine 3: the decision is current');
select is(pg_temp.cu_state(312), 'current | available | m²', 'engine 3: the decision is current beside a free description');
select is(pg_temp.cu_state(314), 'current | available | inclus', 'engine 3: the decision is current on a line set aside');
select is(pg_temp.cu_state(318), 'current | available | inclus', 'engine 3: the decision is current on a line set aside without a quantity');
select is(pg_temp.cu_state(111), 'current | available | m', 'engine 1: the decision is current');

update public.estimate_items set unit_price_ht_cents = 1200, k_fo = 0.9 where id in (pg_temp.cu(311), pg_temp.cu(111));
select is(pg_temp.cu_state(311), 'current | available | ml', 'engine 3: a new price leaves the decision current');
select is(pg_temp.cu_state(111), 'current | available | m', 'engine 1: a new price leaves the decision current');

update public.estimate_items set unit_code = 'u' where id = pg_temp.cu(311);
select is(pg_temp.cu_state(311), 'needs_review | available | u', 'engine 3: a new unit code sends the decision back to review');
select is(pg_temp.cu_read(311) -> 'reasons', '["Dépendance technique modifiée depuis la décision"]', 'engine 3: with its reason, once');
update public.estimate_items set unit_code = 'ml' where id = pg_temp.cu(311);
select is(pg_temp.cu_state(311), 'needs_review | available | ml', 'engine 3: putting the unit back does not restore the decision');
select pg_temp.cu_decide(311);
select is(pg_temp.cu_state(311), 'current | available | ml', 'engine 3: a new decision is current');
update public.estimate_items set pricing_status = 'out_of_scope' where id = pg_temp.cu(314);
select is(pg_temp.cu_state(314), 'needs_review | available | hors lot', 'engine 3: another status sends the decision back to review');
update public.estimate_items set pricing_status = 'included' where id = pg_temp.cu(314);
select is(pg_temp.cu_state(314), 'needs_review | available | inclus', 'engine 3: putting the status back does not restore the decision');
update public.estimate_items set pricing_status = 'out_of_scope', unit_price_ht_cents = 0 where id = pg_temp.cu(316);
select is(pg_temp.cu_state(316), 'needs_review | available | hors lot', 'engine 3: so does a status set on a line that keeps its unit, and it is shown');
update public.estimate_items set description = 'u' where id = pg_temp.cu(111);
select is(pg_temp.cu_state(111), 'needs_review | available | u', 'engine 1: a new unit still sends the decision back to review');
select pg_temp.cu_decide(111);

-- A new title is a technical change on both engines, as before.
update public.estimate_items set title = title || ' bis' where id in (pg_temp.cu(311), pg_temp.cu(111));
select is(array[pg_temp.cu_state(311), pg_temp.cu_state(111)], array['needs_review | available | ml', 'needs_review | available | u'],
  'a new title still sends the decision back to review on both engines');
select pg_temp.cu_decide(n) from unnest(array[311, 111]) n;

-- 3. A component follows its line ------------------------------------------------------------

select lives_ok('select pg_temp.cu_require(315, true)', 'engine 3: an applied component is linked, its unit resolved and its hours kept per unit');
select lives_ok('select pg_temp.cu_require(115, true)', 'engine 1: an applied component is linked');
select pg_temp.cu_decide(n) from unnest(array[315, 115]) n;
select is(pg_temp.cu_state(315), 'current | available | ml', 'engine 3: the component shows the unit of its line');
select is(pg_temp.cu_state(115), 'current | available | m', 'engine 1: the component shows the unit of its line');
update public.estimate_items set unit_code = 'u' where id = pg_temp.cu(315);
update public.estimate_items set description = 'u' where id = pg_temp.cu(115);
select is(pg_temp.cu_state(315), 'needs_review | incompatible | u', 'engine 3: a line in another unit no longer matches its applied composition');
select is(pg_temp.cu_state(115), 'needs_review | incompatible | u', 'engine 1: a line in another unit no longer matches its applied composition');
update public.estimate_items set unit_code = 'ml', h_mo_per_unit = 0.06 where id = pg_temp.cu(315);
select is(pg_temp.cu_state(315), 'needs_review | incompatible | ml', 'engine 3: nor does a line with other hours');
update public.estimate_items set h_mo_per_unit = 0.0583, description = null where id = pg_temp.cu(315);
select is(pg_temp.cu_state(315), 'needs_review | available | ml', 'engine 3: its free description plays no part');

update public.estimate_items set pricing_status = 'out_of_scope', unit_price_ht_cents = 0, h_mo_per_unit = 0 where id = pg_temp.cu(315);
select is(pg_temp.cu_state(315), 'needs_review | incompatible | hors lot', 'engine 3: a line set aside no longer matches the composition applied as priced');
update public.estimate_items set pricing_status = 'priced', unit_price_ht_cents = 1000, h_mo_per_unit = 0.0583 where id = pg_temp.cu(315);

-- 4. Decisions recorded before the correction ------------------------------------------------

-- They kept the description as the unit of an engine 3 line. The events are immutable: only this test rewrites them.
select pg_temp.cu_decide(315);
alter table private.estimate_source_coverage_events disable trigger source_coverage_event_immutable;
create function pg_temp.cu_recorded(p_line integer, p_unit text) returns text language plpgsql as $$
begin
  update private.estimate_source_coverage_events event
  set decision = jsonb_set(event.decision, case when p_line = 315 then '{facts,targets,0,fact,parent,unit}' else '{facts,targets,0,fact,unit}' end::text[],
    to_jsonb(p_unit))
  from private.estimate_source_coverage_requirements requirement
  where requirement.id = pg_temp.cu(p_line + 1000) and event.id = requirement.last_decision_id;
  return pg_temp.cu_state(p_line);
end $$;
select is(pg_temp.cu_recorded(311, 'm'), 'current | available | ml', 'recorded « m » on a line in ml: the decision stays current');
select is(pg_temp.cu_recorded(311, 'u'), 'needs_review | available | ml', 'recorded « u » on a line now in ml: the unseen change is caught');
select is(pg_temp.cu_recorded(312, 'Deux couches, teinte au choix'), 'needs_review | available | m²',
  'a recorded free text never said the unit: the decision goes back to review');
select is(pg_temp.cu_recorded(315, 'm'), 'current | available | ml', 'recorded « m » for the line of a component: the decision stays current');
select is(pg_temp.cu_recorded(315, 'u'), 'needs_review | available | ml', 'recorded « u » for the line of a component: the unseen change is caught');
-- The status of a supply line then raised no revision either: « Chiffré » must not outlive a line set aside since.
select is(pg_temp.cu_recorded(317, 'ml'), 'needs_review | available | inclus', 'recorded « ml » on a line now included: the unseen status is caught');
select is(pg_temp.cu_recorded(317, 'compris'), 'current | available | inclus', 'recorded « compris » on an included line: the decision stays current');
select is(pg_temp.cu_state(111), 'current | available | u', 'engine 1: a recorded decision keeps its validity');

-- 5. A composition applied with a status ----------------------------------------------------

-- The work of section 3 as if it had been applied with a status in place of its unit, and no quantity.
update public.estimate_generated_ouvrage_applications set applied_payload = applied_payload
  || '{"unit":"compris","quantity":0,"estimate_item_mapping":{"hMo":0,"unitPriceHtCents":0}}' where id = pg_temp.cu(322);
update public.estimate_generated_ouvrage_work_snapshots set metadata = '{"estimate_item_mapping":{"hMo":0,"unitPriceHtCents":0}}' where id = pg_temp.cu(323);
update public.estimate_items set unit_code = null, pricing_status = 'included', quantity = 0, unit_price_ht_cents = 0, h_mo_per_unit = 0,
  line_nature = 'supply_only', labor_role_id = null where id = pg_temp.cu(315);
select is(pg_temp.cu_state(315), 'needs_review | available | inclus', 'engine 3: a work applied with a status in place of its unit matches its line');
update public.estimate_items set pricing_status = 'out_of_scope' where id = pg_temp.cu(315);
select is(pg_temp.cu_state(315), 'needs_review | incompatible | hors lot', 'engine 3: but not a line with another status');

select * from finish();
rollback;
