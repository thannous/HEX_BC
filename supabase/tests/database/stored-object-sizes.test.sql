-- public.stored_object_sizes answers as Storage object/info does for the caller's role: the current storage.objects
-- row, filtered by the caller's own storage policies. Failure modes: a member reads the size of another tenant's object
-- or of an object their bucket policy refuses; anon calls it; an archived version or a delete marker counts as stored;
-- the size differs from the stored metadata. Fixtures are fictional and rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

-- Members 1 and 2, each the owner of the tenant created with their account.
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data,
  raw_user_meta_data, created_at, updated_at, confirmation_token, email_change, email_change_token_new, recovery_token)
select '00000000-0000-0000-0000-000000000000', ('5e0b0000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'authenticated',
  'authenticated', 'stored-sizes-' || n || '@example.test', crypt('fictional-password', gen_salt('bf')), now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''
from generate_series(1, 2) n;
insert into public.estimate_projects (id, tenant_id, user_id, name)
select ('5e0b0000-0000-4000-8000-0000000001' || lpad(right(user_id::text, 2), 2, '0'))::uuid, tenant_id, user_id, 'Affaire fictive'
from public.tenant_memberships where user_id::text like '5e0b0000-%';
insert into public.plan_sets (id, tenant_id, project_id, name)
select ('5e0b0000-0000-4000-8000-0000000002' || right(id::text, 2))::uuid, tenant_id, id, 'Jeu de plans fictif'
from public.estimate_projects where id::text like '5e0b0000-0000-4000-8000-0000000001%';
-- One plan file of 1 234 bytes per tenant, under the canonical key tenant/set/file/name.
insert into public.plan_files (id, tenant_id, plan_set_id, file_path, file_name, file_type, file_size_bytes, metadata)
select ('5e0b0000-0000-4000-8000-0000000003' || right(s.id::text, 2))::uuid, s.tenant_id, s.id,
  s.tenant_id || '/' || s.id || '/5e0b0000-0000-4000-8000-0000000003' || right(s.id::text, 2) || '/plan-fictif.pdf',
  'plan-fictif.pdf', 'application/pdf', 1234, '{}'
from public.plan_sets s where s.id::text like '5e0b0000-0000-4000-8000-0000000002%';
insert into storage.objects (bucket_id, name, metadata)
select 'plan-files', file_path, '{"size": 1234}' from public.plan_files where id::text like '5e0b0000-0000-4000-8000-0000000003%';
-- A purchase-order document: its bucket's policy admits only the order's readers.
insert into storage.objects (bucket_id, name, metadata)
values ('devis', 'purchase-orders/5e0b0000-0000-4000-8000-000000000401/devis-fictif.pdf', '{"size": 77}');
select set_config('test.own', (select file_path from public.plan_files where id = '5e0b0000-0000-4000-8000-000000000301'), true);
select set_config('test.other', (select file_path from public.plan_files where id = '5e0b0000-0000-4000-8000-000000000302'), true);

-- The rows the function returns to a member, as name=size, after switching role and JWT as PostgREST does.
create function pg_temp.sizes_as(p_user uuid, p_bucket text, p_names text[])
returns text
language plpgsql
as $run$
declare
  answer text;
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', 'authenticated')::text, true);
  select coalesce(string_agg(name || '=' || coalesce(size::text, 'null'), ',' order by name), '')
    into answer from public.stored_object_sizes(p_bucket, p_names);
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', '', true);
  return answer;
end;
$run$;

select is(pg_temp.sizes_as('5e0b0000-0000-4000-8000-000000000001', 'plan-files', array[current_setting('test.own')]),
  current_setting('test.own') || '=1234', 'a member reads the stored size of their tenant''s plan file');
select is(pg_temp.sizes_as('5e0b0000-0000-4000-8000-000000000001', 'plan-files',
    array[current_setting('test.own'), current_setting('test.other')]),
  current_setting('test.own') || '=1234', 'a member gets no row for another tenant''s plan file, asked in the same call');
select is(pg_temp.sizes_as('5e0b0000-0000-4000-8000-000000000002', 'plan-files', array[current_setting('test.other')]),
  current_setting('test.other') || '=1234', 'the other tenant''s member reads their own file');
select is(pg_temp.sizes_as('5e0b0000-0000-4000-8000-000000000001', 'devis',
    array['purchase-orders/5e0b0000-0000-4000-8000-000000000401/devis-fictif.pdf']),
  '', 'a member gets no row for an object of a bucket whose policy refuses them');
select is(pg_temp.sizes_as('5e0b0000-0000-4000-8000-000000000001', 'affaire-intake', array[current_setting('test.own')]),
  '', 'a name answers only in the bucket asked');

set local role anon;
select throws_ok($$select * from public.stored_object_sizes('plan-files', array['any'])$$, '42501', null,
  'anon cannot call the function');
reset role;

-- The server key, like Storage's service role, reads past the policies; versions follow Storage's current object.
insert into storage.buckets (id, name) values ('stored-sizes-fixture', 'stored-sizes-fixture');
insert into storage.objects (bucket_id, name, metadata, version, is_versioned, archived_at, is_delete_marker) values
  ('stored-sizes-fixture', 'archived-only.pdf', '{"size": 5}', 'v1', true, now(), false),
  ('stored-sizes-fixture', 'deleted.pdf', '{"size": 5}', 'v1', true, now(), false),
  ('stored-sizes-fixture', 'deleted.pdf', null, 'v2', true, null, true),
  ('stored-sizes-fixture', 'replaced.pdf', '{"size": 5}', 'v1', true, now(), false),
  ('stored-sizes-fixture', 'replaced.pdf', '{"size": 6}', 'v2', true, null, false),
  ('stored-sizes-fixture', 'text-size.pdf', '{"size": "7"}', null, false, null, false),
  ('stored-sizes-fixture', 'no-size.pdf', '{}', null, false, null, false),
  -- Storage never writes it, but one such object must read as absent, not fail the whole batch.
  ('stored-sizes-fixture', 'bad-size.pdf', '{"size": "abc"}', null, false, null, false);
set local role service_role;
select is((select string_agg(name || '=' || size, ',' order by name) from public.stored_object_sizes('plan-files',
    array[current_setting('test.own'), current_setting('test.other')])),
  (select string_agg(name || '=1234', ',' order by name) from unnest(array[current_setting('test.own'), current_setting('test.other')]) name),
  'the service role reads every tenant''s size');
select is((select string_agg(name || '=' || coalesce(size::text, 'null'), ',' order by name) from public.stored_object_sizes(
    'stored-sizes-fixture', array['archived-only.pdf', 'deleted.pdf', 'replaced.pdf', 'text-size.pdf', 'no-size.pdf', 'bad-size.pdf',
      'absent.pdf'])),
  'bad-size.pdf=null,no-size.pdf=null,replaced.pdf=6,text-size.pdf=7',
  'only current, non-deleted objects answer, with the size Storage info reports');
reset role;

select * from finish();
rollback;
