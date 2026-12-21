-- Kits built from articles, lot A (20261210045335): an ouvrage line linked to an article (product_id) is priced at
-- the article's current reference price, follows it when it changes, stays inside its company, and carries the
-- article into an estimate at insertion with the copied cost. Free lines keep their manual cost.
-- Identities: ...0001 admin of company A, and engineer of company B (member of two companies, A active);
-- ...0002 admin of company B. Fictional fixtures.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
  confirmation_token, email_change, email_change_token_new, recovery_token
)
values
  ('00000000-0000-0000-0000-000000000000', '72100000-0000-4000-8000-000000000001',
   'authenticated', 'authenticated', 'kit-article-a@example.test',
   crypt('test-password', gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', ''),
  ('00000000-0000-0000-0000-000000000000', '72100000-0000-4000-8000-000000000002',
   'authenticated', 'authenticated', 'kit-article-b@example.test',
   crypt('test-password', gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', '');

select set_config('test.tenant_a', (select tenant_id::text from public.tenant_memberships
  where user_id = '72100000-0000-4000-8000-000000000001' limit 1), true);
select set_config('test.tenant_b', (select tenant_id::text from public.tenant_memberships
  where user_id = '72100000-0000-4000-8000-000000000002' limit 1), true);
update public.tenant_memberships set role = 'admin', is_default = true
where user_id = '72100000-0000-4000-8000-000000000001';
insert into public.tenant_memberships (tenant_id, user_id, role, is_default)
values (current_setting('test.tenant_b')::uuid, '72100000-0000-4000-8000-000000000001', 'engineer', false);

create function pg_temp.activate(p_user uuid)
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
end;
$$;

-- Articles: A priced 12,34 €, A without reference price, B priced 9,99 €.
insert into public.products (id, tenant_id, designation, unit, unit_price_cents) values
  ('72100000-0000-4000-8000-000000000101', current_setting('test.tenant_a')::uuid, 'Tube fictif DN20', 'ml', 1234),
  ('72100000-0000-4000-8000-000000000102', current_setting('test.tenant_a')::uuid, 'Collier fictif', 'u', 0),
  ('72100000-0000-4000-8000-000000000103', current_setting('test.tenant_b')::uuid, 'Vanne fictive', 'u', 999);

insert into public.estimate_assemblies (id, tenant_id, created_by, name) values
  ('72100000-0000-4000-8000-000000000201', current_setting('test.tenant_a')::uuid,
   '72100000-0000-4000-8000-000000000001', 'Kit fictif A'),
  ('72100000-0000-4000-8000-000000000202', current_setting('test.tenant_a')::uuid,
   '72100000-0000-4000-8000-000000000001', 'Kit parent fictif A'),
  ('72100000-0000-4000-8000-000000000203', current_setting('test.tenant_b')::uuid,
   '72100000-0000-4000-8000-000000000002', 'Kit fictif B');

-- Schema.
select is((select confdeltype from pg_constraint where conname = 'estimate_assembly_items_product_tenant_fkey'),
  'r'::"char", 'an article used by a kit line cannot be deleted (archived instead)');
select ok(not has_function_privilege('authenticated', 'private.price_estimate_assembly_item_from_product()', 'execute'),
  'the pricing trigger function is not callable');
select ok(not has_function_privilege('authenticated', 'private.sync_estimate_assembly_items_reference_price()', 'execute'),
  'the sync trigger function is not callable');

-- The write path, as the member of two companies (company A active).
set local role authenticated;
do $$ begin perform pg_temp.activate('72100000-0000-4000-8000-000000000001'); end $$;

select lives_ok($$select public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000201',
  '[{"title":"Tube","unit":"ml","default_quantity":2.5,"k_fo":1.1,"position":1,"cost_type":"material",
     "unit_cost_ht_cents":1,"product_id":"72100000-0000-4000-8000-000000000101"},
    {"title":"Collier","unit":"u","default_quantity":4,"position":2,"cost_type":"material",
     "unit_cost_ht_cents":500,"product_id":"72100000-0000-4000-8000-000000000102"},
    {"title":"Petites fournitures","unit":"ens","default_quantity":1,"position":3,"cost_type":"material",
     "unit_cost_ht_cents":350}]'::jsonb, '[]'::jsonb)$$,
  'a kit is written with linked and free lines');

select is((select unit_cost_ht_cents from public.estimate_assembly_items
  where assembly_id = '72100000-0000-4000-8000-000000000201' and position = 1), 1234,
  'a linked line is priced at its article''s reference price, not at the sent cost');
select is((select unit_cost_ht_cents from public.estimate_assembly_items
  where assembly_id = '72100000-0000-4000-8000-000000000201' and position = 2), 0,
  'a linked article without reference price prices its line at 0');
select is((select unit_cost_ht_cents from public.estimate_assembly_items
  where assembly_id = '72100000-0000-4000-8000-000000000201' and position = 3), 350,
  'a free line keeps its manual cost');
-- round(2.5 × 1234 × 1.1) = round(3393.5) = 3394; + 0 + 350.
select is((select ds_cents from public.estimate_assemblies where id = '72100000-0000-4000-8000-000000000201'), 3744,
  'the kit''s direct cost uses the reference price (one rounding per line)');

select throws_ok($$select public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000201',
  '[{"title":"Vanne","default_quantity":1,"position":1,"product_id":"72100000-0000-4000-8000-000000000103"}]'::jsonb,
  '[]'::jsonb)$$, '23514', 'ESTIMATE_ASSEMBLY_ITEM_PRODUCT_TENANT_MISMATCH',
  'a kit of company A cannot use an article of company B, even for a member of both');
select is((select count(*)::integer from public.estimate_assembly_items
  where assembly_id = '72100000-0000-4000-8000-000000000201'), 3, 'the refused write left the kit as it was');
select throws_ok($$insert into public.estimate_assembly_items (assembly_id, title, position, product_id)
  values ('72100000-0000-4000-8000-000000000201', 'Vanne', 9, '72100000-0000-4000-8000-000000000103')$$,
  '23514', 'ESTIMATE_ASSEMBLY_ITEM_PRODUCT_TENANT_MISMATCH', 'a direct line insert is held to the same company');
select is(public.current_tenant_id(), current_setting('test.tenant_a')::uuid, 'company A is active for the dual member');
select throws_ok($$select public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000203',
  '[{"title":"Vanne","default_quantity":1,"position":1,"product_id":"72100000-0000-4000-8000-000000000103"}]',
  '[]')$$, 'P0001', 'Estimate assembly not found or access denied',
  'a dual member cannot replace the contents of a company B kit while A is active');
do $$ begin perform pg_temp.activate('72100000-0000-4000-8000-000000000002'); end $$;
select throws_ok($$select public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000203',
  '[{"title":"Tube","default_quantity":1,"position":1,"product_id":"72100000-0000-4000-8000-000000000101"}]'::jsonb,
  '[]'::jsonb)$$, '23514', 'ESTIMATE_ASSEMBLY_ITEM_PRODUCT_TENANT_MISMATCH',
  'a kit of company B cannot use an article of company A either');
select lives_ok($$select public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000203',
  '[{"title":"Vanne","default_quantity":1,"position":1,"product_id":"72100000-0000-4000-8000-000000000103"}]'::jsonb,
  '[]'::jsonb)$$, 'a kit of company B uses an article of company B');
select is((select ds_cents from public.estimate_assemblies where id = '72100000-0000-4000-8000-000000000203'), 999,
  'company B''s kit is priced at its own article');
do $$ begin perform pg_temp.activate('72100000-0000-4000-8000-000000000001'); end $$;

select throws_ok($$select public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000201',
  '[{"title":"Pose","default_quantity":1,"h_mo":1,"position":1,"cost_type":"labor",
     "product_id":"72100000-0000-4000-8000-000000000101"}]'::jsonb, '[]'::jsonb)$$,
  '23514', null, 'a labour line cannot be linked to an article');

update public.estimate_assembly_items set unit_cost_ht_cents = 1
where assembly_id = '72100000-0000-4000-8000-000000000201' and position = 1;
select is((select unit_cost_ht_cents from public.estimate_assembly_items
  where assembly_id = '72100000-0000-4000-8000-000000000201' and position = 1), 1234,
  'a linked line''s cost cannot be typed over');

-- A parent kit containing the kit follows its cost.
select lives_ok($$select public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000202',
  '[]'::jsonb, '[{"child_assembly_id":"72100000-0000-4000-8000-000000000201","quantity":2,"position":1}]'::jsonb)$$,
  'a parent kit contains the kit');
select is((select ds_cents from public.estimate_assemblies where id = '72100000-0000-4000-8000-000000000202'), 7488,
  'the parent kit''s cost is twice the kit''s');

-- The reference price changes: validated by the admin of company A.
select lives_ok($$select public.validate_product_reference_price('72100000-0000-4000-8000-000000000101', 100, 'excluded',
  public.product_reference_price_proposal('72100000-0000-4000-8000-000000000101', 100, 'excluded')->>'fingerprint',
  2000, 'Justification fictive')$$, 'the admin validates a new reference price');
select is((select unit_cost_ht_cents from public.estimate_assembly_items
  where assembly_id = '72100000-0000-4000-8000-000000000201' and position = 1), 2000,
  'the linked line follows the new reference price');
-- round(2.5 × 2000 × 1.1) = 5500; + 0 + 350.
select is((select ds_cents from public.estimate_assemblies where id = '72100000-0000-4000-8000-000000000201'), 5850,
  'the kit''s stored direct cost follows');
select is((select ds_cents from public.estimate_assemblies where id = '72100000-0000-4000-8000-000000000202'), 11700,
  'the parent kit''s stored direct cost follows');
select is((select unit_cost_ht_cents from public.estimate_assembly_items
  where assembly_id = '72100000-0000-4000-8000-000000000201' and position = 3), 350,
  'a free line does not move');

select lives_ok($$select public.validate_product_reference_price('72100000-0000-4000-8000-000000000102', 100, 'excluded',
  public.product_reference_price_proposal('72100000-0000-4000-8000-000000000102', 100, 'excluded')->>'fingerprint',
  75, 'Justification fictive')$$, 'the article without price receives one');
select is((select unit_cost_ht_cents from public.estimate_assembly_items
  where assembly_id = '72100000-0000-4000-8000-000000000201' and position = 2), 75,
  'its line is priced as soon as the article is');
select lives_ok($$select public.withdraw_product_reference_price('72100000-0000-4000-8000-000000000102',
  (select updated_at from public.products where id = '72100000-0000-4000-8000-000000000102'),
  (select reference_price_validation_id from public.products where id = '72100000-0000-4000-8000-000000000102'))$$,
  'the admin withdraws that reference price');
select is((select unit_cost_ht_cents from public.estimate_assembly_items
  where assembly_id = '72100000-0000-4000-8000-000000000201' and position = 2), 0,
  'a withdrawn reference price leaves the line at 0');
select is((select ds_cents from public.estimate_assemblies where id = '72100000-0000-4000-8000-000000000201'), 5850,
  'and the kit back to its cost without it');

-- Insertion into an estimate copies the current cost and carries the article.
reset role;
select set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '', true);
insert into public.estimate_projects (id, tenant_id, user_id, name) values
  ('72100000-0000-4000-8000-000000000301', current_setting('test.tenant_a')::uuid,
   '72100000-0000-4000-8000-000000000001', 'Affaire fictive'),
  ('72100000-0000-4000-8000-000000000304', current_setting('test.tenant_b')::uuid,
   '72100000-0000-4000-8000-000000000001', 'Affaire fictive du même chiffreur en B');
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version)
values ('72100000-0000-4000-8000-000000000302', current_setting('test.tenant_a')::uuid,
  '72100000-0000-4000-8000-000000000301', 1, 1),
  ('72100000-0000-4000-8000-000000000305', current_setting('test.tenant_b')::uuid,
  '72100000-0000-4000-8000-000000000304', 1, 1);
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version, max_section_depth,
  currency, status, margin_mode, margin_multiplier, margin_bp, global_coefficient, discount_bp, discount_mode, tax_rate_bp,
  rounding_mode, rounding_step_cents, sale_coefficient_fo, sale_coefficient_mo, gross_ht_cents, discount_applied_cents,
  commercial_rounding_cents, total_ht_cents, total_tax_cents, total_ttc_cents)
values ('72100000-0000-4000-8000-000000000303', current_setting('test.tenant_a')::uuid,
  '72100000-0000-4000-8000-000000000301', 2, 3, 3, 'EUR', 'draft', 'fixed', 1, 0, 1, 0, 'simple', 2000, 'none', 1,
  1.3, 1.2, 0, 0, 0, 0, 0, 0);
set local role authenticated;
do $$ begin perform pg_temp.activate('72100000-0000-4000-8000-000000000001'); end $$;

select throws_ok($$select public.insert_estimate_assembly_into_version(
  '72100000-0000-4000-8000-000000000305', '72100000-0000-4000-8000-000000000203')$$,
  'P0001', 'Estimate version not found or access denied',
  'a dual member cannot insert a kit at reference prices into their own draft in the inactive company');
select throws_ok($$select public.materialize_estimate_assembly_tree(
  '72100000-0000-4000-8000-000000000305', '72100000-0000-4000-8000-000000000203', null, 1, 1, 0)$$,
  'P0001', 'Estimate version not found or access denied',
  'the same active-company boundary applies to the materializer called directly');
-- Drafts and sign-off use the same fictional tenant and draft estimate as the insertion tests below.
insert into public.estimate_assemblies(id,tenant_id,created_by,name,review_state)
select ('72100000-0000-4000-8000-0000000002' || n)::uuid,current_setting('test.tenant_a')::uuid,
  auth.uid(),'Essai inox ' || n,'draft' from generate_series(11,13) n;
select lives_ok($$select public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000211',
  '[{"title":"Collier","position":1,"default_quantity":1,"unit_cost_ht_cents":180,
    "source_metadata":{"labor_reason":"included"}}]', '[]')$$,'explicit included time');
select lives_ok($$select public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000212',
  '[]','[{"position":1,"quantity":1,"child_assembly_id":"72100000-0000-4000-8000-000000000211"}]')$$,'compose with draft child');
select lives_ok($$select public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000213',
  '[{"title":"Vanne","position":1,"default_quantity":1}]','[]')$$,'draft permits missing values');
select throws_ok($$select public.insert_estimate_assembly_into_version(
  '72100000-0000-4000-8000-000000000302','72100000-0000-4000-8000-000000000211',null)$$,
  '22023','ASSEMBLY_NOT_VALIDATED','draft cannot be inserted even directly');
create function pg_temp.review_entries(variadic ids integer[]) returns jsonb language sql as $$
  select jsonb_agg(jsonb_build_object('id',id,'updated_at',updated_at,
    'checks','{"composition":true,"prices":true,"time":true}'::jsonb,'score',8,'note','test'))
  from public.estimate_assemblies where id::text in (select '72100000-0000-4000-8000-0000000002' || n from unnest(ids) n)
$$;
-- A reviewed kit can be the grandparent of the only line that uses a given trade.
insert into public.labor_roles (id,tenant_id,user_id,name,hourly_rate_cents,is_active,position)
values ('72100000-0000-4000-8000-000000000410',public.current_tenant_id(),auth.uid(),'Pose fictive',3100,true,10);
insert into public.estimate_assemblies(id,tenant_id,created_by,name,review_state)
select ('72100000-0000-4000-8000-0000000002' || n)::uuid,public.current_tenant_id(),
  auth.uid(),'Sous-ensemble ' || n,case when n=16 then 'draft' else 'legacy' end from generate_series(14,16) n;
select lives_ok($$select public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000214',
  '[{"title":"Montage","position":1,"default_quantity":1,"cost_type":"labor","h_mo":1,
    "labor_role_id":"72100000-0000-4000-8000-000000000410"}]','[]')$$,'legacy leaf with one labour hour');
select lives_ok($$select public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000215',
  '[]','[{"position":1,"quantity":2,"child_assembly_id":"72100000-0000-4000-8000-000000000214"}]')$$,'legacy intermediate');
select lives_ok($$select public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000216',
  '[]','[{"position":1,"quantity":1,"child_assembly_id":"72100000-0000-4000-8000-000000000215"}]')$$,'draft root');
select is(public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(16),true),1,'approve root');
select is((select ds_cents from public.estimate_assemblies where id='72100000-0000-4000-8000-000000000216'),
  6200,'cost before the rate change');
update public.labor_roles set hourly_rate_cents=3400 where id='72100000-0000-4000-8000-000000000410';
select is((select ds_cents from public.estimate_assemblies where id='72100000-0000-4000-8000-000000000216'),
  6800,'a positive rate change refreshes the grandparent across two legacy levels');
select ok((select review_state='review' and not (review_data ? 'prices')
  and review_data @> '{"composition":true,"time":true}' from public.estimate_assemblies
  where id='72100000-0000-4000-8000-000000000216'),'a rate change reopens only prices through two legacy levels');
-- Small fractions retain unit time even when the stored total rounds to zero.
insert into public.estimate_assemblies(id,tenant_id,created_by,name,review_state)
values ('72100000-0000-4000-8000-000000000217',public.current_tenant_id(),auth.uid(),'Consommable fictif','draft');
select lives_ok($$select public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000217',
  '[{"title":"Fil","position":1,"default_quantity":0.01,"unit_cost_ht_cents":100,"h_mo":0,
    "source_metadata":{"hours_per_unit":0.0125}}]','[]')$$,'fractional quantity with a recorded unit time');
select is((select issues from public.estimate_assembly_review_issues(array['72100000-0000-4000-8000-000000000217'::uuid])),
  array['Fil · métier ou taux manquant'],'stored positive time requires a trade even at zero rounded hours');
update public.estimate_assembly_items set labor_role_id='72100000-0000-4000-8000-000000000410',
  source_metadata='{"hours_per_unit":0.8}' where assembly_id='72100000-0000-4000-8000-000000000217';
select is((select issues from public.estimate_assembly_review_issues(array['72100000-0000-4000-8000-000000000217'::uuid])),
  array['Fil · temps manquant'],'stale or inconsistent metadata must not supply a missing time');
update public.estimate_assembly_items set source_metadata='{"hours_per_unit":0.0125}'
  where assembly_id='72100000-0000-4000-8000-000000000217';
select is(public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(17),true),1,
  'preserved unrounded unit time allows review without an incorrect zero reason');
select throws_ok($$select public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(12),true)$$,
  'P0001','ASSEMBLY_REVIEW_INCOMPLETE','draft child blocks parent');
select throws_ok($$select public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(11,13),true)$$,
  'P0001','ASSEMBLY_REVIEW_INCOMPLETE','one incomplete kit rolls the whole selection back');
select is((select review_state from public.estimate_assemblies where id='72100000-0000-4000-8000-000000000211'),
  'draft','first kit not partially approved');
select throws_ok($$select public.review_estimate_assemblies(public.current_tenant_id(),
  jsonb_set(pg_temp.review_entries(11),'{0,updated_at}','"2020-01-01T00:00:00Z"'),true)$$,
  'P0001','ASSEMBLY_REVIEW_STALE','stale controls refused');
select is(public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(11),false),1,'save checks only');
select is((select review_state from public.estimate_assemblies where id='72100000-0000-4000-8000-000000000211'),
  'review','three controls alone do not release an assembly');
update public.estimate_assembly_items set source_metadata='{"supply_reason":"third","labor_reason":"zero"}'
where assembly_id='72100000-0000-4000-8000-000000000213';
select is(public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(11,13),true),2,'batch approval');
select is(public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(12),true),1,'approve parent');
-- A fictional DN50, independent of the earlier library rows. The editor sends
-- all lines on every save, even when only a coefficient has been edited.
insert into public.estimate_assemblies(id,tenant_id,created_by,name,unit,review_state)
select ('72100000-0000-4000-8000-0000000002' || n)::uuid,public.current_tenant_id(),
  auth.uid(),'DN50 démo ' || n,'ml','draft' from generate_series(18,19) n;
create function pg_temp.save_dn50(patch jsonb) returns integer language sql as $$
  select public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000218',
    jsonb_build_array('{"title":"Tube démo","unit":"ml","default_quantity":1,"position":1,
      "product_id":"72100000-0000-4000-8000-000000000101","labor_role_id":"72100000-0000-4000-8000-000000000410",
      "h_mo":0.2,"source_metadata":{"hours_per_unit":0.2,"k_fo_manual":true},"k_fo":1.05}'::jsonb || patch),
    '[{"position":2,"quantity":1,"child_assembly_id":"72100000-0000-4000-8000-000000000211"}]')
$$;
create function pg_temp.dn50_checks() returns jsonb language sql as $$
  select jsonb_build_array(review_state,review_data @> '{"composition":true}',
    review_data @> '{"prices":true}',review_data @> '{"time":true}')
  from public.estimate_assemblies where id='72100000-0000-4000-8000-000000000218'
$$;
select is(pg_temp.save_dn50('{}'),2,'DN50, one article and one child');
select is(public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(18),true),1,'approve DN50');
update public.estimate_assemblies set unit='ml',name='DN50 démo' where id='72100000-0000-4000-8000-000000000218';
select is(pg_temp.save_dn50('{}'),2,'full save with unchanged inputs');
select is(pg_temp.dn50_checks(),'["validated",true,true,true]'::jsonb,'identical inputs keep sign-off');
select is(pg_temp.save_dn50('{"k_mo":1.2}'),2,'only change the difficulty of installation');
select is(pg_temp.dn50_checks(),'["review",true,true,false]'::jsonb,'K MO reopens time only');
select throws_ok($$select public.insert_estimate_assembly_into_version(
  '72100000-0000-4000-8000-000000000302','72100000-0000-4000-8000-000000000218',null)$$,
  '22023','ASSEMBLY_NOT_VALIDATED','two retained checks never authorize insertion');
select is(public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(18),true),1,'confirm time');
select is(pg_temp.save_dn50('{"k_mo":1.2,"default_quantity":2,"h_mo":0.4}'),2,'same unit time, twice the length');
select is(pg_temp.dn50_checks(),'["review",false,true,true]'::jsonb,'only composition changes when unit assumptions hold');
select is(public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(18),true),1,'confirm quantity');
select is(pg_temp.save_dn50('{"k_mo":1.2,"default_quantity":2,"h_mo":0.4,"k_fo":1.06}'),2,'change K FO');
select is(pg_temp.dn50_checks(),'["review",true,false,true]'::jsonb,'K FO reopens price only');
select is(public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(18),true),1,'confirm coefficient');
update public.estimate_assembly_items set unit_cost_ht_cents=195 where assembly_id='72100000-0000-4000-8000-000000000211';
select is(pg_temp.dn50_checks(),'["review",true,false,true]'::jsonb,'a child price reaches every parent without clearing time');
select is(public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(11),true),1,'confirm child price');
select is(public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(12,18),true),2,'confirm parent prices');
select is(public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000219',
  '[{"title":"Tube partagé","unit":"ml","default_quantity":1,"position":1,
    "product_id":"72100000-0000-4000-8000-000000000101","labor_role_id":"72100000-0000-4000-8000-000000000410",
    "h_mo":0.1,"k_fo":1.05,"source_metadata":{"k_fo_manual":true}}]', '[]'),1,'a second use of the article');
select is(public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(19),true),1,'sign off second use');
update public.estimate_assembly_items set default_quantity=2 where assembly_id='72100000-0000-4000-8000-000000000219';
select ok((select review_data @> '{"prices":true}' and not (review_data ?| array['composition','time'])
  from public.estimate_assemblies where id='72100000-0000-4000-8000-000000000219'),
  'same manual hours for twice the length changes the implicit time per unit');
select is(public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(19),true),1,'confirm manual time');
update public.estimate_assembly_items set source_metadata='{"k_fo_manual":false}'
  where assembly_id='72100000-0000-4000-8000-000000000219';
select ok((select review_data @> '{"composition":true,"time":true}' and not (review_data ? 'prices')
  from public.estimate_assemblies where id='72100000-0000-4000-8000-000000000219'),
  'switching to automatic K FO at the same value still needs a price check');
select is(public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(19),true),1,'confirm automatic mode');
update public.estimate_assembly_items set title='Collier corrigé' where assembly_id='72100000-0000-4000-8000-000000000211';
select is((select count(*)::int from public.estimate_assemblies where id in
  ('72100000-0000-4000-8000-000000000211','72100000-0000-4000-8000-000000000212')
  and review_state='review' and not (review_data ? 'composition')),2,'equal cost edit invalidates both approvals');
select is((select review_data->>'note' from public.estimate_assemblies where id='72100000-0000-4000-8000-000000000211'),
  'test','series and subsequent edits retain reviewer note');
select is(public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(12),false),1,
  'new parent checks can be saved without approval');
update public.estimate_assembly_items set title='Collier modifié à nouveau' where assembly_id='72100000-0000-4000-8000-000000000211';
select is((select review_data ? 'composition' from public.estimate_assemblies
  where id='72100000-0000-4000-8000-000000000212'),false,'a second change clears pending parent controls too');
select lives_ok($$select count(*) from public.insert_estimate_assembly_into_version(
  '72100000-0000-4000-8000-000000000302', '72100000-0000-4000-8000-000000000201', null)$$,
  'the kit is inserted into a draft estimate');
select results_eq($$select title, product_id, unit_price_ht_cents from public.estimate_items
  where version_id = '72100000-0000-4000-8000-000000000302' and item_type = 'line' order by position$$,
  $$values ('Tube'::text, '72100000-0000-4000-8000-000000000101'::uuid, 2000),
           ('Collier'::text, '72100000-0000-4000-8000-000000000102'::uuid, 0),
           ('Petites fournitures'::text, null::uuid, 350)$$,
  'estimate lines carry the article and the cost of the moment; the free line carries none');

select lives_ok($$select count(*) from public.insert_estimate_assembly_into_version(
  '72100000-0000-4000-8000-000000000303', '72100000-0000-4000-8000-000000000201', null)$$,
  'the kit is inserted into an engine 3 draft');
select results_eq($$select title, product_id, unit_price_ht_cents, fo_price_origin->>'kind', fo_price_origin->>'source_id'
  from public.estimate_items
  where version_id = '72100000-0000-4000-8000-000000000303' and item_type = 'line' order by position$$,
  $$values ('Tube'::text, '72100000-0000-4000-8000-000000000101'::uuid, 2000, 'reference'::text,
            '72100000-0000-4000-8000-000000000101'::text),
           ('Collier'::text, '72100000-0000-4000-8000-000000000102'::uuid, 0, 'reference'::text,
            '72100000-0000-4000-8000-000000000102'::text),
           ('Petites fournitures'::text, null::uuid, 350, null::text, null::text)$$,
  'an engine 3 line records the article as its reference price origin; the free line has none');
select is((select k_fo from public.estimate_items
  where version_id = '72100000-0000-4000-8000-000000000303' and title = 'Tube'), 1.1::numeric,
  'the kit''s explicit K FO is kept');

select lives_ok($$select public.validate_product_reference_price('72100000-0000-4000-8000-000000000101', 100, 'excluded',
  public.product_reference_price_proposal('72100000-0000-4000-8000-000000000101', 100, 'excluded')->>'fingerprint',
  2500, 'Justification fictive')$$, 'the reference price changes after the insertion');
select is((select unit_price_ht_cents from public.estimate_items
  where version_id = '72100000-0000-4000-8000-000000000302' and title = 'Tube'), 2000,
  'the estimate line keeps the copied cost (snapshot)');
select is((select unit_price_ht_cents from public.estimate_items
  where version_id = '72100000-0000-4000-8000-000000000303' and title = 'Tube'), 2000,
  'so does the engine 3 line');
select is((select unit_cost_ht_cents from public.estimate_assembly_items
  where assembly_id = '72100000-0000-4000-8000-000000000201' and position = 1), 2500,
  'the library line follows');
select ok((select review_state='review' and review_data @> '{"composition":true,"time":true,"score":8,"note":"test"}'
  and not (review_data ?| array['prices','by','at']) from public.estimate_assemblies
  where id='72100000-0000-4000-8000-000000000219'),'reference price invalidates price approval only');
select is(pg_temp.dn50_checks(),'["review",false,false,true]'::jsonb,
  'the child correction and the article price accumulate on a parent still under review');
select throws_ok($$update public.estimate_assembly_items set
  assembly_id='72100000-0000-4000-8000-000000000203',position=4
  where assembly_id='72100000-0000-4000-8000-000000000211'$$,
  '23514',null,'an editor with two memberships cannot transfer a component to another company');

-- A swap must honour both unique keys. A late failure must roll back the
-- earlier deletes and verification state as well as the new costs.
select is(public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000218',
  '[{"title":"Collier démo","unit":"u","position":1,"default_quantity":1,
     "product_id":"72100000-0000-4000-8000-000000000102"}]',
  '[{"position":2,"child_assembly_id":"72100000-0000-4000-8000-000000000211"},
    {"position":3,"child_assembly_id":"72100000-0000-4000-8000-000000000219"}]'),3,'replace the article at the same position');
select is(pg_temp.dn50_checks(),'["review",false,false,false]'::jsonb,'new article needs every check');
select is(public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000218',
  '[]','[{"position":3,"child_assembly_id":"72100000-0000-4000-8000-000000000211"},
         {"position":2,"child_assembly_id":"72100000-0000-4000-8000-000000000219"}]'),2,'swap child positions');
select is(public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(18),false),1,'record new checks');
create function pg_temp.dn50_snapshot() returns jsonb language sql as $$
  select jsonb_build_array(pg_temp.dn50_checks(),a.ds_cents,jsonb_agg(to_jsonb(m) order by m.position))
  from public.estimate_assemblies a join public.estimate_assembly_members m on m.parent_assembly_id=a.id
  where a.id='72100000-0000-4000-8000-000000000218' group by a.id
$$;
do $$ begin perform set_config('test.dn50_snapshot',pg_temp.dn50_snapshot()::text,true); end $$;
select throws_ok($$select public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000218',
  '[{"position":1,"title":"Essai"}]',
  '[{"position":2,"child_assembly_id":"72100000-0000-4000-8000-000000000218"}]')$$,
  'P0001',null,'a cycle is refused at the last step');
select is(pg_temp.dn50_snapshot(),current_setting('test.dn50_snapshot')::jsonb,'a failed save changes nothing');

-- Unlinking keeps the values sent: the line becomes free.
select lives_ok($$select public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000201',
  '[{"title":"Tube","unit":"ml","default_quantity":2.5,"k_fo":1.1,"position":1,"cost_type":"material",
     "unit_cost_ht_cents":2500}]'::jsonb, '[]'::jsonb)$$, 'the line is unlinked');
select lives_ok($$select public.validate_product_reference_price('72100000-0000-4000-8000-000000000101', 100, 'excluded',
  public.product_reference_price_proposal('72100000-0000-4000-8000-000000000101', 100, 'excluded')->>'fingerprint',
  3000, 'Justification fictive')$$, 'the article''s price changes again');
select is((select unit_cost_ht_cents from public.estimate_assembly_items
  where assembly_id = '72100000-0000-4000-8000-000000000201' and position = 1), 2500,
  'a free line no longer follows the article');

-- Search ranks names before codes, descriptions and nested content, before paging.
insert into public.estimate_assemblies(tenant_id,created_by,name,reference_code,description,unit,review_state)
select public.current_tenant_id(),auth.uid(),label,code,details,'ml','draft' from (values
  ('Tuyauterie','FICT_01','Tube 100%'),
  ('Tuyauterie inox','FICT_02','Suivi'),
  ('Lot de tuyauterie','FICT_03','Suivi'),
  ('Vanne','TUYAUTERIE_04','Suivi'),
  ('Isolant','FICT_05','Pour tuyauterie')) as x(label,code,details);
select results_eq($$select name from public.browse_estimate_assemblies('TUYAUTERIE','{}',0,2)$$,
  $$values ('Tuyauterie'::text),('Tuyauterie inox'),('Lot de tuyauterie')$$,'default search by name with lookahead');
select results_eq($$select name from public.browse_estimate_assemblies('tuyauterie','{"mode":"code"}',2,2)$$,
  $$values ('Lot de tuyauterie'::text),('Vanne')$$,'code matching and second page');
select is((select count(*) from public.browse_estimate_assemblies('tuyauterie','{"mode":"all"}',0,100)),
  5::bigint,'wide search includes descriptions');
select is((select count(*) from public.browse_estimate_assemblies('Montage','{"mode":"all","content":"kits"}',0,100)),
  2::bigint,'a nested component matches both parents once');
select is((select count(*) from public.browse_estimate_assemblies('Kit fictif B','{"mode":"all"}',0,100)),
  0::bigint,'no results from the other company');
select is((select count(*) from public.browse_estimate_assemblies('','{"name":"tuyau","code":"_0","description":"%","unit":"ML","min":"0","max":"0","states":["draft","review"],"content":"empty","checks":"0","score":"none"}',0,100)),
  1::bigint,'filters combine and special characters are literal');
select is((select count(*) from public.browse_estimate_assemblies('Essai inox 11','{"score":"8","note":"TEST","states":["review"]}',0,100)),
  1::bigint,'team note and score are filterable');
select is((select count(*) from public.browse_estimate_assemblies('','{"from":"2000-01-01T00:00:00Z","until":"2000-01-02T00:00:00Z"}',0,100)),
  0::bigint,'date range is applied');
select ok(not has_function_privilege('anon','public.browse_estimate_assemblies(text,jsonb,integer,integer)','execute'),
  'anonymous users cannot query the library');

-- Replay the historical transition only within A to keep B for the insert test below.
select is(public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(16),true),1,
  'legacy components can have an already approved parent');
update public.estimate_assemblies set review_state='review'
  where tenant_id=public.current_tenant_id() and review_state='legacy';
select is((select count(*) from public.estimate_assemblies where review_state='review'
  and id between '72100000-0000-4000-8000-000000000214' and '72100000-0000-4000-8000-000000000216'),
  3::bigint,'historical assemblies and their approved parent all require review');
select is((select review_data->>'note' from public.estimate_assemblies where id='72100000-0000-4000-8000-000000000216'),
  'test','dependent kit keeps its note');
select is((select review_state from public.estimate_assemblies where id='72100000-0000-4000-8000-000000000217'),
  'validated','unrelated approved kit stays approved');
select is((select unit_price_ht_cents from public.estimate_items
  where version_id='72100000-0000-4000-8000-000000000302' and title='Tube'),2000,'previous estimate unchanged');
select throws_ok($$select public.insert_estimate_assembly_into_version(
  '72100000-0000-4000-8000-000000000302','72100000-0000-4000-8000-000000000201',null)$$,
  '22023','ASSEMBLY_NOT_VALIDATED','the same kit cannot be added again until approved');

-- The parent covers an accessory in a fractional child. Both approvals are real.
insert into public.estimate_assemblies(id,tenant_id,created_by,name,review_state)
select ('72100000-0000-4000-8000-0000000002' || n)::uuid,public.current_tenant_id(),
  auth.uid(),'Fixation test ' || n,'draft' from generate_series(20,21) n;
select public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000220',
  '[{"title":"Accessoire compris","position":1,"unit":"u","default_quantity":2,"unit_cost_ht_cents":0,"h_mo":0,
    "source_metadata":{"supply_reason":"included","labor_reason":"included"}}]', '[]');
select public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000221',
  '[{"title":"Ensemble","position":1,"unit":"u","default_quantity":1,"unit_cost_ht_cents":1000,
    "source_metadata":{"labor_reason":"included","k_fo_manual":true}}]',
  '[{"position":2,"quantity":0.25,"child_assembly_id":"72100000-0000-4000-8000-000000000220"}]');
select public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(20),true);
select public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(21),true);
select results_eq($$select title, quantity, pricing_status::text, line_total_ht_cents
  from public.insert_estimate_assembly_into_version(
    '72100000-0000-4000-8000-000000000303','72100000-0000-4000-8000-000000000221')
  where item_type='line' order by title$$,
  $$values ('Accessoire compris'::text,0.5::numeric,'included'::text,0), ('Ensemble',1,'priced',1300)$$,
  'V3 keeps a fully included component visible without charging it again or excluding its parent');
select is((select pricing_status::text from public.insert_estimate_assembly_into_version(
    '72100000-0000-4000-8000-000000000302','72100000-0000-4000-8000-000000000220')
    where item_type='line'),'priced','V1 keeps the historical status even when both reasons are included');

-- Legacy kits can still carry incomplete or stale metadata. Never hide a missing
-- price, a positive amount or billable time, even if the rounded total is zero.
insert into public.estimate_assemblies(id,tenant_id,created_by,name,review_state)
values ('72100000-0000-4000-8000-000000000222',public.current_tenant_id(),auth.uid(),'Cas limites','legacy');
select public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000222',
  '[{"title":"Manquant","position":1,"default_quantity":1,"source_metadata":{"labor_reason":"included"}},
    {"title":"Pièce payante","position":2,"default_quantity":1,"unit_cost_ht_cents":500,
     "source_metadata":{"supply_reason":"included","labor_reason":"included","k_fo_manual":true}},
    {"title":"Pose payante","position":3,"default_quantity":1,"h_mo":1,
     "labor_role_id":"72100000-0000-4000-8000-000000000410","source_metadata":{"supply_reason":"included"}},
    {"title":"Pose arrondie","position":4,"default_quantity":0.01,"h_mo":0,
     "labor_role_id":"72100000-0000-4000-8000-000000000410",
     "source_metadata":{"supply_reason":"included","labor_reason":"included","hours_per_unit":0.0125}},
    {"title":"À sélectionner","position":5,"default_quantity":1,
     "source_metadata":{"supply_reason":"included","labor_reason":"included","article_to_choose":true}},
    {"title":"Inclus direct","position":6,"default_quantity":1,
     "source_metadata":{"supply_reason":"included","labor_reason":"included"}},
    {"title":"Article à chiffrer","position":7,"default_quantity":1,"unit":"u",
     "product_id":"72100000-0000-4000-8000-000000000102",
     "source_metadata":{"supply_reason":"included","labor_reason":"included"}}]', '[]');
select results_eq($$select position, pricing_status::text, h_mo_per_unit, line_total_ht_cents
  from public.insert_estimate_assembly_into_version(
    '72100000-0000-4000-8000-000000000303','72100000-0000-4000-8000-000000000222')
  where item_type='line' order by position$$,
  $$values (1,'priced'::text,0::numeric,0),(2,'priced',0,650),(3,'priced',1,4080),
           (4,'priced',0.0125,1),(5,'priced',0,0),(6,'included',0,0),(7,'priced',0,0)$$,
  'only full explicit inclusion without any cost or hours is excluded from pricing');

-- A family supplies its company K FO to a nested model. User preferences only belong to the quote.
insert into public.supply_types(id,tenant_id,code,name,default_fo_provision,transport_fo_coefficient)
  values ('72100000-0000-4000-8000-000000000440',public.current_tenant_id(),'FIXTEST','Ancrages fictifs',1.08,1.03);
insert into public.estimate_assemblies(id,tenant_id,created_by,name,review_state)
select ('72100000-0000-4000-8000-0000000002' || n)::uuid,public.current_tenant_id(),
  auth.uid(),'Essai K FO ' || n,'draft' from generate_series(23,24) n;
select is(public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000223',
  '[{"title":"Ancrage auto","unit":"u","position":1,"default_quantity":4,"unit_cost_ht_cents":250,
     "supply_type_id":"72100000-0000-4000-8000-000000000440","source_metadata":{"labor_reason":"included"}}]','[]'),1,
  'automatic anchors use the company family');
select is(public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000224',
  '[]','[{"position":1,"quantity":0.25,"child_assembly_id":"72100000-0000-4000-8000-000000000223"}]'),1,
  'one quarter of a group per unit');
select is((select ds_cents from public.estimate_assemblies where id='72100000-0000-4000-8000-000000000224'),
  270,'nested cost includes company K FO once');

select is(public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(23),true),1,'sign off automatic line');
select is(public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(24),true),1,'sign off parent');
insert into public.estimate_fo_preferences(tenant_id,user_id,supply_type_id,coefficient)
  values(public.current_tenant_id(),auth.uid(),'72100000-0000-4000-8000-000000000440',1.14);
select is((select count(*) from public.insert_estimate_assembly_into_version(
  '72100000-0000-4000-8000-000000000303','72100000-0000-4000-8000-000000000224')),3::bigint,'insert priced child in V3');
select ok((select not k_fo_manual and k_fo=1.14 and fo_provision=1 from public.estimate_items
  where title='Ancrage auto' and item_type='line'),'the stored family coefficient does not become an override at insertion');
update public.supply_types set default_fo_provision=1.12 where id='72100000-0000-4000-8000-000000000440';
select results_eq($$select ds_cents,review_state::text,review_data @> '{"time":true,"composition":true}' and not (review_data ? 'prices')
  from public.estimate_assemblies where id in ('72100000-0000-4000-8000-000000000223','72100000-0000-4000-8000-000000000224')
  order by id$$,$$values (1120,'review'::text,true),(280,'review',true)$$,
  'a company change reprices the tree independently of preferences, reopening only Prices');
select is((select k_fo from public.estimate_items where title='Ancrage auto' and item_type='line'),1.14::numeric,
  'a company change leaves the inserted quote intact');
update public.estimate_assembly_items set k_fo=1, source_metadata=source_metadata || '{"k_fo_manual":true}'::jsonb
  where assembly_id='72100000-0000-4000-8000-000000000223';
update public.supply_types set default_fo_provision=1.09 where id='72100000-0000-4000-8000-000000000440';
select is((select ds_cents from public.estimate_assemblies where id='72100000-0000-4000-8000-000000000224'),
  250,'a manual neutral value stays fixed');

-- Reference transport changes at the same net price affect the effective company base.
reset role;
insert into public.products (id, tenant_id, designation, unit, unit_price_cents)
  values ('72100000-0000-4000-8000-000000000109', current_setting('test.tenant_a')::uuid, 'Fixation fictive', 'u', 250);
set local role authenticated;
select is(public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000223',
  '[{"title":"Fixation catalogue","unit":"u","position":1,"default_quantity":4,"k_fo":1.8,
     "product_id":"72100000-0000-4000-8000-000000000109","supply_type_id":"72100000-0000-4000-8000-000000000440",
     "source_metadata":{"labor_reason":"included","k_fo_manual":false}}]','[]'),1,'automatic mode ignores stale input');
select is((select ds_cents from public.estimate_assemblies where id='72100000-0000-4000-8000-000000000223'),
  1090,'the kit uses company rates only');
select lives_ok($$select public.validate_product_reference_price('72100000-0000-4000-8000-000000000109',1,'included',
  public.product_reference_price_proposal('72100000-0000-4000-8000-000000000109',1,'included')->>'fingerprint',
  250,'Essai à prix constant')$$,'reference transport included at unchanged price');
select is((select ds_cents from public.estimate_assemblies where id='72100000-0000-4000-8000-000000000223'),
  1030,'transport included applies its own coefficient');
select ok((public.estimate_assembly_price_options('72100000-0000-4000-8000-000000000303',
  array['72100000-0000-4000-8000-000000000224'::uuid])->'kits'->0->'kfo_lines')
  @> '[{"title":"Fixation catalogue","k_fo":1.03,"transport_mode":"included","base":1.09,"included":1.03,"preference":1.14}]',
  'before insertion, only automatic inputs are compared with the project owner in nested kits');

-- Imported unclassified rows predate the mode flag. Explicit automatic fallback
-- uses the line classification even if a product description looks like a family.
reset role;
insert into public.products(id,tenant_id,designation,unit,product_type,unit_price_cents)
  values ('72100000-0000-4000-8000-000000000110',current_setting('test.tenant_a')::uuid,
    'Autre pièce fictive','u','FIXTEST',500);
set local role authenticated;
insert into public.estimate_assemblies(id,tenant_id,created_by,name,review_state)
  values ('72100000-0000-4000-8000-000000000225',public.current_tenant_id(),auth.uid(),'Sans famille','legacy');
select is(public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000225',
  '[{"title":"Neutre historique","position":1,"default_quantity":1,"unit_cost_ht_cents":500},
    {"title":"Sans prix historique","position":2,"default_quantity":1},
    {"title":"Non classé explicite","position":3,"default_quantity":1,"unit":"u",
     "product_id":"72100000-0000-4000-8000-000000000110","source_metadata":{"k_fo_manual":false}}]','[]'),3,
  'a model can distinguish old neutral rows from explicit fallback');
select results_eq($$select position,k_fo,k_fo_manual,supply_type_id from public.insert_estimate_assembly_into_version(
  '72100000-0000-4000-8000-000000000303','72100000-0000-4000-8000-000000000225')
  where item_type='line' order by position$$,
  $$values (1,1::numeric,true,null::uuid),(2,1,true,null),(3,1.02,false,null)$$,
  'V3 keeps a historical neutral K and does not silently classify an unclassified kit line');

-- Even at equal values, a fixed legacy price becoming automatic changes what
-- the next quote can do with the owner's preference.
select is(public.replace_estimate_assembly_contents('72100000-0000-4000-8000-000000000223',
  '[{"title":"Fixe ancien","unit":"u","position":1,"default_quantity":1,"k_fo":1.09,
     "unit_cost_ht_cents":500,"supply_type_id":"72100000-0000-4000-8000-000000000440",
     "source_metadata":{"labor_reason":"included"}}]','[]'),1,'legacy non-neutral value without a flag');
select is(public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(23),true),1,'sign off fixed child');
select is(public.review_estimate_assemblies(public.current_tenant_id(),pg_temp.review_entries(24),true),1,'sign off fixed parent');
update public.estimate_assembly_items set source_metadata=source_metadata || '{"k_fo_manual":false}'::jsonb
  where assembly_id='72100000-0000-4000-8000-000000000223';
select is((select count(*)::int from public.estimate_assemblies where id in
  ('72100000-0000-4000-8000-000000000223','72100000-0000-4000-8000-000000000224')
  and review_state='review' and review_data @> '{"time":true,"composition":true}' and not (review_data ? 'prices')),
  2,'changing the effective mode at the same value still reopens Prices throughout the tree');

-- An article a kit line still uses is kept.
reset role;
select throws_ok($$delete from public.products where id = '72100000-0000-4000-8000-000000000103'$$,
  '23503', null, 'an article used by a kit line cannot be deleted');

update public.tenant_memberships set is_default = false
where user_id = '72100000-0000-4000-8000-000000000001' and tenant_id = current_setting('test.tenant_a')::uuid;
update public.tenant_memberships set is_default = true
where user_id = '72100000-0000-4000-8000-000000000001' and tenant_id = current_setting('test.tenant_b')::uuid;
set local role authenticated;
select is(public.current_tenant_id(), current_setting('test.tenant_b')::uuid, 'the same member now has B active');
select is((select count(*) from public.insert_estimate_assembly_into_version(
  '72100000-0000-4000-8000-000000000305', '72100000-0000-4000-8000-000000000203')), 2::bigint,
  'the same member can insert the same kit at reference prices into that draft with B active');

select * from finish();
rollback;
