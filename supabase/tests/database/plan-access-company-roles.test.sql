-- The plans of an affaire and the takeoff records of its estimate versions follow the roles set by the company
-- (20261224214000_plan_access_follows_company_roles.sql): for each member, the affaires that
-- public.can_access_takeoff_project and public.can_access_takeoff_estimate_version open, then the rows, the stored plans
-- and the commands behind them, to read and to write. All values are fictional.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('acce5600-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
-- The affaire a fixture row belongs to: its number, less the shift of its table. Rows of other tests are left out.
create function pg_temp.affaire(id text, shift integer) returns text language sql immutable as $$
  select case when id like 'acce5600-0000-4000-8000-%' then (right(id, 3)::integer - shift)::text end
$$;
create function pg_temp.plan_path(tenant uuid, plan_set integer, file integer) returns text language sql immutable as $$
  select concat_ws('/', tenant, pg_temp.fx(plan_set), pg_temp.fx(file), 'fictif.pdf')
$$;

-- 1: an engineer, 2: an administrator, 3: a director, 4: another engineer, 5: a viewer, 6: the administrator of another
-- company, 7: an engineer who left, 8: a viewer whose token says administrator of the platform. Each is responsible for one
-- affaire.
insert into auth.users (id, email, raw_user_meta_data)
select pg_temp.fx(n), 'plans-' || n || '@example.test', '{}'::jsonb from generate_series(1, 8) as n;
update public.tenant_memberships set is_default = false where user_id in (select pg_temp.fx(n) from generate_series(1, 8) as n where n <> 7);
insert into public.tenants (id, name, slug) values (pg_temp.fx(10), 'Plans (fictif)', 'test-acces-plans'), (pg_temp.fx(11), 'Voisine (fictive)', 'test-acces-plans-voisine');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default)
select pg_temp.fx(tenant), pg_temp.fx(member), role::public.tenant_role, member <> 7
from (values (10, 1, 'engineer'), (10, 2, 'admin'), (10, 3, 'director'), (10, 4, 'engineer'), (10, 5, 'viewer'), (11, 6, 'admin'), (10, 7, 'engineer'), (10, 8, 'viewer')) as m(tenant, member, role);
create temp table affaires (n integer primary key, tenant uuid, owner integer);
insert into affaires values (20, pg_temp.fx(10), 1), (21, pg_temp.fx(10), 4), (22, pg_temp.fx(10), 5), (23, pg_temp.fx(10), 2),
  (24, pg_temp.fx(10), 7), (25, pg_temp.fx(10), 3), (26, pg_temp.fx(10), 8), (30, pg_temp.fx(11), 6);
grant select on affaires to authenticated, service_role;
insert into public.estimate_projects (id, tenant_id, user_id, name) select pg_temp.fx(n), tenant, pg_temp.fx(owner), 'Fictive ' || n from affaires;
delete from public.tenant_memberships where user_id = pg_temp.fx(7) and tenant_id = pg_temp.fx(10);
-- Per affaire: an estimate version (+20) with one line (+40, its lot +160) and its analysis (+60), a plan set (+80) with a
-- stored plan (+100) and a plan whose file is not stored yet (+120), a decision on a page and an explanation (+140) with
-- its source.
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version)
select pg_temp.fx(n + 20), tenant, pg_temp.fx(n), 1, 1 from affaires;
insert into public.estimate_items (id, tenant_id, version_id, item_type, title)
select pg_temp.fx(n + 160), tenant, pg_temp.fx(n + 20), 'section', 'Lot fictif' from affaires;
insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, title, quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, k_mo, pu_ht_cents,
  line_total_ht_cents, line_tax_cents, line_total_ttc_cents, source_provider)
select pg_temp.fx(n + 40), tenant, pg_temp.fx(n + 20), pg_temp.fx(n + 160), 'line', 'Poste fictif', 1, 0, 2000, 1, 0, 1, 0, 0, 0, 0, 'dpgf' from affaires;
insert into public.takeoff_jobs (id, tenant_id, project_id, estimate_version_id, level, source_file_name, created_by)
select pg_temp.fx(n + 60), tenant, pg_temp.fx(n), pg_temp.fx(n + 20), 'A', 'fictif.csv', pg_temp.fx(owner) from affaires;
insert into public.plan_sets (id, tenant_id, project_id, name) select pg_temp.fx(n + 80), tenant, pg_temp.fx(n), 'Plans fictifs' from affaires;
insert into public.plan_files (id, tenant_id, plan_set_id, file_path, file_name, file_type, file_size_bytes, page_count)
select pg_temp.fx(n + file), tenant, pg_temp.fx(n + 80), pg_temp.plan_path(tenant, n + 80, n + file), 'fictif.pdf', 'application/pdf', 1, pages
from affaires cross join (values (100, 1), (120, null::integer)) as f(file, pages);
insert into storage.objects (bucket_id, name) select 'plan-files', pg_temp.plan_path(tenant, n + 80, n + 100) from affaires;
insert into public.takeoff_page_decisions (tenant_id, job_id, estimate_version_id, document, source_page, decision, decided_by)
select tenant, pg_temp.fx(n + 60), pg_temp.fx(n + 20), '{}', 1, 'replace', pg_temp.fx(owner) from affaires;
insert into public.estimate_explanations (id, tenant_id, project_id, version_id, line_id, explanation_kind, snapshot_fingerprint, summary_short,
  summary_detail, confidence_label, provider, statements_json)
select pg_temp.fx(n + 140), tenant, pg_temp.fx(n), pg_temp.fx(n + 20), pg_temp.fx(n + 40), 'price', 'fictif', 'Fictif', 'Fictif', 'low', 'test',
  '{"facts": [], "hypotheses": [], "inferences": []}' from affaires;
insert into public.estimate_explanation_sources (explanation_id, source_kind, label) select pg_temp.fx(n + 140), 'history', 'Fictive' from affaires;

create function pg_temp.sign_in(member integer) returns void language sql as $$
  select set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.fx(member), 'role', 'authenticated',
      'app_metadata', jsonb_build_object('role', case when member = 8 then 'admin' end))::text, true),
    set_config('request.jwt.claim.sub', pg_temp.fx(member)::text, true), set_config('role', 'authenticated', true)
$$;
-- The affaires of the rows the caller reads under the policies, table by table.
create function pg_temp.rows_read() returns jsonb language sql as $$
  select jsonb_build_object(
    'plan sets', (select string_agg(pg_temp.affaire(id::text, 80), ' ' order by id) from public.plan_sets),
    'plans', (select string_agg(pg_temp.affaire(id::text, 100), ' ' order by id) from public.plan_files where page_count = 1),
    'stored plans', (select string_agg(pg_temp.affaire(split_part(name, '/', 2), 80), ' ' order by name) from storage.objects where bucket_id = 'plan-files'),
    'page decisions', (select string_agg(pg_temp.affaire(job_id::text, 60), ' ' order by job_id) from public.takeoff_page_decisions),
    'explanations', (select string_agg(pg_temp.affaire(id::text, 140), ' ' order by id) from public.estimate_explanations),
    'explanation sources', (select string_agg(pg_temp.affaire(explanation_id::text, 140), ' ' order by explanation_id) from public.estimate_explanation_sources))
$$;
-- The affaires of the rows the caller writes under the policies; every write is undone.
create function pg_temp.rows_written() returns jsonb language plpgsql as $$
declare
  written jsonb := '{}';
  command text;
  a record;
begin
  perform set_config('storage.allow_delete_query', 'true', true);
  foreach command in array array['add a plan set', 'store a plan', 'decide a line of the DPGF'] loop
    written := written || jsonb_build_object(command, null);
    for a in select n, tenant from pg_temp.affaires order by n loop
      begin
        case command
          when 'add a plan set' then insert into public.plan_sets (tenant_id, project_id, name) values (a.tenant, pg_temp.fx(a.n), 'Autre');
          when 'store a plan' then insert into storage.objects (bucket_id, name) values ('plan-files', pg_temp.plan_path(a.tenant, a.n + 80, a.n + 120));
          else insert into public.takeoff_dpgf_review_decisions (tenant_id, version_id, takeoff_job_id, estimate_item_id, review_reference, line_label,
              line_position, decision)
            values (a.tenant, pg_temp.fx(a.n + 20), pg_temp.fx(a.n + 60), pg_temp.fx(a.n + 40), 'F', 'Fictif', 0, 'keep_dpgf');
        end case;
        raise exception using errcode = 'P0099';
      exception
        when sqlstate 'P0099' then written := written || jsonb_build_object(command, concat_ws(' ', written ->> command, a.n));
        when insufficient_privilege then null;
      end;
    end loop;
  end loop;
  begin
    with done as (update storage.objects set metadata = '{"size": 2}' where bucket_id = 'plan-files' returning split_part(name, '/', 2) as id)
    select written || jsonb_build_object('replace a stored plan', string_agg(pg_temp.affaire(id, 80), ' ' order by id)) into written from done;
    with done as (delete from storage.objects where bucket_id = 'plan-files' returning split_part(name, '/', 2) as id)
    select written || jsonb_build_object('delete a stored plan', string_agg(pg_temp.affaire(id, 80), ' ' order by id)) into written from done;
    with done as (update public.plan_sets set description = 'Autre' where name = 'Plans fictifs' returning id::text)
    select written || jsonb_build_object('describe a plan set', string_agg(pg_temp.affaire(id, 80), ' ' order by id)) into written from done;
    with done as (update public.plan_files set metadata = '{"lu": true}' where page_count = 1 returning id::text)
    select written || jsonb_build_object('change a plan', string_agg(pg_temp.affaire(id, 100), ' ' order by id)) into written from done;
    with done as (delete from public.plan_files where page_count = 1 returning id::text)
    select written || jsonb_build_object('delete a plan', string_agg(pg_temp.affaire(id, 100), ' ' order by id)) into written from done;
    raise exception using errcode = 'P0099';
  exception
    when sqlstate 'P0099' then null;
  end;
  return written;
end
$$;

create temp table observed (roles text, member integer, plans text, versions text, affaires text, reads jsonb, writes jsonb, primary key (roles, member));
create function pg_temp.observe(label text, with_writes boolean) returns bigint language plpgsql as $$
declare
  o pg_temp.observed;
begin
  o.roles := label;
  for member in 1..8 loop
    o.member := member;
    perform pg_temp.sign_in(member);
    -- Member 8 asks, as the policies do, about the company they work in.
    select string_agg(a.n::text, ' ' order by a.n) filter (where public.can_access_takeoff_project(pg_temp.fx(a.n), a.tenant)),
      string_agg(a.n::text, ' ' order by a.n) filter (where public.can_access_takeoff_estimate_version(pg_temp.fx(a.n + 20), a.tenant)),
      string_agg(a.n::text, ' ' order by a.n) filter (where exists (select from public.estimate_projects p where p.id = pg_temp.fx(a.n)))
    into o.plans, o.versions, o.affaires from pg_temp.affaires a where member < 8 or a.n < 30;
    o.reads := pg_temp.rows_read();
    o.writes := case when with_writes then pg_temp.rows_written() end;
    perform set_config('role', 'none', true);
    insert into observed select o.*;
  end loop;
  return (select count(*) from observed where roles = label);
end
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

select is(pg_temp.observe('never set', true), 8::bigint, 'the eight members, before the company sets its roles');
select lives_ok($$ select pg_temp.set_roles(0, 'all', 'none', 'own', 'own') $$, 'directors open no affaire');
select is(pg_temp.observe('directors none', false), 8::bigint, 'the eight members then');
select lives_ok($$ select pg_temp.set_roles(1, 'own', 'own', 'own', 'own') $$, 'each opens its own affaires');
select is(pg_temp.observe('own', true), 8::bigint, 'the eight members then');
select lives_ok($$ select pg_temp.set_roles(2, 'none', 'none', 'none', 'none') $$, 'no role opens any affaire');
select is(pg_temp.observe('none', true), 8::bigint, 'the eight members then');
-- The server reads everything whatever the roles, and asks nothing of the two functions without a member.
select set_config('request.jwt.claims', '{"role":"service_role"}', true), set_config('request.jwt.claim.sub', '', true), set_config('role', 'service_role', true);
select is(source.value, to_jsonb('20 21 22 23 24 25 26 30'::text), format('the server still reads every row: %s', source.key))
from jsonb_each(pg_temp.rows_read()) as source order by source.key;
select ok(bool_and(public.can_access_takeoff_project(pg_temp.fx(n), tenant) is false and public.can_access_takeoff_estimate_version(pg_temp.fx(n + 20), tenant) is false),
  'the two functions answer no without a member, as before, also for the company that never set its roles') from affaires;
reset role;
select lives_ok($$ select pg_temp.set_roles(3, 'all', 'all', 'own', 'own') $$, 'the usual access, set by the company');
select is(pg_temp.observe('all', false), 8::bigint, 'the eight members then');

-- An administrator or an engineer writes; the stored file follows the plan it belongs to.
create temp table expected (roles text, member integer, reads text, writes text);
insert into expected values
  ('never set', 1, '20', '20'), ('never set', 2, '20 21 22 23 24 25 26', '20 21 22 23 24 25 26'), ('never set', 3, '25', null), ('never set', 4, '21', '21'),
  ('never set', 5, '22', null), ('never set', 6, '30', '30'), ('never set', 7, null, null), ('never set', 8, '20 21 22 23 24 25 26', '20 21 22 23 24 25 26');
-- What each setting takes away; every other access is the one of a company that never set its roles. Once they are set, an
-- administrator of the platform follows the role held in the company.
insert into expected select roles, member, null, null from (values ('directors none', 3), ('none', 1), ('none', 2), ('none', 3), ('none', 4), ('none', 5), ('none', 8)) as closed(roles, member);
insert into expected values ('own', 2, '23', '23'), ('directors none', 8, '26', '26'), ('own', 8, '26', '26'), ('all', 8, '26', '26');
insert into expected select o.roles, o.member, e.reads, e.writes
from observed o join expected e on e.roles = 'never set' and e.member = o.member
where not exists (select from expected x where (x.roles, x.member) = (o.roles, o.member));

select is(array[o.plans, o.versions], array[e.reads, e.reads],
  format('roles %s, member %s: affaires whose plans, then whose estimate versions, open', o.roles, o.member))
from observed o join expected e using (roles, member) order by o.roles, o.member;
select is(o.reads, (select jsonb_object_agg(source, e.reads) from jsonb_object_keys(o.reads) as source),
  format('roles %s, member %s: rows read', o.roles, o.member))
from observed o join expected e using (roles, member) order by o.roles, o.member;
select is(o.writes, (select jsonb_object_agg(command, case command when 'store a plan' then e.reads else e.writes end) from jsonb_object_keys(o.writes) as command),
  format('roles %s, member %s: rows written', o.roles, o.member))
from observed o join expected e using (roles, member) where o.writes is not null order by o.roles, o.member;

-- The plans and the affaires close together, whatever is recorded: also a role the company did not describe.
insert into private.tenant_role_revisions (tenant_id, revision, actor_id, roles)
values (pg_temp.fx(10), 5, pg_temp.fx(2), '{"admin": {"open": "all"}, "director": {"open": "autre"}, "engineer": {}}');
select is(pg_temp.observe('partial', false), 8::bigint, 'an incomplete setting');
select is(string_agg(concat_ws(' ', member, plans), ', ' order by member), '1, 2 20 21 22 23 24 25 26, 3, 4, 5, 6 30, 7, 8', 'an incomplete setting opens nothing more')
from observed where roles = 'partial';
select is(array[o.plans, o.versions], array[open.numbers, open.numbers],
  format('roles %s, member %s: the former access, limited to the affaires the member opens', o.roles, o.member))
from observed o join expected e on e.roles = 'never set' and e.member = o.member
cross join lateral (select string_agg(n, ' ' order by n) as numbers from unnest(string_to_array(e.reads, ' ')) as n where n = any(string_to_array(o.affaires, ' '))) as open
order by o.roles, o.member;

select ok(has_function_privilege('authenticated', p.oid, 'EXECUTE') and has_function_privilege('service_role', p.oid, 'EXECUTE')
    and not has_function_privilege('anon', p.oid, 'EXECUTE') and p.prosecdef and p.provolatile = 's' and p.proconfig = array['search_path=public'],
  format('%s: same callers, stable, definer''s rights and the same search_path', p.proname))
from pg_proc p where p.oid in ('public.can_access_takeoff_project(uuid,uuid)'::regprocedure, 'public.can_access_takeoff_estimate_version(uuid,uuid)'::regprocedure);

select * from finish();
rollback;
