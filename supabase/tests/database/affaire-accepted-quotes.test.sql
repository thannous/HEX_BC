begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select plan(10);

create function pg_temp.fixture(n integer) returns uuid language sql immutable as $$
  select ('9cf10000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;
create function pg_temp.sign_in(n integer) returns void language sql as $$
  select set_config('request.jwt.claim.sub', pg_temp.fixture(n)::text, true);
  select set_config('request.jwt.claims', jsonb_build_object('role', 'authenticated', 'sub', pg_temp.fixture(n))::text, true);
$$;

select table_privs_are('public', 'affaire_accepted_quotes', 'anon', array[]::text[], 'anonymous clients cannot read comparisons');
select table_privs_are('public', 'affaire_accepted_quotes', 'authenticated', array['SELECT'], 'members cannot write snapshots directly');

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

insert into public.affaire_intake_uploads (id,tenant_id,project_id,created_by)
select pg_temp.fixture(30+n), pg_temp.fixture(10+n), pg_temp.fixture(20+n), pg_temp.fixture(1+2*n) from generate_series(0,1) n;
insert into public.affaire_intake_documents (id,tenant_id,project_id,upload_id,file_name,document_kind,classification_status,upload_status,classification_source)
select pg_temp.fixture(40+n), pg_temp.fixture(10+n), pg_temp.fixture(20+n), pg_temp.fixture(30+n),
  'Devis.pdf','accepted_quote','classified','uploaded','manual' from generate_series(0,1) n;
create function pg_temp.confirm_quote(n integer, actor integer, stale boolean) returns void language sql as $$
  insert into public.affaire_accepted_quotes(tenant_id,project_id,document_id,document_updated_at,file_name,sha256,currency,total_ht_cents,lines,confirmed_by)
  select tenant_id,project_id,id,updated_at - case when stale then interval '1 second' else interval '0' end,
    file_name,repeat('b',64),'EUR',100,'[{}]',pg_temp.fixture(actor)
  from public.affaire_intake_documents where id = pg_temp.fixture(40+n);
$$;
set local role service_role;
select throws_ok($$select pg_temp.confirm_quote(0,2,false)$$, '23514', null, 'non-owner cannot confirm');
select throws_ok($$select pg_temp.confirm_quote(0,1,true)$$, '23514', null, 'stale document');
reset role;
update public.affaire_intake_documents set document_kind = 'commercial_quote' where id = pg_temp.fixture(40);
set local role service_role;
select throws_ok($$select pg_temp.confirm_quote(0,1,false)$$, '23514', null, 'a classified offer is not an accepted quote');
reset role;
update public.affaire_intake_documents set document_kind = 'accepted_quote' where id = pg_temp.fixture(40);
set local role service_role;
select pg_temp.confirm_quote(0,1,false);
select pg_temp.confirm_quote(1,3,false);
select throws_ok($$select pg_temp.confirm_quote(0,1,false)$$, '23505', null, 'one sale per document');
set local role authenticated;
select pg_temp.sign_in(1);
select results_eq($$select project_id from public.affaire_accepted_quotes$$, $$values (pg_temp.fixture(20))$$,
  'owner reads the quote of the active company');
select throws_ok($$update public.affaire_accepted_quotes set total_ht_cents = 2$$, '42501', null,
  'even the owner saves through the server');
select pg_temp.sign_in(2);
select is_empty($$select project_id from public.affaire_accepted_quotes$$,
  'engineer cannot read another engineer''s affaire');
select pg_temp.sign_in(3);
select results_eq($$select project_id from public.affaire_accepted_quotes$$, $$values (pg_temp.fixture(20))$$,
  'director can read the active company only even if also admin of the other company');

select * from finish();
rollback;
