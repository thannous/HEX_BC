-- No estimate version is created on engine 1 any more (close_estimate_engine_1_creation). The ones that exist stay: they are
-- read, archived and restored without changing by a cent.
begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('72000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

-- What a role gets from one insert under one contract: « ok », or the refusal. Nothing it writes stays.
create function pg_temp.attempt(p_role text, p_contract text, p_engine text) returns text language plpgsql as $$
begin
  perform set_config('miaouffrage.estimate_version_insert_contract', p_contract, true);
  perform set_config('request.jwt.claim.sub', case when p_role = 'authenticated' then pg_temp.fx(1)::text else '' end, true);
  execute format('set local role %I', p_role);
  execute format('insert into public.estimate_versions (id, tenant_id, project_id, version_number%s) values (%L, %L, %L, 90%s)',
    case when p_engine is not null then ', calc_engine_version' else '' end,
    pg_temp.fx(190), current_setting('test.tenant'), pg_temp.fx(10), coalesce(', ' || p_engine, ''));
  raise exception 'ATTEMPT_ROLLBACK';
exception when others then
  return case when sqlerrm = 'ATTEMPT_ROLLBACK' then 'ok' else sqlstate || ' ' || sqlerrm end;
end;
$$;

insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data,
  raw_user_meta_data, created_at, updated_at, confirmation_token, email_change, email_change_token_new, recovery_token)
values ('00000000-0000-0000-0000-000000000000', pg_temp.fx(1), 'authenticated', 'authenticated', 'engine-closed@example.test',
  'unused', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', '');
select set_config('test.tenant', tenant_id::text, true) from public.tenant_memberships where user_id = pg_temp.fx(1) and is_default;
insert into public.estimate_projects (id, tenant_id, user_id, name)
select pg_temp.fx(n), current_setting('test.tenant')::uuid, pg_temp.fx(1), 'Affaire fictive ' || n from generate_series(10, 12) n;

-- ---------------------------------------------------------------------------
-- 1. No default engine.
-- ---------------------------------------------------------------------------
select matches(pg_temp.attempt(role_name, '', null), '^23502 .*calc_engine_version',
  'an insert that omits the engine fails instead of falling on engine 1 (' || role_name || ')')
from (values ('postgres'), ('service_role')) roles(role_name);

-- ---------------------------------------------------------------------------
-- 2. An insert on engine 1, by role and by contract.
-- ---------------------------------------------------------------------------
select is(pg_temp.attempt('service_role', contract, '1'), '55000 ESTIMATE_ENGINE_READ_ONLY',
  format('service_role cannot insert engine 1 (contract « %s »)', contract))
from unnest(array['', 'legacy_v1', 'duplicate_source', 'canonical_v3', 'duplicate_source_v3']) contract;
select is(pg_temp.attempt('postgres', contract, '1'), '55000 ESTIMATE_ENGINE_READ_ONLY',
  format('postgres cannot insert engine 1 under a contract (« %s »): a database function cannot either', contract))
from unnest(array['legacy_v1', 'duplicate_source', 'canonical_v3', 'duplicate_source_v3']) contract;
select is(pg_temp.attempt('postgres', '', '1'), 'ok', 'postgres without a contract can: that is what a restore does');
select is(pg_temp.attempt('authenticated', contract, '1'), '42501 permission denied for table estimate_versions',
  format('a member cannot insert at all (contract « %s »)', contract))
from unnest(array['', 'legacy_v1', 'canonical_v3']) contract;
-- The guard holds by itself, should the table ever be granted.
savepoint granted;
grant insert on public.estimate_versions to authenticated;
select is(pg_temp.attempt('authenticated', attempt.contract, '1'), attempt.refusal,
  format('the guard alone still refuses a member (contract « %s »)', attempt.contract))
from (values ('', '42501 ESTIMATE_VERSION_CREATION_RPC_REQUIRED'), ('legacy_v1', '42501 ESTIMATE_VERSION_CREATION_RPC_REQUIRED'),
  ('duplicate_source', '42501 ESTIMATE_VERSION_CREATION_RPC_REQUIRED'), ('canonical_v3', '55000 ESTIMATE_ENGINE_READ_ONLY'),
  ('duplicate_source_v3', '55000 ESTIMATE_ENGINE_READ_ONLY')) attempt(contract, refusal);
rollback to granted;
select is(pg_temp.attempt('service_role', '', '3'), '0A000 ESTIMATE_V3_WRITER_NOT_SUPPORTED',
  'service_role still cannot insert engine 3 without its writer');

select is(
  (select array_agg(p.proname::text order by p.proname) from pg_catalog.pg_proc p
   where p.prosrc ~ 'legacy_v1|''duplicate_source'''),
  null, 'no function names the retired insertion contracts');
select is(
  (select array_agg(format('%s|%s|%s|%s|%s', p.proname, p.prosecdef, p.proconfig, p.proowner::regrole, p.proacl) order by p.proname)
   from pg_catalog.pg_proc p where p.oid in ('public.enforce_estimate_calc_engine_on_insert()'::regprocedure,
     'public.duplicate_estimate_version_without_product_id(uuid,boolean)'::regprocedure)),
  array['duplicate_estimate_version_without_product_id|t|{"search_path=\"\""}|postgres|{postgres=X/postgres}',
    'enforce_estimate_calc_engine_on_insert|f|{"search_path=\"\""}|postgres|{postgres=X/postgres,service_role=X/postgres}'],
  'the two changed functions keep their owner, rights and search_path');

-- ---------------------------------------------------------------------------
-- 3. The versions that exist: read, archived, restored, unchanged.
-- ---------------------------------------------------------------------------
insert into public.estimate_versions (id, tenant_id, project_id, version_number, status, calc_engine_version, seal_hash, title,
  margin_bp, total_ht_cents, total_tax_cents, total_ttc_cents)
select pg_temp.fx(v.id), current_setting('test.tenant')::uuid, pg_temp.fx(v.project), v.number, v.status::public.estimate_status, 1,
  v.seal, 'Devis historique ' || v.id, 4321, 12345, 2469, 14814
from (values (101, 11, 1, 'draft', null), (102, 12, 1, 'draft', null), (103, 12, 2, 'sent', repeat('a', 64)),
  (104, 12, 3, 'accepted', repeat('b', 64))) v(id, project, number, status, seal);
-- Lines of finalized versions: the creation setting keeps the triggers from reading them as an edit.
do $lines$
declare v integer;
begin
  foreach v in array array[101, 102, 103, 104] loop
    perform set_config('miaouffrage.estimate_creation_atomic', pg_temp.fx(v)::text, true);
    insert into public.estimate_items (id, tenant_id, version_id, item_type, position, title, aid, quantity, unit_price_ht_cents,
      tax_rate_bp, k_fo, h_mo, k_mo, pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents)
    values (pg_temp.fx(v + 100), current_setting('test.tenant')::uuid, pg_temp.fx(v), 'line', 1, 'Tube cuivre fictif', 'V1-' || v,
      3, 4115, 2000, 1, 0, 1, 4115, 12345, 2469, 14814);
  end loop;
  perform set_config('miaouffrage.estimate_creation_atomic', '', true);
end
$lines$;
create temp table before_versions as select * from public.estimate_versions where project_id in (pg_temp.fx(11), pg_temp.fx(12));
create temp table before_items as select * from public.estimate_items where version_id in (select id from before_versions);

select set_config('request.jwt.claim.sub', pg_temp.fx(1)::text, true);
set local role authenticated;
select results_eq(
  $$select version_number, status::text, total_ht_cents, total_ttc_cents from public.estimate_versions
    where project_id = pg_temp.fx(12) order by version_number$$,
  $$values (1, 'draft', 12345, 14814), (2, 'sent', 12345, 14814), (3, 'accepted', 12345, 14814)$$,
  'a member reads their engine 1 estimates and their totals');
select is((select count(*)::integer from public.read_estimate_version_items(current_setting('test.tenant')::uuid, pg_temp.fx(103))),
  1, 'the lines of an issued engine 1 estimate are read');

-- 4. Copies: a duplicate, a variant.
select throws_ok(format('select public.duplicate_estimate_version(%L, %L)', pg_temp.fx(v), as_variant), '55000',
  'ESTIMATE_ENGINE_READ_ONLY', format('engine 1 version %s is not copied (variant: %s)', v, as_variant))
from unnest(array[102, 103, 104]) v cross join unnest(array[false, true]) as_variant;
select set_config('request.jwt.claim.sub', gen_random_uuid()::text, true);
select throws_ok(format('select public.duplicate_estimate_version(%L, false)', pg_temp.fx(103)), 'P0001',
  'Estimate version not found or access denied', 'a stranger learns nothing of the engine');
select set_config('request.jwt.claim.sub', pg_temp.fx(1)::text, true);

select results_eq(
  format('select outcome from public.bulk_archive_draft_affaires(%L, array[%L]::uuid[])', current_setting('test.tenant'), pg_temp.fx(11)),
  $$values ('archived'::text)$$, 'an affaire with an engine 1 draft is archived');
reset role;
select results_eq($$select * from public.estimate_versions where project_id in (pg_temp.fx(11), pg_temp.fx(12)) order by id$$,
  'select * from before_versions order by id', 'reading, refused copies and archiving left every version as it was');
select results_eq($$select * from public.estimate_items where version_id in (select id from before_versions) order by id$$,
  'select * from before_items order by id', 'and every line, to the cent');

select set_config('request.jwt.claim.sub', '', true);
set local role service_role;
select lives_ok($$update public.estimate_versions set status = 'archived' where id = pg_temp.fx(104)$$,
  'the server archives an accepted engine 1 version');
reset role;
select results_eq($$select calc_engine_version::integer, status::text, total_ht_cents, total_ttc_cents from public.estimate_versions
    where id = pg_temp.fx(104)$$, $$values (1, 'archived', 12345, 14814)$$, 'which keeps its engine and its totals');

-- 5. A restore puts the rows back as postgres, the triggers in place.
set local session_replication_role = replica;
delete from public.estimate_items where version_id in (select id from before_versions);
delete from public.estimate_versions where id in (select id from before_versions);
set local session_replication_role = origin;
select lives_ok('insert into public.estimate_versions select * from before_versions', 'postgres puts the engine 1 versions back');
set local session_replication_role = replica;
insert into public.estimate_items select * from before_items;
set local session_replication_role = origin;
select results_eq($$select * from public.estimate_versions where project_id in (pg_temp.fx(11), pg_temp.fx(12)) order by id$$,
  'select * from before_versions order by id', 'the restored versions equal the saved ones');
select results_eq($$select * from public.estimate_items where version_id in (select id from before_versions) order by id$$,
  'select * from before_items order by id', 'and their lines too');

select * from finish();
rollback;
