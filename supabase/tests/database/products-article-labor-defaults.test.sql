-- Kits built from articles, lot 0 (20261209233000): an article carries its laying values, hours per unit at engine 3
-- precision, a labour role of its own company, a default K FO and K MO; null means « not filled in ».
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
  ('00000000-0000-0000-0000-000000000000', '72200000-0000-4000-8000-000000000001',
   'authenticated', 'authenticated', 'article-pose-a@example.test',
   crypt('test-password', gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', ''),
  ('00000000-0000-0000-0000-000000000000', '72200000-0000-4000-8000-000000000002',
   'authenticated', 'authenticated', 'article-pose-b@example.test',
   crypt('test-password', gen_salt('bf')), now(),
   '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', '');

select set_config('test.tenant_a', (select tenant_id::text from public.tenant_memberships
  where user_id = '72200000-0000-4000-8000-000000000001' limit 1), true);
select set_config('test.tenant_b', (select tenant_id::text from public.tenant_memberships
  where user_id = '72200000-0000-4000-8000-000000000002' limit 1), true);
update public.tenant_memberships set role = 'admin', is_default = true
where user_id = '72200000-0000-4000-8000-000000000001';
insert into public.tenant_memberships (tenant_id, user_id, role, is_default)
values (current_setting('test.tenant_b')::uuid, '72200000-0000-4000-8000-000000000001', 'engineer', false);

create function pg_temp.activate(p_user uuid)
returns void language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
end;
$$;

insert into public.labor_roles (id, tenant_id, user_id, name, hourly_rate_cents) values
  ('72200000-0000-4000-8000-000000000401', current_setting('test.tenant_a')::uuid,
   '72200000-0000-4000-8000-000000000001', 'Monteur fictif', 5200),
  ('72200000-0000-4000-8000-000000000402', current_setting('test.tenant_b')::uuid,
   '72200000-0000-4000-8000-000000000002', 'Plombier fictif', 4800);

insert into public.products (id, tenant_id, designation, unit, unit_price_cents) values
  ('72200000-0000-4000-8000-000000000101', current_setting('test.tenant_a')::uuid, 'Coude fictif DN20', 'u', 420);

-- Schema.
select col_type_is('public', 'products', 'labor_hours_per_unit', 'numeric(12,4)',
  'hours per unit at the precision of an engine 3 line');
select col_type_is('public', 'products', 'default_k_fo', 'numeric(15,6)', 'K FO at the precision of an ouvrage line');
select col_type_is('public', 'products', 'default_k_mo', 'numeric(12,3)', 'K MO at the precision of an ouvrage line');
select col_is_null('public', 'products', 'labor_hours_per_unit', 'the laying time may be left unfilled');
select col_is_null('public', 'products', 'labor_role_id', 'the labour role may be left unfilled');
select col_is_null('public', 'products', 'default_k_fo', 'the K FO may be left unfilled');
select col_is_null('public', 'products', 'default_k_mo', 'the K MO may be left unfilled');
select col_is_fk('public', 'products', array['labor_role_id', 'tenant_id'],
  'the labour role is referenced with the article''s company');
select is((select confdeltype from pg_constraint where conname = 'products_labor_role_tenant_fkey'),
  'n'::"char", 'a deleted role leaves its articles without role');
select has_index('public', 'products', 'products_labor_role_id_idx', 'articles are found by labour role');

select is((select row(labor_hours_per_unit, labor_role_id, default_k_fo, default_k_mo)::text from public.products
  where id = '72200000-0000-4000-8000-000000000101'), '(,,,)', 'an existing article has nothing filled in');

-- The write path, as the member of two companies (company A active).
set local role authenticated;
do $$ begin perform pg_temp.activate('72200000-0000-4000-8000-000000000001'); end $$;

select lives_ok($$update public.products set labor_hours_per_unit = 0.0125, default_k_fo = 1.123456,
  default_k_mo = 1.15, labor_role_id = '72200000-0000-4000-8000-000000000401'
  where id = '72200000-0000-4000-8000-000000000101'$$, 'the article takes its laying values and a role of its company');
select is((select row(labor_hours_per_unit, labor_role_id, default_k_fo, default_k_mo)::text from public.products
  where id = '72200000-0000-4000-8000-000000000101'),
  '(0.0125,72200000-0000-4000-8000-000000000401,1.123456,1.150)', 'they are kept as written, per unit');

select throws_ok($$update public.products set labor_role_id = '72200000-0000-4000-8000-000000000402'
  where id = '72200000-0000-4000-8000-000000000101'$$, '23503', null,
  'a labour role of another company is refused, even to a member of both');
select throws_ok($$update public.products set labor_hours_per_unit = -0.5
  where id = '72200000-0000-4000-8000-000000000101'$$, '23514', null, 'a negative laying time is refused');
select throws_ok($$update public.products set default_k_fo = -1
  where id = '72200000-0000-4000-8000-000000000101'$$, '23514', null, 'a negative K FO is refused');
select throws_ok($$update public.products set default_k_mo = -1
  where id = '72200000-0000-4000-8000-000000000101'$$, '23514', null, 'a negative K MO is refused');

select lives_ok($$update public.products set labor_hours_per_unit = null, default_k_fo = null, default_k_mo = null
  where id = '72200000-0000-4000-8000-000000000101'$$, 'a value goes back to « not filled in »');

-- A deleted role leaves the article without role, in its company.
reset role;
delete from public.labor_roles where id = '72200000-0000-4000-8000-000000000401';
select is((select row(labor_role_id, tenant_id = current_setting('test.tenant_a')::uuid)::text from public.products
  where id = '72200000-0000-4000-8000-000000000101'), '(,t)', 'the article loses its role and keeps its company');

select * from finish();
rollback;
