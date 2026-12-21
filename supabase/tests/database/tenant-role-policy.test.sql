-- All grants are exercised on disposable tenants, including the service insert
-- used by canonical estimate creation. No real account or saved policy changes.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.rid(n int) returns uuid language sql immutable as $$
  select ('a9350000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
insert into auth.users (id, email, raw_user_meta_data)
select pg_temp.rid(n), 'role-' || n || '@example.test', '{}'::jsonb from generate_series(1,5) n;
update public.tenant_memberships set is_default = false where user_id::text like 'a9350000-%';
insert into public.tenants (id, name, slug) values
  (pg_temp.rid(101), 'Atelier A', 'roles-fixture-a'), (pg_temp.rid(102), 'Atelier B', 'roles-fixture-b');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at)
select pg_temp.rid(case when n = 5 then 102 else 101 end), pg_temp.rid(n),
  (case n when 2 then 'engineer' when 3 then 'director' when 4 then 'viewer' else 'admin' end)::public.tenant_role,
  true, '2020-01-01' from generate_series(1,5) n;
insert into public.estimate_projects (id, tenant_id, user_id, name) values
  (pg_temp.rid(201), pg_temp.rid(101), pg_temp.rid(2), 'Atelier fictif');

create function pg_temp.fixture() returns jsonb language sql immutable as $$
  select '{
    "admin": {"name":"Admin","open":"all","edit":"all","assign":true,"create":true,"remove":true,"dossier":true,"approve":true,"send":true},
    "director": {"name":"Pilotage","open":"all","edit":"all","assign":true,"create":false,"remove":false,"dossier":false,"approve":true,"send":false},
    "engineer": {"name":"Études","open":"own","edit":"none","assign":false,"create":false,"remove":false,"dossier":false,"approve":false,"send":false},
    "viewer": {"name":"Lecture","open":"none","edit":"none","assign":false,"create":false,"remove":false,"dossier":false,"approve":false,"send":false}
  }'::jsonb;
$$;

set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.rid(2)::text, true);
select lives_ok($t$insert into public.affaire_notes (tenant_id, project_id, body)
  values (pg_temp.rid(101),pg_temp.rid(201),'Rappel fictif')$t$, 'owner engineer writes project notes');
select lives_ok($t$insert into public.affaire_pricing_notes (tenant_id, project_id, body)
  values (pg_temp.rid(101),pg_temp.rid(201),'Zone fictive')$t$, 'owner engineer writes pricing notes');
select set_config('test.notes_revision', (select revision::text from public.affaire_notes where project_id = pg_temp.rid(201)), true);
select set_config('request.jwt.claim.sub', pg_temp.rid(3)::text, true);
select is((select body from public.affaire_notes where project_id = pg_temp.rid(201)), 'Rappel fictif', 'director can read');
with changed as (update public.affaire_notes set body='Interdit' where project_id=pg_temp.rid(201) returning body)
select is((select count(*) from changed), 0::bigint,
  'director cannot write by default');
select is((select body from public.affaire_pricing_notes where project_id = pg_temp.rid(201)), 'Zone fictive', 'director can read pricing notes');
with changed as (update public.affaire_pricing_notes set body='Interdit' where project_id=pg_temp.rid(201) returning body)
select is((select count(*) from changed), 0::bigint, 'director cannot write pricing notes by default');
select set_config('request.jwt.claim.sub', pg_temp.rid(1)::text, true);
select is(public.read_role_policy(pg_temp.rid(101)), null::jsonb, 'no overrides initially');
select throws_ok($t$select public.save_role_policy(pg_temp.rid(102),0,pg_temp.fixture())$t$,
  '42501', null, 'admin cannot configure another organisation');
select throws_ok($t$select public.save_role_policy(pg_temp.rid(101),0,
    jsonb_set(pg_temp.fixture(),'{viewer,open}','"all"'))$t$, '22023', null, 'cannot expand native access');
select is(public.save_role_policy(pg_temp.rid(101),0,pg_temp.fixture()), 1, 'admin saves the first revision');
select throws_ok($t$select public.save_role_policy(pg_temp.rid(101),0,pg_temp.fixture())$t$,
  '40001', null, 'outdated revision rejected');
select is(jsonb_array_length(public.read_role_history(pg_temp.rid(101))), 1, 'only confirmed changes in history');

select set_config('request.jwt.claim.sub', pg_temp.rid(2)::text, true);
select is(public.read_role_policy(pg_temp.rid(101)) -> 'roles', pg_temp.fixture(), 'active member reads saved names and rights');
select is((select public.affaire_role_policy(m) from public.tenant_memberships m
  where m.tenant_id = pg_temp.rid(101) and m.user_id = pg_temp.rid(2)),
  public.read_role_policy(pg_temp.rid(101)), 'membership exposes the same snapshot to the current member');
select throws_ok($t$select public.read_role_history(pg_temp.rid(101))$t$, '42501', null, 'history is private');
select throws_ok($t$select public.save_role_policy(pg_temp.rid(101),1,pg_temp.fixture())$t$, '42501', null, 'only admin writes');
select is(public.read_affaire_assignment(pg_temp.rid(101),pg_temp.rid(201))->'candidates', '[]'::jsonb, 'no candidate list without assign');
with changed as (update public.affaire_notes set body='Interdit' where project_id=pg_temp.rid(201) returning body)
select is((select count(*) from changed), 0::bigint,
  'owner without edit cannot update notes');
with changed as (update public.affaire_pricing_notes set body='Interdit' where project_id=pg_temp.rid(201) returning body)
select is((select count(*) from changed), 0::bigint, 'owner without edit cannot update pricing notes');
select is(public.update_affaire_fiche(pg_temp.rid(101),pg_temp.rid(201),'{"name":"Refus"}'), false, 'owner has no edit right');
select throws_ok($t$update public.estimate_projects set name = 'Refus' where id = pg_temp.rid(201)$t$,
  '42501', null, 'direct update cannot bypass edit scope');
select throws_ok($t$select public.transfer_affaire(pg_temp.rid(101),pg_temp.rid(201),pg_temp.rid(1),pg_temp.rid(2))$t$,
  '42501', null, 'owner cannot assign without permission');
select throws_ok($t$insert into public.estimate_projects(tenant_id,user_id,name)
  values (pg_temp.rid(101),pg_temp.rid(2),'Interdit')$t$, '42501', null, 'direct create denied');
reset role;
select set_config('request.jwt.claim.sub','',true);
set local role service_role;
select throws_ok($t$insert into public.estimate_projects(tenant_id,user_id,name)
  values (pg_temp.rid(101),pg_temp.rid(2),'Interdit')$t$, '42501', 'AFFAIRE_CREATION_FORBIDDEN', 'service rechecks actor at creation');
select lives_ok($t$insert into public.estimate_projects(tenant_id,user_id,name)
  values (pg_temp.rid(101),pg_temp.rid(1),'Autorisé')$t$, 'service creation still works for authorised actor');
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.rid(3)::text, true);
with changed as (update public.affaire_notes set body='' where project_id=pg_temp.rid(201)
  and revision=current_setting('test.notes_revision')::uuid returning body)
select is((select body from changed), '', 'delegated editor can clear notes');
with changed as (update public.affaire_notes set body='Ancienne saisie' where project_id=pg_temp.rid(201)
  and revision=current_setting('test.notes_revision')::uuid returning body)
select is((select count(*) from changed), 0::bigint, 'old revision cannot resurrect cleared notes');
select throws_ok($t$update public.affaire_notes set project_id=pg_temp.rid(202)$t$, '42501', null, 'no moving notes');
select is(public.update_affaire_fiche(pg_temp.rid(101),pg_temp.rid(201),'{"name":"Nouveau nom"}'), true, 'delegated fiche edit');
select throws_ok($t$select public.update_affaire_fiche(pg_temp.rid(101),pg_temp.rid(201),'{"user_id":null}')$t$,
  '22023', null, 'editing is not a transfer');
select is(public.transfer_affaire(pg_temp.rid(101),pg_temp.rid(201),pg_temp.rid(1),pg_temp.rid(2))->>'user_id',
  pg_temp.rid(1)::text, 'delegated transfer');
select is(public.transfer_affaire(pg_temp.rid(101),pg_temp.rid(201),pg_temp.rid(1),pg_temp.rid(2)),
  null::jsonb, 'stale transfer has no effect');
select set_config('request.jwt.claim.sub', pg_temp.rid(2)::text, true);
select is_empty($t$select body from public.affaire_notes where project_id=pg_temp.rid(201)$t$, 'transfer removes access to notes');
select is((select count(*) from public.estimate_projects where id = pg_temp.rid(201)), 0::bigint, 'previous owner no longer sees project');
select set_config('request.jwt.claim.sub', pg_temp.rid(4)::text, true);
select throws_ok($t$select public.read_affaire_assignment(pg_temp.rid(101),pg_temp.rid(201))$t$, '42501', null, 'blocked viewer sees no owner');
select set_config('request.jwt.claim.sub', pg_temp.rid(5)::text, true);
select is_empty($t$select body from public.affaire_notes where project_id=pg_temp.rid(201)$t$, 'other tenant cannot see notes');
select throws_ok($t$insert into public.affaire_notes (tenant_id,project_id,body)
  values (pg_temp.rid(101),pg_temp.rid(201),'Interdit')$t$, '42501', null, 'other tenant cannot write');
select is(public.affaire_role_policy(jsonb_populate_record(null::public.tenant_memberships,
  jsonb_build_object('user_id',pg_temp.rid(5),'tenant_id',pg_temp.rid(101)))), null::jsonb,
  'a fabricated membership cannot disclose another organisation’s policy');
select throws_ok($t$select public.read_role_policy(pg_temp.rid(101))$t$, '42501', null, 'other organisation cannot read configuration');
select is(public.read_role_policy(pg_temp.rid(102)), null::jsonb, 'unconfigured organisation unaffected');
reset role;
select * from finish();
rollback;
