-- TI-689: catalogue rights depend on the company. An admin writes suppliers and items; an engineer adds some and
-- changes or deletes the ones they added; the admin decides, through public.set_tenant_catalogue_policy, whether
-- engineers also change the shared base. Validating a reference price stays an admin act.
--
-- Covers the migration 20261112004040_catalogue_engineer_rights.sql (written with it, not seen red first). Failure modes:
--   C1 an engineer cannot add a supplier or an item, or a viewer can;
--   C2 the author of a row is chosen or rewritten by the caller;
--   C3 an engineer changes or deletes a row of the shared base while the setting is off, or cannot once it is on;
--   C4 the setting is written by someone other than an admin of the tenant, or reaches another tenant;
--   C5 an engineer changes a reference price without a validation, or validates one;
--   C6 a supplier or an item is moved to another tenant by a member holding a write role in both.
--   C7 an engineer validates a draft item (TI-690: draft -> validated is an admin act).
-- Every statement goes through pg_temp.ce_run (role and JWT subject switched in a sub-block), so a red assertion
-- fails on its own reason and the suite runs to the end. Fixtures rolled back at the end.

begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

-- ---------------------------------------------------------------------------
-- Identities: ...8000-00000000000N. 1 admin owner of tenant A, 2 and 3 engineers of tenant A, 4 viewer of tenant A,
-- 5 admin owner of tenant B. 2, 3 and 4 keep only their membership of tenant A, so it is their active tenant.
-- ---------------------------------------------------------------------------
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data,
  raw_user_meta_data, created_at, updated_at, confirmation_token, email_change, email_change_token_new,
  recovery_token
)
select
  '00000000-0000-0000-0000-000000000000', fixture.id, 'authenticated', 'authenticated', fixture.email,
  crypt('test-password', gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}'::jsonb,
  '{}'::jsonb, now(), now(), '', '', '', ''
from (
  values
    ('ce689000-0000-4000-8000-000000000001'::uuid, 'catalogue-rights-admin-a@example.test'),
    ('ce689000-0000-4000-8000-000000000002'::uuid, 'catalogue-rights-engineer-a1@example.test'),
    ('ce689000-0000-4000-8000-000000000003'::uuid, 'catalogue-rights-engineer-a2@example.test'),
    ('ce689000-0000-4000-8000-000000000004'::uuid, 'catalogue-rights-viewer-a@example.test'),
    ('ce689000-0000-4000-8000-000000000005'::uuid, 'catalogue-rights-admin-b@example.test')
) as fixture(id, email);

create temporary table ce_fx (key text primary key, id uuid not null) on commit drop;
grant select on ce_fx to authenticated;

insert into ce_fx (key, id)
select case membership.user_id
    when 'ce689000-0000-4000-8000-000000000001' then 'tenant_a'
    else 'tenant_b'
  end,
  membership.tenant_id
from public.tenant_memberships membership
where membership.user_id in ('ce689000-0000-4000-8000-000000000001', 'ce689000-0000-4000-8000-000000000005')
  and membership.is_default
  and membership.role = 'admin';

insert into ce_fx (key, id) values
  ('admin_a', 'ce689000-0000-4000-8000-000000000001'),
  ('engineer_1', 'ce689000-0000-4000-8000-000000000002'),
  ('engineer_2', 'ce689000-0000-4000-8000-000000000003'),
  ('viewer', 'ce689000-0000-4000-8000-000000000004'),
  ('admin_b', 'ce689000-0000-4000-8000-000000000005');

create function pg_temp.fx(p_key text)
returns uuid
language sql
stable
as $$
  select id from ce_fx where key = p_key
$$;

select is(
  (select count(*)::integer from ce_fx where key in ('tenant_a', 'tenant_b')),
  2,
  'fixture: owners 1 and 5 each administer their own personal tenant'
);

delete from public.tenant_memberships
where user_id in (pg_temp.fx('engineer_1'), pg_temp.fx('engineer_2'), pg_temp.fx('viewer'));

insert into public.tenant_memberships (id, tenant_id, user_id, role, is_default)
select fixture.id, pg_temp.fx('tenant_a'), pg_temp.fx(fixture.user_key), fixture.role, true
from (
  values
    ('ce689000-0000-4000-8000-000000000021'::uuid, 'engineer_1', 'engineer'::public.tenant_role),
    ('ce689000-0000-4000-8000-000000000031'::uuid, 'engineer_2', 'engineer'::public.tenant_role),
    ('ce689000-0000-4000-8000-000000000041'::uuid, 'viewer', 'viewer'::public.tenant_role)
) as fixture(id, user_key, role);

-- Runs one statement as a signed-in member. Returns « ok <rows> » or « <sqlstate> <message> ».
create function pg_temp.ce_run(p_user_key text, p_sql text)
returns text
language plpgsql
as $run$
declare
  run_result text;
  affected bigint;
  user_id uuid := pg_temp.fx(p_user_key);
begin
  begin
    execute 'set local role authenticated';
    perform set_config('request.jwt.claim.sub', user_id::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', user_id, 'role', 'authenticated')::text, true);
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

-- The shared base: rows with no author (older than TI-689, or written by a server writer), in A and in B.
insert into public.suppliers (id, tenant_id, name) values
  ('ce689000-0000-4000-8000-0000000000a1', pg_temp.fx('tenant_a'), 'TI689 Fournisseur partagé A'),
  ('ce689000-0000-4000-8000-0000000000b1', pg_temp.fx('tenant_b'), 'TI689 Fournisseur partagé B');
insert into public.products (id, tenant_id, designation, unit, unit_price_cents) values
  ('ce689000-0000-4000-8000-0000000000a2', pg_temp.fx('tenant_a'), 'TI689 Article partagé A', 'u', 1000),
  ('ce689000-0000-4000-8000-0000000000a3', pg_temp.fx('tenant_a'), 'TI689 Article partagé A bis', 'u', 1000),
  ('ce689000-0000-4000-8000-0000000000b2', pg_temp.fx('tenant_b'), 'TI689 Article partagé B', 'u', 1000);

-- ---------------------------------------------------------------------------
-- Contract.
-- ---------------------------------------------------------------------------
select is(
  (select array_agg(format('%s:%s', policy.tablename, policy.cmd) order by policy.tablename, policy.cmd)
   from pg_policies policy
   where policy.schemaname = 'public' and policy.tablename in ('suppliers', 'products')),
  array[
    'products:DELETE', 'products:INSERT', 'products:SELECT', 'products:UPDATE',
    'suppliers:DELETE', 'suppliers:INSERT', 'suppliers:SELECT', 'suppliers:UPDATE'
  ],
  'suppliers and items keep exactly one policy per command'
);
select is(
  (select array_agg(format('%s:%s', class.relname, class.relrowsecurity::text) order by class.relname)
   from pg_class class
   where class.oid = to_regclass('public.tenant_catalogue_policies')),
  array['tenant_catalogue_policies:true'],
  'the catalogue policy table has row level security'
);
select ok(
  not has_table_privilege('authenticated', 'public.tenant_catalogue_policies', 'INSERT')
    and not has_table_privilege('authenticated', 'public.tenant_catalogue_policies', 'UPDATE')
    and not has_table_privilege('authenticated', 'public.tenant_catalogue_policies', 'DELETE')
    and not has_table_privilege('anon', 'public.tenant_catalogue_policies', 'SELECT'),
  'C4 members never write the catalogue policy table directly, anon never reads it'
);
select ok(
  not has_function_privilege('anon', 'public.set_tenant_catalogue_policy(uuid, boolean)', 'EXECUTE'),
  'C4 anon cannot call the setting writer'
);

-- ---------------------------------------------------------------------------
-- C1, C2: adding.
-- ---------------------------------------------------------------------------
select is(
  pg_temp.ce_run('engineer_1', format(
    'insert into public.suppliers (id, name, created_by) values (%L, %L, %L)',
    'ce689000-0000-4000-8000-0000000000c1', 'TI689 Fournisseur ingénieur 1', pg_temp.fx('admin_a'))),
  'ok 1',
  'C1 an engineer adds a supplier'
);
select is(
  (select row(supplier.tenant_id, supplier.created_by)::text from public.suppliers supplier
   where supplier.id = 'ce689000-0000-4000-8000-0000000000c1'),
  row(pg_temp.fx('tenant_a'), pg_temp.fx('engineer_1'))::text,
  'C2 the supplier lands in the engineer''s tenant under their own name, whatever author was sent'
);
select is(
  pg_temp.ce_run('engineer_1', format(
    'insert into public.products (id, designation, unit, unit_price_cents) values (%L, %L, %L, 1500)',
    'ce689000-0000-4000-8000-0000000000c2', 'TI689 Article ingénieur 1', 'u')),
  'ok 1',
  'C1 an engineer adds an item with its first price'
);
select is(
  (select product.created_by from public.products product
   where product.id = 'ce689000-0000-4000-8000-0000000000c2'),
  pg_temp.fx('engineer_1'),
  'C2 the item records the engineer as its author'
);
select is(
  pg_temp.ce_run('admin_a', format(
    'insert into public.suppliers (id, name) values (%L, %L)',
    'ce689000-0000-4000-8000-0000000000d1', 'TI689 Fournisseur admin')),
  'ok 1',
  'an admin still adds a supplier'
);
select matches(
  pg_temp.ce_run('viewer', $$insert into public.suppliers (name) values ('TI689 Fournisseur lecteur')$$),
  '^42501 ',
  'C1 a viewer cannot add a supplier'
);
select matches(
  pg_temp.ce_run('viewer', $$insert into public.products (designation, unit) values ('TI689 Article lecteur', 'u')$$),
  '^42501 ',
  'C1 a viewer cannot add an item'
);
select matches(
  pg_temp.ce_run('engineer_1', format(
    'insert into public.suppliers (tenant_id, name) values (%L, %L)', pg_temp.fx('tenant_b'), 'TI689 Chez B')),
  '^42501 ',
  'C1 an engineer of A cannot add a supplier to tenant B'
);
select is(
  pg_temp.ce_run('engineer_1', 'select public.suggest_product_reference()'),
  'ok 1',
  'C1 the reference suggestion of the item form is open to an engineer'
);
select matches(
  pg_temp.ce_run('viewer', 'select public.suggest_product_reference()'),
  '^42501 ',
  'C1 the reference suggestion stays closed to a viewer'
);

-- ---------------------------------------------------------------------------
-- C3, setting off (no row): an engineer changes only what they added.
-- ---------------------------------------------------------------------------
select is(
  pg_temp.ce_run('engineer_1', $$update public.suppliers set city = 'Lyon'
    where id = 'ce689000-0000-4000-8000-0000000000c1'$$),
  'ok 1',
  'C3 an engineer changes the supplier they added'
);
select is(
  pg_temp.ce_run('engineer_1', format(
    'update public.suppliers set created_by = %L where id = %L',
    pg_temp.fx('engineer_2'), 'ce689000-0000-4000-8000-0000000000c1')),
  'ok 1',
  'C2 an update that sends another author goes through'
);
select is(
  (select supplier.created_by from public.suppliers supplier
   where supplier.id = 'ce689000-0000-4000-8000-0000000000c1'),
  pg_temp.fx('engineer_1'),
  'C2 and leaves the author as it was'
);
select is(
  pg_temp.ce_run('engineer_1', $$update public.products set designation = 'TI689 Article ingénieur 1 renommé'
    where id = 'ce689000-0000-4000-8000-0000000000c2'$$),
  'ok 1',
  'C3 an engineer changes the item they added'
);
select is(
  pg_temp.ce_run('engineer_2', $$update public.suppliers set city = 'Paris'
    where id = 'ce689000-0000-4000-8000-0000000000c1'$$),
  'ok 0',
  'C3 another engineer does not change it while the setting is off'
);
select is(
  pg_temp.ce_run('engineer_1', $$update public.suppliers set city = 'Paris'
    where id in ('ce689000-0000-4000-8000-0000000000a1', 'ce689000-0000-4000-8000-0000000000d1')$$),
  'ok 0',
  'C3 an engineer changes neither a shared supplier nor the admin''s while the setting is off'
);
select is(
  pg_temp.ce_run('engineer_1', $$update public.products set designation = 'TI689 touché'
    where id = 'ce689000-0000-4000-8000-0000000000a2'$$),
  'ok 0',
  'C3 an engineer does not change a shared item while the setting is off'
);
select is(
  pg_temp.ce_run('engineer_1', $$delete from public.products where id = 'ce689000-0000-4000-8000-0000000000a2'$$),
  'ok 0',
  'C3 an engineer does not delete a shared item while the setting is off'
);
select is(
  pg_temp.ce_run('admin_a', $$update public.suppliers set city = 'Nantes'
    where id in ('ce689000-0000-4000-8000-0000000000a1', 'ce689000-0000-4000-8000-0000000000c1')$$),
  'ok 2',
  'an admin changes shared suppliers and the engineers'' ones'
);
select is(
  pg_temp.ce_run('viewer', $$update public.suppliers set city = 'Lille'
    where tenant_id = (select id from ce_fx where key = 'tenant_a')$$),
  'ok 0',
  'a viewer changes no supplier'
);

-- ---------------------------------------------------------------------------
-- C5: a reference price is never changed without the admin's validation.
-- ---------------------------------------------------------------------------
select matches(
  pg_temp.ce_run('engineer_1', $$update public.products set unit_price_cents = 9900
    where id = 'ce689000-0000-4000-8000-0000000000c2'$$),
  '^P0001 REFERENCE_PRICE_VALIDATION_REQUIRED',
  'C5 an engineer cannot change the price of the item they added without a validation'
);
select matches(
  pg_temp.ce_run('engineer_1', $$select public.validate_product_reference_price(
    'ce689000-0000-4000-8000-0000000000c2'::uuid, 1, 'franco', 'x', 9900, 'TI689')$$),
  '^42501 ',
  'C5 an engineer cannot validate a reference price'
);

-- ---------------------------------------------------------------------------
-- C4: the setting.
-- ---------------------------------------------------------------------------
select matches(
  pg_temp.ce_run('engineer_1', format(
    'select public.set_tenant_catalogue_policy(%L, true)', pg_temp.fx('tenant_a'))),
  '^42501 TENANT_CATALOGUE_POLICY_ADMIN_ONLY',
  'C4 an engineer cannot open the shared base to engineers'
);
select matches(
  pg_temp.ce_run('admin_b', format(
    'select public.set_tenant_catalogue_policy(%L, true)', pg_temp.fx('tenant_a'))),
  '^42501 TENANT_CATALOGUE_POLICY_ADMIN_ONLY',
  'C4 the admin of another tenant cannot either'
);
select matches(
  pg_temp.ce_run('admin_a', format(
    'insert into public.tenant_catalogue_policies (tenant_id, engineers_can_edit_shared) values (%L, true)',
    pg_temp.fx('tenant_a'))),
  '^42501 ',
  'C4 even an admin does not write the table directly'
);
select matches(
  pg_temp.ce_run('admin_a', format(
    'select public.set_tenant_catalogue_policy(%L, null)', pg_temp.fx('tenant_a'))),
  '^22023 TENANT_CATALOGUE_POLICY_REQUIRED',
  'C4 the setting needs a value'
);
select is(
  (select count(*)::integer from public.tenant_catalogue_policies
   where tenant_id in (pg_temp.fx('tenant_a'), pg_temp.fx('tenant_b'))),
  0,
  'C4 no refused call wrote a row'
);
select is(
  pg_temp.ce_run('admin_a', format(
    'select public.set_tenant_catalogue_policy(%L, true)', pg_temp.fx('tenant_a'))),
  'ok 1',
  'C4 the admin of tenant A opens the shared base to its engineers'
);
select is(
  (select row(policy.engineers_can_edit_shared, policy.updated_by)::text
   from public.tenant_catalogue_policies policy where policy.tenant_id = pg_temp.fx('tenant_a')),
  row(true, pg_temp.fx('admin_a'))::text,
  'C4 the setting is stored with its author'
);

-- ---------------------------------------------------------------------------
-- C3, setting on: engineers change the shared base of their tenant, and only theirs.
-- ---------------------------------------------------------------------------
select is(
  pg_temp.ce_run('engineer_2', $$update public.suppliers set city = 'Paris'
    where id in ('ce689000-0000-4000-8000-0000000000a1', 'ce689000-0000-4000-8000-0000000000c1',
                 'ce689000-0000-4000-8000-0000000000d1')$$),
  'ok 3',
  'C3 once allowed, an engineer changes shared suppliers, a colleague''s and the admin''s'
);
select is(
  pg_temp.ce_run('engineer_1', $$update public.products set designation = 'TI689 touché'
    where id = 'ce689000-0000-4000-8000-0000000000a2'$$),
  'ok 1',
  'C3 once allowed, an engineer changes a shared item'
);
select matches(
  pg_temp.ce_run('engineer_1', $$update public.products set unit_price_cents = 9900
    where id = 'ce689000-0000-4000-8000-0000000000a2'$$),
  '^P0001 REFERENCE_PRICE_VALIDATION_REQUIRED',
  'C5 the setting does not open reference prices'
);
select is(
  pg_temp.ce_run('engineer_1', $$delete from public.products where id = 'ce689000-0000-4000-8000-0000000000a3'$$),
  'ok 1',
  'C3 once allowed, an engineer deletes a shared item'
);
select is(
  pg_temp.ce_run('viewer', $$update public.suppliers set city = 'Lille'
    where tenant_id = (select id from ce_fx where key = 'tenant_a')$$),
  'ok 0',
  'C3 the setting gives a viewer nothing'
);
select is(
  (select row(supplier.city)::text from public.suppliers supplier
   where supplier.id = 'ce689000-0000-4000-8000-0000000000b1'),
  row(null::text)::text,
  'C4 tenant B''s supplier was never reached'
);
select is(
  (select count(*)::integer from public.tenant_catalogue_policies where tenant_id = pg_temp.fx('tenant_b')),
  0,
  'C4 tenant B keeps no setting'
);

select is(
  pg_temp.ce_run('admin_a', format(
    'select public.set_tenant_catalogue_policy(%L, false)', pg_temp.fx('tenant_a'))),
  'ok 1',
  'C4 the admin closes the shared base again'
);
select is(
  pg_temp.ce_run('engineer_2', $$update public.suppliers set city = 'Brest'
    where id in ('ce689000-0000-4000-8000-0000000000a1', 'ce689000-0000-4000-8000-0000000000c1')$$),
  'ok 0',
  'C3 and engineers are back to what they added'
);
-- ---------------------------------------------------------------------------
-- C6: a row never changes tenant under a signed-in member, even one holding a write role in both tenants.
-- ---------------------------------------------------------------------------
insert into public.tenant_memberships (id, tenant_id, user_id, role, is_default) values
  ('ce689000-0000-4000-8000-000000000022', pg_temp.fx('tenant_b'), pg_temp.fx('engineer_1'), 'engineer', false),
  ('ce689000-0000-4000-8000-000000000012', pg_temp.fx('tenant_b'), pg_temp.fx('admin_a'), 'admin', false);

select matches(
  pg_temp.ce_run('engineer_1', format(
    'update public.suppliers set tenant_id = %L where id = %L',
    pg_temp.fx('tenant_b'), 'ce689000-0000-4000-8000-0000000000c1')),
  '^42501 CATALOGUE_RECORD_TENANT_FROZEN',
  'C6 an engineer of both tenants cannot move the supplier they added to the other tenant'
);
select matches(
  pg_temp.ce_run('engineer_1', format(
    'update public.products set tenant_id = %L where id = %L',
    pg_temp.fx('tenant_b'), 'ce689000-0000-4000-8000-0000000000c2')),
  '^42501 ',
  'C6 nor the item they added'
);
select matches(
  pg_temp.ce_run('admin_a', format(
    'update public.suppliers set tenant_id = %L where id = %L',
    pg_temp.fx('tenant_b'), 'ce689000-0000-4000-8000-0000000000a1')),
  '^42501 CATALOGUE_RECORD_TENANT_FROZEN',
  'C6 an admin of both tenants cannot move a shared supplier either'
);
select is(
  (select count(*)::integer from public.suppliers supplier
   where supplier.id in ('ce689000-0000-4000-8000-0000000000c1', 'ce689000-0000-4000-8000-0000000000a1')
     and supplier.tenant_id = pg_temp.fx('tenant_a')),
  2,
  'C6 both suppliers are still in tenant A'
);

-- ---------------------------------------------------------------------------
-- C7: validating a draft item (TI-690, draft -> validated) stays an admin act, whoever may update the item.
-- ---------------------------------------------------------------------------
insert into public.supply_types (id, tenant_id, code, name) values
  ('ce689000-0000-4000-8000-0000000000d1', pg_temp.fx('tenant_a'), 'TI689', 'TI689 Type de fourniture');

select is(
  pg_temp.ce_run('engineer_1', $$update public.products
    set catalogue_status = 'draft', product_type = 'Tube', material = 'Acier',
        supply_type_id = 'ce689000-0000-4000-8000-0000000000d1'
    where id = 'ce689000-0000-4000-8000-0000000000c2'$$),
  'ok 1',
  'C7 an engineer puts the item they added back to draft and completes it'
);
select matches(
  pg_temp.ce_run('engineer_1', $$update public.products set catalogue_status = 'validated'
    where id = 'ce689000-0000-4000-8000-0000000000c2'$$),
  '^42501 PRODUCT_VALIDATION_ADMIN_ONLY',
  'C7 an engineer cannot validate the draft they added, even complete'
);
select matches(
  pg_temp.ce_run('admin_a', format(
    'select public.set_tenant_catalogue_policy(%L, true)', pg_temp.fx('tenant_a'))),
  '^ok ',
  'C7 the admin opens the shared base again'
);
select matches(
  pg_temp.ce_run('engineer_2', $$update public.products set catalogue_status = 'validated'
    where id = 'ce689000-0000-4000-8000-0000000000c2'$$),
  '^42501 PRODUCT_VALIDATION_ADMIN_ONLY',
  'C7 nor can an engineer allowed to change the shared base'
);
select is(
  (select product.catalogue_status from public.products product
   where product.id = 'ce689000-0000-4000-8000-0000000000c2'),
  'draft',
  'C7 the item is still a draft'
);
select is(
  pg_temp.ce_run('admin_a', $$update public.products set catalogue_status = 'validated'
    where id = 'ce689000-0000-4000-8000-0000000000c2'$$),
  'ok 1',
  'C7 an admin validates it'
);
select is(
  (select row(product.catalogue_status, product.catalogue_validated_by)::text from public.products product
   where product.id = 'ce689000-0000-4000-8000-0000000000c2'),
  format('(validated,%s)', pg_temp.fx('admin_a')),
  'C7 the validation carries the admin as its author'
);
select is(
  pg_temp.ce_run('engineer_1', $$update public.products set designation = 'TI689 Article ingénieur 1 bis'
    where id = 'ce689000-0000-4000-8000-0000000000c2'$$),
  'ok 1',
  'C7 the engineer still changes the validated item they added'
);

select is(
  pg_temp.ce_run('engineer_1', $$delete from public.suppliers where id = 'ce689000-0000-4000-8000-0000000000c1'$$),
  'ok 1',
  'C3 an engineer deletes the supplier they added'
);


-- TI-711: a batch uses the same article rights as the interactive write. A concurrent or stale
-- batch must leave no partial association and no existing association changed.
select is(
  pg_temp.ce_run('admin_a', format('select public.set_tenant_catalogue_policy(%L, false)', pg_temp.fx('tenant_a'))),
  'ok 1', 'TI-711 closes shared catalogue edits before testing ownership'
);
create function pg_temp.import_catalogue_ref(tenant_key text, product_id uuid, supplier_id uuid)
returns text
language sql
as $$
  select format('select public.import_workbook_supplier_references(%L, %L)',
    pg_temp.fx(tenant_key),
    jsonb_build_array(jsonb_build_object(
      'product_id', product.id, 'product_reference', product.reference,
      'supplier_id', supplier.id, 'supplier_name', supplier.name, 'supplier_sku', '00042'
    )))
  from public.products product cross join public.suppliers supplier
  where product.id = import_catalogue_ref.product_id and supplier.id = import_catalogue_ref.supplier_id;
$$;

select matches(pg_temp.ce_run('viewer', pg_temp.import_catalogue_ref('tenant_a',
  'ce689000-0000-4000-8000-0000000000c2', 'ce689000-0000-4000-8000-0000000000a1')),
  '^42501 ', 'TI-711 a reader cannot call the import RPC');
select matches(pg_temp.ce_run('engineer_2', pg_temp.import_catalogue_ref('tenant_a',
  'ce689000-0000-4000-8000-0000000000c2', 'ce689000-0000-4000-8000-0000000000a1')),
  '^P0001 WORKBOOK_SUPPLIER_REFERENCES_CHANGED', 'TI-711 an engineer cannot write a reference for a colleague’s article');
select matches(pg_temp.ce_run('admin_a', pg_temp.import_catalogue_ref('tenant_b',
  'ce689000-0000-4000-8000-0000000000b2', 'ce689000-0000-4000-8000-0000000000b1')),
  '^42501 ', 'TI-711 membership of a second company does not allow writing into it while it is inactive');
select matches(pg_temp.ce_run('admin_a', pg_temp.import_catalogue_ref('tenant_a',
  'ce689000-0000-4000-8000-0000000000c2', 'ce689000-0000-4000-8000-0000000000b1')),
  '^P0001 WORKBOOK_SUPPLIER_REFERENCES_CHANGED', 'TI-711 a foreign supplier cannot be attached');
select is(pg_temp.ce_run('engineer_1', pg_temp.import_catalogue_ref('tenant_a',
  'ce689000-0000-4000-8000-0000000000c2', 'ce689000-0000-4000-8000-0000000000a1')),
  'ok 1', 'TI-711 an engineer can attach an existing supplier to their own article');
select is((select row(item.supplier_sku, item.is_active, item.reference_needs_review, item.created_by)::text
  from public.supplier_catalog_items item where item.product_id = 'ce689000-0000-4000-8000-0000000000c2'
  and item.supplier_id = 'ce689000-0000-4000-8000-0000000000a1'),
  format('(00042,f,t,%s)', pg_temp.fx('engineer_1')),
  'TI-711 the reference keeps its leading zeros, is pending, inactive and attributed');
select matches(pg_temp.ce_run('engineer_1', pg_temp.import_catalogue_ref('tenant_a',
  'ce689000-0000-4000-8000-0000000000c2', 'ce689000-0000-4000-8000-0000000000a1')),
  '^P0001 WORKBOOK_SUPPLIER_REFERENCES_CHANGED', 'TI-711 a stale write cannot overwrite the existing pair');
select matches(pg_temp.ce_run('engineer_2', $$select public.create_supplier_catalog_price(
  '{"product_id":"ce689000-0000-4000-8000-0000000000c2","supplier_id":"ce689000-0000-4000-8000-0000000000a1",
    "price":{"unit_price_cents":1900}}'::jsonb)$$),
  '^23514 .*supplier_catalog_item_pending_reference_check',
  'TI-711 a manual price without SKU cannot silently verify the pending reference');
select matches(pg_temp.ce_run('engineer_2', $$select public.bulk_create_supplier_prices(
  '[{"product_id":"ce689000-0000-4000-8000-0000000000c2","supplier_id":"ce689000-0000-4000-8000-0000000000a1",
    "unit_price_cents":1900}]'::jsonb)$$),
  '^23514 .*supplier_catalog_item_pending_reference_check',
  'TI-711 a batch of prices cannot silently verify the pending reference either');
select matches(pg_temp.ce_run('engineer_2', $$insert into public.supplier_pricebook
  (tenant_id, supplier_id, product_id, supplier_catalog_item_id, unit, unit_price_cents, currency, valid_from, is_active)
  select item.tenant_id, item.supplier_id, item.product_id, item.id, 'u', 1900, 'EUR', date '2026-11-17', true
  from public.supplier_catalog_items item
  where item.product_id = 'ce689000-0000-4000-8000-0000000000c2'
    and item.supplier_id = 'ce689000-0000-4000-8000-0000000000a1'$$),
  '^23514 .*supplier_catalog_item_pending_reference_check',
  'TI-711 a direct price insert cannot attach or copy an unverified reference');
select is(pg_temp.ce_run('engineer_1', $$select public.save_supplier_catalog_item(
  'ce689000-0000-4000-8000-0000000000c2', 'ce689000-0000-4000-8000-0000000000a1', '00043', null, true)$$),
  'ok 1', 'TI-711 an editor verifies the reference with the usual article form');
select is((select row(item.supplier_sku, item.is_active, item.reference_needs_review)::text
  from public.supplier_catalog_items item where item.product_id = 'ce689000-0000-4000-8000-0000000000c2'
  and item.supplier_id = 'ce689000-0000-4000-8000-0000000000a1'),
  '(00043,t,f)', 'TI-711 explicit verification activates the reference and clears the marker');


select matches(pg_temp.ce_run('admin_a', format($statement$
  select public.import_workbook_supplier_references(%L, (
    select jsonb_agg(jsonb_build_object('product_id', product.id, 'product_reference', product.reference,
      'supplier_id', supplier.id, 'supplier_name', supplier.name, 'supplier_sku', 'ATOMIC-1'))
    from public.products product cross join public.suppliers supplier
    where product.id in ('ce689000-0000-4000-8000-0000000000a2', 'ce689000-0000-4000-8000-0000000000c2')
      and supplier.id = 'ce689000-0000-4000-8000-0000000000a1'
  ))
$statement$, pg_temp.fx('tenant_a'))),
  '^P0001 WORKBOOK_SUPPLIER_REFERENCES_CHANGED', 'TI-711 a conflict with one pair rolls back the complete batch');
select ok(not exists(select 1 from public.supplier_catalog_items item
  where item.product_id = 'ce689000-0000-4000-8000-0000000000a2'
    and item.supplier_id = 'ce689000-0000-4000-8000-0000000000a1'),
  'TI-711 a valid other pair was not saved by a failed batch');
select is(pg_temp.ce_run('admin_a', pg_temp.import_catalogue_ref('tenant_a',
  'ce689000-0000-4000-8000-0000000000a2', 'ce689000-0000-4000-8000-0000000000a1')),
  'ok 1', 'TI-711 the valid pair can be imported on its own');
select is(pg_temp.ce_run('admin_a', $$select public.save_supplier_catalog_item(
  'ce689000-0000-4000-8000-0000000000a2', 'ce689000-0000-4000-8000-0000000000a1', null, null, false)$$),
  'ok 1', 'TI-711 a catalogue editor can reject a pending reference');
select is((select row(item.supplier_sku, item.is_active, item.reference_needs_review)::text
  from public.supplier_catalog_items item where item.product_id = 'ce689000-0000-4000-8000-0000000000a2'
  and item.supplier_id = 'ce689000-0000-4000-8000-0000000000a1'),
  '(,f,f)', 'TI-711 rejection discards the pending SKU so prices cannot reuse it');

create function pg_temp.reference_naming_command(p_tenant text, p_naming jsonb)
returns text language sql as $$
  select format('select public.set_tenant_product_reference_naming(%L, %L::jsonb)', pg_temp.fx(p_tenant), p_naming)
$$;

select is(pg_temp.ce_run('admin_a', pg_temp.reference_naming_command('tenant_a', '{
  "enabled":true,"patterns":{"tube":"TUY-{dimension}","coude":"COU-{dimension}","reduction":"RED-{dimension}","vanne":"VAN-{dimension}"}
}'::jsonb)), 'ok 1', 'an admin saves a reference naming format for the active company');
select is((select product_reference_naming->'patterns'->>'tube' from public.tenant_catalogue_policies
  where tenant_id = pg_temp.fx('tenant_a')), 'TUY-{dimension}', 'the company pattern is stored');
select matches(pg_temp.ce_run('engineer_1', pg_temp.reference_naming_command('tenant_a', '{}'::jsonb)),
  '^42501 ', 'an engineer cannot configure naming');
select matches(pg_temp.ce_run('admin_a', pg_temp.reference_naming_command('tenant_b', '{}'::jsonb)),
  '^42501 ', 'an admin cannot configure the naming of a different company');
select matches(pg_temp.ce_run('admin_a', pg_temp.reference_naming_command('tenant_a', '{
  "enabled":true,"patterns":{"tube":"TUY-{prix}","coude":"COU-{dimension}","reduction":"RED-{dimension}","vanne":"VAN-{dimension}"}
}'::jsonb)), '^22023 ', 'an unknown token is rejected by the database');

-- 20261126230300_catalogue_reference_naming_abbreviations.sql: the company's short codes, and a prefix that
-- starts with a letter.
create function pg_temp.reference_naming_with(p_tube text, p_extra jsonb)
returns jsonb language sql as $$
  select jsonb_build_object('enabled', true, 'patterns', jsonb_build_object(
    'tube', p_tube, 'coude', 'COU-{dimension}', 'reduction', 'RED-{dimension}', 'vanne', 'VAN-{dimension}')) || p_extra
$$;

select is(pg_temp.ce_run('admin_a', pg_temp.reference_naming_command('tenant_a',
  pg_temp.reference_naming_with('TUB-{matiere}-{dimension}', '{"abbreviations":{"multicouche":"MEC","sans_soudure":"SS"}}'::jsonb))),
  'ok 1', 'an admin saves the abbreviations of the company with its formats');
select is((select product_reference_naming->'abbreviations'->>'multicouche' from public.tenant_catalogue_policies
  where tenant_id = pg_temp.fx('tenant_a')), 'MEC', 'the company abbreviation is stored');
select is(pg_temp.ce_run('admin_a', pg_temp.reference_naming_command('tenant_a',
  pg_temp.reference_naming_with('TUB-{dimension}', '{}'::jsonb))),
  'ok 1', 'a naming without abbreviations is still accepted');
select is((select product_reference_naming ? 'abbreviations' from public.tenant_catalogue_policies
  where tenant_id = pg_temp.fx('tenant_a')), false, 'a save without abbreviations replaces the former ones');
select matches(pg_temp.ce_run('admin_a', pg_temp.reference_naming_command('tenant_a',
  pg_temp.reference_naming_with('TUB-{dimension}', '{"abbreviations":{"multicouche":"mec"}}'::jsonb))),
  '^22023 ', 'an abbreviation in lower case is rejected');
select matches(pg_temp.ce_run('admin_a', pg_temp.reference_naming_command('tenant_a',
  pg_temp.reference_naming_with('TUB-{dimension}', '{"abbreviations":{"multicouche":"MEC-1"}}'::jsonb))),
  '^22023 ', 'an abbreviation holding the separator is rejected');
select matches(pg_temp.ce_run('admin_a', pg_temp.reference_naming_command('tenant_a',
  pg_temp.reference_naming_with('TUB-{dimension}', '{"abbreviations":{"multicouche":12}}'::jsonb))),
  '^22023 ', 'an abbreviation that is not a text is rejected');
select matches(pg_temp.ce_run('admin_a', pg_temp.reference_naming_command('tenant_a',
  pg_temp.reference_naming_with('TUB-{dimension}', '{"abbreviations":{"Multi Couche":"MEC"}}'::jsonb))),
  '^22023 ', 'a term that is not a plain key is rejected');
select matches(pg_temp.ce_run('admin_a', pg_temp.reference_naming_command('tenant_a',
  pg_temp.reference_naming_with('TUB-{dimension}', '{"abbreviations":["MEC"]}'::jsonb))),
  '^22023 ', 'abbreviations that are not an object are rejected');
select matches(pg_temp.ce_run('admin_a', pg_temp.reference_naming_command('tenant_a',
  pg_temp.reference_naming_with('TUB-{dimension}', '{"prefixes":{"tube":"TUB"}}'::jsonb))),
  '^22023 ', 'an unknown setting is rejected');
select matches(pg_temp.ce_run('admin_a', pg_temp.reference_naming_command('tenant_a',
  pg_temp.reference_naming_with('{dimension}-TUB', '{}'::jsonb))),
  '^22023 ', 'a format that does not start with its prefix is rejected');
select matches(pg_temp.ce_run('admin_a', pg_temp.reference_naming_command('tenant_a',
  pg_temp.reference_naming_with('001-{dimension}', '{}'::jsonb))),
  '^22023 ', 'a prefix that starts with a digit is rejected');
select is((select product_reference_naming->'patterns'->>'tube' from public.tenant_catalogue_policies
  where tenant_id = pg_temp.fx('tenant_a')), 'TUB-{dimension}', 'a rejected naming leaves the stored one');

-- TI-737/538. A late price failure rolls back earlier rows, including the supplier link.
insert into public.suppliers (id, tenant_id, name) values
  ('ce737000-0000-4000-8000-000000000001', pg_temp.fx('tenant_a'), 'TI737 Comptoir Démo');
insert into public.products (id, tenant_id, reference, designation, material, unit, unit_price_cents) values
  ('ce737000-0000-4000-8000-000000000002', pg_temp.fx('tenant_a'), 'TI737-BASE', 'Article existant', 'Inox', 'ml', 1200);

create function pg_temp.import_catalogue_template(
  p_second_price bigint, p_target_tenant uuid, p_actor text default 'admin_a', p_expected_prices integer default null
) returns text
language plpgsql as $$
declare
  original_product public.products%rowtype;
  product_rows jsonb;
  price_rows jsonb;
begin
  select * into strict original_product from public.products where reference = 'TI737-BASE';
  product_rows := jsonb_build_array(
    jsonb_build_object('id', original_product.id, 'reference', original_product.reference,
      'expected_updated_at', original_product.updated_at, 'designation', 'Article renommé', 'is_new', false,
      'unit', null, 'material', null, 'unit_price_cents', 800),
    jsonb_build_object('id', 'ce737000-0000-4000-8000-000000000003', 'reference', 'TI737-NEW',
      'designation', 'Article créé', 'unit', 'u', 'unit_price_cents', 500, 'is_new', true)
  );
  price_rows := jsonb_build_array(
    jsonb_build_object('supplier_id', 'ce737000-0000-4000-8000-000000000001', 'supplier_name', 'TI737 Comptoir Démo',
      'product_id', 'ce737000-0000-4000-8000-000000000003', 'product_reference', 'TI737-NEW',
      'currency', 'EUR', 'unit', 'u', 'unit_price_cents', p_second_price),
    jsonb_build_object('supplier_id', 'ce737000-0000-4000-8000-000000000001', 'supplier_name', 'TI737 Comptoir Démo',
      'product_id', original_product.id, 'product_reference', original_product.reference,
      'currency', 'EUR', 'unit', 'ml', 'unit_price_cents', 700)
  );
  return pg_temp.ce_run(p_actor, format('select public.apply_product_price_template(%L, %L, %L, %L)',
    product_rows, price_rows, p_target_tenant, p_expected_prices));
end;
$$;

select is(pg_temp.import_catalogue_template(600, pg_temp.fx('tenant_a'), 'engineer_1'),
  '42501 TEMPLATE_PRODUCT_EDIT_FORBIDDEN', 'an engineer without shared edit permission receives an authorization failure');
select is(pg_temp.import_catalogue_template(600, pg_temp.fx('tenant_a'), 'admin_a', 1),
  'P0001 TEMPLATE_REFERENCE_LOST', 'a change to the previewed number of tariffs cancels the write');
select is((select count(*) from public.supplier_pricebook
  where supplier_id = 'ce737000-0000-4000-8000-000000000001'), 0::bigint,
  'a mismatch with the preview leaves no supplier price');

select matches(pg_temp.import_catalogue_template(2147483648, pg_temp.fx('tenant_a')), '^22003 ',
  'the second supplier price fails after the first was processed');
select is((select designation from public.products where reference = 'TI737-BASE'), 'Article existant',
  'a price failure rolls back changes to the existing product');
select is((select count(*) from public.products where reference = 'TI737-NEW'), 0::bigint,
  'a price failure rolls back product creation');
select is((select count(*) from public.supplier_catalog_items
  where supplier_id = 'ce737000-0000-4000-8000-000000000001'), 0::bigint,
  'a price failure rolls back the earlier supplier catalogue item');
select is((select count(*) from public.supplier_pricebook
  where supplier_id = 'ce737000-0000-4000-8000-000000000001'), 0::bigint,
  'a price failure rolls back the earlier supplier price');
select matches(pg_temp.import_catalogue_template(600, pg_temp.fx('tenant_b')), '^42501 ',
  'the same import is refused outside the active company');
select is(pg_temp.import_catalogue_template(600, pg_temp.fx('tenant_a'), 'admin_a', 2), 'ok 1',
  'the corrected file updates, creates and imports prices together');
select is((select designation from public.products where reference = 'TI737-BASE'), 'Article renommé',
  'the update is recorded when the whole import succeeds');
select is((select material from public.products where reference = 'TI737-BASE'), 'Inox',
  'a blank material preserves the existing value');
select is((select unit from public.products where reference = 'TI737-BASE'), 'ml',
  'a blank unit preserves the existing value');
select is((select unit_price_cents from public.products where reference = 'TI737-BASE'), 1200,
  'an incoming price proposal leaves the existing reference price in place');
select is((select unit_price_cents from public.supplier_pricebook
  where supplier_id = 'ce737000-0000-4000-8000-000000000001'
    and product_id = 'ce737000-0000-4000-8000-000000000003'), 600,
  'the supplier price is recorded against the product created by the same import');

select is(pg_temp.ce_run('admin_a', format($statement$
  select public.apply_product_price_template('[]', '[]', %L, 0, (
    select jsonb_agg(to_jsonb(price)) from public.supplier_pricebook price
    where price.supplier_id = 'ce737000-0000-4000-8000-000000000001'
  ))
$statement$, pg_temp.fx('tenant_a'))), 'ok 1', 'a retained tariff matching the preview can be locked and confirmed');

select is(pg_temp.ce_run('admin_a', format($statement$
  select public.apply_product_price_template('[]', '[]', %L, 0, (
    select jsonb_agg(to_jsonb(price) || jsonb_build_object('unit_price_cents', 1)) from public.supplier_pricebook price
    where price.supplier_id = 'ce737000-0000-4000-8000-000000000001'
  ))
$statement$, pg_temp.fx('tenant_a'))), 'P0001 TEMPLATE_REFERENCE_LOST',
  'an edited retained tariff invalidates the preview even when no new tariff was expected');

select * from finish();
rollback;
