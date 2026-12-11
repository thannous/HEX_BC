begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select plan(6);

create function pg_temp.fixture(n integer) returns uuid language sql immutable as $$
  select ('9cf10000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.sign_in(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.fixture(n)::text, true);
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.fixture(n))::text, true);
$$;

select table_privs_are('public', 'affaire_plan_comparisons', 'anon', array[]::text[], 'anonymous clients cannot read comparisons');
select table_privs_are('public', 'affaire_plan_comparisons', 'authenticated', array['SELECT'], 'members cannot write snapshots directly');

insert into auth.users(id, email, raw_user_meta_data)
select pg_temp.fixture(n), 'plan-comparison-' || n || '@example.test', '{}'::jsonb from generate_series(1, 3) as n;
update public.tenant_memberships set is_default = false where user_id::text like '9cf10000-%';
insert into public.tenants(id, name, slug) values
  (pg_temp.fixture(10), 'Comparaisons', 'plan-comparison-test'), (pg_temp.fixture(11), 'Autre société', 'plan-comparison-other-test');
insert into public.tenant_memberships(tenant_id, user_id, role, is_default) values
  (pg_temp.fixture(10), pg_temp.fixture(1), 'engineer', true),
  (pg_temp.fixture(10), pg_temp.fixture(2), 'engineer', true),
  (pg_temp.fixture(10), pg_temp.fixture(3), 'director', true),
  (pg_temp.fixture(11), pg_temp.fixture(3), 'admin', false);
insert into public.estimate_projects(id, tenant_id, user_id, name) values
  (pg_temp.fixture(20), pg_temp.fixture(10), pg_temp.fixture(1), 'Affaire fictive'),
  (pg_temp.fixture(21), pg_temp.fixture(11), pg_temp.fixture(3), 'Autre affaire fictive');
insert into public.affaire_plan_comparisons (tenant_id, project_id, source_key, revision, sources, decisions, updated_by) values
  (pg_temp.fixture(10), pg_temp.fixture(20), repeat('a',64), 1, '{}', '{}', pg_temp.fixture(1)),
  (pg_temp.fixture(11), pg_temp.fixture(21), repeat('a',64), 1, '{}', '{}', pg_temp.fixture(3));

set local role authenticated;
select pg_temp.sign_in(1);
select results_eq($$select project_id from public.affaire_plan_comparisons$$, $$values (pg_temp.fixture(20))$$,
  'owner reads the comparison of the active company');
select throws_ok($$update public.affaire_plan_comparisons set revision = 2$$, '42501', null,
  'even the owner saves through the server');
select pg_temp.sign_in(2);
select is_empty($$select project_id from public.affaire_plan_comparisons$$,
  'engineer cannot read another engineer''s affaire');
select pg_temp.sign_in(3);
select results_eq($$select project_id from public.affaire_plan_comparisons$$, $$values (pg_temp.fixture(20))$$,
  'director can read the active company only even if also admin of the other company');

select * from finish();
rollback;
