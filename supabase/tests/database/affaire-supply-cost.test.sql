-- The supply cost of an affaire (TI-691, lot 2 « l'achat », delivery 4): per supply type, the supply budget of the
-- version its client accepted, face to what its orders cost. Written before the migration that adds
-- public.affaire_supply_cost. Failure modes this file guards, with fictional members, suppliers, articles and lines:
--  1. the function reaches anon or PUBLIC, or runs without a pinned search_path;
--  2. it answers a member who may not read the affaire (a viewer, an engineer who does not own it), or a member of
--     another tenant; it refuses a director, who reads every affaire; it answers an unknown or archived affaire
--     instead of refusing it (the API finds neither);
--  3. without an accepted version, a budget is shown (from the last version, a sent one or a variant): the rule of
--     13/11/2026 is « no accepted version, no budget », the ordered cost alone;
--  4. the budget is not the accepted variant's: the base version or a sum of variants is taken; with two accepted
--     versions, the lower one is taken (the affaires list keeps the highest number);
--  5. the budget of a line is not its supply cost: a line not priced counts, the sale price is used instead of
--     Q × P × FO provision × K FO, it is rounded on the sum instead of per line, half to even instead of half up, a
--     section counts, an engine 1 or 2 line is not Q × P × K FO;
--  6. a line without supply type is lost instead of going to « non classé »;
--  7. the ordered cost is not the real one: a draft or a sent order counts as ordered (it is « en cours », at its quote's
--     price), a canceled order counts, a received order does not, the frais généraux of the order count, shipping and
--     discounts are mixed with a supply type, a discount adds instead of subtracting, an order line without article
--     is lost, an order without affaire counts;
--  8. an old order from a different version of the same affaire is dropped or its price is derived from the estimate;
--     matching links count twice, conflicting links count at all, or the warning leaks orders across permissions.
-- Every member statement goes through pg_temp.pls_run or pg_temp.pls_rows (role and JWT switched in a sub-block), so a
-- red assertion fails on its own reason and the file runs to the end. Fixtures are rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

-- Tenant 101: 1 engineer who owns affaire 201 and makes the orders, 2 admin, 3 viewer, 5 engineer who does not own the
-- affaire, 6 director. Member 4 is the admin of tenant 102 only.
insert into auth.users (id, email, raw_user_meta_data)
select ('a9340000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'supply-cost-' || n || '@example.test', '{}'::jsonb
from generate_series(1, 6) n;
update public.tenant_memberships set is_default = false where user_id::text like 'a9340000-%';
insert into public.tenants (id, name, slug) values
  ('a9340000-0000-4000-8000-000000000101', 'Coût fournitures fixture', 'cout-fournitures-fixture'),
  ('a9340000-0000-4000-8000-000000000102', 'Coût fournitures autre tenant', 'cout-fournitures-autre-tenant');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at)
select (case when n = 4 then 'a9340000-0000-4000-8000-000000000102' else 'a9340000-0000-4000-8000-000000000101' end)::uuid,
  ('a9340000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
  (case n when 1 then 'engineer' when 2 then 'admin' when 3 then 'viewer' when 4 then 'admin' when 6 then 'director'
    else 'engineer' end)::public.tenant_role,
  true, '2020-01-01'
from generate_series(1, 6) n;

insert into public.supply_types (id, tenant_id, code, name) values
  ('a9340000-0000-4000-8000-000000000401', 'a9340000-0000-4000-8000-000000000101', 'ti691-tube', 'TI691 Tubes'),
  ('a9340000-0000-4000-8000-000000000402', 'a9340000-0000-4000-8000-000000000101', 'ti691-raccord', 'TI691 Raccords');
insert into public.suppliers (id, tenant_id, name) values
  ('a9340000-0000-4000-8000-000000000301', 'a9340000-0000-4000-8000-000000000101', 'TI691 Coût Alpha'),
  ('a9340000-0000-4000-8000-000000000302', 'a9340000-0000-4000-8000-000000000101', 'TI691 Coût Beta');
insert into public.products (id, tenant_id, reference, designation, unit_price_cents, product_type, material, unit,
  supply_type_id) values
  ('a9340000-0000-4000-8000-000000000501', 'a9340000-0000-4000-8000-000000000101', 'CST-501', 'TI691 Tube inox DN 50',
    1000, 'Tube', 'Inox 304L', 'm', 'a9340000-0000-4000-8000-000000000401'),
  ('a9340000-0000-4000-8000-000000000502', 'a9340000-0000-4000-8000-000000000101', 'CST-502', 'TI691 Coude inox DN 50',
    200, 'Coude 90°', 'Inox 304L', 'u', 'a9340000-0000-4000-8000-000000000402');
insert into public.estimate_projects (id, tenant_id, user_id, name) values
  ('a9340000-0000-4000-8000-000000000201', 'a9340000-0000-4000-8000-000000000101', 'a9340000-0000-4000-8000-000000000001',
    'TI691 Affaire coût'),
  ('a9340000-0000-4000-8000-000000000202', 'a9340000-0000-4000-8000-000000000101', 'a9340000-0000-4000-8000-000000000001',
    'TI691 Affaire sans commande');
insert into public.delivery_sites (id, tenant_id, name, is_active, updated_at) values
  ('a9340000-0000-4000-8000-000000000801', 'a9340000-0000-4000-8000-000000000101', 'TI691 Chantier coût', true,
    now() - interval '1 second');

-- Version 1 of affaire 201, sent, never accepted: its 113,00 € of tubes must never be a budget.
insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, calc_engine_version, title,
  sale_coefficient_fo, sale_coefficient_mo, gross_ht_cents, discount_applied_cents, commercial_rounding_cents)
values ('a9340000-0000-4000-8000-000000000211', 'a9340000-0000-4000-8000-000000000101',
  'a9340000-0000-4000-8000-000000000201', 1, 'sent', 3, 'TI691 Base envoyée', 1, 1, 0, 0, 0);
set constraints public.estimate_items_parent_id_fkey deferred;
alter table public.estimate_items disable trigger ae_track_estimate_item_status_reason;
alter table public.estimate_items disable trigger bump_estimate_content_revision_from_item;
select set_config('miaouffrage.estimate_v3_writer', 'a9340000-0000-4000-8000-000000000211', true);
insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title)
values ('a9340000-0000-4000-8000-000000002110', 'a9340000-0000-4000-8000-000000000101',
  'a9340000-0000-4000-8000-000000000211', null, 'section', 1, 'TI691 Lot base');
insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title, quantity,
  unit_price_ht_cents, tax_rate_bp, k_fo, fo_provision, h_mo_majoration, k_mo, unit_code, pricing_status, h_mo_per_unit,
  pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents, supply_type_id) values
  ('a9340000-0000-4000-8000-000000002111', 'a9340000-0000-4000-8000-000000000101', 'a9340000-0000-4000-8000-000000000211',
    'a9340000-0000-4000-8000-000000002110', 'line', 1, 'TI691 Tube base', 10, 1000, 2000, 1.13, 1, 1, 1, 'ml', 'priced', 0, 0, 0, 0, 0,
    'a9340000-0000-4000-8000-000000000401');
select set_config('miaouffrage.estimate_v3_writer', '', true);
set constraints public.estimate_items_parent_id_fkey immediate;
alter table public.estimate_items enable trigger ae_track_estimate_item_status_reason;
alter table public.estimate_items enable trigger bump_estimate_content_revision_from_item;

-- Request 601 of affaire 201: L1 tubes (article 501), L2 elbows (article 502), L3 sleeves without article, L4 gloves
-- (frais généraux). Alpha is asked L1, L2 and L4; Beta L3. The dates are relative to today: the confirmation below is
-- passed on current_date, and an order cannot be confirmed after the delivery date its draft keeps.
insert into public.material_requests (id, project_id, requested_on, needed_on, delivery_place, created_by) values
  ('a9340000-0000-4000-8000-000000000601', 'a9340000-0000-4000-8000-000000000201', current_date - 10, current_date + 10,
    'site', 'a9340000-0000-4000-8000-000000000001');
insert into public.material_request_lines (id, request_id, position, quantity, unit, dimension, no_dimension, product_type,
  material, imputation, overhead_category, product_id, product_match, original_text) values
  ('a9340000-0000-4000-8000-000000000701', 'a9340000-0000-4000-8000-000000000601', 1, 3, 'm', 'DN 50', false, 'Tube',
    'Inox 304L', 'project', null, 'a9340000-0000-4000-8000-000000000501', 'manual', null),
  ('a9340000-0000-4000-8000-000000000702', 'a9340000-0000-4000-8000-000000000601', 2, 10, 'u', 'DN 50', false, 'Coude 90°',
    'Inox 304L', 'project', null, 'a9340000-0000-4000-8000-000000000502', 'manual', null),
  ('a9340000-0000-4000-8000-000000000703', 'a9340000-0000-4000-8000-000000000601', 3, 2, 'u', 'DN 40', false, 'Manchon',
    'PVC', 'project', null, null, null, null),
  ('a9340000-0000-4000-8000-000000000704', 'a9340000-0000-4000-8000-000000000601', 4, 1, 'paire', null, true, 'Gants',
    null, 'overhead', 'EPI', null, null, 'gants taille 9');
update public.material_request_lines set status = 'validated' where request_id = 'a9340000-0000-4000-8000-000000000601';

-- Runs one statement as a signed-in member: « ok <rows> » or « <sqlstate> <message> ».
create function pg_temp.pls_run(p_user uuid, p_sql text)
returns text
language plpgsql
as $run$
declare
  run_result text;
  affected bigint;
begin
  begin
    execute 'set local role authenticated';
    perform set_config('request.jwt.claim.sub', p_user::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
    execute p_sql;
    get diagnostics affected = row_count;
    run_result := 'ok ' || affected;
  exception when others then
    run_result := sqlstate || ' ' || sqlerrm;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return run_result;
end;
$run$;

-- The supply cost of an affaire as a member: its answer, or { error, message }.
create function pg_temp.cost(p_user uuid, p_project text default 'a9340000-0000-4000-8000-000000000201', p_forecast boolean default false)
returns jsonb
language plpgsql
as $run$
declare
  run_result jsonb;
begin
  begin
    execute 'set local role authenticated';
    perform set_config('request.jwt.claim.sub', p_user::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
    if p_forecast then
      select public.affaire_supply_cost_with_forecast(p_project::uuid) into run_result;
    else
      select public.affaire_supply_cost(p_project::uuid) into run_result;
    end if;
  exception when others then
    run_result := jsonb_build_object('error', sqlstate, 'message', sqlerrm);
  end;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return run_result;
end;
$run$;

-- One row of the answer, by its kind and, for a supply type, its code: « budget ordered pending » (« - » for no budget).
create function pg_temp.row_of(p_answer jsonb, p_kind text, p_code text default null)
returns text
language sql
as $fn$
  select coalesce(row_value->>'budget_cents', '-') || ' ' || (row_value->>'ordered_cents') || ' ' || (row_value->>'pending_cents')
  from jsonb_array_elements(p_answer->'rows') as answer_row(row_value)
  where row_value->>'kind' = p_kind and (p_code is null or row_value->>'code' = p_code)
$fn$;

create function pg_temp.revision(p_order text) returns text language sql as $fn$
  select edit_revision::text from public.purchase_orders where id = current_setting(p_order)::uuid;
$fn$;

-- The retained quotes: Alpha 10,00 € a metre of tube, 2,00 € an elbow, 5,00 € the gloves; Beta 9,99 € a sleeve.
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000001',
  $$select public.create_material_request_quote('a9340000-0000-4000-8000-000000000601', 'a9340000-0000-4000-8000-000000000301',
    false, 'Bonjour', array['a9340000-0000-4000-8000-000000000701', 'a9340000-0000-4000-8000-000000000702',
    'a9340000-0000-4000-8000-000000000704']::uuid[])$$),
  'ok 1', 'fixture: the owner asks Alpha for L1, L2 and L4');
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000001',
  $$select public.create_material_request_quote('a9340000-0000-4000-8000-000000000601', 'a9340000-0000-4000-8000-000000000302',
    false, 'Bonjour', array['a9340000-0000-4000-8000-000000000703']::uuid[])$$),
  'ok 1', 'fixture: and Beta for L3');
select set_config('test.quote_alpha', (select id::text from public.material_request_quotes
  where request_id = 'a9340000-0000-4000-8000-000000000601' and supplier_id = 'a9340000-0000-4000-8000-000000000301'), true);
select set_config('test.quote_beta', (select id::text from public.material_request_quotes
  where request_id = 'a9340000-0000-4000-8000-000000000601' and supplier_id = 'a9340000-0000-4000-8000-000000000302'), true);
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000001',
  $$select public.update_material_request_quote(current_setting('test.quote_alpha')::uuid, jsonb_build_object('received', true,
    'lines', jsonb_build_array(
      jsonb_build_object('line_id', 'a9340000-0000-4000-8000-000000000701', 'unit_price_ht_cents', 1000),
      jsonb_build_object('line_id', 'a9340000-0000-4000-8000-000000000702', 'unit_price_ht_cents', 200),
      jsonb_build_object('line_id', 'a9340000-0000-4000-8000-000000000704', 'unit_price_ht_cents', 500))))$$),
  'ok 1', 'fixture: Alpha answers');
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000001',
  $$select public.update_material_request_quote(current_setting('test.quote_beta')::uuid, jsonb_build_object('received', true,
    'lines', jsonb_build_array(jsonb_build_object('line_id', 'a9340000-0000-4000-8000-000000000703', 'unit_price_ht_cents', 999))))$$),
  'ok 1', 'fixture: Beta answers');
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000001',
  $$select * from public.retain_material_request_quote(current_setting('test.quote_alpha')::uuid)$$), 'ok 0',
  'fixture: Alpha is retained');
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000001',
  $$select * from public.retain_material_request_quote(current_setting('test.quote_beta')::uuid)$$), 'ok 0',
  'fixture: Beta is retained');
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000001',
  $$select public.create_material_request_purchase_orders('a9340000-0000-4000-8000-000000000601',
    'a9340000-0000-4000-8000-00000000a001')$$), 'ok 1', 'fixture: the owner makes one draft per supplier');
select set_config('test.order_alpha', (select id::text from public.purchase_orders
  where project_id = 'a9340000-0000-4000-8000-000000000201' and supplier_id = 'a9340000-0000-4000-8000-000000000301'), true);
select set_config('test.order_beta', (select id::text from public.purchase_orders
  where project_id = 'a9340000-0000-4000-8000-000000000201' and supplier_id = 'a9340000-0000-4000-8000-000000000302'), true);
select set_config('test.item_tubes', (select id::text from public.purchase_order_items
  where material_request_line_id = 'a9340000-0000-4000-8000-000000000701'), true);

-- Alpha's draft gets 15,00 € of shipping and a 3,00 € discount.
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000001',
  format($$select public.replace_purchase_order_draft(%L::uuid, '{}'::jsonb, (
      select jsonb_agg(item order by ordinal, position) from (
        select 1 as ordinal, oi.position, jsonb_build_object('id', oi.id, 'designation', oi.designation,
          'reference', oi.reference, 'quantity', oi.quantity, 'unit', oi.unit, 'unit_price_ht_cents', oi.unit_price_ht_cents,
          'price_per', oi.price_per, 'tax_rate_bp', oi.tax_rate_bp, 'product_id', oi.product_id, 'line_kind', oi.line_kind) as item
        from public.purchase_order_items oi where oi.purchase_order_id = %L::uuid
        union all
        select 2, 1, jsonb_build_object('designation', 'TI691 Port fictif', 'quantity', 1, 'unit', 'forfait',
          'unit_price_ht_cents', 1500, 'tax_rate_bp', 2000, 'line_kind', 'shipping')
        union all
        select 2, 2, jsonb_build_object('designation', 'TI691 Remise fictive', 'quantity', 1, 'unit', 'forfait',
          'unit_price_ht_cents', 300, 'tax_rate_bp', 2000, 'line_kind', 'discount')
      ) lines), %s)$$,
    current_setting('test.order_alpha'), current_setting('test.order_alpha'), pg_temp.revision('test.order_alpha'))),
  'ok 1', 'fixture: Alpha''s draft gets shipping and a discount');

-- Alpha's proof, stored.
insert into public.purchase_order_devis (id, tenant_id, purchase_order_id, user_id, name, original_filename, storage_path,
  file_size_bytes, mime_type, position)
values ('a9340000-0000-4000-8000-00000000d001', 'a9340000-0000-4000-8000-000000000101',
  current_setting('test.order_alpha')::uuid, 'a9340000-0000-4000-8000-000000000001', 'Confirmation Alpha',
  'confirmation-alpha.pdf', 'purchase-orders/' || current_setting('test.order_alpha') || '/confirmation-alpha.pdf', 1024,
  'application/pdf', 1);
insert into storage.objects (bucket_id, name, metadata)
select 'devis', storage_path, '{"size": 1024}'::jsonb from public.purchase_order_devis
where id = 'a9340000-0000-4000-8000-00000000d001';

-- Alpha is confirmed with the tubes at their real price, 11,00 € a metre (3 m: 33,00 €), then received.
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000001',
  format($$select public.confirm_material_request_purchase_order(%L::uuid, %s, %L::jsonb)$$,
    current_setting('test.order_alpha'), pg_temp.revision('test.order_alpha'), jsonb_build_object(
      'ordered_on', current_date::text, 'document_id', 'a9340000-0000-4000-8000-00000000d001',
      'lines', jsonb_build_array(jsonb_build_object('id', current_setting('test.item_tubes'), 'unit_price_ht_cents', 1100,
        'price_per', 1)))::text)),
  'ok 1', 'fixture: Alpha is confirmed at its real price');
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000001',
  format($$select public.receive_material_request_purchase_order(%L::uuid, %s, jsonb_build_object('received_on', current_date::text))$$,
    current_setting('test.order_alpha'), pg_temp.revision('test.order_alpha'))),
  'ok 1', 'fixture: and received');

-- A manual order of a site, without affaire, by the same engineer: never this affaire's.
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000001',
  $$select public.create_purchase_order_draft(jsonb_build_object('supplier_id', 'a9340000-0000-4000-8000-000000000301',
    'delivery_site_id', 'a9340000-0000-4000-8000-000000000801', 'notes', 'TI691 manuel coût'), jsonb_build_array(
    jsonb_build_object('designation', 'TI691 manuel', 'quantity', 3, 'unit', 'u', 'unit_price_ht_cents', 500, 'tax_rate_bp', 2000)))$$),
  'ok 1', 'fixture: a manual order of a site');

-- ---------------------------------------------------------------------------
-- 1. Structure and grants.
-- ---------------------------------------------------------------------------
select ok((select prosecdef and proconfig @> array['search_path=""'] from pg_proc
  where oid = 'public.affaire_supply_cost(uuid)'::regprocedure),
  '1 the function is security definer with an empty search_path (it checks the rights itself)');
select ok(not has_function_privilege('anon', 'public.affaire_supply_cost(uuid)', 'EXECUTE')
    and has_function_privilege('authenticated', 'public.affaire_supply_cost(uuid)', 'EXECUTE')
    and not exists (select 1 from pg_proc, aclexplode(proacl) acl
      where oid = 'public.affaire_supply_cost(uuid)'::regprocedure and acl.grantee = 0),
  '1 anon and PUBLIC cannot run it, a member can');

-- ---------------------------------------------------------------------------
-- 2. Who reads it.
-- ---------------------------------------------------------------------------
select is(pg_temp.cost('a9340000-0000-4000-8000-000000000003')->>'message', 'AFFAIRE_SUPPLY_COST_ACCESS_DENIED',
  '2 a viewer who does not own the affaire is refused');
select is(pg_temp.cost('a9340000-0000-4000-8000-000000000005')->>'message', 'AFFAIRE_SUPPLY_COST_ACCESS_DENIED',
  '2 so is an engineer who does not own it');
select is(pg_temp.cost('a9340000-0000-4000-8000-000000000004')->>'message', 'AFFAIRE_SUPPLY_COST_NOT_FOUND',
  '2 the admin of another tenant does not find it');
select is(pg_temp.cost('a9340000-0000-4000-8000-000000000001', 'a9340000-0000-4000-8000-000000000999')->>'message',
  'AFFAIRE_SUPPLY_COST_NOT_FOUND', '2 an unknown affaire is not found');
select is(pg_temp.cost('a9340000-0000-4000-8000-000000000002')->>'error', null,
  '2 the admin reads it, though he made none of its orders');
select is(pg_temp.cost('a9340000-0000-4000-8000-000000000006')->>'error', null, '2 so does a director');

-- ---------------------------------------------------------------------------
-- 3, 7, 8. No accepted version: no budget, the ordered cost alone.
-- ---------------------------------------------------------------------------
select set_config('test.answer', pg_temp.cost('a9340000-0000-4000-8000-000000000001')::text, true);
select is(current_setting('test.answer')::jsonb->'budget_version', 'null'::jsonb,
  '3 the sent version 1 gives no budget');
select is(current_setting('test.answer')::jsonb #>> '{totals,budget_cents}', null, '3 and the totals have none');
select is(pg_temp.row_of(current_setting('test.answer')::jsonb, 'supply_type', 'ti691-tube'), '- 3300 0',
  '7 the tubes are ordered at their real price (3 × 11,00 €), not the quote''s, received included');
select is(pg_temp.row_of(current_setting('test.answer')::jsonb, 'supply_type', 'ti691-raccord'), '- 2000 0',
  '7 the elbows (10 × 2,00 €) are under their article''s supply type');
select is(pg_temp.row_of(current_setting('test.answer')::jsonb, 'unclassified'), '- 0 1998',
  '7 the sleeves without article, in Beta''s draft, are « en cours » under « non classé » at the quote''s price');
select is(pg_temp.row_of(current_setting('test.answer')::jsonb, 'shipping_discount'), '- 1200 0',
  '7 shipping (15,00 €) less the discount (3,00 €) are a row of their own');
select is(current_setting('test.answer')::jsonb #>> '{totals,ordered_cents}', '6500',
  '7 the ordered total leaves out the gloves of the frais généraux and the manual order');
select is(current_setting('test.answer')::jsonb #>> '{totals,pending_cents}', '1998', '7 the pending total is Beta''s draft');
select is(jsonb_array_length(current_setting('test.answer')::jsonb->'rows'), 4,
  '7 four rows: the two supply types, « non classé », shipping and discounts');
select is(pg_temp.cost('a9340000-0000-4000-8000-000000000001', 'a9340000-0000-4000-8000-000000000202')
  ->> 'rows', '[]', '7 an affaire without version nor order has no row');

-- ---------------------------------------------------------------------------
-- 4, 5, 6. The client accepts variant A of version 1, as version 2.
-- ---------------------------------------------------------------------------
-- Its lines: tubes 3 × 12,34 € × 1,13 = 41,8326 € (41,83 €) and 0,5 m of tube at 0,05 € = 0,025 € (0,03 € half up, 0,02 €
-- half to even); an elbow 0,01 € × 1,5 = 0,015 € (0,02 €); 5 elbows not priced (100,00 € that never count); a fitting
-- at 10,00 € with a 1,1 FO provision (11,00 €); 2 sleeves without supply type at 5,00 € × 1,02 (10,20 €) and two caps
-- at 0,01 € × 1,4 = 0,014 € each (0,01 € each per line: 10,22 €; rounding the sum would give 10,23 €); a section.
insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, calc_engine_version, title,
  parent_version_id, variant_label, sale_coefficient_fo, sale_coefficient_mo, gross_ht_cents, discount_applied_cents,
  commercial_rounding_cents)
values ('a9340000-0000-4000-8000-000000000212', 'a9340000-0000-4000-8000-000000000101',
  'a9340000-0000-4000-8000-000000000201', 2, 'accepted', 3, 'TI691 Variante acceptée',
  'a9340000-0000-4000-8000-000000000211', 'A', 1, 1, 0, 0, 0);
set constraints public.estimate_items_parent_id_fkey deferred;
alter table public.estimate_items disable trigger ae_track_estimate_item_status_reason;
alter table public.estimate_items disable trigger bump_estimate_content_revision_from_item;
select set_config('miaouffrage.estimate_v3_writer', 'a9340000-0000-4000-8000-000000000212', true);
insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title)
values ('a9340000-0000-4000-8000-000000002120', 'a9340000-0000-4000-8000-000000000101',
  'a9340000-0000-4000-8000-000000000212', null, 'section', 1, 'TI691 Lot plomberie');
insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title, quantity,
  unit_price_ht_cents, tax_rate_bp, k_fo, fo_provision, h_mo_majoration, k_mo, unit_code, pricing_status, h_mo_per_unit,
  pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents, supply_type_id) values
  ('a9340000-0000-4000-8000-000000002121', 'a9340000-0000-4000-8000-000000000101', 'a9340000-0000-4000-8000-000000000212',
    'a9340000-0000-4000-8000-000000002120', 'line', 1, 'TI691 Tube', 3, 1234, 2000, 1.13, 1, 1, 1, 'ml', 'priced', 0,
    0, 0, 0, 0, 'a9340000-0000-4000-8000-000000000401'),
  ('a9340000-0000-4000-8000-000000002122', 'a9340000-0000-4000-8000-000000000101', 'a9340000-0000-4000-8000-000000000212',
    'a9340000-0000-4000-8000-000000002120', 'line', 2, 'TI691 Coude', 1, 1, 2000, 1.5, 1, 1, 1, 'u', 'priced', 0,
    0, 0, 0, 0, 'a9340000-0000-4000-8000-000000000402'),
  ('a9340000-0000-4000-8000-000000002123', 'a9340000-0000-4000-8000-000000000101', 'a9340000-0000-4000-8000-000000000212',
    'a9340000-0000-4000-8000-000000002120', 'line', 3, 'TI691 Coudes non chiffrés', 5, 2000, 2000, 1, 1, 1, 1, 'u',
    'not_priced', 0, null, 0, 0, 0, 'a9340000-0000-4000-8000-000000000402'),
  ('a9340000-0000-4000-8000-000000002124', 'a9340000-0000-4000-8000-000000000101', 'a9340000-0000-4000-8000-000000000212',
    'a9340000-0000-4000-8000-000000002120', 'line', 4, 'TI691 Raccord provisionné', 1, 1000, 2000, 1, 1.1, 1, 1, 'u',
    'priced', 0, 0, 0, 0, 0, 'a9340000-0000-4000-8000-000000000402'),
  ('a9340000-0000-4000-8000-000000002125', 'a9340000-0000-4000-8000-000000000101', 'a9340000-0000-4000-8000-000000000212',
    'a9340000-0000-4000-8000-000000002120', 'line', 5, 'TI691 Manchon sans type', 2, 500, 2000, 1.02, 1, 1, 1, 'u',
    'priced', 0, 0, 0, 0, 0, null),
  ('a9340000-0000-4000-8000-000000002126', 'a9340000-0000-4000-8000-000000000101', 'a9340000-0000-4000-8000-000000000212',
    'a9340000-0000-4000-8000-000000002120', 'line', 6, 'TI691 Chute de tube', 0.5, 5, 2000, 1, 1, 1, 1, 'ml',
    'priced', 0, 0, 0, 0, 0, 'a9340000-0000-4000-8000-000000000401'),
  ('a9340000-0000-4000-8000-000000002127', 'a9340000-0000-4000-8000-000000000101', 'a9340000-0000-4000-8000-000000000212',
    'a9340000-0000-4000-8000-000000002120', 'line', 7, 'TI691 Bouchon sans type', 1, 1, 2000, 1.4, 1, 1, 1, 'u',
    'priced', 0, 0, 0, 0, 0, null),
  ('a9340000-0000-4000-8000-000000002128', 'a9340000-0000-4000-8000-000000000101', 'a9340000-0000-4000-8000-000000000212',
    'a9340000-0000-4000-8000-000000002120', 'line', 8, 'TI691 Second bouchon sans type', 1, 1, 2000, 1.4, 1, 1, 1, 'u',
    'priced', 0, 0, 0, 0, 0, null);
select set_config('miaouffrage.estimate_v3_writer', '', true);
set constraints public.estimate_items_parent_id_fkey immediate;
alter table public.estimate_items enable trigger ae_track_estimate_item_status_reason;
alter table public.estimate_items enable trigger bump_estimate_content_revision_from_item;

select set_config('test.answer', pg_temp.cost('a9340000-0000-4000-8000-000000000001')::text, true);
select is((current_setting('test.answer')::jsonb->'budget_version') - 'id',
  '{"version_number": 2, "variant_label": "A", "title": "TI691 Variante acceptée", "accepted_count": 1}'::jsonb,
  '4 the budget is the accepted variant''s');
select is(pg_temp.row_of(current_setting('test.answer')::jsonb, 'supply_type', 'ti691-tube'), '4186 3300 0',
  '5 tubes: 41,83 € + 0,025 € rounded half up to 0,03 € (not half to even), the sent base version''s 113,00 € left out');
select is(pg_temp.row_of(current_setting('test.answer')::jsonb, 'supply_type', 'ti691-raccord'), '1102 2000 0',
  '5 fittings: 0,015 € rounds half up to 0,02 €, the FO provision counts, the line not priced does not');
select is(pg_temp.row_of(current_setting('test.answer')::jsonb, 'unclassified'), '1022 0 1998',
  '6 the lines without supply type are budgeted under « non classé », each rounded on its own (not on their sum)');
select is(pg_temp.row_of(current_setting('test.answer')::jsonb, 'shipping_discount'), '0 1200 0',
  '5 shipping and discounts have no budget of their own');
select is(current_setting('test.answer')::jsonb #>> '{totals,budget_cents}', '6310', '5 the budget total');

-- ---------------------------------------------------------------------------
-- 7. Beta's draft is canceled: it no longer counts.
-- ---------------------------------------------------------------------------
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000001',
  $$update public.purchase_orders set status = 'canceled' where id = current_setting('test.order_beta')::uuid$$),
  'ok 1', 'fixture: the owner cancels Beta''s draft');
select set_config('test.answer', pg_temp.cost('a9340000-0000-4000-8000-000000000001')::text, true);
select is(pg_temp.row_of(current_setting('test.answer')::jsonb, 'unclassified'), '1022 0 0',
  '7 a canceled order is neither ordered nor « en cours »');
select is(current_setting('test.answer')::jsonb #>> '{totals,pending_cents}', '0', '7 the pending total follows');

-- ---------------------------------------------------------------------------
-- Read a historical v3 budget whose imported unit survives only in description.
savepoint forecast_unit;
insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, calc_engine_version, title,
  sale_coefficient_fo, sale_coefficient_mo, gross_ht_cents, discount_applied_cents, commercial_rounding_cents)
values ('a9340000-0000-4000-8000-000000000299', 'a9340000-0000-4000-8000-000000000101',
  'a9340000-0000-4000-8000-000000000202', 1, 'accepted', 3, 'Budget importé', 1, 1, 0, 0, 0);
alter table public.estimate_items disable trigger ae_track_estimate_item_status_reason;
alter table public.estimate_items disable trigger bump_estimate_content_revision_from_item;
select set_config('miaouffrage.estimate_v3_writer', 'a9340000-0000-4000-8000-000000000299', true);
insert into public.estimate_items (id, tenant_id, version_id, item_type, position, title)
values ('a9340000-0000-4000-8000-000000002990', 'a9340000-0000-4000-8000-000000000101',
  'a9340000-0000-4000-8000-000000000299', 'section', 1, 'Lot importé');
insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title, quantity,
  unit_price_ht_cents, tax_rate_bp, k_fo, fo_provision, h_mo_majoration, k_mo, unit_code, description,
  pricing_status, h_mo_per_unit, pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents, product_id)
values ('a9340000-0000-4000-8000-000000002129', 'a9340000-0000-4000-8000-000000000101',
  'a9340000-0000-4000-8000-000000000299', 'a9340000-0000-4000-8000-000000002990', 'line', 9,
  'Tube importé', 282, 900, 2000, 1, 1, 1, 1, null, 'barre', 'priced', 0, 900, 253800, 50760, 304560,
  'a9340000-0000-4000-8000-000000000501');
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000002', $$select public.create_supplier_catalog_price(jsonb_build_object(
  'supplier_id','a9340000-0000-4000-8000-000000000301','product_id','a9340000-0000-4000-8000-000000000501',
  'supplier_sku','FORECAST-BAR','price', jsonb_build_object('unit','barre','min_quantity',1,'unit_price_cents',2700,
  'currency','EUR','valid_from',current_date,'valid_to',current_date+10,'is_active',true)))$$), 'ok 1', 'current bar offer');
select results_eq(
  $$select r->>'unit', r->>'price_cents', r->>'reason' from jsonb_array_elements(
      pg_temp.cost('a9340000-0000-4000-8000-000000000001', 'a9340000-0000-4000-8000-000000000202', p_forecast => true) #> '{forecast,rows}') r
    where r->>'item_id' = 'a9340000-0000-4000-8000-000000002129'$$,
  $$values (null::text, null::text, 'Prix ou unité du devis à vérifier'::text)$$, 'the forecast cannot value a v3 line from its imported description');
rollback to forecast_unit;

-- 4, 5. A second accepted version, numbered 3, on engine 1: it is the budget, without the FO provision.
-- ---------------------------------------------------------------------------
-- Its tube line: 1 × 1,00 € × K FO 1,5 = 1,50 €. An engine 1 or 2 line cannot carry a FO provision
-- (ESTIMATE_ENGINE_COLUMN_NOT_SUPPORTED): the database itself keeps it out of the budget there.
select set_config('miaouffrage.estimate_version_insert_contract', 'legacy_v1', true);
insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, calc_engine_version, seal_hash,
  seal_payload_version, title)
values ('a9340000-0000-4000-8000-000000000213', 'a9340000-0000-4000-8000-000000000101',
  'a9340000-0000-4000-8000-000000000201', 3, 'accepted', 1, repeat('b', 64), null, 'TI691 Version moteur 1');
select set_config('miaouffrage.estimate_version_insert_contract', '', true);
select set_config('miaouffrage.estimate_creation_atomic', 'a9340000-0000-4000-8000-000000000213', true);
insert into public.estimate_items (id, tenant_id, version_id, item_type, position, title, quantity, unit_price_ht_cents,
  tax_rate_bp, k_fo, h_mo, k_mo, pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents, supply_type_id)
values ('a9340000-0000-4000-8000-000000002131', 'a9340000-0000-4000-8000-000000000101',
  'a9340000-0000-4000-8000-000000000213', 'line', 1, 'TI691 Tube moteur 1', 1, 100, 2000, 1.5, 0, 1, 150, 150, 30, 180,
  'a9340000-0000-4000-8000-000000000401');
select set_config('miaouffrage.estimate_creation_atomic', '', true);

select set_config('test.answer', pg_temp.cost('a9340000-0000-4000-8000-000000000001')::text, true);
select is((current_setting('test.answer')::jsonb->'budget_version') - 'id' - 'title',
  '{"version_number": 3, "variant_label": null, "accepted_count": 2}'::jsonb,
  '4 with two accepted versions, the highest number is the budget, and the answer says there are two');
select is(pg_temp.row_of(current_setting('test.answer')::jsonb, 'supply_type', 'ti691-tube'), '150 3300 0',
  '5 an engine 1 line is Q × P × K FO');
select is(pg_temp.row_of(current_setting('test.answer')::jsonb, 'supply_type', 'ti691-raccord'), '0 2000 0',
  '4 a supply type the budget version does not carry has a budget of 0, not of the other version');
select is(current_setting('test.answer')::jsonb #>> '{totals,budget_cents}', '150', '4 the budget total is version 3''s');

-- A separate priced line in the accepted version uses the same article as Alpha's
-- three received metres. Its current offer costs 9 €/m instead of the quoted 8.
select set_config('miaouffrage.estimate_creation_atomic', 'a9340000-0000-4000-8000-000000000213', true);
insert into public.estimate_items (id, tenant_id, version_id, item_type, position, title, description,
  product_id, quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, k_mo, pu_ht_cents,
  line_total_ht_cents, line_tax_cents, line_total_ttc_cents)
values ('a9340000-0000-4000-8000-000000002132','a9340000-0000-4000-8000-000000000101',
  'a9340000-0000-4000-8000-000000000213','line',2,'Forecast tube','m',
  'a9340000-0000-4000-8000-000000000501',303,800,2000,1,0,1,800,242400,48480,290880);
select set_config('miaouffrage.estimate_creation_atomic', '', true);
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000002', $$select public.create_supplier_catalog_price(jsonb_build_object(
  'supplier_id','a9340000-0000-4000-8000-000000000301','product_id','a9340000-0000-4000-8000-000000000501',
  'supplier_sku','FORECAST-303','price', jsonb_build_object('unit','m','min_quantity',1,'unit_price_cents',900,
  'currency','EUR','valid_from',current_date,'valid_to',current_date+10,'is_active',true)))$$), 'ok 1', 'current offer for the forecast is registered');
-- A still-valid superseded tariff and an index linked through another engineer's
-- private import must not change the applicable price for this buyer.
insert into public.supplier_pricebook (tenant_id, supplier_id, product_id, supplier_catalog_item_id,
  supplier_sku, unit, unit_price_cents, valid_from, valid_to)
select tenant_id, supplier_id, product_id, supplier_catalog_item_id, supplier_sku, unit, 950, current_date-1, current_date+10
from public.supplier_pricebook where supplier_sku = 'FORECAST-303' and unit_price_cents = 900;
insert into public.dpgf_imports (id, tenant_id, user_id, filename, source_format, status, row_count, parse_mode)
values ('a9340000-0000-4000-8000-000000000910','a9340000-0000-4000-8000-000000000101',
  'a9340000-0000-4000-8000-000000000005','index.csv','csv','completed',1,'server');
insert into public.dpgf_rows_mapped (id,tenant_id,import_id,payload,status)
values ('a9340000-0000-4000-8000-000000000911','a9340000-0000-4000-8000-000000000101',
  'a9340000-0000-4000-8000-000000000910','{"designation":"Tube"}','mapped');
insert into public.material_indices (id,tenant_id,index_code,label,index_date,index_value)
values ('a9340000-0000-4000-8000-000000000912','a9340000-0000-4000-8000-000000000101','FORECAST','Tube',current_date,200);
insert into public.dpgf_catalogue_links (tenant_id,import_id,mapped_row_id,supplier_price_id,material_index_id)
select tenant_id,'a9340000-0000-4000-8000-000000000910','a9340000-0000-4000-8000-000000000911',
  id,'a9340000-0000-4000-8000-000000000912' from public.supplier_pricebook
where supplier_sku = 'FORECAST-303' and unit_price_cents = 900;
select set_config('test.forecast', pg_temp.cost('a9340000-0000-4000-8000-000000000001', p_forecast => true)::text, true);
select is((current_setting('test.forecast')::jsonb #> '{forecast,rows,0}') -> 'overrun_cents', '30000'::jsonb,
  'forecast charges the euro increase on the remaining 300 m, after the three received');
select is(current_setting('test.forecast')::jsonb #>> '{forecast,rows,1,reason}', 'Prix ou unité du devis à vérifier',
  'the historical unlinked line has a reason and is sorted after the quantified overrun');
select is(pg_temp.cost('a9340000-0000-4000-8000-000000000002',p_forecast => true) #> '{forecast,rows,0,overrun_cents}',
  '300000'::jsonb, 'an administrator can price the remaining 300 metres using the visible base-200 index');
select set_config('test.director_forecast', pg_temp.cost('a9340000-0000-4000-8000-000000000006',p_forecast => true)::text, true);
select is(current_setting('test.director_forecast')::jsonb #> '{forecast,rows,0,remaining}', '303'::jsonb,
  'a director sees the entire estimate quantity when the received order belongs to another reader');
select is(current_setting('test.director_forecast')::jsonb #>> '{forecast,rows,0,reason}', 'Offre chantier retenue : quantités et prix à rapprocher',
  'a buyer with a retained quote and no visible matching order must reconcile the quote before using a catalogue price');
select is(pg_temp.cost('a9340000-0000-4000-8000-000000000004',p_forecast => true) ->> 'message',
  'AFFAIRE_SUPPLY_COST_NOT_FOUND','another company cannot read the article forecast');

-- The highest qualifying volume tier outranks a newer revision of the base tier.
insert into public.supplier_pricebook (tenant_id, supplier_id, product_id, supplier_catalog_item_id,
  supplier_sku, unit, min_quantity, unit_price_cents, valid_from, valid_to)
select tenant_id, supplier_id, product_id, supplier_catalog_item_id, supplier_sku, unit, 100, 875, current_date-1, current_date+10
from public.supplier_pricebook where supplier_sku = 'FORECAST-303' and unit_price_cents = 900;
select is(pg_temp.cost('a9340000-0000-4000-8000-000000000001',p_forecast => true) #> '{forecast,rows,0,overrun_cents}',
  '22500'::jsonb, '300 m at the eligible 100-m tier of 8.75 gives 225 EUR despite a newer base tier at 9.00');

-- ---------------------------------------------------------------------------
-- 8. An older estimate order has a version reference but no direct affaire or line classification.
-- The HT is the order's 3 × 5,00 €, despite the source estimate's 113,00 € and the accepted budget of 1,50 €.
-- ---------------------------------------------------------------------------
update public.purchase_orders set source_estimate_version_id = 'a9340000-0000-4000-8000-000000000211'
where notes = 'TI691 manuel coût' and tenant_id = 'a9340000-0000-4000-8000-000000000101';
select set_config('test.answer', pg_temp.cost('a9340000-0000-4000-8000-000000000001')::text, true);
select is(pg_temp.row_of(current_setting('test.answer')::jsonb, 'unclassified'), '242400 0 1500',
  '8 a legacy order linked only to a sent version counts at its own HT and missing types are unclassified');
select is(current_setting('test.answer')::jsonb #>> '{totals,budget_cents}', '242550',
  '8 the purchase source version does not select the budget');
select is(current_setting('test.answer')::jsonb #>> '{not_counted,unresolved_orders}', '0',
  '8 a verified estimate order needs no warning');

-- Recreate a dual-origin historical header and a same-tenant contradiction.
-- These fixture writes are privileged, like the import of historical records.
update public.purchase_orders set status = 'draft' where id = current_setting('test.order_beta')::uuid;
update public.purchase_orders set source_estimate_version_id = 'a9340000-0000-4000-8000-000000000211'
where id = current_setting('test.order_beta')::uuid;
select is(pg_temp.cost('a9340000-0000-4000-8000-000000000001') #>> '{totals,pending_cents}', '3498',
  '8 Alpha stays ordered; Beta has two links to the same affaire and its 19,98 € counts once');

insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, calc_engine_version, title,
  sale_coefficient_fo, sale_coefficient_mo, gross_ht_cents, discount_applied_cents, commercial_rounding_cents)
values ('a9340000-0000-4000-8000-000000000221', 'a9340000-0000-4000-8000-000000000101',
  'a9340000-0000-4000-8000-000000000202', 1, 'sent', 3, 'TI714 Source contradictoire', 1, 1, 0, 0, 0);
update public.purchase_orders set source_estimate_version_id = 'a9340000-0000-4000-8000-000000000221'
where id = current_setting('test.order_beta')::uuid;
select set_config('test.answer', pg_temp.cost('a9340000-0000-4000-8000-000000000001')::text, true);
select is(current_setting('test.answer')::jsonb #>> '{totals,pending_cents}', '1500',
  '8 the order with contradictory links is excluded from its direct affaire');
select is(current_setting('test.answer')::jsonb->'not_counted', '{"estimate_orders": 0, "unresolved_orders": 1}'::jsonb,
  '8 the reader who owns the order gets a count without amounts or foreign identifiers');
select is(pg_temp.cost('a9340000-0000-4000-8000-000000000002', 'a9340000-0000-4000-8000-000000000202')->'rows',
  '[]'::jsonb, '8 the contradiction also excludes the order from the source version''s affaire');
select is(pg_temp.cost('a9340000-0000-4000-8000-000000000002') #>> '{not_counted,unresolved_orders}', '1',
  '8 an admin who can read the order sees the warning');
select is(pg_temp.cost('a9340000-0000-4000-8000-000000000006') #>> '{not_counted,unresolved_orders}', '0',
  '8 the director can see aggregate costs but not a warning about an order outside their order RLS');
select is(pg_temp.cost('a9340000-0000-4000-8000-000000000004', 'a9340000-0000-4000-8000-000000000202')->>'message',
  'AFFAIRE_SUPPLY_COST_NOT_FOUND', '8 the other tenant does not learn about the conflict');

select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000001',
  $$update public.purchase_orders set source_estimate_version_id = null where id = current_setting('test.order_beta')::uuid$$),
  '23514 ORDER_DRAFT_SOURCE_SCOPE_INVALID', '8 the order owner cannot erase a contradictory historical source');

-- A version in another tenant cannot anchor a foreign order, even if a historical FK points to it.
insert into public.estimate_projects (id, tenant_id, user_id, name)
values ('a9340000-0000-4000-8000-000000000203', 'a9340000-0000-4000-8000-000000000102',
  'a9340000-0000-4000-8000-000000000004', 'TI714 Autre tenant');
insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, calc_engine_version, title,
  sale_coefficient_fo, sale_coefficient_mo, gross_ht_cents, discount_applied_cents, commercial_rounding_cents)
values ('a9340000-0000-4000-8000-000000000231', 'a9340000-0000-4000-8000-000000000102',
  'a9340000-0000-4000-8000-000000000203', 1, 'sent', 3, 'TI714 Source autre tenant', 1, 1, 0, 0, 0);
-- #620: purchase_orders_source_estimate_version_id_fkey now refuses such a link; a row written before it is set up
-- with triggers and keys off (this transaction only), to keep proving the cost's own defence.
select throws_ok(format($$update public.purchase_orders set source_estimate_version_id = %L where id = %L$$,
  'a9340000-0000-4000-8000-000000000231', current_setting('test.order_beta')), '23503', null,
  '8 the database refuses an order linked to another tenant''s version');
set local session_replication_role = replica;
update public.purchase_orders set source_estimate_version_id = 'a9340000-0000-4000-8000-000000000231'
where id = current_setting('test.order_beta')::uuid;
set local session_replication_role = origin;
select is(pg_temp.cost('a9340000-0000-4000-8000-000000000001') #>> '{totals,pending_cents}', '1500',
  '8 a foreign version makes the dual-origin order unusable for the direct affaire');
select is(pg_temp.cost('a9340000-0000-4000-8000-000000000004', 'a9340000-0000-4000-8000-000000000203')
  ->'not_counted', '{"estimate_orders": 0, "unresolved_orders": 0}'::jsonb,
  '8 even the other tenant admin receives no warning about a foreign order referencing their own version');
select is(pg_temp.cost('a9340000-0000-4000-8000-000000000004', 'a9340000-0000-4000-8000-000000000203')
  ->'rows', '[]'::jsonb, '8 the other tenant receives no cost either');

-- An old source-linked line may remain after the version FK was cleared, even without a transfer row.
update public.purchase_orders set source_estimate_version_id = null where id = current_setting('test.order_beta')::uuid;
alter table public.purchase_order_items disable trigger zz_normalize_purchase_order_item;
update public.purchase_order_items set is_source_linked = true where purchase_order_id = current_setting('test.order_beta')::uuid;
select is(pg_temp.cost('a9340000-0000-4000-8000-000000000001') #>> '{totals,pending_cents}', '1500',
  '8 preserved line provenance rules out falling back to the direct link');
update public.purchase_order_items set is_source_linked = false where purchase_order_id = current_setting('test.order_beta')::uuid;
alter table public.purchase_order_items enable trigger zz_normalize_purchase_order_item;

-- A version FK can be cleared on deletion, while the immutable transfer still identifies the origin.
insert into private.estimate_purchase_transfers
  (tenant_id, source_version_id, source_item_id, item_title, purchase_order_id, reference, quantity, created_by)
select tenant_id, 'a9340000-0000-4000-8000-000000000991', 'a9340000-0000-4000-8000-000000000992',
  'TI714 Source disparue', id, reference, 1, user_id
from public.purchase_orders where id = current_setting('test.order_beta')::uuid;
select is(pg_temp.cost('a9340000-0000-4000-8000-000000000001') #>> '{totals,pending_cents}', '1500',
  '8 the known estimate order with a missing source does not fall back to its direct link');

select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000005',
  $$insert into public.purchase_orders (tenant_id, user_id, reference, supplier_id, delivery_site_id, source_estimate_version_id)
    values ('a9340000-0000-4000-8000-000000000101', 'a9340000-0000-4000-8000-000000000005', 'TI714 Fake',
      'a9340000-0000-4000-8000-000000000301', 'a9340000-0000-4000-8000-000000000801',
      'a9340000-0000-4000-8000-000000000211')$$),
  '42501 ORDER_DRAFT_ACCESS_DENIED', '8 an engineer cannot attach a new order to an estimate they cannot purchase from');

-- ---------------------------------------------------------------------------
-- 2. An archived affaire is not found, as the API does not find it.
-- ---------------------------------------------------------------------------
update public.estimate_projects set is_archived = true where id = 'a9340000-0000-4000-8000-000000000202';
select is(pg_temp.cost('a9340000-0000-4000-8000-000000000001', 'a9340000-0000-4000-8000-000000000202')->>'message',
  'AFFAIRE_SUPPLY_COST_NOT_FOUND', '2 an archived affaire is not found, even by its owner');

-- An online checkout shares its charges between separate drafts without changing their article costs.
do $checkout_fixture$
declare n integer; draft_id uuid; project_id uuid;
begin
  for n in 1..2 loop
    draft_id := ('a9340000-0000-4000-8000-00000000910' || n)::uuid;
    project_id := ('a9340000-0000-4000-8000-00000000020' || n)::uuid;
    perform set_config('app.material_request_ordering', draft_id::text, true);
    insert into public.purchase_orders (id, tenant_id, user_id, supplier_id, project_id, delivery_mode, reference)
    values (draft_id, 'a9340000-0000-4000-8000-000000000101', 'a9340000-0000-4000-8000-000000000001',
      'a9340000-0000-4000-8000-000000000301', project_id, 'counter', 'SYN-CHECKOUT-' || n);
    insert into public.purchase_order_items (tenant_id, purchase_order_id, position, designation, quantity, unit,
      unit_price_ht_cents, tax_rate_bp, line_kind)
    values ('a9340000-0000-4000-8000-000000000101', draft_id, 1, 'Tube fictif', 1, 'u', 10000*n, 2000, 'article');
  end loop;
  perform set_config('app.material_request_ordering', '', true);
end;
$checkout_fixture$;

create function pg_temp.share_checkout(p_shipping integer, p_discount integer, p_stale boolean default false)
returns text language sql as $$
  select format('select public.share_purchase_order_checkout_charges(%L, %s, %s)',
    jsonb_agg(jsonb_build_object('id', id, 'edit_revision', edit_revision - case when p_stale then 1 else 0 end)),
    p_shipping, p_discount)
  from public.purchase_orders where id in ('a9340000-0000-4000-8000-000000009101','a9340000-0000-4000-8000-000000009102');
$$;
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000004', pg_temp.share_checkout(1001,501)),
  '42501 PURCHASE_ORDER_ACCESS_DENIED', 'another company cannot share charges on these drafts');
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000001', pg_temp.share_checkout(1001,501)), 'ok 1',
  'the purchaser allocates the supplier shipping and discount to the two drafts');
select is((select array_agg(item.line_total_ht_cents order by item.purchase_order_id, item.line_kind)
  from public.purchase_order_items item where item.checkout_group_id is not null), array[-167,334,-334,667],
  'the port and discount are allocated to the exact cent and written as separate signed lines');
select is((select array_agg(total_ht_cents order by id) from public.purchase_orders where checkout_group_id is not null),
  array[10167,20333], 'the two affaire orders hold their own new totals');
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000001', pg_temp.share_checkout(1111,501,true)),
  '40001 PURCHASE_ORDER_CHECKOUT_STALE', 'a stale revision of either order refuses the whole allocation');
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000001', pg_temp.share_checkout(1000,500)), 'ok 1',
  'a new amount replaces the allocations for this same selection');
select is((select array_agg(item.line_total_ht_cents order by item.purchase_order_id, item.line_kind)
  from public.purchase_order_items item where item.checkout_group_id is not null), array[-167,333,-333,667],
  'a replacement preserves exactly one line per charge and heading');

select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000001',
  $$insert into public.purchase_order_items (tenant_id, purchase_order_id, position, designation, quantity, unit,
    unit_price_ht_cents, tax_rate_bp, line_kind)
  values ('a9340000-0000-4000-8000-000000000101', 'a9340000-0000-4000-8000-000000009101',
    99, 'Port ajouté', 1, 'u', 123, 2000, 'shipping')$$),
  '23514 PURCHASE_ORDER_CHECKOUT_HAS_CHARGES', 'a manual charge cannot duplicate the share already assigned to the order');

insert into public.purchase_order_devis (id, tenant_id, purchase_order_id, user_id, name, original_filename, storage_path,
  file_size_bytes, mime_type, position)
values ('a9340000-0000-4000-8000-00000000d901', 'a9340000-0000-4000-8000-000000000101',
  'a9340000-0000-4000-8000-000000009101', 'a9340000-0000-4000-8000-000000000001', 'Confirmation panier',
  'confirmation-panier.pdf', 'purchase-orders/a9340000-0000-4000-8000-000000009101/confirmation-panier.pdf', 1024,
  'application/pdf', 1);
insert into storage.objects (bucket_id, name, metadata)
select 'devis', storage_path, '{"size": 1024}'::jsonb from public.purchase_order_devis
where id = 'a9340000-0000-4000-8000-00000000d901';

create function pg_temp.confirm_checkout(p_amount integer)
returns text language sql as $$
  select format('select public.confirm_material_request_purchase_order(%L, %s, %L)',
    po.id, po.edit_revision, jsonb_build_object('ordered_on', current_date::text,
      'document_id', 'a9340000-0000-4000-8000-00000000d901',
      'lines', jsonb_build_array(jsonb_build_object('id', item.id, 'unit_price_ht_cents', p_amount, 'price_per', 1))))
  from public.purchase_orders po join public.purchase_order_items item on item.purchase_order_id = po.id
  where po.id = 'a9340000-0000-4000-8000-000000009101' and item.line_kind = 'article';
$$;
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000001', pg_temp.confirm_checkout(30000)),
  '23514 PURCHASE_ORDER_CHECKOUT_BASIS_CHANGED', 'the real order prices cannot freeze stale proportions');
select is((select total_ht_cents from public.purchase_orders where id = 'a9340000-0000-4000-8000-000000009101'),
  10166, 'a stale basis leaves the draft article and allocated amounts intact');
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000001', format(
  'select public.share_purchase_order_checkout_charges(%L, 1000, 20000)',
  (select jsonb_agg(jsonb_build_object('id', id, 'edit_revision', edit_revision, 'article_total_cents',
    case when reference = 'SYN-CHECKOUT-1' then 30000 else 20000 end))
   from public.purchase_orders where checkout_group_id is not null))),
  'ok 1', 'confirmed supplier subtotals can be prepared on both drafts before recording the order');
select is((select array_agg(item.line_total_ht_cents order by item.purchase_order_id, item.line_kind)
  from public.purchase_order_items item where item.checkout_group_id is not null), array[600,-8000,400],
  'shares follow the actual subtotal proportions and defer only the discount the draft cannot cover');
select is((select checkout_pending_discount_cents from public.purchase_orders where id = 'a9340000-0000-4000-8000-000000009101'),
  12000, 'the remaining share is staged for confirmation at the declared real prices');
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000001', pg_temp.confirm_checkout(30000)),
  'ok 1', 'confirmation succeeds when the actual article amount matches the new basis');
select is((select line_total_ht_cents from public.purchase_order_items where
  purchase_order_id = 'a9340000-0000-4000-8000-000000009101' and checkout_group_id is not null and line_kind = 'discount'),
  -12000, 'confirmation posts the staged discount once with the actual price');
select is(pg_temp.pls_run('a9340000-0000-4000-8000-000000000001', format(
  'select public.detach_purchase_order_checkout(%L, %s)', 'a9340000-0000-4000-8000-000000009102',
  (select edit_revision from public.purchase_orders where id = 'a9340000-0000-4000-8000-000000009102'))),
  'ok 1', 'the remaining draft can leave the group after its peer is confirmed');
select is((select array_agg(total_ht_cents order by id) from public.purchase_orders
  where id in ('a9340000-0000-4000-8000-000000009101','a9340000-0000-4000-8000-000000009102')),
  array[18600,20000], 'detaching takes the shares off the draft and keeps the amount of the confirmed order');

select * from finish();
rollback;
