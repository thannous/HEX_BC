-- The private bucket holding the CCTP copies of an estimate (estimate-source-references) exists after the migrations,
-- and only the application's server reaches its objects. Failure modes:
--  1. a signed-in member, even the admin owning the affaire, or an anonymous caller lists, reads, writes, overwrites or
--     deletes a copy through storage.objects with their own token (a policy opened the bucket);
--  2. the source review refuses a stored copy because its bucket is missing or public, so no CCTP requirement of a
--     shared database can be opened or decided.
-- Every caller statement goes through pg_temp.src_run (role and JWT switched in a sub-block). Fixtures are rolled back.
begin;
create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

-- Tenant 101: 1 admin, owner of the affaire 201 and of its estimate version 301.
insert into auth.users (id, email, raw_user_meta_data)
values ('a9440000-0000-4000-8000-000000000001', 'source-reference-storage-1@example.test', '{}'::jsonb);
update public.tenant_memberships set is_default = false where user_id::text like 'a9440000-%';
insert into public.tenants (id, name, slug)
values ('a9440000-0000-4000-8000-000000000101', 'Stockage CCTP fixture', 'stockage-cctp-fixture');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default, created_at)
values ('a9440000-0000-4000-8000-000000000101', 'a9440000-0000-4000-8000-000000000001', 'admin', true, '2020-01-01');
insert into public.estimate_projects (id, tenant_id, user_id, name)
values ('a9440000-0000-4000-8000-000000000201', 'a9440000-0000-4000-8000-000000000101',
  'a9440000-0000-4000-8000-000000000001', 'Affaire fictive stockage CCTP');
insert into public.estimate_versions (id, project_id, version_number, calc_engine_version, max_section_depth,
  total_ht_cents, total_tax_cents, total_ttc_cents)
values ('a9440000-0000-4000-8000-000000000301', 'a9440000-0000-4000-8000-000000000201', 1, 1, 1, 0, 0, 0);

-- A stored copy at the path the application writes: tenant/project/version/copy/reference.pdf.
select set_config('test.prefix', 'a9440000-0000-4000-8000-000000000101/a9440000-0000-4000-8000-000000000201/'
  || 'a9440000-0000-4000-8000-000000000301/', true);
select set_config('test.path', current_setting('test.prefix') || 'a9440000-0000-4000-8000-000000000401/reference.pdf', true);
insert into storage.objects (id, bucket_id, name, metadata)
values ('a9440000-0000-4000-8000-000000000501', 'estimate-source-references', current_setting('test.path'),
  '{"size": 1234, "mimetype": "application/pdf"}');
-- The local Storage API sets this guard for its own transactional deletes.
select set_config('storage.allow_delete_query', 'true', true);

create function pg_temp.src_run(p_role text, p_user uuid, p_sql text)
returns text
language plpgsql
as $run$
declare
  run_result text;
  affected bigint;
begin
  begin
    execute format('set local role %I', p_role);
    perform set_config('request.jwt.claim.sub', coalesce(p_user::text, ''), true);
    perform set_config('request.jwt.claims', jsonb_build_object('sub', p_user, 'role', p_role)::text, true);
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

-- 1. Neither the affaire's admin nor an anonymous caller reaches the bucket through storage.objects.
select is(pg_temp.src_run('authenticated', 'a9440000-0000-4000-8000-000000000001',
  format($$select 1 from storage.objects where bucket_id = 'estimate-source-references' and name = %L$$, current_setting('test.path'))),
  'ok 0', '1 the affaire''s admin does not read the stored copy');
select is(pg_temp.src_run('authenticated', 'a9440000-0000-4000-8000-000000000001',
  $$select 1 from storage.objects where bucket_id = 'estimate-source-references'$$),
  'ok 0', '1 nor lists the bucket');
select matches(pg_temp.src_run('authenticated', 'a9440000-0000-4000-8000-000000000001',
  format($$insert into storage.objects (bucket_id, name, metadata) values ('estimate-source-references', %L, '{"size": 1}')$$,
    current_setting('test.prefix') || 'a9440000-0000-4000-8000-000000000402/reference.pdf')),
  '^42501 ', '1 nor writes a copy under their own affaire');
select is(pg_temp.src_run('authenticated', 'a9440000-0000-4000-8000-000000000001',
  format($$update storage.objects set metadata = '{"size": 1}' where bucket_id = 'estimate-source-references' and name = %L$$,
    current_setting('test.path'))),
  'ok 0', '1 nor overwrites the stored copy');
select is(pg_temp.src_run('authenticated', 'a9440000-0000-4000-8000-000000000001',
  format($$delete from storage.objects where bucket_id = 'estimate-source-references' and name = %L$$, current_setting('test.path'))),
  'ok 0', '1 nor deletes it');
select is(pg_temp.src_run('anon', null,
  $$select 1 from storage.objects where bucket_id = 'estimate-source-references'$$),
  'ok 0', '1 an anonymous caller does not list the bucket');
select matches(pg_temp.src_run('anon', null,
  format($$insert into storage.objects (bucket_id, name, metadata) values ('estimate-source-references', %L, '{"size": 1}')$$,
    current_setting('test.prefix') || 'a9440000-0000-4000-8000-000000000403/reference.pdf')),
  '^42501 ', '1 nor writes a copy');
select is(pg_temp.src_run('anon', null,
  format($$delete from storage.objects where bucket_id = 'estimate-source-references' and name = %L$$, current_setting('test.path'))),
  'ok 0', '1 nor deletes one');
select results_eq(
  format($$select metadata->>'size' from storage.objects where bucket_id = 'estimate-source-references' and name = %L$$,
    current_setting('test.path')),
  $$values ('1234')$$, '1 the stored copy is still there, unchanged');

-- 2. The source review accepts the stored copy of the expected size in this bucket.
select is(private.source_review_storage_object(current_setting('test.path'), 1234),
  'a9440000-0000-4000-8000-000000000501'::uuid, '2 the source review accepts the stored copy of its bucket');

select * from finish();
rollback;
