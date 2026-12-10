-- Kits built from articles, lot C (20261210034248_estimate_line_price_sources.sql): in the estimate, an article line
-- of an inserted kit changes price source between its reference price and a tariff valid today. Failure modes:
--   C1 the sources offer an expired or upcoming tariff, or leave out the line's reference price;
--   C2 a tariff that expired after it was chosen changes the line, or its state is not told (« expiré depuis le … »);
--   C3 a line that is not from a kit, has no article or is a section gets sources;
--   C4 a member reads a line outside the active company or outside their project's read scope; anon or no session reads any;
--   C5 on engine 3 a tariff of another article becomes the line's price origin; a choice does not record the supplier
--      or reference origin;
--   C6 a line of an issued estimate changes source.
-- Identities: ...0001 admin of A (active) and engineer of B; ...0002 and ...0003 engineers of B; ...0004 director of B.
-- Fictional companies, articles and suppliers; rolled back at the end.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token, email_change,
  email_change_token_new, recovery_token)
select '00000000-0000-0000-0000-000000000000', ('c8b00000-0000-4000-8000-00000000000' || n)::uuid,
  'authenticated', 'authenticated', 'line-price-source-' || n || '@example.test', '', now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''
from generate_series(1, 4) n;

delete from public.tenant_memberships
where user_id between 'c8b00000-0000-4000-8000-000000000001' and 'c8b00000-0000-4000-8000-000000000004';

insert into public.tenants (id, name, slug) values
  ('c8b00000-0000-4000-8000-0000000000a0', 'LP Entreprise A', 'lp-entreprise-a'),
  ('c8b00000-0000-4000-8000-0000000000b0', 'LP Entreprise B', 'lp-entreprise-b');

insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  ('c8b00000-0000-4000-8000-0000000000a0', 'c8b00000-0000-4000-8000-000000000001', 'admin', true, '2020-01-02'),
  ('c8b00000-0000-4000-8000-0000000000b0', 'c8b00000-0000-4000-8000-000000000001', 'engineer', false, '2020-01-01'),
  ('c8b00000-0000-4000-8000-0000000000b0', 'c8b00000-0000-4000-8000-000000000002', 'engineer', true, '2020-01-01'),
  ('c8b00000-0000-4000-8000-0000000000b0', 'c8b00000-0000-4000-8000-000000000003', 'engineer', true, '2020-01-01'),
  ('c8b00000-0000-4000-8000-0000000000b0', 'c8b00000-0000-4000-8000-000000000004', 'director', true, '2020-01-01');

create function pg_temp.activate(p_user uuid)
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
end;
$$;

insert into public.suppliers (id, tenant_id, name, is_active) values
  ('c8b00000-0000-4000-8000-000000000111', 'c8b00000-0000-4000-8000-0000000000a0', 'LP Acier', true),
  ('c8b00000-0000-4000-8000-000000000119', 'c8b00000-0000-4000-8000-0000000000b0', 'LP Cuivre', true);

-- Articles: A « Tube » P1 (ml, reference 10,00 €), « Collier » P2 (u, 3,00 €); B « Vanne » PB (u, 9,99 €).
insert into public.products (id, tenant_id, reference, designation, unit, unit_price_cents, is_active) values
  ('c8b00000-0000-4000-8000-000000000121', 'c8b00000-0000-4000-8000-0000000000a0', 'LP-1', 'LP Tube', 'ml', 1000, true),
  ('c8b00000-0000-4000-8000-000000000122', 'c8b00000-0000-4000-8000-0000000000a0', 'LP-2', 'LP Collier', 'u', 300, true),
  ('c8b00000-0000-4000-8000-000000000129', 'c8b00000-0000-4000-8000-0000000000b0', 'LP-9', 'LP Vanne', 'u', 999, true);

insert into public.supplier_catalog_items (id, tenant_id, supplier_id, product_id, supplier_sku, is_active) values
  ('c8b00000-0000-4000-8000-000000000211', 'c8b00000-0000-4000-8000-0000000000a0', 'c8b00000-0000-4000-8000-000000000111',
   'c8b00000-0000-4000-8000-000000000121', 'ACI-TUBE', true),
  ('c8b00000-0000-4000-8000-000000000214', 'c8b00000-0000-4000-8000-0000000000a0', 'c8b00000-0000-4000-8000-000000000111',
   'c8b00000-0000-4000-8000-000000000122', 'ACI-COL', true),
  ('c8b00000-0000-4000-8000-000000000219', 'c8b00000-0000-4000-8000-0000000000b0', 'c8b00000-0000-4000-8000-000000000119',
   'c8b00000-0000-4000-8000-000000000129', 'CUI-VAN', true);

-- Tariffs (suffix): 301 P1 9,00 € current; 302 P1 9,50 € watch; 303 P1 8,00 € expired yesterday; 304 P1 7,00 €
-- upcoming; 310 P2 2,50 € current; 319 PB 5,00 € current in company B.
insert into public.supplier_pricebook (id, tenant_id, supplier_catalog_item_id, supplier_id, product_id, unit,
  min_quantity, unit_price_cents, currency, valid_from, valid_to, is_active) values
  ('c8b00000-0000-4000-8000-000000000301', 'c8b00000-0000-4000-8000-0000000000a0', 'c8b00000-0000-4000-8000-000000000211',
   'c8b00000-0000-4000-8000-000000000111', 'c8b00000-0000-4000-8000-000000000121', 'ml', 1, 900, 'EUR',
   current_date - 10, current_date + 100, true),
  ('c8b00000-0000-4000-8000-000000000302', 'c8b00000-0000-4000-8000-0000000000a0', 'c8b00000-0000-4000-8000-000000000211',
   'c8b00000-0000-4000-8000-000000000111', 'c8b00000-0000-4000-8000-000000000121', 'ml', 1, 950, 'EUR',
   current_date - 30, current_date + 10, true),
  ('c8b00000-0000-4000-8000-000000000303', 'c8b00000-0000-4000-8000-0000000000a0', 'c8b00000-0000-4000-8000-000000000211',
   'c8b00000-0000-4000-8000-000000000111', 'c8b00000-0000-4000-8000-000000000121', 'ml', 1, 800, 'EUR',
   current_date - 60, current_date - 1, true),
  ('c8b00000-0000-4000-8000-000000000304', 'c8b00000-0000-4000-8000-0000000000a0', 'c8b00000-0000-4000-8000-000000000211',
   'c8b00000-0000-4000-8000-000000000111', 'c8b00000-0000-4000-8000-000000000121', 'ml', 1, 700, 'EUR',
   current_date + 1, current_date + 60, true),
  ('c8b00000-0000-4000-8000-000000000310', 'c8b00000-0000-4000-8000-0000000000a0', 'c8b00000-0000-4000-8000-000000000214',
   'c8b00000-0000-4000-8000-000000000111', 'c8b00000-0000-4000-8000-000000000122', 'u', 1, 250, 'EUR',
   current_date - 5, current_date + 90, true),
  ('c8b00000-0000-4000-8000-000000000319', 'c8b00000-0000-4000-8000-0000000000b0', 'c8b00000-0000-4000-8000-000000000219',
   'c8b00000-0000-4000-8000-000000000119', 'c8b00000-0000-4000-8000-000000000129', 'u', 1, 500, 'EUR',
   current_date - 5, current_date + 90, true);

-- Kits. A: « Kit tube » = Tube (P1, 2 ml), Collier (P2, 4 u), a free line. B: « Kit vanne » = Vanne (PB).
insert into public.estimate_assemblies (id, tenant_id, created_by, name) values
  ('c8b00000-0000-4000-8000-000000000401', 'c8b00000-0000-4000-8000-0000000000a0', 'c8b00000-0000-4000-8000-000000000001', 'LP Kit tube'),
  ('c8b00000-0000-4000-8000-000000000409', 'c8b00000-0000-4000-8000-0000000000b0', 'c8b00000-0000-4000-8000-000000000002', 'LP Kit vanne');

insert into public.estimate_assembly_items (id, tenant_id, assembly_id, title, unit, default_quantity, position,
  cost_type, unit_cost_ht_cents, h_mo, product_id) values
  ('c8b00000-0000-4000-8000-000000000501', 'c8b00000-0000-4000-8000-0000000000a0', 'c8b00000-0000-4000-8000-000000000401',
   'Tube', 'ml', 2, 1, 'material', 0, 0, 'c8b00000-0000-4000-8000-000000000121'),
  ('c8b00000-0000-4000-8000-000000000502', 'c8b00000-0000-4000-8000-0000000000a0', 'c8b00000-0000-4000-8000-000000000401',
   'Collier', 'u', 4, 2, 'material', 0, 0, 'c8b00000-0000-4000-8000-000000000122'),
  ('c8b00000-0000-4000-8000-000000000503', 'c8b00000-0000-4000-8000-0000000000a0', 'c8b00000-0000-4000-8000-000000000401',
   'Petites fournitures', 'ens', 1, 3, 'material', 350, 0, null),
  ('c8b00000-0000-4000-8000-000000000509', 'c8b00000-0000-4000-8000-0000000000b0', 'c8b00000-0000-4000-8000-000000000409',
   'Vanne', 'u', 1, 1, 'material', 0, 0, 'c8b00000-0000-4000-8000-000000000129');

-- Estimates: A engine 1 draft (601), A engine 3 draft (602), A engine 1 issued later (603); B engine 1 draft (609).
insert into public.estimate_projects (id, tenant_id, user_id, name) values
  ('c8b00000-0000-4000-8000-000000000600', 'c8b00000-0000-4000-8000-0000000000a0', 'c8b00000-0000-4000-8000-000000000001', 'LP Affaire A'),
  ('c8b00000-0000-4000-8000-000000000608', 'c8b00000-0000-4000-8000-0000000000b0', 'c8b00000-0000-4000-8000-000000000002', 'LP Affaire B');
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version) values
  ('c8b00000-0000-4000-8000-000000000601', 'c8b00000-0000-4000-8000-0000000000a0', 'c8b00000-0000-4000-8000-000000000600', 1, 1),
  ('c8b00000-0000-4000-8000-000000000609', 'c8b00000-0000-4000-8000-0000000000b0', 'c8b00000-0000-4000-8000-000000000608', 1, 1);
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version, max_section_depth,
  currency, status, margin_mode, margin_multiplier, margin_bp, global_coefficient, discount_bp, discount_mode, tax_rate_bp,
  rounding_mode, rounding_step_cents, sale_coefficient_fo, sale_coefficient_mo, gross_ht_cents, discount_applied_cents,
  commercial_rounding_cents, total_ht_cents, total_tax_cents, total_ttc_cents)
values ('c8b00000-0000-4000-8000-000000000602', 'c8b00000-0000-4000-8000-0000000000a0',
  'c8b00000-0000-4000-8000-000000000600', 2, 3, 3, 'EUR', 'draft', 'fixed', 1, 0, 1, 0, 'simple', 2000, 'none', 1,
  1.3, 1.2, 0, 0, 0, 0, 0, 0);

insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, calc_engine_version)
values ('c8b00000-0000-4000-8000-000000000603', 'c8b00000-0000-4000-8000-0000000000a0',
  'c8b00000-0000-4000-8000-000000000600', 3, 'draft', 1);

-- A line added by hand with an article (not from a kit), in the engine 1 draft.
insert into public.estimate_items (id, tenant_id, version_id, item_type, position, title) values
  ('c8b00000-0000-4000-8000-000000000699', 'c8b00000-0000-4000-8000-0000000000a0', 'c8b00000-0000-4000-8000-000000000601',
   'section', 90, 'Saisie');
insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title, description, quantity,
  unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, k_mo, pu_ht_cents, line_total_ht_cents, line_tax_cents,
  line_total_ttc_cents, product_id, source_provider) values
  ('c8b00000-0000-4000-8000-000000000700', 'c8b00000-0000-4000-8000-0000000000a0', 'c8b00000-0000-4000-8000-000000000601',
   'c8b00000-0000-4000-8000-000000000699', 'line', 1, 'Tube saisi', 'ml', 1, 1000, 2000, 1, 0, 1, 0, 0, 0, 0,
   'c8b00000-0000-4000-8000-000000000121', 'manual');

-- The estimate issued below holds a kit's Tube line on its reference price.
insert into public.estimate_items (id, tenant_id, version_id, item_type, position, title, source_metadata) values
  ('c8b00000-0000-4000-8000-000000000709', 'c8b00000-0000-4000-8000-0000000000a0', 'c8b00000-0000-4000-8000-000000000603',
   'section', 1, 'LP Kit tube', '{"kit_metier":true}');
insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title, description, quantity,
  unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, k_mo, pu_ht_cents, line_total_ht_cents, line_tax_cents,
  line_total_ttc_cents, product_id, source_provider) values
  ('c8b00000-0000-4000-8000-000000000710', 'c8b00000-0000-4000-8000-0000000000a0', 'c8b00000-0000-4000-8000-000000000603',
   'c8b00000-0000-4000-8000-000000000709', 'line', 1, 'Tube', 'ml', 2, 1000, 2000, 1, 0, 1, 1000, 2000, 400, 2400,
   'c8b00000-0000-4000-8000-000000000121', 'assembly_library');
-- Issued (status set past its guards, as estimate-copy-items-atomic.test.sql does).
set local session_replication_role = replica;
update public.estimate_versions set status = 'sent' where id = 'c8b00000-0000-4000-8000-000000000603';
set local session_replication_role = origin;

create function pg_temp.lp_line(p_version text, p_title text)
returns uuid language sql as $$
  select id from public.estimate_items
  where version_id = ('c8b00000-0000-4000-8000-000000000' || p_version)::uuid and title = p_title and item_type = 'line';
$$;

-- ---------------------------------------------------------------------------------------------------------------------
-- Schema and privileges.
-- ---------------------------------------------------------------------------------------------------------------------
select has_function('public', 'estimate_line_price_sources', array['uuid'], 'the price sources of a line are one function');
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc
  where oid = 'public.estimate_line_price_sources(uuid)'::regprocedure),
  'estimate_line_price_sources is security definer with an empty search_path');
select ok(not has_function_privilege('anon', 'public.estimate_line_price_sources(uuid)', 'execute'),
  'C4 anon cannot read the price sources of a line');
select ok(has_function_privilege('authenticated', 'public.estimate_line_price_sources(uuid)', 'execute'),
  'members read the price sources of their lines');

-- Kits inserted by member 1 (company A active): the Tube line on tariff 301 in both engines.
set local role authenticated;
do $$ begin perform pg_temp.activate('c8b00000-0000-4000-8000-000000000001'); end $$;
select ok((select count(*) = 4 from public.insert_estimate_assembly_into_version('c8b00000-0000-4000-8000-000000000601',
  'c8b00000-0000-4000-8000-000000000401', null,
  '[{"assembly_item_id":"c8b00000-0000-4000-8000-000000000501","supplier_price_id":"c8b00000-0000-4000-8000-000000000301"}]')),
  'the kit is inserted into the engine 1 draft with the Tube on a tariff');
select ok((select count(*) = 4 from public.insert_estimate_assembly_into_version('c8b00000-0000-4000-8000-000000000602',
  'c8b00000-0000-4000-8000-000000000401', null,
  '[{"assembly_item_id":"c8b00000-0000-4000-8000-000000000501","supplier_price_id":"c8b00000-0000-4000-8000-000000000301"}]')),
  'the kit is inserted into the engine 3 draft with the Tube on a tariff');

-- ---------------------------------------------------------------------------------------------------------------------
-- C1 Sources of a kit line.
-- ---------------------------------------------------------------------------------------------------------------------
create temporary table lp_sources on commit drop as
select public.estimate_line_price_sources(pg_temp.lp_line('601', 'Tube')) as body;

select is((select body->>'day' from lp_sources), current_date::text, 'C1 the sources state the day they judge validity on');
select is((select (body->>'reference_price_cents')::integer from lp_sources), 1000, 'C1 the article''s reference price');
select is((select body->>'unit' from lp_sources), 'ml', 'C1 the line''s unit');
select results_eq(
  $$select tariff->>'supplier_price_id', (tariff->>'line_price_cents')::integer, tariff->>'validity_state'
    from lp_sources, jsonb_array_elements(body->'tariffs') tariff$$,
  $$values ('c8b00000-0000-4000-8000-000000000301'::text, 900, 'current'::text),
           ('c8b00000-0000-4000-8000-000000000302'::text, 950, 'watch'::text)$$,
  'C1 only the tariffs valid today are offered (not the expired, not the upcoming), cheapest first');
select is((select body->'current'->>'supplier_price_id' from lp_sources), 'c8b00000-0000-4000-8000-000000000301',
  'C1 the line''s current tariff is stated');
select is((select body->'current'->>'validity_state' from lp_sources), 'current', 'C1 with its state');
select is((select body->'current' from public.estimate_line_price_sources(pg_temp.lp_line('601', 'Collier')) body),
  'null'::jsonb, 'C1 a line on its reference price holds no tariff');

select is((select jsonb_array_length(body->'tariffs') from public.estimate_line_price_sources(pg_temp.lp_line('602', 'Tube')) body),
  2, 'C1 an engine 3 line reads the same tariffs (unit read from unit_code)');

-- ---------------------------------------------------------------------------------------------------------------------
-- C3 Lines without sources. C4 Isolation.
-- ---------------------------------------------------------------------------------------------------------------------
select throws_ok(format('select public.estimate_line_price_sources(%L)', pg_temp.lp_line('601', 'Petites fournitures')),
  '22023', 'ESTIMATE_LINE_PRICE_SOURCES_INVALID', 'C3 a kit line without article has no sources');
select throws_ok($$select public.estimate_line_price_sources('c8b00000-0000-4000-8000-000000000700')$$,
  '22023', 'ESTIMATE_LINE_PRICE_SOURCES_INVALID', 'C3 a line not from a kit has no sources');
select throws_ok(format('select public.estimate_line_price_sources(%L)', (select id from public.estimate_items
  where version_id = 'c8b00000-0000-4000-8000-000000000601' and item_type = 'section' and title = 'LP Kit tube')),
  '22023', 'ESTIMATE_LINE_PRICE_SOURCES_INVALID', 'C3 a section has no sources');
select throws_ok($$select public.estimate_line_price_sources('c8b00000-0000-4000-8000-0000000009ff')$$,
  'P0001', 'Estimate line not found or access denied', 'C4 an unknown line is refused');

do $$ begin perform pg_temp.activate('c8b00000-0000-4000-8000-000000000002'); end $$;
select ok((select count(*) = 2 from public.insert_estimate_assembly_into_version('c8b00000-0000-4000-8000-000000000609',
  'c8b00000-0000-4000-8000-000000000409', null, '[]')), 'the engineer owning the project of company B inserts its kit');
select is((select jsonb_array_length(body->'tariffs') from public.estimate_line_price_sources(pg_temp.lp_line('609', 'Vanne')) body),
  1, 'C4 the engineer owning the project of company B reads the line''s tariff');
create temporary table lp_b_line on commit drop as select pg_temp.lp_line('609', 'Vanne') as id;
grant select on lp_b_line to authenticated;

do $$ begin perform pg_temp.activate('c8b00000-0000-4000-8000-000000000003'); end $$;
select is((select count(*) from public.estimate_items where id = (select id from lp_b_line)), 0::bigint,
  'C4 the other engineer of company B has no read access to the project line');
select throws_ok(format('select public.estimate_line_price_sources(%L)', (select id from lp_b_line)),
  'P0001', 'Estimate line not found or access denied', 'C4 the same project boundary applies to its price sources');

do $$ begin perform pg_temp.activate('c8b00000-0000-4000-8000-000000000004'); end $$;
select is(public.estimate_line_price_sources((select id from lp_b_line))->>'item_id', (select id::text from lp_b_line),
  'C4 a director in the active company can read the price sources of the engineer''s line');

do $$ begin perform pg_temp.activate('c8b00000-0000-4000-8000-000000000001'); end $$;
select throws_ok(format('select public.estimate_line_price_sources(%L)', (select id from lp_b_line)),
  'P0001', 'Estimate line not found or access denied',
  'C4 a member of two companies cannot read a line of the company that is not active');

do $$ begin perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '{"role":"authenticated"}', true); end $$;
select throws_ok(format('select public.estimate_line_price_sources(%L)', pg_temp.lp_line('601', 'Tube')),
  'P0001', 'Authentication required', 'C4 no session reads no line');
do $$ begin perform pg_temp.activate('c8b00000-0000-4000-8000-000000000001'); end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- Changing source on engine 1: the line patch the editor sends.
-- ---------------------------------------------------------------------------------------------------------------------
update public.estimate_items set unit_price_ht_cents = 1000, selected_supplier_price_id = null
where id = pg_temp.lp_line('601', 'Tube');
select results_eq($$select unit_price_ht_cents, selected_supplier_price_id, fo_price_origin from public.estimate_items
  where id = pg_temp.lp_line('601', 'Tube')$$, $$values (1000, null::uuid, null::jsonb)$$,
  'an engine 1 line goes back to its reference price (no price origin on engine 1)');
select is((select body->'current' from public.estimate_line_price_sources(pg_temp.lp_line('601', 'Tube')) body),
  'null'::jsonb, 'its sources then state no current tariff');

-- ---------------------------------------------------------------------------------------------------------------------
-- C2 The tariff expires after it was chosen: the line keeps it, the sources say since when.
-- ---------------------------------------------------------------------------------------------------------------------
reset role;
update public.supplier_pricebook set valid_from = current_date - 61, valid_to = current_date - 3
where id = 'c8b00000-0000-4000-8000-000000000301';
set local role authenticated;
select results_eq($$select unit_price_ht_cents, selected_supplier_price_id from public.estimate_items
  where id = pg_temp.lp_line('602', 'Tube')$$, $$values (900, 'c8b00000-0000-4000-8000-000000000301'::uuid)$$,
  'C2 the engine 3 line keeps its price and its tariff');
create temporary table lp_expired on commit drop as
select public.estimate_line_price_sources(pg_temp.lp_line('602', 'Tube')) as body;
select is((select body->'current'->>'validity_state' from lp_expired), 'expired', 'C2 the current tariff is stated expired');
select is((select body->'current'->>'validity_end' from lp_expired), (current_date - 3)::text,
  'C2 with its last valid day (« expiré depuis le » the day after)');
select results_eq($$select tariff->>'supplier_price_id' from lp_expired, jsonb_array_elements(body->'tariffs') tariff$$,
  $$values ('c8b00000-0000-4000-8000-000000000302'::text)$$, 'C2 the expired tariff is no longer offered');

-- ---------------------------------------------------------------------------------------------------------------------
-- C5 Changing source on engine 3 (the editor's writer contract), checked by the price origin trigger.
-- ---------------------------------------------------------------------------------------------------------------------
reset role;
select set_config('miaouffrage.estimate_v3_writer', 'c8b00000-0000-4000-8000-000000000602', true);
select set_config('request.jwt.claims', jsonb_build_object('sub', 'c8b00000-0000-4000-8000-000000000001',
  'role', 'authenticated')::text, true);
update public.estimate_items set unit_price_ht_cents = 950,
  selected_supplier_price_id = 'c8b00000-0000-4000-8000-000000000302',
  fo_price_origin = jsonb_build_object('selection_id', 'c8b00000-0000-4000-8000-000000000801', 'kind', 'supplier',
    'source_id', 'c8b00000-0000-4000-8000-000000000302', 'transport_mode', null)
where id = pg_temp.lp_line('602', 'Tube');
select results_eq($$select unit_price_ht_cents, selected_supplier_price_id, fo_price_origin->>'kind',
    fo_price_origin->>'source_id' from public.estimate_items where id = pg_temp.lp_line('602', 'Tube')$$,
  $$values (950, 'c8b00000-0000-4000-8000-000000000302'::uuid, 'supplier'::text,
    'c8b00000-0000-4000-8000-000000000302'::text)$$,
  'C5 a valid tariff becomes the engine 3 line''s supplier price origin');
select throws_ok(format($$update public.estimate_items set unit_price_ht_cents = 250,
    selected_supplier_price_id = 'c8b00000-0000-4000-8000-000000000310' where id = %L$$, pg_temp.lp_line('602', 'Tube')),
  '22023', 'FO_PRICE_SOURCE_INVALID', 'C5 a tariff of another article is refused on engine 3');
update public.estimate_items set unit_price_ht_cents = 1000, selected_supplier_price_id = null,
  fo_price_origin = jsonb_build_object('selection_id', 'c8b00000-0000-4000-8000-000000000802', 'kind', 'reference',
    'source_id', 'c8b00000-0000-4000-8000-000000000121', 'transport_mode', null)
where id = pg_temp.lp_line('602', 'Tube');
select results_eq($$select unit_price_ht_cents, selected_supplier_price_id, fo_price_origin->>'kind',
    fo_price_origin->>'source_id' from public.estimate_items where id = pg_temp.lp_line('602', 'Tube')$$,
  $$values (1000, null::uuid, 'reference'::text, 'c8b00000-0000-4000-8000-000000000121'::text)$$,
  'C5 « Prendre le prix de référence » records the reference price origin');
select set_config('miaouffrage.estimate_v3_writer', '', true);

-- ---------------------------------------------------------------------------------------------------------------------
-- C6 An issued estimate does not change source.
-- ---------------------------------------------------------------------------------------------------------------------
set local role authenticated;
do $$ begin perform pg_temp.activate('c8b00000-0000-4000-8000-000000000001'); end $$;
update public.estimate_items set unit_price_ht_cents = 900,
  selected_supplier_price_id = 'c8b00000-0000-4000-8000-000000000302'
where id = pg_temp.lp_line('603', 'Tube');
select results_eq($$select unit_price_ht_cents, selected_supplier_price_id from public.estimate_items
  where id = pg_temp.lp_line('603', 'Tube')$$, $$values (1000, null::uuid)$$,
  'C6 a line of an issued estimate keeps its price source');
select is((select (body->>'reference_price_cents')::integer from public.estimate_line_price_sources(pg_temp.lp_line('603', 'Tube')) body),
  1000, 'C6 its sources can still be read');

select * from finish();
rollback;
