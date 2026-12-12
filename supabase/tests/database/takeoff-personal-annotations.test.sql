-- Fictional, isolated sheet. The server binds a different member on each request.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();
select ok(not has_function_privilege(role_name, fn, 'EXECUTE'), role_name || ' cannot impersonate an author via ' || fn)
  from unnest(array['public.takeoff_personal_plan_annotations(uuid,uuid,uuid,jsonb,boolean,integer,jsonb)',
    'private.personal_plan_annotations(uuid,uuid,uuid,jsonb,boolean,integer,jsonb)']) fn
  cross join unnest(array['authenticated','anon']) role_name;
select table_privs_are('private', 'takeoff_plan_annotations', member_role, array[]::text[], 'no direct access for ' || member_role)
  from unnest(array['authenticated','anon','service_role']) member_role;
create function pg_temp.f(n integer) returns uuid language sql immutable as $$
  select ('cab00000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
insert into auth.users (id, email, raw_user_meta_data, email_confirmed_at)
select pg_temp.f(n), 'annotations-' || n || '@example.test', '{}'::jsonb, now() from generate_series(1, 4) as n;
update public.tenant_memberships set is_default = false where user_id::text like 'cab00000-%';
insert into public.tenants (id,name,slug) values (pg_temp.f(10),'Annotations (fictif)','test-annotations');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default) values
  (pg_temp.f(10), pg_temp.f(1), 'engineer', true),
  (pg_temp.f(10), pg_temp.f(2), 'admin', true),
  (pg_temp.f(10), pg_temp.f(3), 'director', true);
insert into public.feature_flags (tenant_id,flag_key,enabled) values (pg_temp.f(10),'TAKEOFF_MODULE_ENABLED',true)
  on conflict (tenant_id,flag_key) do update set enabled = true;
insert into public.estimate_projects (id,tenant_id,user_id,name) values (pg_temp.f(20),pg_temp.f(10),pg_temp.f(1),'Fictive');
insert into public.plan_sets (id,tenant_id,project_id,name) values (pg_temp.f(40),pg_temp.f(10),pg_temp.f(20),'Plans');
insert into public.plan_files (id,tenant_id,plan_set_id,file_name,file_path,file_type,file_size_bytes,page_count)
  values (pg_temp.f(100),pg_temp.f(10),pg_temp.f(40),'plan.pdf',
    concat_ws('/',pg_temp.f(10),pg_temp.f(40),pg_temp.f(100),'plan.pdf'),'application/pdf',8,2);
set local session_replication_role = replica;
insert into public.takeoff_item_answers (id, tenant_id, project_id, job_id, list_revision_id, item_id, plan_file_id,
  plan_logical_id, plan_generation, plan_content_sha256, outcome, searched_pages, unreadable_pages, reasons, reason_code,
  observation_count, contribution_count, reading_revision, content_sha256)
values (pg_temp.f(1001), pg_temp.f(10), pg_temp.f(20), pg_temp.f(1002), pg_temp.f(1003), pg_temp.f(1004), pg_temp.f(100),
  pg_temp.f(100), '1', repeat('a',64), 'not_found', '{2}', '{}',
  '[{"code":"NOT_FOUND","by":"model","text":"Fictif","chunk_id":null}]', 'NOT_FOUND',0,0,1,repeat('c',64));
set local session_replication_role = origin;
create function pg_temp.sheet(member_id integer, seen integer default null, marks jsonb default null, page integer default 1,
  digest text default repeat('a',64)) returns jsonb language sql as $$
  select public.takeoff_personal_plan_annotations(pg_temp.f(10),pg_temp.f(member_id),pg_temp.f(20),
    jsonb_build_object('plan',pg_temp.f(100),'file',pg_temp.f(100),'generation','1','digest',digest,'page',page),false,seen,marks)
$$;
set local role service_role;
select is(pg_temp.sheet(1)->>'revision','0','fresh page');
select is(pg_temp.sheet(1,0,'[{"kind":"ink"}]')->>'revision','1','writes on own page');
select is(pg_temp.sheet(1,0,'[{"kind":"ink"}]')->>'revision','1','lost reply, safe retry');
select is(pg_temp.sheet(2)->'marks','[]'::jsonb,'even an admin sees only their own notes');
select is(pg_temp.sheet(1,null,null,2)->'marks','[]'::jsonb,'page isolation');
select is(pg_temp.sheet(3)->>'editable','false','director read only');
select throws_ok($$select pg_temp.sheet(3,0,'[]')$$,'42501','ANNOTATIONS_FORBIDDEN','read-only access');
select throws_ok($$select pg_temp.sheet(4)$$,'42501','ANNOTATIONS_FORBIDDEN','other tenant');
select throws_ok($$select pg_temp.sheet(1,0,'[]',3)$$,'P0002','ANNOTATIONS_NOT_FOUND','page outside copy');
select throws_ok($$select pg_temp.sheet(1,0,'[]',1,repeat('b',64))$$,'P0002','ANNOTATIONS_NOT_FOUND','wrong revision');
select throws_ok($$select pg_temp.sheet(1,0,'[]')$$,'40001','ANNOTATIONS_STALE','stale edit');
select is(pg_temp.sheet(1)->'marks','[{"kind":"ink"}]'::jsonb,'stale edit retained other work');
select is(pg_temp.sheet(1,1,'[]')->>'revision','2','empty page retains revision');
reset role;
select is((select count(*) from public.takeoff_count_pages where project_id=pg_temp.f(20)),0::bigint,'no measurement evidence');
update public.feature_flags set enabled=false where tenant_id=pg_temp.f(10) and flag_key='TAKEOFF_MODULE_ENABLED';
select throws_ok($$select pg_temp.sheet(1)$$,'42501','ANNOTATIONS_FORBIDDEN','module off');
select * from finish();
rollback;
