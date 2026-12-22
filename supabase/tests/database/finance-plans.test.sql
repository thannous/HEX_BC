begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select plan(45);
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
select throws_ok($$ select * from public.save_finance_plan(pg_temp.f(10),pg_temp.f(1),pg_temp.sheet()) $$,
 '42501', null, 'director may not create even if admin elsewhere');
select throws_ok($$ select * from public.save_finance_plan(pg_temp.f(10),pg_temp.f(4),pg_temp.sheet()) $$,
 '42501', null, 'viewer may not submit');
select throws_ok($$ select * from public.save_finance_plan(pg_temp.f(10),pg_temp.f(2),'{}') $$,
 '23514', null, 'malformed worksheet refused');
select set_config('test.previous_revision', (select saved_revision::text from public.save_finance_plan(pg_temp.f(10),pg_temp.f(2),pg_temp.sheet())),true);
select is_empty($$select * from public.save_finance_plan(pg_temp.f(10),pg_temp.f(2),pg_temp.sheet())$$, 'conflicting create');
set local role authenticated;
select pg_temp.sign_in(1);
select is_empty('select * from public.finance_plans','director cannot read');
select pg_temp.sign_in(2);
select is((select updated_by from public.finance_plans),pg_temp.f(2),'admin created the plan');
select throws_ok($$update public.finance_plans set plan='{}'$$,'42501',null,'direct writes refused even for admins');
set local role service_role;
select throws_ok($$select * from public.save_finance_plan(pg_temp.f(10),pg_temp.f(1),pg_temp.sheet(),current_setting('test.previous_revision')::uuid)$$,
 '42501', null, 'director cannot overwrite even with a valid revision');
select * from public.save_finance_plan(pg_temp.f(10),pg_temp.f(2),pg_temp.sheet(),current_setting('test.previous_revision')::uuid);
select is_empty($$select * from public.save_finance_plan(pg_temp.f(10),pg_temp.f(2),pg_temp.sheet(),current_setting('test.previous_revision')::uuid)$$, 'stale update rejected');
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
reset role;
-- No numbering until the company enables its nomenclature.
update public.finance_plans set plan=jsonb_set(plan,'{invoices}','[{"id":"a","state":"issued"}]') where tenant_id=pg_temp.f(10);
select is((select document_numbers from public.finance_plans where tenant_id=pg_temp.f(10)), '{}'::jsonb, 'manual mode');
insert into private.document_naming(tenant_id,issuer,options,updated_by)
  values (pg_temp.f(10),'XYZ','{}',pg_temp.f(2));
update public.finance_plans set plan=jsonb_set(plan,'{invoices}','[{"id":"a","state":"issued"},{"id":"b","state":"draft"}]') where tenant_id=pg_temp.f(10);
select is((select document_numbers->'a' from public.finance_plans where tenant_id=pg_temp.f(10)), null::jsonb, 'no renumbering of existing documents');
select is((select document_numbers#>>'{b,SIT}' from public.finance_plans where tenant_id=pg_temp.f(10)),
  'XYZ-SIT-'||to_char(now() at time zone 'Europe/Paris','YYMM')||'-1','situation takes the first number');
select set_config('test.numbers',(select document_numbers::text from public.finance_plans where tenant_id=pg_temp.f(10)),true);
update public.finance_plans set plan=jsonb_set(plan,'{invoices,1,state}','"issued"') where tenant_id=pg_temp.f(10);
select is((select document_numbers#>>'{b,SIT}' from public.finance_plans where tenant_id=pg_temp.f(10)),
  current_setting('test.numbers')::jsonb#>>'{b,SIT}','situation number retained');
select is((select document_numbers#>>'{b,FAC}' from public.finance_plans where tenant_id=pg_temp.f(10)),
  'XYZ-FAC-'||to_char(now() at time zone 'Europe/Paris','YYMM')||'-1','separate invoice number');
update public.finance_plans set plan=jsonb_set(plan,'{credits}','[{"id":"c","invoiceId":"b"}]') where tenant_id=pg_temp.f(10);
update public.finance_plans set plan=plan where tenant_id=pg_temp.f(10);
select is((select document_numbers#>>'{c,AVO}' from public.finance_plans where tenant_id=pg_temp.f(10)),
  'XYZ-AVO-'||to_char(now() at time zone 'Europe/Paris','YYMM')||'-1','linked credit');
select throws_ok($$update public.finance_plans set plan=jsonb_set(plan,'{invoices,1,state}','"draft"') where tenant_id=pg_temp.f(10)$$, '22023','FINANCE_DOCUMENT_FROZEN','cannot unissue');
select throws_ok($$update public.finance_plans set plan=jsonb_set(plan,'{credits,0,invoiceId}','"a"') where tenant_id=pg_temp.f(10)$$, '22023','FINANCE_DOCUMENT_FROZEN','cannot move credit');
set local role service_role;
select is_empty($$select * from public.save_finance_plan(pg_temp.f(10),pg_temp.f(2),
  jsonb_set(pg_temp.sheet(),'{invoices}','[{"id":"d","state":"draft"}]'))$$,'conflicting initial creation');
reset role;
select is((select sum(last_number) from private.document_counters where tenant_id=pg_temp.f(10)),3::bigint,'no wasted numbers or DEV/COM changes');
select pg_temp.sign_in(2);
insert into public.estimate_projects(id,tenant_id,user_id,name,client_name,reference)
values(pg_temp.f(20),pg_temp.f(10),pg_temp.f(2),'Verger','Acacia','PL-123');
insert into private.document_codes(tenant_id,kind,entity_id,code)
values(pg_temp.f(10),'project',pg_temp.f(20),'VRG');
select * from public.save_finance_plan(pg_temp.f(10),pg_temp.f(2),
  jsonb_set(jsonb_set(pg_temp.sheet(),'{jobs}',jsonb_build_array(jsonb_build_object('id','j','projectId',pg_temp.f(20)))),
    '{invoices}','[{"id":"e","state":"issued","jobId":"j"}]'),
  (select revision from public.finance_plans where tenant_id=pg_temp.f(10)));
select is((select document_numbers#>>'{e,project}' from public.finance_plans where tenant_id=pg_temp.f(10)),'VRG','configured short code through the RPC');
select is((select document_numbers#>>'{e,customer}' from public.finance_plans where tenant_id=pg_temp.f(10)),'ACACIA','customer name fallback');
select throws_ok($$update public.finance_plans set plan=jsonb_set(plan,'{jobs,0,projectId}',to_jsonb(pg_temp.f(21))) where tenant_id=pg_temp.f(10)$$, '22023','FINANCE_PROJECT_INVALID','no silent reassignment');
select throws_ok($$update public.finance_plans set plan=jsonb_set(plan,'{jobs}',jsonb_build_array(jsonb_build_object('id','k','projectId',pg_temp.f(21)))) where tenant_id=pg_temp.f(10)$$, '22023','FINANCE_PROJECT_INVALID','unknown project refused');
update private.document_codes set code='NOUVEAU' where tenant_id=pg_temp.f(10) and entity_id=pg_temp.f(20);
update public.finance_plans set plan=jsonb_set(plan,'{credits}','[{"id":"f","invoiceId":"e"}]') where tenant_id=pg_temp.f(10);
select is((select document_numbers#>>'{f,project}' from public.finance_plans where tenant_id=pg_temp.f(10)),'VRG','credit retains the original invoice code after recoding');
set local role authenticated;
select pg_temp.sign_in(2);
select ok((public.read_document_naming(pg_temp.f(10))->'counters') ?& array['SIT','FAC','AVO'], 'company admin sees finance counters');
select pg_temp.sign_in(4);
select set_config('request.jwt.claims', jsonb_build_object('role','authenticated','sub',pg_temp.f(4),'app_metadata',jsonb_build_object('role','admin'))::text,true);
select is(public.read_document_naming(pg_temp.f(10))->'counters','{"DEV":1}'::jsonb,'global badge retains DEV but cannot disclose finance counters');
reset role;
-- Switching company moves Finance with it. Member 1 administers both companies
-- for the time of the check, so the role alone cannot explain a refusal.
update public.tenant_memberships set is_default=false where user_id=pg_temp.f(1) and tenant_id=pg_temp.f(10);
update public.tenant_memberships set is_default=true where user_id=pg_temp.f(1) and tenant_id=pg_temp.f(11);
update public.tenant_memberships set role='admin' where user_id=pg_temp.f(1) and tenant_id=pg_temp.f(10);
-- Joined after sign-up, as in real life: without a default company the oldest membership is the active one, and this
-- transaction would otherwise give both the same date (#1528).
insert into public.tenant_memberships(tenant_id,user_id,role,is_default,created_at)
  values (pg_temp.f(11),pg_temp.f(2),'admin',false,now()+interval '1 minute');
set local role service_role;
select isnt_empty($$select * from public.save_finance_plan(pg_temp.f(11),pg_temp.f(1),pg_temp.sheet())$$,
  'after switching, the admin of the active company creates its worksheet');
select throws_ok($$select * from public.save_finance_plan(pg_temp.f(10),pg_temp.f(1),pg_temp.sheet())$$,
  '42501', null, 'after switching, an admin of the company left behind cannot submit there');
select throws_ok($$select * from public.save_finance_plan(pg_temp.f(11),pg_temp.f(2),pg_temp.sheet())$$,
  '42501', null, 'an admin of both companies cannot submit outside the active one');
set local role authenticated;
select pg_temp.sign_in(1);
select results_eq('select tenant_id from public.finance_plans', array[pg_temp.f(11)],
  'after switching, an admin of both companies reads the new active one only');
select pg_temp.sign_in(2);
select results_eq('select tenant_id from public.finance_plans', array[pg_temp.f(10)],
  'an admin of both companies reads the active one only');
reset role;
update public.tenant_memberships set role='director' where user_id=pg_temp.f(1) and tenant_id=pg_temp.f(10);
update public.tenant_memberships set is_default=false where user_id=pg_temp.f(1) and tenant_id=pg_temp.f(11);
update public.tenant_memberships set is_default=true where user_id=pg_temp.f(1) and tenant_id=pg_temp.f(10);
set local role authenticated;
select pg_temp.sign_in(1);
select is_empty('select * from public.finance_plans','switching back to the company where the member is a director closes Finance');
reset role;
-- A suspended company is nobody's active company: its worksheet closes for its own admin,
-- who falls back on the company created at sign-up, where no worksheet exists.
update public.tenants set is_active=false where id=pg_temp.f(10);
set local role service_role;
select throws_ok($$select * from public.save_finance_plan(pg_temp.f(10),pg_temp.f(2),pg_temp.sheet())$$,
  '42501', null, 'a suspended company refuses its admin''s submission');
set local role authenticated;
select pg_temp.sign_in(2);
select is_empty('select tenant_id from public.finance_plans',
  'the worksheet of a suspended company is no longer readable by its admin');
reset role;
select * from finish();
rollback;
