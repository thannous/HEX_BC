-- Takeoff access follows the roles set by the company (20261224204500_takeoff_access_follows_company_roles.sql): for
-- each member, the affaires whose takeoffs private.can_access_takeoff_scope opens, to read and to write, with and
-- without an estimate version, then the rows and commands behind it. All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('acce5500-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

-- 1: an engineer, 2: an administrator, 3: a director, 4: another engineer, 5: a viewer, 6: the administrator of another
-- company, 7: an engineer who left. Each is responsible for one affaire.
insert into auth.users (id, email, raw_user_meta_data)
select pg_temp.fx(n), 'acces-' || n || '@example.test', '{}'::jsonb from generate_series(1, 7) as n;
update public.tenant_memberships set is_default = false where user_id in (select pg_temp.fx(n) from generate_series(1, 6) as n);
insert into public.tenants (id, name, slug) values (pg_temp.fx(10), 'Accès (fictif)', 'test-acces-metres'), (pg_temp.fx(11), 'Voisine (fictive)', 'test-acces-metres-voisine');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default)
select pg_temp.fx(tenant), pg_temp.fx(member), role::public.tenant_role, member <> 7
from (values (10, 1, 'engineer'), (10, 2, 'admin'), (10, 3, 'director'), (10, 4, 'engineer'), (10, 5, 'viewer'), (11, 6, 'admin'), (10, 7, 'engineer')) as m(tenant, member, role);
create temp table affaires (n integer primary key, tenant uuid, owner integer);
insert into affaires values (20, pg_temp.fx(10), 1), (21, pg_temp.fx(10), 4), (22, pg_temp.fx(10), 5), (23, pg_temp.fx(10), 2),
  (24, pg_temp.fx(10), 7), (25, pg_temp.fx(10), 3), (30, pg_temp.fx(11), 6);
grant select on affaires to authenticated;
insert into public.estimate_projects (id, tenant_id, user_id, name) select pg_temp.fx(n), tenant, pg_temp.fx(owner), 'Fictive ' || n from affaires;
delete from public.tenant_memberships where user_id = pg_temp.fx(7) and tenant_id = pg_temp.fx(10);
-- Per affaire: an estimate version (+20) with its analysis (+40), and a book of objects, which has no version.
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version)
select pg_temp.fx(n + 20), tenant, pg_temp.fx(n), 1, 1 from affaires;
insert into public.takeoff_jobs (id, tenant_id, project_id, estimate_version_id, level, source_file_name, created_by)
select pg_temp.fx(n + 40), tenant, pg_temp.fx(n), pg_temp.fx(n + 20), 'A', 'fictif.csv', pg_temp.fx(owner) from affaires;
insert into public.takeoff_object_books (project_id, tenant_id, revision, kinds, masks, updated_by)
select pg_temp.fx(n), tenant, 1, '[]', '[]', pg_temp.fx(owner) from affaires;
-- The analysis of 21 was sent to its estimate: whoever reads the takeoffs of the affaire then reads it.
set local session_replication_role = replica;
insert into public.takeoff_send_receipts (tenant_id, project_id, job_id, request_id, format_version, actor_id, payload_hash, preview_fingerprint,
  destination, target_version_id, write_plan, result)
values (pg_temp.fx(10), pg_temp.fx(21), pg_temp.fx(61), pg_temp.fx(80), 1, pg_temp.fx(4), repeat('a', 64), repeat('b', 64), '{}', pg_temp.fx(41), '{}', '{}');
set local session_replication_role = origin;

create function pg_temp.sign_in(member integer) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.fx(member), 'role', 'authenticated')::text, true),
    set_config('request.jwt.claim.sub', pg_temp.fx(member)::text, true), set_config('role', 'authenticated', true)
$$;
-- What a member opens, as affaire numbers: the function's four answers, then the rows of two tables under their
-- policies, then the affaires themselves.
create function pg_temp.opened(member integer) returns table (reads text, writes text, version_reads text, version_writes text,
  books text, jobs text, affaires text) language plpgsql as $$
begin
  perform pg_temp.sign_in(member);
  select string_agg(a.n::text, ' ' order by a.n) filter (where exists (select from public.takeoff_object_books b where b.project_id = pg_temp.fx(a.n))),
    string_agg(a.n::text, ' ' order by a.n) filter (where exists (select from public.takeoff_jobs j where j.id = pg_temp.fx(a.n + 40))),
    string_agg(a.n::text, ' ' order by a.n) filter (where exists (select from public.estimate_projects p where p.id = pg_temp.fx(a.n)))
  into books, jobs, affaires from pg_temp.affaires a;
  -- The API roles cannot name the private function: the policies call it for them.
  perform set_config('role', 'none', true);
  select string_agg(a.n::text, ' ' order by a.n) filter (where private.can_access_takeoff_scope(a.tenant, pg_temp.fx(a.n), null, false)),
    string_agg(a.n::text, ' ' order by a.n) filter (where private.can_access_takeoff_scope(a.tenant, pg_temp.fx(a.n), null, true)),
    string_agg(a.n::text, ' ' order by a.n) filter (where private.can_access_takeoff_scope(a.tenant, pg_temp.fx(a.n), pg_temp.fx(a.n + 20), false)),
    string_agg(a.n::text, ' ' order by a.n) filter (where private.can_access_takeoff_scope(a.tenant, pg_temp.fx(a.n), pg_temp.fx(a.n + 20), true))
  into reads, writes, version_reads, version_writes from pg_temp.affaires a;
  return next;
end
$$;
create temp table observed (roles text, member integer, reads text, writes text, version_reads text, version_writes text, books text, jobs text,
  affaires text, primary key (roles, member));
create function pg_temp.observe(label text) returns bigint language sql as $$
  with seen as (insert into observed select label, member, o.* from generate_series(1, 7) as member cross join pg_temp.opened(member) as o returning 1)
  select count(*) from seen
$$;
-- The administrator sets, as from the screen, the affaires each role opens.
create function pg_temp.set_roles(revision integer, admin text, director text, engineer text, viewer text) returns void language plpgsql as $$
begin
  perform pg_temp.sign_in(2);
  perform public.save_role_policy(pg_temp.fx(10), revision, (select jsonb_object_agg(role, jsonb_build_object('name', role, 'open', open, 'edit', 'none',
      'assign', false, 'create', false, 'remove', false, 'dossier', false, 'approve', false, 'send', false))
    from (values ('admin', admin), ('director', director), ('engineer', engineer), ('viewer', viewer)) as r(role, open)));
  perform set_config('role', 'none', true);
end
$$;
create function pg_temp.save_stack(member integer, affaire integer) returns void language plpgsql as $$
begin
  perform pg_temp.sign_in(member);
  perform public.save_takeoff_level_stack(pg_temp.fx(affaire), 0, jsonb_build_array(jsonb_build_object('id', null, 'building', '', 'level', 'RDC', 'rank', 0,
    'altitude_m', null, 'altitude_nature', 'unknown', 'altitude_datum', null, 'altitude_source', 'unknown', 'proof', null, 'plans', '[]'::jsonb)), null);
end
$$;
create function pg_temp.cancel_jobs(member integer) returns text language plpgsql as $$
declare
  canceled text;
begin
  perform pg_temp.sign_in(member);
  with changed as (update public.takeoff_jobs set status = 'canceled', completed_at = now() where status = 'pending' returning project_id)
  select string_agg(right(project_id::text, 2), ' ' order by project_id) into canceled from changed;
  perform set_config('role', 'none', true);
  return canceled;
end
$$;

select is(pg_temp.observe('never set'), 7::bigint, 'the seven members, before the company sets its roles');

select lives_ok($$ select pg_temp.set_roles(0, 'all', 'none', 'own', 'own') $$, 'directors open no affaire');
select is(pg_temp.observe('directors none'), 7::bigint, 'the seven members then');

select lives_ok($$ select pg_temp.set_roles(1, 'own', 'own', 'own', 'own') $$, 'each opens its own affaires');
select is(pg_temp.observe('own'), 7::bigint, 'the seven members then');
savepoint commands;
select throws_ok($$ select pg_temp.save_stack(2, 25) $$, '42501', 'TAKEOFF_LEVEL_STACK_FORBIDDEN', 'an administrator does not write the levels of an affaire it does not open');
reset role;
select is(pg_temp.cancel_jobs(2), '23', 'and cancels the analysis of its own affaire only');
select lives_ok($$ select pg_temp.save_stack(1, 20) $$, 'the responsible engineer writes the levels of its affaire');
reset role;
select is(pg_temp.cancel_jobs(1), '20', 'and cancels its analysis');
rollback to savepoint commands;

select lives_ok($$ select pg_temp.set_roles(2, 'none', 'none', 'none', 'none') $$, 'no role opens any affaire');
select is(pg_temp.observe('none'), 7::bigint, 'the seven members then');
savepoint commands;
select throws_ok($$ select pg_temp.save_stack(1, 20) $$, '42501', 'TAKEOFF_LEVEL_STACK_FORBIDDEN', 'the responsible engineer writes no level then');
reset role;
select is(pg_temp.cancel_jobs(1), null, 'nor cancels an analysis');
rollback to savepoint commands;

select lives_ok($$ select pg_temp.set_roles(3, 'all', 'all', 'own', 'own') $$, 'the usual access, set by the company');
select is(pg_temp.observe('all'), 7::bigint, 'the seven members then');
savepoint commands;
select lives_ok($$ select pg_temp.save_stack(2, 25) $$, 'an administrator writes the levels of any affaire of the company');
reset role;
select is(pg_temp.cancel_jobs(2), '20 21 22 23 24 25', 'and cancels every analysis of the company');
rollback to savepoint commands;

create temp table expected (roles text, member integer, reads text, writes text, version_reads text, version_writes text, jobs text);
insert into expected values
  ('never set', 1, '20', '20', '20', '20', '20'),
  ('never set', 2, '20 21 22 23 24 25', '20 21 22 23 24 25', '20 21 22 23 24 25', '20 21 22 23 24 25', '20 21 22 23 24 25'),
  ('never set', 3, '20 21 22 23 24 25', null, '25', null, '21 25'),
  ('never set', 4, '21', '21', '21', '21', '21'),
  ('never set', 5, '22', null, '22', null, '22'),
  ('never set', 6, '30', '30', '30', '30', '30'),
  ('never set', 7, null, null, null, null, null);
-- What each setting takes away; every other access is the one of a company that never set its roles.
insert into expected select roles, member, null from (values ('directors none', 3), ('none', 1), ('none', 2), ('none', 3), ('none', 4), ('none', 5)) as closed(roles, member);
insert into expected values ('own', 2, '23', '23', '23', '23', '23'), ('own', 3, '25', null, '25', null, '25');
insert into expected select o.roles, o.member, e.reads, e.writes, e.version_reads, e.version_writes, e.jobs
from observed o join expected e on e.roles = 'never set' and e.member = o.member
where not exists (select from expected x where (x.roles, x.member) = (o.roles, o.member));

select is(jsonb_build_array(o.reads, o.writes, o.version_reads, o.version_writes), jsonb_build_array(e.reads, e.writes, e.version_reads, e.version_writes),
  format('roles %s, member %s: affaires read, written, then with a version', o.roles, o.member))
from observed o join expected e using (roles, member) order by o.roles, o.member;
select is(jsonb_build_array(o.books, o.jobs), jsonb_build_array(e.reads, e.jobs), format('roles %s, member %s: books and analyses read through their policies', o.roles, o.member))
from observed o join expected e using (roles, member) order by o.roles, o.member;

-- The takeoffs and the affaires close together, whatever is recorded: also a role the company did not describe.
insert into private.tenant_role_revisions (tenant_id, revision, actor_id, roles)
values (pg_temp.fx(10), 5, pg_temp.fx(2), '{"admin": {"open": "all"}, "director": {"open": "autre"}, "engineer": {}}');
select is(pg_temp.observe('partial'), 7::bigint, 'an incomplete setting');
select is(array[count(*) filter (where o.reads is distinct from o.affaires), count(*) filter (where o.books is distinct from o.affaires)], array[0, 0]::bigint[],
  'the affaires whose takeoffs a member reads are those the member opens')
from observed o;
select is(string_agg(concat_ws(' ', member, reads), ', ' order by member), '1, 2 20 21 22 23 24 25, 3, 4, 5, 6 30, 7', 'an incomplete setting opens nothing more')
from observed where roles = 'partial';

-- Without a user, and the definition itself.
select set_config('request.jwt.claims', '{"role":"service_role"}', true), set_config('request.jwt.claim.sub', '', true);
select ok(private.can_access_takeoff_scope(pg_temp.fx(10), pg_temp.fx(20), version, write) is not true, 'the server without a member opens nothing')
from (values (null::uuid), (pg_temp.fx(40))) as v(version) cross join (values (false), (true)) as w(write);
select ok(has_function_privilege('authenticated', p.oid, 'EXECUTE') and has_function_privilege('service_role', p.oid, 'EXECUTE')
    and not has_function_privilege('anon', p.oid, 'EXECUTE') and p.prosecdef and p.provolatile = 's' and p.proconfig = array['search_path=""'],
  'same callers, stable, definer''s rights and an empty search_path')
from pg_proc p where p.oid = 'private.can_access_takeoff_scope(uuid,uuid,uuid,boolean)'::regprocedure;

select * from finish();
rollback;
