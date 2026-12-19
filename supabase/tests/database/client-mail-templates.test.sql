-- TI-859: the client mail of a quote follows, text by text, the member's own template, else the company's, else the
-- standard text. Each member keeps their own templates and signature in their active tenant, which nobody else reads
-- or changes; the company's are read by its members and written by its admins only. An interlocutor carries a
-- civility.
--
-- Covers the migration 20261219054500_client_mail_templates.sql. Failure modes:
--   P1 a member cannot add, read, change or delete their own templates;
--   P2 the member of a row is chosen by the caller at insert, a row is filed under a tenant other than the active
--      one, or under the active one while the writer named another; an update changes either key;
--   P3 another member of the same tenant (an admin included) or of another tenant reads, changes or deletes it;
--   P4 a member of two tenants reads in one the templates written in the other;
--   P5 a text longer than its bound, blank, a subject on two lines, or a row without any text, is stored;
--   P6 anon touches the table, or a writer without a user session (service role) writes a row;
--   P7 a revoked membership keeps its templates.
--   C1 a member cannot read the company's templates, or reads another company's, or its author;
--   C2 they are written directly, by anon, by a member who is not an admin, by a global admin without a local admin
--      role, or by an admin of two tenants into the inactive one, or into the active one while their screen read
--      the other;
--   C3 a save leaves two rows or drops a text passed NULL on purpose; a reset fails when repeated;
--   C4 a text out of its bounds is stored through the function.
--   K1 a civility other than madame, monsieur or NULL is stored, or a writer cannot set, change or remove it.
-- Every statement goes through pg_temp.cm_run (role and JWT subject switched in a sub-block), so a red assertion
-- fails on its own reason and the suite runs to the end. Fixtures rolled back at the end.

begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

-- ---------------------------------------------------------------------------
-- Identities: 1 admin owner of tenant A (also an admin of tenant B, not their default), 2 engineer of tenant A,
-- 3 engineer of tenant A and viewer of tenant B, 4 admin owner of tenant B, 6 a platform admin who is only a viewer
-- of tenant A.
-- ---------------------------------------------------------------------------
insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data,
  raw_user_meta_data, created_at, updated_at, confirmation_token, email_change, email_change_token_new,
  recovery_token
)
select
  '00000000-0000-0000-0000-000000000000', fixture.id, 'authenticated', 'authenticated', fixture.email,
  crypt('test-password', gen_salt('bf')), now(), fixture.app_meta,
  '{}'::jsonb, now(), now(), '', '', '', ''
from (
  values
    ('7e859000-0000-4000-8000-000000000001'::uuid, 'client-mail-admin-a@example.test', '{"provider":"email","providers":["email"]}'::jsonb),
    ('7e859000-0000-4000-8000-000000000002'::uuid, 'client-mail-engineer-a1@example.test', '{"provider":"email","providers":["email"]}'::jsonb),
    ('7e859000-0000-4000-8000-000000000003'::uuid, 'client-mail-engineer-a2@example.test', '{"provider":"email","providers":["email"]}'::jsonb),
    ('7e859000-0000-4000-8000-000000000004'::uuid, 'client-mail-admin-b@example.test', '{"provider":"email","providers":["email"]}'::jsonb),
    ('7e859000-0000-4000-8000-000000000006'::uuid, 'client-mail-global-admin@example.test', '{"provider":"email","providers":["email"],"role":"admin"}'::jsonb)
) as fixture(id, email, app_meta);

create temporary table cm_fx (key text primary key, id uuid not null) on commit drop;
grant select on cm_fx to authenticated;

insert into cm_fx (key, id)
select case membership.user_id
    when '7e859000-0000-4000-8000-000000000001' then 'tenant_a'
    else 'tenant_b'
  end,
  membership.tenant_id
from public.tenant_memberships membership
where membership.user_id in ('7e859000-0000-4000-8000-000000000001', '7e859000-0000-4000-8000-000000000004')
  and membership.is_default
  and membership.role = 'admin';

insert into cm_fx (key, id) values
  ('admin_a', '7e859000-0000-4000-8000-000000000001'),
  ('engineer_1', '7e859000-0000-4000-8000-000000000002'),
  ('engineer_2', '7e859000-0000-4000-8000-000000000003'),
  ('admin_b', '7e859000-0000-4000-8000-000000000004'),
  ('global_admin', '7e859000-0000-4000-8000-000000000006');

create function pg_temp.fx(p_key text)
returns uuid
language sql
stable
as $$
  select id from cm_fx where key = p_key
$$;

select is(
  (select count(*)::integer from cm_fx where key in ('tenant_a', 'tenant_b')),
  2,
  'fixture: owners 1 and 4 each administer their own personal tenant'
);

delete from public.tenant_memberships
where user_id in (pg_temp.fx('engineer_1'), pg_temp.fx('engineer_2'), pg_temp.fx('global_admin'));

insert into public.tenant_memberships (id, tenant_id, user_id, role, is_default)
select fixture.id, pg_temp.fx(fixture.tenant_key), pg_temp.fx(fixture.user_key), fixture.role, fixture.is_default
from (
  values
    ('7e859000-0000-4000-8000-000000000021'::uuid, 'tenant_a', 'engineer_1', 'engineer'::public.tenant_role, true),
    ('7e859000-0000-4000-8000-000000000031'::uuid, 'tenant_a', 'engineer_2', 'engineer'::public.tenant_role, true),
    ('7e859000-0000-4000-8000-000000000032'::uuid, 'tenant_b', 'engineer_2', 'viewer'::public.tenant_role, false),
    ('7e859000-0000-4000-8000-000000000061'::uuid, 'tenant_a', 'global_admin', 'viewer'::public.tenant_role, true),
    ('7e859000-0000-4000-8000-000000000012'::uuid, 'tenant_b', 'admin_a', 'admin'::public.tenant_role, false)
) as fixture(id, tenant_key, user_key, role, is_default);

-- Makes a tenant the member's active one (their default membership), in two steps for the single-default index.
create function pg_temp.cm_activate(p_user_key text, p_tenant_key text)
returns void
language sql
as $$
  update public.tenant_memberships set is_default = false where user_id = pg_temp.fx(p_user_key);
  update public.tenant_memberships set is_default = true
  where user_id = pg_temp.fx(p_user_key) and tenant_id = pg_temp.fx(p_tenant_key);
$$;

create function pg_temp.cm_sign_in(p_user_key text)
returns void
language plpgsql
as $sign$
begin
  if p_user_key = 'anon' then
    execute 'set local role anon';
    return;
  end if;
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', pg_temp.fx(p_user_key)::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', pg_temp.fx(p_user_key), 'role', 'authenticated',
    'app_metadata', case when p_user_key = 'global_admin' then jsonb_build_object('role', 'admin') else '{}'::jsonb end)::text, true);
end;
$sign$;

create function pg_temp.cm_sign_out()
returns void
language plpgsql
as $sign$
begin
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
end;
$sign$;

-- Runs one statement as a signed-in member (or anon). Returns « ok <rows> » or « <sqlstate> <message> ».
create function pg_temp.cm_run(p_user_key text, p_sql text)
returns text
language plpgsql
as $run$
declare
  run_result text;
  affected bigint;
begin
  begin
    perform pg_temp.cm_sign_in(p_user_key);
    execute p_sql;
    get diagnostics affected = row_count;
    run_result := 'ok ' || affected;
  exception when others then
    run_result := sqlstate || ' ' || sqlerrm;
  end;
  perform pg_temp.cm_sign_out();
  return run_result;
end;
$run$;

-- A row's texts, « - » for a text left NULL.
create function pg_temp.cm_texts(variadic p_texts text[])
returns text
language sql
immutable
as $$
  select string_agg(coalesce(entry, '-'), '/' order by position) from unnest(p_texts) with ordinality as texts(entry, position)
$$;

-- What a member sees of the personal table: « tenant:member:texts » of each row, in order.
create function pg_temp.cm_seen(p_user_key text)
returns text
language plpgsql
as $seen$
declare
  seen text;
begin
  perform pg_temp.cm_sign_in(p_user_key);
  select coalesce(string_agg(
      format('%s:%s:%s',
        (select key from cm_fx where id = template.tenant_id and key like 'tenant_%'),
        (select key from cm_fx where id = template.user_id and key not like 'tenant_%'),
        pg_temp.cm_texts(template.preliminary_subject, template.preliminary_body, template.quote_subject,
          template.quote_body, template.signature)),
      ' | ' order by (select key from cm_fx where id = template.tenant_id and key like 'tenant_%'),
        (select key from cm_fx where id = template.user_id and key not like 'tenant_%')), '')
    into seen
  from public.client_mail_personal_templates template;
  perform pg_temp.cm_sign_out();
  return seen;
end;
$seen$;

-- What both tables hold, read as their owner: the company rows, « || », the personal rows.
create function pg_temp.cm_all()
returns text
language sql
as $$
  select
    (select coalesce(string_agg(
        format('%s:%s:%s',
          (select key from cm_fx where id = company.tenant_id and key like 'tenant_%'),
          (select key from cm_fx where id = company.updated_by and key not like 'tenant_%'),
          pg_temp.cm_texts(company.preliminary_subject, company.preliminary_body, company.quote_subject, company.quote_body)),
        ' | ' order by (select key from cm_fx where id = company.tenant_id and key like 'tenant_%')), '')
      from public.tenant_client_mail_templates company
      where company.tenant_id in (select id from cm_fx))
    || ' || ' ||
    (select coalesce(string_agg(
        format('%s:%s:%s',
          (select key from cm_fx where id = template.tenant_id and key like 'tenant_%'),
          (select key from cm_fx where id = template.user_id and key not like 'tenant_%'),
          pg_temp.cm_texts(template.preliminary_subject, template.preliminary_body, template.quote_subject,
            template.quote_body, template.signature)),
        ' | ' order by (select key from cm_fx where id = template.tenant_id and key like 'tenant_%'),
          (select key from cm_fx where id = template.user_id and key not like 'tenant_%')), '')
      from public.client_mail_personal_templates template
      where template.user_id in (select id from cm_fx))
$$;

-- What a member reads of the company table: « tenant:texts » of each row.
create function pg_temp.cm_company(p_user_key text)
returns text
language plpgsql
as $company$
declare
  seen text;
begin
  perform pg_temp.cm_sign_in(p_user_key);
  select coalesce(string_agg(
      format('%s:%s', (select key from cm_fx where id = company.tenant_id and key like 'tenant_%'),
        pg_temp.cm_texts(company.preliminary_subject, company.preliminary_body, company.quote_subject, company.quote_body)),
      ' | ' order by (select key from cm_fx where id = company.tenant_id and key like 'tenant_%')), '')
    into seen
  from (select tenant_id, preliminary_subject, preliminary_body, quote_subject, quote_body
        from public.tenant_client_mail_templates) company;
  perform pg_temp.cm_sign_out();
  return seen;
end;
$company$;

-- ---------------------------------------------------------------------------
-- Contract.
-- ---------------------------------------------------------------------------
select is(
  (select array_agg(format('%s:%s:%s', class.relname, class.relrowsecurity, class.relforcerowsecurity) order by class.relname)
   from pg_class class
   where class.oid in ('public.client_mail_personal_templates'::regclass, 'public.tenant_client_mail_templates'::regclass)),
  array['client_mail_personal_templates:t:t', 'tenant_client_mail_templates:t:t'],
  'row level security is enabled and forced on both tables'
);
select is(
  (select array_agg(format('%s:%s', policy.tablename, policy.cmd) order by policy.tablename, policy.cmd) from pg_policies policy
   where policy.schemaname = 'public'
     and policy.tablename in ('client_mail_personal_templates', 'tenant_client_mail_templates')),
  array[
    'client_mail_personal_templates:DELETE', 'client_mail_personal_templates:INSERT',
    'client_mail_personal_templates:SELECT', 'client_mail_personal_templates:UPDATE',
    'tenant_client_mail_templates:SELECT'
  ],
  'one policy per command on the personal table; the company table is only read directly'
);
select is(
  (select format('%s -> %s %s', constraint_.conkey, constraint_.confrelid::regclass, constraint_.confdeltype)
   from pg_constraint constraint_
   where constraint_.conrelid = 'public.client_mail_personal_templates'::regclass and constraint_.contype = 'f'),
  '{1,2} -> tenant_memberships c',
  'P7 personal templates belong to a membership and go with it'
);
select ok(
  not has_table_privilege('anon', 'public.client_mail_personal_templates', 'SELECT')
    and not has_table_privilege('anon', 'public.client_mail_personal_templates', 'INSERT')
    and not has_table_privilege('anon', 'public.tenant_client_mail_templates', 'SELECT')
    and not has_table_privilege('anon', 'public.tenant_client_mail_templates', 'INSERT'),
  'P6 anon holds no privilege on either table'
);
select ok(
  not has_table_privilege('authenticated', 'public.tenant_client_mail_templates', 'INSERT')
    and not has_table_privilege('authenticated', 'public.tenant_client_mail_templates', 'UPDATE')
    and not has_table_privilege('authenticated', 'public.tenant_client_mail_templates', 'DELETE'),
  'C2 a signed-in user holds no write privilege on the company table'
);
select ok(
  has_column_privilege('authenticated', 'public.tenant_client_mail_templates', 'tenant_id', 'SELECT')
    and has_column_privilege('authenticated', 'public.tenant_client_mail_templates', 'preliminary_subject', 'SELECT')
    and has_column_privilege('authenticated', 'public.tenant_client_mail_templates', 'preliminary_body', 'SELECT')
    and has_column_privilege('authenticated', 'public.tenant_client_mail_templates', 'quote_subject', 'SELECT')
    and has_column_privilege('authenticated', 'public.tenant_client_mail_templates', 'quote_body', 'SELECT')
    and not has_column_privilege('authenticated', 'public.tenant_client_mail_templates', 'updated_by', 'SELECT')
    and not has_column_privilege('authenticated', 'public.tenant_client_mail_templates', 'updated_at', 'SELECT'),
  'C1 members read the tenant and the four texts, never the author or the date'
);
select ok(
  not has_function_privilege('anon', 'public.save_tenant_client_mail_templates(text, text, text, text, uuid)', 'EXECUTE')
    and not has_function_privilege('anon', 'public.reset_tenant_client_mail_templates(uuid)', 'EXECUTE')
    and has_function_privilege('authenticated', 'public.save_tenant_client_mail_templates(text, text, text, text, uuid)', 'EXECUTE')
    and has_function_privilege('authenticated', 'public.reset_tenant_client_mail_templates(uuid)', 'EXECUTE')
    and not has_function_privilege('authenticated', 'private.client_mail_template_admin_tenant()', 'EXECUTE'),
  'C2 the two functions are for signed-in users; the admin lookup is not callable'
);
select is(
  (select array_agg(format('%s:%s:%s', procedure.proname, procedure.prosecdef, 'search_path=""' = any(procedure.proconfig))
     order by procedure.proname)
   from pg_proc procedure
   where procedure.oid in (
     'public.save_tenant_client_mail_templates(text, text, text, text, uuid)'::regprocedure,
     'public.reset_tenant_client_mail_templates(uuid)'::regprocedure,
     'private.client_mail_template_admin_tenant()'::regprocedure)),
  array[
    'client_mail_template_admin_tenant:t:t',
    'reset_tenant_client_mail_templates:t:t',
    'save_tenant_client_mail_templates:t:t'
  ],
  'C2 the definer functions run with an empty search path'
);
select ok(
  has_column_privilege('authenticated', 'public.customer_contacts', 'civility', 'UPDATE')
    and has_column_privilege('authenticated', 'public.customer_contacts', 'civility', 'SELECT')
    and not has_column_privilege('anon', 'public.customer_contacts', 'civility', 'SELECT'),
  'K1 the civility is read and changed like the other columns of an interlocutor'
);

-- ---------------------------------------------------------------------------
-- P1, P2, P6: a member adds their own; member and tenant are the database's.
-- ---------------------------------------------------------------------------
select matches(
  pg_temp.cm_run('anon', 'select * from public.client_mail_personal_templates'),
  '^42501 ',
  'P6 anon cannot read the personal templates'
);
select matches(
  pg_temp.cm_run('anon', 'select * from public.tenant_client_mail_templates'),
  '^42501 ',
  'P6 anon cannot read the company templates'
);
select is(
  pg_temp.cm_run('engineer_1', $$insert into public.client_mail_personal_templates (quote_subject, signature)
    values ('{affaire} – devis', E'Camille\nChargée d''affaires')$$),
  'ok 1',
  'P1 a member adds their templates without naming themself or the tenant'
);
select is(
  pg_temp.cm_run('engineer_2', format(
    'insert into public.client_mail_personal_templates (tenant_id, preliminary_body) values (%L, %L)',
    pg_temp.fx('tenant_b'), 'Bonjour, voici notre estimation.')),
  'P0001 CLIENT_MAIL_TENANT_CHANGED',
  'P2 an insert that names another tenant of the member than the active one is refused, not refiled'
);
select is(
  pg_temp.cm_run('engineer_2', format(
    'insert into public.client_mail_personal_templates (tenant_id, user_id, preliminary_body) values (%L, %L, %L)',
    pg_temp.fx('tenant_a'), pg_temp.fx('admin_a'), 'Bonjour, voici notre estimation.')),
  'ok 1',
  'P2 an insert that names the active tenant and another member goes through'
);
select is(
  pg_temp.cm_all(),
  E' || tenant_a:engineer_1:-/-/{affaire} – devis/-/Camille\nChargée d''affaires'
    || ' | tenant_a:engineer_2:-/Bonjour, voici notre estimation./-/-/-',
  'P2 and lands under the caller, whoever was named, the refused ones leaving nothing'
);
select is(
  pg_temp.cm_seen('engineer_1'),
  E'tenant_a:engineer_1:-/-/{affaire} – devis/-/Camille\nChargée d''affaires',
  'P1 a member reads their own templates only'
);
select throws_ok(
  $$insert into public.client_mail_personal_templates (tenant_id, user_id, quote_subject)
    values ('$$ || pg_temp.fx('tenant_a') || $$', '$$ || pg_temp.fx('admin_a') || $$', 'Devis')$$,
  '42501', 'CLIENT_MAIL_PERSONAL_TEMPLATE_USER_ONLY',
  'P6 a writer without a user session (service role) writes no personal template'
);

-- ---------------------------------------------------------------------------
-- P3: nobody else reads or writes it.
-- ---------------------------------------------------------------------------
select is(pg_temp.cm_seen('admin_a'), '', 'P3 the tenant admin sees no member''s templates');
select is(pg_temp.cm_seen('admin_b'), '', 'P3 a member of another tenant sees none');
select is(
  pg_temp.cm_run('admin_a', format(
    $$update public.client_mail_personal_templates set quote_subject = 'Piraté' where user_id = %L$$,
    pg_temp.fx('engineer_1'))),
  'ok 0',
  'P3 the tenant admin changes nothing'
);
select is(
  pg_temp.cm_run('engineer_2', format(
    'delete from public.client_mail_personal_templates where user_id = %L', pg_temp.fx('engineer_1'))),
  'ok 0',
  'P3 a colleague of the same tenant deletes nothing'
);
select is(
  pg_temp.cm_run('admin_b', 'delete from public.client_mail_personal_templates'),
  'ok 0',
  'P3 a member of another tenant deletes nothing'
);

-- ---------------------------------------------------------------------------
-- P1, P2: changing; the keys never move.
-- ---------------------------------------------------------------------------
select matches(
  pg_temp.cm_run('engineer_1', format(
    $$update public.client_mail_personal_templates set quote_subject = 'Devis', user_id = %L$$, pg_temp.fx('engineer_2'))),
  '^(42501 CLIENT_MAIL_PERSONAL_TEMPLATE_KEY_IMMUTABLE|42501 new row violates)',
  'P2 an update cannot hand the templates to another member'
);
select matches(
  pg_temp.cm_run('engineer_2', format(
    $$update public.client_mail_personal_templates set tenant_id = %L$$, pg_temp.fx('tenant_b'))),
  '^42501 CLIENT_MAIL_PERSONAL_TEMPLATE_KEY_IMMUTABLE',
  'P2 nor move them to another of the member''s tenants'
);
select is(
  pg_temp.cm_run('engineer_1', $$update public.client_mail_personal_templates
    set quote_subject = null, quote_body = E'Bonjour,\n\nVoici notre devis.'$$),
  'ok 1',
  'P1 a member changes their own templates, a text back to NULL included'
);
select matches(
  pg_temp.cm_run('engineer_1', $$insert into public.client_mail_personal_templates (quote_subject) values ('Second')$$),
  '^23505 ',
  'P1 a member holds one row per tenant'
);

-- ---------------------------------------------------------------------------
-- P5: bounds.
-- ---------------------------------------------------------------------------
select matches(
  pg_temp.cm_run('engineer_1', format('update public.client_mail_personal_templates set quote_subject = %L', repeat('s', 201))),
  '^23514 .*quote_subject_check', 'P5 a subject over 200 characters is refused'
);
select matches(
  pg_temp.cm_run('engineer_1', format('update public.client_mail_personal_templates set preliminary_subject = %L', E'Objet\nsur deux lignes')),
  '^23514 .*preliminary_subject_check', 'P5 a subject on two lines is refused'
);
select matches(
  pg_temp.cm_run('engineer_1', format('update public.client_mail_personal_templates set quote_subject = %L', E'Objet\rretour')),
  '^23514 .*quote_subject_check', 'P5 a carriage return in a subject too'
);
select matches(
  pg_temp.cm_run('engineer_1', format('update public.client_mail_personal_templates set preliminary_body = %L', repeat('b', 4001))),
  '^23514 .*preliminary_body_check', 'P5 a body over 4000 characters is refused'
);
select matches(
  pg_temp.cm_run('engineer_1', format('update public.client_mail_personal_templates set quote_body = %L', E' \t\n ')),
  '^23514 .*quote_body_check', 'P5 a blank body is refused'
);
select matches(
  pg_temp.cm_run('engineer_1', format('update public.client_mail_personal_templates set signature = %L', repeat('g', 601))),
  '^23514 .*signature_check', 'P5 a signature over 600 characters is refused'
);
select matches(
  pg_temp.cm_run('engineer_1', $$update public.client_mail_personal_templates
    set preliminary_subject = null, preliminary_body = null, quote_subject = null, quote_body = null, signature = null$$),
  '^23514 .*not_empty_check', 'P5 a row without any text is refused'
);
select is(
  pg_temp.cm_run('engineer_1', format(
    'update public.client_mail_personal_templates set quote_subject = %L, quote_body = %L, signature = %L',
    repeat('s', 200), repeat('b', 4000), repeat('g', 600))),
  'ok 1', 'P5 each text at its bound is stored'
);

-- ---------------------------------------------------------------------------
-- P4, P7: per tenant; a revoked membership takes its templates away.
-- ---------------------------------------------------------------------------
select pg_temp.cm_activate('engineer_2', 'tenant_b');
select is(pg_temp.cm_seen('engineer_2'), '', 'P4 in tenant B the member sees nothing of what they wrote in tenant A');
select is(
  pg_temp.cm_run('engineer_2', $$insert into public.client_mail_personal_templates (signature) values ('Signature B')$$),
  'ok 1', 'P4 and writes there a row of its own'
);
select is(pg_temp.cm_seen('engineer_2'), 'tenant_b:engineer_2:-/-/-/-/Signature B', 'P4 which is the only one read there');
select pg_temp.cm_activate('engineer_2', 'tenant_a');
select is(
  pg_temp.cm_seen('engineer_2'), 'tenant_a:engineer_2:-/Bonjour, voici notre estimation./-/-/-',
  'P4 back in tenant A, tenant A''s row'
);
delete from public.tenant_memberships
where user_id = pg_temp.fx('engineer_2') and tenant_id = pg_temp.fx('tenant_b');
select is(
  (select count(*)::integer from public.client_mail_personal_templates
   where user_id = pg_temp.fx('engineer_2') and tenant_id = pg_temp.fx('tenant_b')),
  0, 'P7 the membership of tenant B revoked, its templates are gone'
);
select is(
  pg_temp.cm_run('engineer_2', 'delete from public.client_mail_personal_templates'),
  'ok 1', 'P1 a member deletes their own row (back to the company''s templates)'
);
delete from public.client_mail_personal_templates where user_id = pg_temp.fx('engineer_1');
select is(
  pg_temp.cm_run('engineer_1', $$insert into public.client_mail_personal_templates (signature) values ('Perso 1')$$),
  'ok 1', 'fixture: one personal row watched by the company checks'
);

-- ---------------------------------------------------------------------------
-- C: the company's templates, written by the admins of the active tenant through two functions.
-- ---------------------------------------------------------------------------
select matches(
  pg_temp.cm_run('engineer_1', $$insert into public.tenant_client_mail_templates (quote_subject) values ('Direct')$$),
  '^42501 ', 'C2 a member writes nothing directly'
);
select matches(
  pg_temp.cm_run('anon', $$select public.save_tenant_client_mail_templates('Objet', null, null, null)$$),
  '^42501 ', 'C2 anon cannot save'
);
select is(
  pg_temp.cm_run('engineer_1', $$select public.save_tenant_client_mail_templates('Objet', null, null, null)$$),
  '42501 TENANT_CLIENT_MAIL_TEMPLATES_ADMIN_ONLY', 'C2 an engineer cannot save'
);
select is(
  pg_temp.cm_run('global_admin', $$select public.save_tenant_client_mail_templates('Objet', null, null, null)$$),
  '42501 TENANT_CLIENT_MAIL_TEMPLATES_ADMIN_ONLY', 'C2 a platform admin without a local admin role cannot save'
);
select is(
  pg_temp.cm_run('engineer_1', 'select public.reset_tenant_client_mail_templates()'),
  '42501 TENANT_CLIENT_MAIL_TEMPLATES_ADMIN_ONLY', 'C2 nor reset'
);
select is(pg_temp.cm_all(), ' || tenant_a:engineer_1:-/-/-/-/Perso 1', 'C2 the refusals wrote nothing');

select is(
  pg_temp.cm_run('admin_b', $$select public.save_tenant_client_mail_templates(null, null, 'Devis B', 'Corps B')$$),
  'ok 1', 'C3 the admin of tenant B saves its templates'
);
select is(
  pg_temp.cm_run('admin_a', $$select public.save_tenant_client_mail_templates('Estimation A', 'Corps estimation A', 'Devis A', null)$$),
  'ok 1', 'C3 the admin of tenant A saves into their active tenant, though they also administer tenant B'
);
select is(
  pg_temp.cm_all(),
  'tenant_a:admin_a:Estimation A/Corps estimation A/Devis A/- | tenant_b:admin_b:-/-/Devis B/Corps B'
    || ' || tenant_a:engineer_1:-/-/-/-/Perso 1',
  'C2, C3 each in its own tenant under its admin''s name; the personal row untouched'
);
select is(
  pg_temp.cm_run('admin_a', $$select public.save_tenant_client_mail_templates(null, 'Corps estimation A2', null, 'Corps devis A2')$$),
  'ok 1', 'C3 saving again replaces the four texts'
);
select is(
  pg_temp.cm_all(),
  'tenant_a:admin_a:-/Corps estimation A2/-/Corps devis A2 | tenant_b:admin_b:-/-/Devis B/Corps B'
    || ' || tenant_a:engineer_1:-/-/-/-/Perso 1',
  'C3 one row per tenant, a text passed NULL back to the standard; tenant B''s untouched'
);
-- An admin of both tenants whose screen read tenant B while they work in tenant A (a tab left open).
select is(
  pg_temp.cm_run('admin_a', format('select public.save_tenant_client_mail_templates(%L, null, null, null, %L)', 'Texte de B', pg_temp.fx('tenant_b'))),
  'P0001 CLIENT_MAIL_TENANT_CHANGED', 'C2 a save that names another tenant than the active one is refused'
);
select is(
  pg_temp.cm_run('admin_a', format('select public.reset_tenant_client_mail_templates(%L)', pg_temp.fx('tenant_b'))),
  'P0001 CLIENT_MAIL_TENANT_CHANGED', 'C2 a reset too'
);
select is(
  pg_temp.cm_run('engineer_1', format('select public.reset_tenant_client_mail_templates(%L)', pg_temp.fx('tenant_a'))),
  '42501 TENANT_CLIENT_MAIL_TEMPLATES_ADMIN_ONLY', 'C2 naming the active tenant gives no right to a member who is not its admin'
);
select is(
  pg_temp.cm_all(),
  'tenant_a:admin_a:-/Corps estimation A2/-/Corps devis A2 | tenant_b:admin_b:-/-/Devis B/Corps B'
    || ' || tenant_a:engineer_1:-/-/-/-/Perso 1',
  'C2 these refusals wrote and removed nothing in either tenant'
);
select is(
  pg_temp.cm_run('admin_a', format('select public.save_tenant_client_mail_templates(null, %L, null, %L, %L)', 'Corps estimation A2', 'Corps devis A2', pg_temp.fx('tenant_a'))),
  'ok 1', 'C3 a save that names the active tenant goes through'
);
select is(
  pg_get_function_result('public.save_tenant_client_mail_templates(text, text, text, text, uuid)'::regprocedure),
  'TABLE(tenant_id uuid, preliminary_subject text, preliminary_body text, quote_subject text, quote_body text)',
  'C1 the save answers the texts, never the author'
);

select is(pg_temp.cm_company('engineer_1'), 'tenant_a:-/Corps estimation A2/-/Corps devis A2', 'C1 a member reads their company''s templates only');
select is(pg_temp.cm_company('global_admin'), 'tenant_a:-/Corps estimation A2/-/Corps devis A2', 'C1 a viewer too');
select is(pg_temp.cm_company('admin_b'), 'tenant_b:-/-/Devis B/Corps B', 'C1 tenant B reads its own');
select matches(
  pg_temp.cm_run('engineer_1', 'select updated_by from public.tenant_client_mail_templates'),
  '^42501 ', 'C1 the author is not readable'
);
select matches(
  pg_temp.cm_run('engineer_1', 'select * from public.tenant_client_mail_templates'),
  '^42501 ', 'C1 nor the whole row'
);
select matches(
  pg_temp.cm_run('admin_a', 'delete from public.tenant_client_mail_templates'),
  '^42501 ', 'C2 an admin deletes nothing directly'
);

select matches(
  pg_temp.cm_run('admin_a', format('select public.save_tenant_client_mail_templates(%L, null, null, null)', repeat('s', 201))),
  '^23514 .*preliminary_subject_check', 'C4 a subject over 200 characters is refused'
);
select matches(
  pg_temp.cm_run('admin_a', format('select public.save_tenant_client_mail_templates(null, null, %L, null)', E'Devis\nsuite')),
  '^23514 .*quote_subject_check', 'C4 a subject on two lines too'
);
select matches(
  pg_temp.cm_run('admin_a', format('select public.save_tenant_client_mail_templates(null, %L, null, null)', repeat('b', 4001))),
  '^23514 .*preliminary_body_check', 'C4 a body over 4000 characters too'
);
select matches(
  pg_temp.cm_run('admin_a', format('select public.save_tenant_client_mail_templates(null, null, null, %L)', E' \n ')),
  '^23514 .*quote_body_check', 'C4 a blank body too'
);
select matches(
  pg_temp.cm_run('admin_a', 'select public.save_tenant_client_mail_templates(null, null, null, null)'),
  '^23514 .*not_empty_check', 'C4 four NULL texts are a reset, not a save'
);
select is(
  pg_temp.cm_company('engineer_1'), 'tenant_a:-/Corps estimation A2/-/Corps devis A2',
  'C4 the refusals left the templates as they were'
);

select pg_temp.cm_activate('admin_a', 'tenant_b');
select is(
  pg_temp.cm_run('admin_a', 'select public.reset_tenant_client_mail_templates()'),
  'ok 1', 'C3 an admin of two tenants resets the active one'
);
select is(
  pg_temp.cm_all(),
  'tenant_a:admin_a:-/Corps estimation A2/-/Corps devis A2 || tenant_a:engineer_1:-/-/-/-/Perso 1',
  'C2, C3 tenant B''s row is gone; tenant A''s and the personal row stay'
);
select is(
  pg_temp.cm_run('admin_a', 'select public.reset_tenant_client_mail_templates()'),
  'ok 1', 'C3 repeating the reset is harmless'
);
select pg_temp.cm_activate('admin_a', 'tenant_a');

-- ---------------------------------------------------------------------------
-- K1: the civility of an interlocutor.
-- ---------------------------------------------------------------------------
select is(
  pg_temp.cm_run('engineer_1', format(
    $$insert into public.customers (id, tenant_id, name, created_by)
      values ('7e859000-0000-4000-8000-0000000000c1', %L, 'Client fictif TI-859', %L)$$,
    pg_temp.fx('tenant_a'), pg_temp.fx('engineer_1'))),
  'ok 1', 'fixture: a fiche in tenant A'
);
select is(
  pg_temp.cm_run('engineer_1', format(
    $$insert into public.customer_contacts (id, tenant_id, customer_id, last_name, civility, created_by)
      values ('7e859000-0000-4000-8000-0000000000d1', %L, '7e859000-0000-4000-8000-0000000000c1', 'Martin', 'madame', %L)$$,
    pg_temp.fx('tenant_a'), pg_temp.fx('engineer_1'))),
  'ok 1', 'K1 a writer adds an interlocutor with a civility'
);
select is(
  pg_temp.cm_run('engineer_1', $$update public.customer_contacts set civility = 'monsieur'
    where id = '7e859000-0000-4000-8000-0000000000d1'$$),
  'ok 1', 'K1 and changes it'
);
select is(
  pg_temp.cm_run('engineer_1', $$update public.customer_contacts set civility = null
    where id = '7e859000-0000-4000-8000-0000000000d1'$$),
  'ok 1', 'K1 or removes it'
);
select matches(
  pg_temp.cm_run('engineer_1', $$update public.customer_contacts set civility = 'docteur'
    where id = '7e859000-0000-4000-8000-0000000000d1'$$),
  '^23514 .*customer_contacts_civility_check', 'K1 another value is refused'
);
select matches(
  pg_temp.cm_run('engineer_1', $$update public.customer_contacts set civility = 'Madame'
    where id = '7e859000-0000-4000-8000-0000000000d1'$$),
  '^23514 .*customer_contacts_civility_check', 'K1 its capitalised form too'
);
select ok(
  (select civility is null from public.customer_contacts where id = '7e859000-0000-4000-8000-0000000000d1'),
  'K1 the refusals left the civility as the writer left it'
);

select * from finish();
rollback;
