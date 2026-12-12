begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select plan(16);
create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('9af98100-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.sign_in(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.f(n)::text, true);
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.f(n))::text, true);
$$;
create function pg_temp.sheet() returns jsonb language sql immutable as $$
  select '{"version":1,"company":{},"jobs":[],"flows":[],"invoices":[],"guarantees":[]}'::jsonb
$$;
select table_privs_are('public','finance_plans','anon',array[]::text[],'anonymous users have no access');
select ok(not has_column_privilege('authenticated','public.finance_plans','revision','UPDATE'),'revision is database owned');
select ok(not has_table_privilege('authenticated','public.finance_plans','DELETE'),'no client deletes');
insert into auth.users(id, email, raw_user_meta_data)
select pg_temp.f(n), 'finance-' || n || '@example.test', '{}'::jsonb from generate_series(1,4) as n;
update public.tenant_memberships set is_default = false where user_id::text like '9af98100-%';
insert into public.tenants(id,name,slug) values
  (pg_temp.f(10),'Atelier','finance-atelier'),(pg_temp.f(11),'Atelier bis','finance-bis');
insert into public.tenant_memberships(tenant_id,user_id,role,is_default) values
  (pg_temp.f(10),pg_temp.f(1),'director',true),(pg_temp.f(10),pg_temp.f(2),'admin',true),
  (pg_temp.f(10),pg_temp.f(3),'engineer',true),(pg_temp.f(10),pg_temp.f(4),'viewer',true),
  (pg_temp.f(11),pg_temp.f(1),'admin',false);
select ok(not has_function_privilege('authenticated','public.save_finance_plan(uuid,uuid,jsonb,uuid)','EXECUTE'),'no direct API writes');
set local role service_role;
select throws_ok($$ select * from public.save_finance_plan(pg_temp.f(11),pg_temp.f(1),pg_temp.sheet()) $$,
 '42501', null, 'cannot use another membership');
select throws_ok($$ select * from public.save_finance_plan(pg_temp.f(10),pg_temp.f(3),pg_temp.sheet()) $$,
 '42501', null, 'engineer may not submit');
select throws_ok($$ select * from public.save_finance_plan(pg_temp.f(10),pg_temp.f(1),'{}') $$,
 '23514', null, 'malformed worksheet refused');
select set_config('test.previous_revision', (select saved_revision::text from public.save_finance_plan(pg_temp.f(10),pg_temp.f(1),pg_temp.sheet())),true);
select is_empty($$select * from public.save_finance_plan(pg_temp.f(10),pg_temp.f(1),pg_temp.sheet())$$, 'conflicting create');
set local role authenticated;
select pg_temp.sign_in(1);
select is((select updated_by from public.finance_plans),pg_temp.f(1),'director created the plan');
select throws_ok($$update public.finance_plans set plan='{}'$$,'42501',null,'direct writes refused even for directors');
set local role service_role;
select * from public.save_finance_plan(pg_temp.f(10),pg_temp.f(2),pg_temp.sheet(),current_setting('test.previous_revision')::uuid);
select is_empty($$select * from public.save_finance_plan(pg_temp.f(10),pg_temp.f(1),pg_temp.sheet(),current_setting('test.previous_revision')::uuid)$$, 'stale update rejected');
set local role authenticated;
select pg_temp.sign_in(2);
select is((select updated_by from public.finance_plans),pg_temp.f(2),'admin saved');
select isnt((select revision::text from public.finance_plans),current_setting('test.previous_revision'),'revision changes');
select pg_temp.sign_in(3);
select is_empty('select * from public.finance_plans','engineer cannot read');
select pg_temp.sign_in(4);
select is_empty('select * from public.finance_plans','viewer cannot read');
select set_config('request.jwt.claims', jsonb_build_object('role','authenticated','sub',pg_temp.f(4),'app_metadata',jsonb_build_object('role','admin'))::text,true);
select is_empty('select * from public.finance_plans','global badge cannot elevate a viewer');
select * from finish();
rollback;
