-- Lot 9: an administrator forgets the costing workbook code an article was imported under
-- (products.workbook_source_reference := null), through the ordinary product update. The API refuses it to every
-- other role (src/lib/catalogue/product-writes.ts); here, what the database itself refuses under the catalogue's
-- update policy (20261112004040_catalogue_engineer_rights.sql). No migration: the policy is the one every product
-- update goes through.
--
-- Failure modes:
--   W1 a viewer or a director of the company clears the code;
--   W2 an engineer clears the code of an article of the shared base while their administrator kept it closed;
--   W3 an administrator of another company clears it;
--   W4 the administrator of the company cannot clear it, or clearing it changes anything else.
--   W5 (documented, closed by the API) a member of two companies, administrator of the active one and engineer of
--      another whose shared base is open: the policy checks the role in the article's company, not the active one,
--      so the database alone lets them clear that company's code. updateProduct names the active company on every
--      read and write (route tests), so the API answers 404 there.
-- Every statement runs through pg_temp.wf_run (role and JWT subject switched in a sub-block). Fixtures rolled back.

begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

-- Identities: 1 admin owner of tenant A, 2 engineer, 3 viewer, 4 director of tenant A, 5 admin owner of tenant B.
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
    ('cf909000-0000-4000-8000-000000000001'::uuid, 'workbook-code-admin-a@example.test'),
    ('cf909000-0000-4000-8000-000000000002'::uuid, 'workbook-code-engineer-a@example.test'),
    ('cf909000-0000-4000-8000-000000000003'::uuid, 'workbook-code-viewer-a@example.test'),
    ('cf909000-0000-4000-8000-000000000004'::uuid, 'workbook-code-director-a@example.test'),
    ('cf909000-0000-4000-8000-000000000005'::uuid, 'workbook-code-admin-b@example.test')
) as fixture(id, email);

create temporary table wf_fx (key text primary key, id uuid not null) on commit drop;
grant select on wf_fx to authenticated;

insert into wf_fx (key, id)
select case membership.user_id
    when 'cf909000-0000-4000-8000-000000000001' then 'tenant_a'
    else 'tenant_b'
  end,
  membership.tenant_id
from public.tenant_memberships membership
where membership.user_id in ('cf909000-0000-4000-8000-000000000001', 'cf909000-0000-4000-8000-000000000005')
  and membership.is_default
  and membership.role = 'admin';

insert into wf_fx (key, id) values
  ('admin_a', 'cf909000-0000-4000-8000-000000000001'),
  ('engineer', 'cf909000-0000-4000-8000-000000000002'),
  ('viewer', 'cf909000-0000-4000-8000-000000000003'),
  ('director', 'cf909000-0000-4000-8000-000000000004'),
  ('admin_b', 'cf909000-0000-4000-8000-000000000005'),
  ('article', 'cf909000-0000-4000-8000-0000000000a1');

create function pg_temp.fx(p_key text)
returns uuid
language sql
stable
as $$
  select id from wf_fx where key = p_key
$$;

select is(
  (select count(*)::integer from wf_fx where key in ('tenant_a', 'tenant_b')),
  2,
  'fixture: owners 1 and 5 each administer their own personal tenant'
);

delete from public.tenant_memberships
where user_id in (pg_temp.fx('engineer'), pg_temp.fx('viewer'), pg_temp.fx('director'));

insert into public.tenant_memberships (id, tenant_id, user_id, role, is_default)
select fixture.id, pg_temp.fx('tenant_a'), pg_temp.fx(fixture.user_key), fixture.role, true
from (
  values
    ('cf909000-0000-4000-8000-000000000021'::uuid, 'engineer', 'engineer'::public.tenant_role),
    ('cf909000-0000-4000-8000-000000000031'::uuid, 'viewer', 'viewer'::public.tenant_role),
    ('cf909000-0000-4000-8000-000000000041'::uuid, 'director', 'director'::public.tenant_role)
) as fixture(id, user_key, role);

-- Runs one statement as a signed-in member. Returns « ok <rows> » or « <sqlstate> <message> ».
create function pg_temp.wf_run(p_user_key text, p_sql text)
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

-- An article of the shared base (no author), imported as « A-12 » and renamed since.
insert into public.products (id, tenant_id, reference, workbook_source_reference, designation, unit, unit_price_cents)
values (pg_temp.fx('article'), pg_temp.fx('tenant_a'), 'PLB-0012', 'A-12', 'Lot 9 Tube cuivre 12 fictif', 'ml', 420);

create function pg_temp.forget()
returns text
language sql
as $$
  select format('update public.products set workbook_source_reference = null where id = %L', pg_temp.fx('article'))
$$;

create function pg_temp.code()
returns text
language sql
stable
as $$
  select workbook_source_reference from public.products where id = pg_temp.fx('article')
$$;

select is(pg_temp.wf_run('viewer', pg_temp.forget()), 'ok 0', 'W1 a viewer clears nothing');
select is(pg_temp.wf_run('director', pg_temp.forget()), 'ok 0', 'W1 a director clears nothing');
select is(pg_temp.wf_run('engineer', pg_temp.forget()), 'ok 0', 'W2 an engineer clears nothing on the closed shared base');
select is(pg_temp.wf_run('admin_b', pg_temp.forget()), 'ok 0', 'W3 an administrator of another company clears nothing');
select is(pg_temp.code(), 'A-12', 'W1-W3 the code is still held');

select is(pg_temp.wf_run('admin_a', pg_temp.forget()), 'ok 1', 'W4 the administrator of the company clears the code');
select is(pg_temp.code(), null, 'W4 the code is forgotten');
select results_eq(
  format('select reference, designation, unit, unit_price_cents from public.products where id = %L', pg_temp.fx('article')),
  $$values ('PLB-0012'::text, 'Lot 9 Tube cuivre 12 fictif'::text, 'ml'::text, 420)$$,
  'W4 nothing else of the article changes'
);

-- W5: admin_a also becomes an engineer of tenant B (not their default company), and B opens its shared base.
insert into public.tenant_memberships (id, tenant_id, user_id, role, is_default) values
  ('cf909000-0000-4000-8000-000000000012', pg_temp.fx('tenant_b'), pg_temp.fx('admin_a'), 'engineer', false);
insert into public.tenant_catalogue_policies (tenant_id, engineers_can_edit_shared) values (pg_temp.fx('tenant_b'), true)
  on conflict (tenant_id) do update set engineers_can_edit_shared = true;
insert into wf_fx (key, id) values ('article_b', 'cf909000-0000-4000-8000-0000000000b1');
insert into public.products (id, tenant_id, reference, workbook_source_reference, designation, unit, unit_price_cents)
values (pg_temp.fx('article_b'), pg_temp.fx('tenant_b'), 'PLB-0044', 'B-44', 'Lot 9 Tube cuivre 14 fictif', 'ml', 510);

select is(
  pg_temp.wf_run('admin_a', format('select 1 where public.current_tenant_id() = %L', pg_temp.fx('tenant_a'))),
  'ok 1',
  'W5 fixture: tenant A stays the active company of admin_a'
);
select is(
  pg_temp.wf_run('admin_a', format(
    'update public.products set workbook_source_reference = null where id = %L and tenant_id = %L',
    pg_temp.fx('article_b'), pg_temp.fx('tenant_a'))),
  'ok 0',
  'W5 the active company filter updateProduct adds writes nothing there'
);
select is(
  pg_temp.wf_run('admin_a', format('update public.products set workbook_source_reference = null where id = %L', pg_temp.fx('article_b'))),
  'ok 1',
  'W5 the policy alone lets a writer of company B clear its code from company A: the API must name the active company'
);

select is((select workbook_source_reference from public.products where id = pg_temp.fx('article_b')), null,
  'W5 (documented) the code of company B is cleared by the unfiltered statement');

select * from finish();
rollback;
