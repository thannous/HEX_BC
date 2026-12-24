begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

insert into auth.users(id, email) values
  ('b6200000-0000-4000-8000-000000000001', 'atelier@example.test'),
  ('b6200000-0000-4000-8000-000000000002', 'chantier@example.test');
insert into public.estimate_projects(id,tenant_id,user_id,name)
select 'b6200000-0000-4000-8000-000000000010',tenant_id,user_id,'Atelier fictif'
from public.tenant_memberships where user_id='b6200000-0000-4000-8000-000000000001' and is_default;
insert into public.estimate_versions(id,calc_engine_version,tenant_id,project_id,version_number)
select 'b6200000-0000-4000-8000-000000000011',1,tenant_id,id,1
from public.estimate_projects where id='b6200000-0000-4000-8000-000000000010';
update public.tenant_memberships set is_default=false where user_id='b6200000-0000-4000-8000-000000000002';
insert into public.tenant_memberships(tenant_id,user_id,role,is_default)
select tenant_id,'b6200000-0000-4000-8000-000000000002','admin',true
from public.estimate_projects where id='b6200000-0000-4000-8000-000000000010';

create function pg_temp.acquire(page uuid) returns uuid language sql as $$
  insert into public.draft_locks(version_id,tenant_id,user_id,session_id,expires_at)
  values ('b6200000-0000-4000-8000-000000000011',public.current_tenant_id(),auth.uid(),page,now()+interval '120 seconds')
  returning user_id
$$;
create function pg_temp.retire(page uuid) returns setof public.draft_locks language sql as $$
  select * from public.retire_estimate_draft_lock_session('b6200000-0000-4000-8000-000000000011',page)
$$;

set local role authenticated;
-- A tenant peer without project access, then a different active tenant.
reset role;
update public.tenant_memberships set role='engineer' where user_id='b6200000-0000-4000-8000-000000000002' and is_default;
set local role authenticated;
set local request.jwt.claim.sub='b6200000-0000-4000-8000-000000000002';
select throws_ok($$select * from pg_temp.retire('b6200000-0000-4000-8000-000000000020')$$,
  '42501','DRAFT_LOCK_ACCESS_DENIED','a tenant peer without access to the project cannot retire a session');
reset role;
update public.tenant_memberships set role='admin', is_default=false where user_id='b6200000-0000-4000-8000-000000000002' and is_default;
update public.tenant_memberships set is_default=true where user_id='b6200000-0000-4000-8000-000000000002'
  and tenant_id <> (select tenant_id from public.estimate_projects where id='b6200000-0000-4000-8000-000000000010');
set local role authenticated;
select throws_ok($$select * from pg_temp.retire('b6200000-0000-4000-8000-000000000020')$$,
  '42501','DRAFT_LOCK_ACCESS_DENIED','an admin of both tenants cannot retire outside the active tenant');
reset role;
update public.tenant_memberships set is_default=false where user_id='b6200000-0000-4000-8000-000000000002';
update public.tenant_memberships set is_default=true where user_id='b6200000-0000-4000-8000-000000000002'
  and tenant_id = (select tenant_id from public.estimate_projects where id='b6200000-0000-4000-8000-000000000010');
set local role authenticated;
set local request.jwt.claim.sub='b6200000-0000-4000-8000-000000000001';
select is_empty($$select * from pg_temp.retire('b6200000-0000-4000-8000-000000000020')$$,
  'departure before the grant finds the slot empty');
select throws_ok($$select pg_temp.acquire('b6200000-0000-4000-8000-000000000020')$$,
  'P0001','DRAFT_LOCK_SESSION_RETIRED','a later insert cannot grant the retired page a lease');

set local request.jwt.claim.sub='b6200000-0000-4000-8000-000000000002';
select is(pg_temp.acquire('b6200000-0000-4000-8000-000000000020'),auth.uid(),
  'another member can immediately acquire, even using the very same page ID');
set local request.jwt.claim.sub='b6200000-0000-4000-8000-000000000001';
select is_empty($$select * from pg_temp.retire('b6200000-0000-4000-8000-000000000020')$$,
  'retirement cannot release a different member with the same page ID');
select throws_ok($$select public.takeover_estimate_draft_lock('b6200000-0000-4000-8000-000000000011',
  'b6200000-0000-4000-8000-000000000020')$$,'P0001','DRAFT_LOCK_SESSION_RETIRED',
  'a delayed forced takeover rolls back the deletion of the active holder');
select results_eq($$select user_id from public.draft_locks where version_id='b6200000-0000-4000-8000-000000000011'$$,
  $$values ('b6200000-0000-4000-8000-000000000002'::uuid)$$,'the other member remains the sole holder');

set local request.jwt.claim.sub='b6200000-0000-4000-8000-000000000002';
select results_eq($$select user_id from pg_temp.retire('b6200000-0000-4000-8000-000000000020')$$,
  $$values ('b6200000-0000-4000-8000-000000000002'::uuid)$$,'departure after the grant removes the lease even without its reply');
select is(pg_temp.acquire('b6200000-0000-4000-8000-000000000021'),auth.uid(),'the replacement page can immediately acquire');
select is_empty($$select * from pg_temp.retire('b6200000-0000-4000-8000-000000000020')$$,
  'a delayed release cannot delete the replacement page');
select results_eq($$select session_id from public.draft_locks where version_id='b6200000-0000-4000-8000-000000000011'$$,
  $$values ('b6200000-0000-4000-8000-000000000021'::uuid)$$,'the replacement remains the sole holder');
select * from finish();
rollback;
