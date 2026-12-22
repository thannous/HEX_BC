-- All fixtures belong to this transaction only.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select plan(7);
create function pg_temp.sale_id(n int) returns uuid language sql immutable as $$
  select ('a7530000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid;
$$;
insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data)
select pg_temp.sale_id(n), 'sales-' || n || '@example.test', now(), '{}'::jsonb from generate_series(1, 4) n;
update public.tenant_memberships set is_default = false where user_id in
  (select pg_temp.sale_id(n) from generate_series(1, 4) n);
insert into public.tenants (id, name, slug, is_active) values
  (pg_temp.sale_id(101), 'Atelier A', 'sale-test-a', true),
  (pg_temp.sale_id(102), 'Atelier B', 'sale-test-b', true);
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at)
select pg_temp.sale_id(case n when 4 then 102 else 101 end), pg_temp.sale_id(n),
  (case n when 1 then 'engineer' when 3 then 'viewer' else 'admin' end)::public.tenant_role,
  true, '2020-01-01' from generate_series(1, 4) n;
insert into public.estimate_assemblies (id, tenant_id, created_by, name, review_state) values
  (pg_temp.sale_id(201), pg_temp.sale_id(101), pg_temp.sale_id(1), 'Kit test', 'draft');

set local role authenticated;
select set_config('request.jwt.claim.sub', pg_temp.sale_id(1)::text, true);
insert into public.estimate_sale_references
  (tenant_id, subject_kind, subject_id, scope_hash, scope_note, project_label, source_label,
   sale_status, sale_date, currency, unit, quantity, pu_ht_cents, visibility)
select pg_temp.sale_id(101), 'assembly', pg_temp.sale_id(201), repeat('a', 64), 'Avec pose',
  'Site', 'Devis', 'internal', current_date, 'EUR', 'u', 1, 200, v
from (values ('personal'), ('company')) t(v);
select is((select count(*)::int from public.estimate_sale_references), 2, 'own references');
select ok(not has_column_privilege('authenticated', 'public.estimate_sale_references', 'author_id', 'INSERT'), 'fixed author');
select ok(not has_table_privilege('authenticated', 'public.estimate_sale_references', 'UPDATE'), 'immutable');
select ok(not has_table_privilege('anon', 'public.estimate_sale_references', 'SELECT'), 'no anonymous reads');
select set_config('request.jwt.claim.sub', pg_temp.sale_id(2)::text, true);
select is((select string_agg(visibility, ',') from public.estimate_sale_references), 'company', 'another estimator');
select set_config('request.jwt.claim.sub', pg_temp.sale_id(3)::text, true);
select is((select count(*)::int from public.estimate_sale_references), 0, 'viewer');
select set_config('request.jwt.claim.sub', pg_temp.sale_id(4)::text, true);
select is((select count(*)::int from public.estimate_sale_references), 0, 'admin of another tenant');
select * from finish();
rollback;
