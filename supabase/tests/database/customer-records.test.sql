-- Fiches clients and their interlocutors (TI-768, lot 1). Written with the migration 20261207173715_customer_records.sql.
-- Failure modes this file guards, with fictional members, fiches and interlocutors:
--  1. a member reads or writes the fiches of a tenant other than their active one (a member of two tenants included);
--     a viewer or a director writes; an admin or an engineer cannot; a member deletes a fiche, moves an interlocutor to
--     another fiche or tenant, or chooses who created a row;
--  2. two fiches of a tenant share a name under another case or spacing; a text is stored untrimmed or empty;
--  3. an affaire points at a fiche of another tenant (when created or changed), at an interlocutor of another fiche, or
--     at an interlocutor without a fiche; deleting an interlocutor leaves it selected on its affaires;
--  4. a linked affaire (created linked or linked later) shows another client name than its fiche's; a rename misses a
--     linked affaire (one the renamer does not own, an archived one) or touches another; unlinking loses the name;
--  5. the issued identity has no interlocutor though the affaire has one, has the key (even null) without one, trims or
--     joins its texts otherwise than the TS twin (offer-client-contact.ts), or changes once captured; the identity
--     validator accepts an unknown key or a missing or blank name in clientContact, or refuses an old copy;
--  6. deleting a tenant that holds fiches but no affaire fails;
--  7. the new trigger functions reach anon or authenticated, or run without a pinned search_path.
-- Every member statement goes through pg_temp.cr_run or pg_temp.cr_rows (role and JWT switched in a sub-block), so a red
-- assertion fails on its own reason and the file runs to the end. Fixtures are rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

-- Tenant 101: 1 engineer who owns affaires 201 and 202, 2 admin, 3 viewer, 4 director, 5 engineer who owns none,
-- 7 engineer also admin of tenant 102 (active tenant: 101). Member 6 is the admin of tenant 102 only.
insert into auth.users (id, email, raw_user_meta_data)
select ('c7680000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'fiche-client-' || n || '@example.test', '{}'::jsonb
from generate_series(1, 7) n;
update public.tenant_memberships set is_default = false where user_id::text like 'c7680000-%';
insert into public.tenants (id, name, slug) values
  ('c7680000-0000-4000-8000-000000000101', 'Fiches clients fixture', 'fiches-clients-fixture'),
  ('c7680000-0000-4000-8000-000000000102', 'Fiches clients autre tenant', 'fiches-clients-autre-tenant');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at)
select (case when n = 6 then 'c7680000-0000-4000-8000-000000000102' else 'c7680000-0000-4000-8000-000000000101' end)::uuid,
  ('c7680000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
  (case n when 1 then 'engineer' when 2 then 'admin' when 3 then 'viewer' when 4 then 'director' when 5 then 'engineer'
    when 6 then 'admin' else 'engineer' end)::public.tenant_role,
  true, '2020-01-01'
from generate_series(1, 7) n;
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at) values
  ('c7680000-0000-4000-8000-000000000102', 'c7680000-0000-4000-8000-000000000007', 'admin', false, '2020-01-02');
insert into public.estimate_projects (id, tenant_id, user_id, name, client_name) values
  ('c7680000-0000-4000-8000-000000000201', 'c7680000-0000-4000-8000-000000000101', 'c7680000-0000-4000-8000-000000000001',
    'TI768 Affaire liée', 'Client libre'),
  ('c7680000-0000-4000-8000-000000000202', 'c7680000-0000-4000-8000-000000000101', 'c7680000-0000-4000-8000-000000000001',
    'TI768 Affaire archivée', null),
  ('c7680000-0000-4000-8000-000000000203', 'c7680000-0000-4000-8000-000000000101', 'c7680000-0000-4000-8000-000000000001',
    'TI768 Affaire libre', 'SCI Les Pins Fictive'),
  ('c7680000-0000-4000-8000-000000000204', 'c7680000-0000-4000-8000-000000000102', 'c7680000-0000-4000-8000-000000000006',
    'TI768 Affaire autre tenant', null);
insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, date_devis, validite_jours, calc_engine_version)
values ('c7680000-0000-4000-8000-000000000301', 'c7680000-0000-4000-8000-000000000101',
  'c7680000-0000-4000-8000-000000000201', 1, 'draft', '2026-12-07', 30, 1);
create temporary table cr_fx (key text primary key, value jsonb) on commit drop;
grant all on cr_fx to authenticated, service_role;

-- Runs one statement as a signed-in member: « ok <rows> » or « <sqlstate> <message> ».
create function pg_temp.cr_run(p_user uuid, p_sql text)
returns text
language plpgsql
as $run$
declare
  run_result text;
  affected bigint;
begin
  begin
    execute 'set local role authenticated';
    perform set_config('request.jwt.claim.sub', p_user::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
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

-- Runs one query as a signed-in member: its rows as a JSON array, or { error, message }.
create function pg_temp.cr_rows(p_user uuid, p_sql text)
returns jsonb
language plpgsql
as $run$
declare
  run_result jsonb;
begin
  begin
    execute 'set local role authenticated';
    perform set_config('request.jwt.claim.sub', p_user::text, true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
    execute format('select coalesce(jsonb_agg(to_jsonb(answer)), ''[]''::jsonb) from (%s) answer', p_sql) into run_result;
  exception when others then
    run_result := jsonb_build_object('error', sqlstate, 'message', sqlerrm);
  end;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return run_result;
end;
$run$;

-- The SQL state of a cr_run answer (« ok » when it ran).
create function pg_temp.cr_code(p_answer text)
returns text language sql immutable as $$ select split_part(p_answer, ' ', 1) $$;

-- Makes the member's active tenant the given one.
create function pg_temp.cr_activate(p_user uuid, p_tenant uuid)
returns void language sql as $$
  update public.tenant_memberships set is_default = false where user_id = p_user;
  update public.tenant_memberships set is_default = true where user_id = p_user and tenant_id = p_tenant;
$$;

create function pg_temp.cr_company()
returns jsonb language sql immutable as $$
  select '{"name":"Fiches clients SAS","tagline":"Entreprise de test synthétique","address":{"street":"1 rue du Test","postalCode":"75001","city":"Paris"},"registeredOffice":{"street":"2 rue du Test","postalCode":"75002","city":"Paris"},"phone":{"landline":"+33 1 00 00 00 68","mobile":"+33 6 00 00 00 68"},"legal":{"siret":"TEST-SIRET-768","vat":"TEST-VAT-768"}}'::jsonb
$$;

-- The offer identity of version 301 as the renderer (member 1) would capture it, or { error, message }.
create function pg_temp.cr_capture()
returns jsonb
language plpgsql
as $run$
declare
  run_result jsonb;
begin
  begin
    execute 'set local role service_role';
    select public.capture_estimate_offer_identity(version, 'c7680000-0000-4000-8000-000000000001', pg_temp.cr_company())
      into run_result
    from public.estimate_versions version where version.id = 'c7680000-0000-4000-8000-000000000301';
  exception when others then
    run_result := jsonb_build_object('error', sqlstate, 'message', sqlerrm);
  end;
  execute 'reset role';
  return run_result;
end;
$run$;

-- ---------------------------------------------------------------------------
-- 0. Shape, grants and functions.
-- ---------------------------------------------------------------------------
select ok(relation.relrowsecurity and relation.relforcerowsecurity, format('0 %s has forced RLS', relation.relname))
from pg_class relation
where relation.oid in ('public.customers'::regclass, 'public.customer_contacts'::regclass);
select is(has_table_privilege('authenticated', 'public.customers', 'DELETE'), false, '0 a member cannot delete a fiche');
select is(has_column_privilege('authenticated', 'public.customers', 'tenant_id', 'UPDATE'), false,
  '0 a member cannot move a fiche to another tenant');
select is(has_column_privilege('authenticated', 'public.customers', 'created_by', 'UPDATE'), false,
  '0 a member cannot rewrite who created a fiche');
select is(has_column_privilege('authenticated', 'public.customer_contacts', 'customer_id', 'UPDATE'), false,
  '0 a member cannot move an interlocutor to another fiche');
select is(has_column_privilege('authenticated', 'public.customer_contacts', 'tenant_id', 'UPDATE'), false,
  '0 a member cannot move an interlocutor to another tenant');
select ok(has_column_privilege('authenticated', 'public.customer_contacts', 'phone', 'UPDATE')
  and has_table_privilege('authenticated', 'public.customer_contacts', 'DELETE'),
  '0 a member may change and delete an interlocutor (the policies decide who)');
select ok(not has_table_privilege('anon', relation, privilege),
  format('0 anon has no %s on %s', privilege, relation))
from (values ('public.customers'), ('public.customer_contacts')) relations(relation)
cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) privileges(privilege);
select ok(has_table_privilege('service_role', relation, privilege),
  format('0 service_role keeps %s on %s', privilege, relation))
from (values ('public.customers'), ('public.customer_contacts')) relations(relation)
cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) privileges(privilege);
select ok((select bool_and(not has_function_privilege(role_name, p.oid, 'EXECUTE') and p.prosecdef
    and p.proconfig @> array['search_path=""'])
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  cross join (values ('anon'), ('authenticated')) roles(role_name)
  where n.nspname = 'private' and p.proname in ('sync_estimate_project_customer_name', 'propagate_customer_name')),
  '0 the trigger functions are security definer, reach neither anon nor authenticated and pin their search_path');
select is((select count(*)::integer from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'private' and p.proname in ('sync_estimate_project_customer_name', 'propagate_customer_name')), 2,
  '0 both trigger functions exist');
select ok(not has_function_privilege('authenticated', 'public.capture_estimate_offer_identity(public.estimate_versions,uuid,jsonb)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.capture_estimate_offer_identity(public.estimate_versions,uuid,jsonb)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.estimate_offer_identity_valid(jsonb)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.estimate_offer_identity_valid(jsonb)', 'EXECUTE'),
  '0 the replaced offer functions keep their grants (service_role only)');

-- ---------------------------------------------------------------------------
-- 1. Who reads and writes the fiches.
-- ---------------------------------------------------------------------------
select is(pg_temp.cr_run('c7680000-0000-4000-8000-000000000001',
  $$insert into public.customers (id, name) values ('c7680000-0000-4000-8000-000000000401', 'SCI Les Pins Fictive')$$),
  'ok 1', '1 an engineer adds a fiche');
select is((select jsonb_build_object('tenant', tenant_id, 'by', created_by) from public.customers
  where id = 'c7680000-0000-4000-8000-000000000401'),
  jsonb_build_object('tenant', 'c7680000-0000-4000-8000-000000000101', 'by', 'c7680000-0000-4000-8000-000000000001'),
  '1 the fiche is of the member''s active tenant and names its author');
select is(pg_temp.cr_run('c7680000-0000-4000-8000-000000000002',
  $$insert into public.customers (id, name) values ('c7680000-0000-4000-8000-000000000402', 'Promoteur Fictif')$$),
  'ok 1', '1 an admin adds a fiche');
select is(pg_temp.cr_code(pg_temp.cr_run('c7680000-0000-4000-8000-000000000003',
  $$insert into public.customers (name) values ('Fiche du lecteur')$$)), '42501', '1 a viewer cannot add a fiche');
select is(pg_temp.cr_code(pg_temp.cr_run('c7680000-0000-4000-8000-000000000004',
  $$insert into public.customers (name) values ('Fiche du directeur')$$)), '42501', '1 a director cannot add a fiche');
select is(pg_temp.cr_code(pg_temp.cr_run('c7680000-0000-4000-8000-000000000001',
  $$insert into public.customers (name, created_by) values ('Fiche signée par un autre', 'c7680000-0000-4000-8000-000000000002')$$)),
  '42501', '1 a member cannot sign a fiche with another author');
select is(pg_temp.cr_rows(member.id, $$select name from public.customers order by name$$),
  '[{"name": "Promoteur Fictif"}, {"name": "SCI Les Pins Fictive"}]'::jsonb,
  '1 every member of the tenant reads its fiches: ' || member.label)
from (values ('c7680000-0000-4000-8000-000000000003'::uuid, 'viewer'), ('c7680000-0000-4000-8000-000000000004'::uuid, 'director'),
  ('c7680000-0000-4000-8000-000000000005'::uuid, 'engineer')) member(id, label);
select is(pg_temp.cr_run(member.id,
  $$update public.customers set name = 'Renommée' where id = 'c7680000-0000-4000-8000-000000000402'$$),
  'ok 0', '1 a reader cannot rename a fiche: ' || member.label)
from (values ('c7680000-0000-4000-8000-000000000003'::uuid, 'viewer'), ('c7680000-0000-4000-8000-000000000004'::uuid, 'director')) member(id, label);
select is(pg_temp.cr_code(pg_temp.cr_run('c7680000-0000-4000-8000-000000000002',
  $$delete from public.customers where id = 'c7680000-0000-4000-8000-000000000402'$$)), '42501',
  '1 even an admin cannot delete a fiche');
select is(pg_temp.cr_code(pg_temp.cr_run('c7680000-0000-4000-8000-000000000002',
  $$insert into public.customers (name) values ('  sci LES pins   fictive')$$)), '23514',
  '2 a name with surrounding spaces is refused (the application trims it)');
select is(pg_temp.cr_code(pg_temp.cr_run('c7680000-0000-4000-8000-000000000002',
  $$insert into public.customers (name) values ('sci LES pinsfictive')$$)), '23505',
  '2 a fiche cannot be added twice under another case or spacing');
select is(pg_temp.cr_code(pg_temp.cr_run('c7680000-0000-4000-8000-000000000002',
  format($$insert into public.customers (name) values (%L)$$, repeat('n', 201)))), '23514', '2 a name of 201 characters is refused');

-- Interlocutors.
select is(pg_temp.cr_run('c7680000-0000-4000-8000-000000000001',
  $$insert into public.customer_contacts (id, customer_id, last_name, first_name, job_title, phone, email, position) values
    ('c7680000-0000-4000-8000-000000000501', 'c7680000-0000-4000-8000-000000000401', 'Fictif', E'Jean \t Marc',
      'Conducteur de travaux', '06 00 00 00 01', null, 0),
    ('c7680000-0000-4000-8000-000000000502', 'c7680000-0000-4000-8000-000000000401', 'Fictive', null,
      null, null, 'c.fictive@example.test', 1)$$),
  'ok 2', '1 an engineer adds two interlocutors to the fiche');
select is(pg_temp.cr_run('c7680000-0000-4000-8000-000000000002',
  $$insert into public.customer_contacts (id, customer_id, last_name) values
    ('c7680000-0000-4000-8000-000000000503', 'c7680000-0000-4000-8000-000000000402', 'Promoteur')$$),
  'ok 1', '1 an admin adds an interlocutor');
select is(pg_temp.cr_code(pg_temp.cr_run(member.id,
  $$insert into public.customer_contacts (customer_id, last_name) values ('c7680000-0000-4000-8000-000000000401', 'Lecteur')$$)),
  '42501', '1 a reader cannot add an interlocutor: ' || member.label)
from (values ('c7680000-0000-4000-8000-000000000003'::uuid, 'viewer'), ('c7680000-0000-4000-8000-000000000004'::uuid, 'director')) member(id, label);
select is(pg_temp.cr_run(member.id,
  $$update public.customer_contacts set phone = '01' where id = 'c7680000-0000-4000-8000-000000000502'$$),
  'ok 0', '1 a reader cannot change an interlocutor: ' || member.label)
from (values ('c7680000-0000-4000-8000-000000000003'::uuid, 'viewer'), ('c7680000-0000-4000-8000-000000000004'::uuid, 'director')) member(id, label);
select is(pg_temp.cr_run(member.id,
  $$delete from public.customer_contacts where id = 'c7680000-0000-4000-8000-000000000502'$$),
  'ok 0', '1 a reader cannot delete an interlocutor: ' || member.label)
from (values ('c7680000-0000-4000-8000-000000000003'::uuid, 'viewer'), ('c7680000-0000-4000-8000-000000000004'::uuid, 'director')) member(id, label);
select is(pg_temp.cr_rows('c7680000-0000-4000-8000-000000000003',
  $$select last_name from public.customer_contacts order by position, last_name$$),
  '[{"last_name": "Fictif"}, {"last_name": "Promoteur"}, {"last_name": "Fictive"}]'::jsonb, '1 a viewer reads the interlocutors');
select is(pg_temp.cr_run('c7680000-0000-4000-8000-000000000005',
  $$update public.customer_contacts set phone = '06 00 00 00 02' where id = 'c7680000-0000-4000-8000-000000000502'$$),
  'ok 1', '1 another engineer changes an interlocutor');
select is(pg_temp.cr_code(pg_temp.cr_run('c7680000-0000-4000-8000-000000000002',
  $$update public.customer_contacts set customer_id = 'c7680000-0000-4000-8000-000000000402'
    where id = 'c7680000-0000-4000-8000-000000000502'$$)), '42501', '1 an interlocutor cannot move to another fiche');
select is(pg_temp.cr_code(pg_temp.cr_run('c7680000-0000-4000-8000-000000000001',
  format($$insert into public.customer_contacts (customer_id, last_name) values ('c7680000-0000-4000-8000-000000000401', %L)$$,
    bad.value))), '23514', '2 refused: ' || bad.label)
from (values ('a blank last name', '   '), ('an untrimmed last name', ' Fictif'), ('a last name of 121 characters', repeat('n', 121)),
  ('a last name ending with a no-break space', E'Fictif\u00a0')) bad(label, value);
select is(pg_temp.cr_code(pg_temp.cr_run('c7680000-0000-4000-8000-000000000001',
  format($$insert into public.customer_contacts (customer_id, last_name, %I) values ('c7680000-0000-4000-8000-000000000401', 'Fictif', %L)$$,
    bad.column_name, bad.value))), '23514', '2 refused: ' || bad.label)
from (values ('an empty first name', 'first_name', ''), ('a phone of 41 characters', 'phone', repeat('6', 41)),
  ('an empty job title', 'job_title', ''), ('an e-mail without domain', 'email', 'camille@'),
  ('an e-mail with a space', 'email', 'camille fictive@example.test')) bad(label, column_name, value);

-- ---------------------------------------------------------------------------
-- 1b. Tenant isolation, with member 7 of two tenants.
-- ---------------------------------------------------------------------------
insert into public.customers (id, tenant_id, name, created_by) values
  ('c7680000-0000-4000-8000-000000000411', 'c7680000-0000-4000-8000-000000000102', 'Client autre tenant',
    'c7680000-0000-4000-8000-000000000006');
insert into public.customer_contacts (id, tenant_id, customer_id, last_name) values
  ('c7680000-0000-4000-8000-000000000511', 'c7680000-0000-4000-8000-000000000102', 'c7680000-0000-4000-8000-000000000411',
    'Autre');
select is(pg_temp.cr_rows('c7680000-0000-4000-8000-000000000007', $$select name from public.customers order by name$$),
  '[{"name": "Promoteur Fictif"}, {"name": "SCI Les Pins Fictive"}]'::jsonb,
  '1b a member of two tenants reads only the active one''s fiches');
select is(pg_temp.cr_rows('c7680000-0000-4000-8000-000000000007', $$select last_name from public.customer_contacts
  where id = 'c7680000-0000-4000-8000-000000000511'$$), '[]'::jsonb, '1b nor the other''s interlocutors');
select is(pg_temp.cr_code(pg_temp.cr_run('c7680000-0000-4000-8000-000000000007',
  $$insert into public.customers (tenant_id, name) values ('c7680000-0000-4000-8000-000000000102', 'Écrit dans l''inactif')$$)),
  '42501', '1b nor writes a fiche into the inactive one, where they are admin');
select is(pg_temp.cr_run('c7680000-0000-4000-8000-000000000007',
  $$update public.customers set name = 'Renommé depuis 101' where id = 'c7680000-0000-4000-8000-000000000411'$$),
  'ok 0', '1b nor renames one of the inactive tenant');
select is(pg_temp.cr_code(pg_temp.cr_run('c7680000-0000-4000-8000-000000000007',
  $$insert into public.customer_contacts (tenant_id, customer_id, last_name) values
    ('c7680000-0000-4000-8000-000000000101', 'c7680000-0000-4000-8000-000000000411', 'Croisé')$$)),
  '23503', '1b nor attaches an interlocutor of the active tenant to a fiche of the other');
select pg_temp.cr_activate('c7680000-0000-4000-8000-000000000007', 'c7680000-0000-4000-8000-000000000102');
select is(pg_temp.cr_rows('c7680000-0000-4000-8000-000000000007', $$select name from public.customers order by name$$),
  '[{"name": "Client autre tenant"}]'::jsonb, '1b once 102 is active, they read only its fiches');
select is(pg_temp.cr_run('c7680000-0000-4000-8000-000000000007',
  $$update public.customer_contacts set phone = '01' where id = 'c7680000-0000-4000-8000-000000000501'$$),
  'ok 0', '1b and change none of 101''s interlocutors');
select pg_temp.cr_activate('c7680000-0000-4000-8000-000000000007', 'c7680000-0000-4000-8000-000000000101');
select is(pg_temp.cr_rows('c7680000-0000-4000-8000-000000000006', $$select name from public.customers$$),
  '[{"name": "Client autre tenant"}]'::jsonb, '1b the admin of another tenant reads only theirs');

-- ---------------------------------------------------------------------------
-- 3 and 4. The affaire's link.
-- ---------------------------------------------------------------------------
select is(pg_temp.cr_code(pg_temp.cr_run('c7680000-0000-4000-8000-000000000001',
  $$update public.estimate_projects set customer_id = 'c7680000-0000-4000-8000-000000000411'
    where id = 'c7680000-0000-4000-8000-000000000201'$$)), '23503', '3 an affaire cannot take a fiche of another tenant');
select is(pg_temp.cr_code(pg_temp.cr_run('c7680000-0000-4000-8000-000000000001',
  $$update public.estimate_projects set customer_id = 'c7680000-0000-4000-8000-000000000401',
    customer_contact_id = 'c7680000-0000-4000-8000-000000000503' where id = 'c7680000-0000-4000-8000-000000000201'$$)),
  '23503', '3 nor an interlocutor of another fiche');
select is(pg_temp.cr_code(pg_temp.cr_run('c7680000-0000-4000-8000-000000000001',
  $$update public.estimate_projects set customer_contact_id = 'c7680000-0000-4000-8000-000000000501'
    where id = 'c7680000-0000-4000-8000-000000000201'$$)), '23514', '3 nor an interlocutor without a fiche');
select is((select jsonb_build_object('customer', customer_id, 'contact', customer_contact_id, 'client', client_name)
  from public.estimate_projects where id = 'c7680000-0000-4000-8000-000000000201'),
  jsonb_build_object('customer', null, 'contact', null, 'client', 'Client libre'), '3 the refusals wrote nothing');

select is(pg_temp.cr_run('c7680000-0000-4000-8000-000000000001',
  $$update public.estimate_projects set customer_id = 'c7680000-0000-4000-8000-000000000401',
    customer_contact_id = 'c7680000-0000-4000-8000-000000000501', client_name = 'Un autre nom'
    where id = 'c7680000-0000-4000-8000-000000000201'$$), 'ok 1', '4 the owner links the affaire to the fiche and an interlocutor');
select is((select client_name from public.estimate_projects where id = 'c7680000-0000-4000-8000-000000000201'),
  'SCI Les Pins Fictive', '4 a linked affaire takes its fiche''s name, whatever name was sent');
select is(pg_temp.cr_run('c7680000-0000-4000-8000-000000000001',
  $$update public.estimate_projects set client_name = 'Nom libre' where id = 'c7680000-0000-4000-8000-000000000201'$$),
  'ok 1', 'fixture: the owner saves another client name while linked');
select is((select client_name from public.estimate_projects where id = 'c7680000-0000-4000-8000-000000000201'),
  'SCI Les Pins Fictive', '4 a linked affaire keeps its fiche''s name');
update public.estimate_projects set customer_id = 'c7680000-0000-4000-8000-000000000401', is_archived = true
where id = 'c7680000-0000-4000-8000-000000000202';
select is((select client_name from public.estimate_projects where id = 'c7680000-0000-4000-8000-000000000202'),
  'SCI Les Pins Fictive', 'fixture: archived affaire 202 is linked to the same fiche');

select is(pg_temp.cr_run('c7680000-0000-4000-8000-000000000005',
  $$update public.estimate_projects set client_name = 'Pas à moi' where id = 'c7680000-0000-4000-8000-000000000201'$$),
  'ok 0', 'fixture: engineer 5 may not write affaire 201');
select is(pg_temp.cr_run('c7680000-0000-4000-8000-000000000005',
  $$update public.customers set name = 'SCI Les Pins Fictive Rénovée' where id = 'c7680000-0000-4000-8000-000000000401'$$),
  'ok 1', '4 engineer 5 renames the fiche');
select is((select jsonb_object_agg(id, client_name) from public.estimate_projects
  where id in ('c7680000-0000-4000-8000-000000000201', 'c7680000-0000-4000-8000-000000000202',
    'c7680000-0000-4000-8000-000000000203', 'c7680000-0000-4000-8000-000000000204')),
  jsonb_build_object('c7680000-0000-4000-8000-000000000201', 'SCI Les Pins Fictive Rénovée',
    'c7680000-0000-4000-8000-000000000202', 'SCI Les Pins Fictive Rénovée',
    'c7680000-0000-4000-8000-000000000203', 'SCI Les Pins Fictive',
    'c7680000-0000-4000-8000-000000000204', null),
  '4 the rename reaches every linked affaire, one the renamer does not own and an archived one, and no other');

-- An affaire created already linked (the INSERT path of the trigger).
select is(pg_temp.cr_run('c7680000-0000-4000-8000-000000000001',
  $$insert into public.estimate_projects (id, user_id, name, client_name, customer_id, customer_contact_id) values
    ('c7680000-0000-4000-8000-000000000205', 'c7680000-0000-4000-8000-000000000001', 'TI768 Affaire créée liée',
      'Nom saisi à la création', 'c7680000-0000-4000-8000-000000000401', 'c7680000-0000-4000-8000-000000000501')$$),
  'ok 1', '4 an engineer creates an affaire linked to the fiche and an interlocutor');
select is((select jsonb_build_object('tenant', tenant_id, 'customer', customer_id, 'contact', customer_contact_id,
    'client', client_name)
  from public.estimate_projects where id = 'c7680000-0000-4000-8000-000000000205'),
  jsonb_build_object('tenant', 'c7680000-0000-4000-8000-000000000101', 'customer', 'c7680000-0000-4000-8000-000000000401',
    'contact', 'c7680000-0000-4000-8000-000000000501', 'client', 'SCI Les Pins Fictive Rénovée'),
  '4 an affaire created linked stores its fiche''s name, whatever name was sent');
select is(pg_temp.cr_code(pg_temp.cr_run('c7680000-0000-4000-8000-000000000001',
  $$insert into public.estimate_projects (id, user_id, name, client_name, customer_id) values
    ('c7680000-0000-4000-8000-000000000206', 'c7680000-0000-4000-8000-000000000001', 'TI768 Affaire croisée',
      'Nom saisi', 'c7680000-0000-4000-8000-000000000411')$$)),
  '23503', '3 an affaire cannot be created with a fiche of another tenant');
select is((select count(*)::integer from public.estimate_projects where id = 'c7680000-0000-4000-8000-000000000206'), 0,
  '3 the refused creation wrote nothing');

-- ---------------------------------------------------------------------------
-- 5. The interlocutor in the offer identity.
-- ---------------------------------------------------------------------------
insert into cr_fx (key, value) values ('with contact', pg_temp.cr_capture());
select is((select value -> 'project' from cr_fx where key = 'with contact'),
  jsonb_build_object('name', 'TI768 Affaire liée', 'reference', null, 'estimateReference',
    (select estimate_reference from public.estimate_projects where id = 'c7680000-0000-4000-8000-000000000201'),
    'clientName', 'SCI Les Pins Fictive Rénovée', 'siteAddress', null,
    'clientContact', jsonb_build_object('name', 'Jean Marc Fictif', 'jobTitle', 'Conducteur de travaux',
      'phone', '06 00 00 00 01', 'email', null)),
  '5 the capture holds the interlocutor: « first last » with runs of spaces made one, empty fields null');
select ok(public.estimate_offer_identity_valid((select value from cr_fx where key = 'with contact')),
  '5 the identity validator accepts it');

update public.customer_contacts set phone = '06 99 99 99 99', job_title = 'Directeur de travaux'
where id = 'c7680000-0000-4000-8000-000000000501';
insert into cr_fx (key, value) values ('after change', pg_temp.cr_capture());
select is((select value -> 'project' -> 'clientContact' ->> 'phone' from cr_fx where key = 'with contact'), '06 00 00 00 01',
  '5 an identity captured before the interlocutor changed keeps the old one');
select is((select value -> 'project' -> 'clientContact' from cr_fx where key = 'after change'),
  jsonb_build_object('name', 'Jean Marc Fictif', 'jobTitle', 'Directeur de travaux', 'phone', '06 99 99 99 99', 'email', null),
  '5 a new capture reads the interlocutor as it now is');

select is(pg_temp.cr_run('c7680000-0000-4000-8000-000000000001',
  $$update public.estimate_projects set customer_contact_id = 'c7680000-0000-4000-8000-000000000502'
    where id = 'c7680000-0000-4000-8000-000000000201'$$), 'ok 1', 'fixture: the owner picks the interlocutor with only a last name');
select is((select pg_temp.cr_capture() -> 'project' -> 'clientContact'),
  jsonb_build_object('name', 'Fictive', 'jobTitle', null, 'phone', '06 00 00 00 02', 'email', 'c.fictive@example.test'),
  '5 an interlocutor without first name is named by its last name');

select is(pg_temp.cr_run('c7680000-0000-4000-8000-000000000002',
  $$delete from public.customer_contacts where id = 'c7680000-0000-4000-8000-000000000502'$$),
  'ok 1', '3 an admin deletes the affaire''s interlocutor');
select is((select jsonb_build_object('customer', customer_id, 'contact', customer_contact_id, 'client', client_name)
  from public.estimate_projects where id = 'c7680000-0000-4000-8000-000000000201'),
  jsonb_build_object('customer', 'c7680000-0000-4000-8000-000000000401', 'contact', null, 'client', 'SCI Les Pins Fictive Rénovée'),
  '3 deleting it clears it on the affaire, which keeps its fiche');
insert into cr_fx (key, value) values ('without contact', pg_temp.cr_capture());
select is((select value -> 'project' from cr_fx where key = 'without contact'),
  (select value -> 'project' from cr_fx where key = 'with contact') - 'clientContact',
  '5 without an interlocutor the capture has no clientContact key, the rest unchanged');
select ok(not ((select value -> 'project' from cr_fx where key = 'without contact') ? 'clientContact'),
  '5 not even a null one');
select ok(public.estimate_offer_identity_valid((select value from cr_fx where key = 'without contact')),
  '5 the identity validator still accepts the shape of every copy captured before');

select ok(not public.estimate_offer_identity_valid(jsonb_set((select value from cr_fx where key = 'with contact'),
  bad.path, bad.value, true)), '5 the identity validator refuses ' || bad.label)
from (values
  ('an unknown key in clientContact', '{project,clientContact,mobile}'::text[], '"06"'::jsonb),
  ('a blank name', '{project,clientContact,name}', '"  "'),
  ('a null name', '{project,clientContact,name}', 'null'),
  ('a number as phone', '{project,clientContact,phone}', '600000001'),
  ('an empty e-mail', '{project,clientContact,email}', '""'),
  ('a null clientContact', '{project,clientContact}', 'null'),
  ('a string as clientContact', '{project,clientContact}', '"Jean Marc Fictif"')
) bad(label, path, value);
select ok(not public.estimate_offer_identity_valid((select value from cr_fx where key = 'with contact')
  #- '{project,clientContact,name}'), '5 the identity validator refuses a clientContact without name');
select ok(not public.estimate_offer_identity_valid((select value from cr_fx where key = 'with contact')
  #- '{project,clientContact,email}'), '5 the identity validator refuses a clientContact without e-mail key');
select ok(not public.estimate_offer_identity_valid(jsonb_set((select value from cr_fx where key = 'without contact'),
  '{project,clientEmail}', '"x@example.test"', true)), '5 the project still refuses any other new key');

-- ---------------------------------------------------------------------------
-- 4b. Unlinking keeps the name.
-- ---------------------------------------------------------------------------
select is(pg_temp.cr_run('c7680000-0000-4000-8000-000000000001',
  $$update public.estimate_projects set customer_id = null, customer_contact_id = null
    where id = 'c7680000-0000-4000-8000-000000000201'$$), 'ok 1', '4 the owner unlinks the affaire');
select is((select client_name from public.estimate_projects where id = 'c7680000-0000-4000-8000-000000000201'),
  'SCI Les Pins Fictive Rénovée', '4 an unlinked affaire keeps the fiche''s last name as free text');
select is(pg_temp.cr_run('c7680000-0000-4000-8000-000000000001',
  $$update public.estimate_projects set client_name = 'Client libre de nouveau' where id = 'c7680000-0000-4000-8000-000000000201'$$),
  'ok 1', 'fixture: the owner types a free name again');
select is((select client_name from public.estimate_projects where id = 'c7680000-0000-4000-8000-000000000201'),
  'Client libre de nouveau', '4 an unlinked affaire takes a free name again');
update public.customers set name = 'SCI Les Pins Fictive' where id = 'c7680000-0000-4000-8000-000000000401';
select is((select client_name from public.estimate_projects where id = 'c7680000-0000-4000-8000-000000000201'),
  'Client libre de nouveau', '4 a later rename no longer reaches it');
select is((select client_name from public.estimate_projects where id = 'c7680000-0000-4000-8000-000000000202'),
  'SCI Les Pins Fictive', '4 while the archived one still follows');

-- ---------------------------------------------------------------------------
-- 6. A tenant with fiches but no affaire can still be deleted.
-- ---------------------------------------------------------------------------
insert into public.tenants (id, name, slug) values ('c7680000-0000-4000-8000-000000000103', 'Fiches à supprimer', 'fiches-a-supprimer');
insert into public.customers (id, tenant_id, name) values
  ('c7680000-0000-4000-8000-000000000421', 'c7680000-0000-4000-8000-000000000103', 'Client éphémère');
insert into public.customer_contacts (tenant_id, customer_id, last_name) values
  ('c7680000-0000-4000-8000-000000000103', 'c7680000-0000-4000-8000-000000000421', 'Éphémère');
-- The other rows a new tenant holds (feature flags…) restrict its deletion: remove them as the cleanups of the race
-- files do, every table but the fiches', which the tenant's deletion must take with it.
do $clean$
declare
  entry record;
begin
  for entry in
    select columns.table_schema, columns.table_name
    from information_schema.columns as columns
    join information_schema.tables as tables
      on tables.table_schema = columns.table_schema and tables.table_name = columns.table_name
    where columns.table_schema in ('public', 'private') and columns.column_name = 'tenant_id'
      and tables.table_type = 'BASE TABLE'
      and not (columns.table_schema = 'public' and columns.table_name in ('tenants', 'customers', 'customer_contacts'))
  loop
    execute format('delete from %I.%I where tenant_id = $1', entry.table_schema, entry.table_name)
      using 'c7680000-0000-4000-8000-000000000103'::uuid;
  end loop;
end
$clean$;
select lives_ok($$delete from public.tenants where id = 'c7680000-0000-4000-8000-000000000103'$$,
  '6 deleting a tenant removes its fiches and interlocutors');
select is((select count(*)::integer from public.customer_contacts where tenant_id = 'c7680000-0000-4000-8000-000000000103'),
  0, '6 no interlocutor is left');
select throws_ok($$delete from public.customers where id = 'c7680000-0000-4000-8000-000000000401'$$, '23503', null,
  '6 a fiche linked to an affaire cannot be deleted, even by the service');

select * from finish();
rollback;
