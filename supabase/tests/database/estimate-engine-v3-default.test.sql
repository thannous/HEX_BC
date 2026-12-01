-- TI-534: expected prices use the current untyped supply coefficient 1.02.
-- New estimates use engine 3, including in an affaire whose company saved
-- settings before the retirement. Old clients are refused before any write.

begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.def_try(p_statements text[])
returns text
language plpgsql
as $try$
declare
  try_statement text;
begin
  begin
    foreach try_statement in array coalesce(p_statements, '{}'::text[]) loop
      execute try_statement;
    end loop;
  exception when others then
    return sqlstate || ' ' || sqlerrm;
  end;
  execute 'reset role';
  perform set_config('request.jwt.claim.sub', '', true);
  return 'ok';
end;
$try$;

-- ---------------------------------------------------------------------------
-- Each personal tenant has one affaire: absent settings, saved legacy settings,
-- and explicit coefficients for current creation.
create temporary table def_fx (key text primary key, id uuid not null) on commit drop;

create function pg_temp.fx(p_key text)
returns uuid
language sql
stable
as $$
  select id from def_fx where key = p_key
$$;

create function pg_temp.def_item(p_version uuid, p_index integer)
returns uuid
language sql
immutable
as $$
  select ('a32a0000-0000-4000-8001-000000' || right(p_version::text, 3) || lpad(p_index::text, 3, '0'))::uuid
$$;

-- Every version and line that exists before this suite writes anything (seeds and other fixtures).
create temporary table def_before on commit drop as
select 'version' as kind, version.id, to_jsonb(version) as image
from public.estimate_versions version
union all
select 'item', item.id, to_jsonb(item)
from public.estimate_items item;

create temporary table def_policy_before on commit drop as
select policy.tenant_id, to_jsonb(policy) as image
from public.tenant_calc_policies policy;

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data,
  raw_user_meta_data, created_at, updated_at, confirmation_token, email_change, email_change_token_new,
  recovery_token
)
select
  '00000000-0000-0000-0000-000000000000', fixture.id, 'authenticated', 'authenticated', fixture.email,
  crypt('test-password', gen_salt('bf')), now(), '{"provider":"email","providers":["email"]}'::jsonb,
  '{}'::jsonb, now(), now(), '', '', '', ''
from (
  values
    ('a32a0000-0000-4000-8000-000000000001'::uuid, 'v3-default-absent@example.test'),
    ('a32a0000-0000-4000-8000-000000000002'::uuid, 'v3-default-row2@example.test'),
    ('a32a0000-0000-4000-8000-000000000003'::uuid, 'v3-default-row3@example.test')
) as fixture(id, email);

insert into def_fx (key, id)
select 'tenant_' || right(membership.user_id::text, 1), membership.tenant_id
from public.tenant_memberships membership
where membership.user_id in (
    'a32a0000-0000-4000-8000-000000000001', 'a32a0000-0000-4000-8000-000000000002',
    'a32a0000-0000-4000-8000-000000000003'
  )
  and membership.is_default;

select is(
  (select count(*)::integer from def_fx),
  3,
  'fixture: each owner has its own personal default tenant'
);

insert into public.estimate_projects (id, tenant_id, user_id, name, is_archived)
select
  ('a32a0000-0000-4000-8000-00000000001' || n)::uuid,
  pg_temp.fx('tenant_' || n),
  ('a32a0000-0000-4000-8000-00000000000' || n)::uuid,
  'Projet moteur par défaut ' || n,
  false
from generate_series(1, 3) as n;

create function pg_temp.def_create_sql(p_tenant integer, p_version jsonb, p_items jsonb)
returns text
language sql
stable
as $$
  select format(
    'select public.persist_estimate_creation_atomic(%L::uuid, %L::uuid, %L::uuid, null, %L::jsonb, %L::jsonb, null)',
    pg_temp.fx('tenant_' || p_tenant),
    ('a32a0000-0000-4000-8000-00000000000' || p_tenant)::uuid,
    ('a32a0000-0000-4000-8000-00000000001' || p_tenant)::uuid,
    p_version,
    p_items
  )
$$;

create function pg_temp.def_policy_sql(p_tenant integer, p_engine integer, p_fo numeric, p_mo numeric)
returns text
language sql
stable
as $$
  select format(
    'select public.set_tenant_calc_policy('
      'p_tenant_id => %L::uuid, p_new_estimate_calc_engine => %s::smallint, '
      'p_default_sale_coefficient_fo => %L::numeric, p_default_sale_coefficient_mo => %L::numeric, '
      'p_allowed_tax_rates_bp => %L::integer[], p_change_reason => %L, p_actor_user_id => %L::uuid)',
    pg_temp.fx('tenant_' || p_tenant),
    p_engine,
    p_fo,
    p_mo,
    '{2000,1000,550,210}',
    'Fixture 2.10b, politique explicite ' || p_engine,
    ('a32a0000-0000-4000-8000-00000000000' || p_tenant)::uuid
  )
$$;

-- v3 payload expecting engine 3 WITHOUT sale coefficients: the policy (or, after M8, the absent-policy
-- defaults) gives them. One priced line, 10,00 € of supplies, no labour: PU = 10,00 € x FO coefficient.
create function pg_temp.def_v3_version(p_version uuid, p_title text, p_pu integer)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_object(
    'id', p_version, 'title', p_title, 'date_devis', '2026-10-18', 'validite_jours', 30,
    'margin_multiplier', 1, 'margin_mode', 'fixed', 'currency', 'EUR', 'margin_bp', 0, 'discount_bp', 0,
    'discount_amount_cents', null, 'discount_mode', 'simple', 'discount_steps', '[]'::jsonb,
    'global_coefficient', 1, 'tax_rate_bp', 2000, 'rounding_mode', 'none', 'rounding_step_cents', 1,
    'max_section_depth', 3, 'contractor_role', 'principal', 'calc_engine_version', 3,
    'gross_ht_cents', p_pu, 'discount_applied_cents', 0, 'commercial_rounding_cents', 0,
    'total_ht_cents', p_pu, 'total_tax_cents', round(p_pu * 0.2)::integer,
    'total_ttc_cents', p_pu + round(p_pu * 0.2)::integer
  )
$$;

create function pg_temp.def_v3_items(p_version uuid, p_pu integer)
returns jsonb
language sql
immutable
as $$
  select jsonb_build_array(
    jsonb_build_object('id', pg_temp.def_item(p_version, 0), 'parent_id', null, 'item_type', 'section',
      'position', 1, 'title', 'Lot'),
    jsonb_build_object('id', pg_temp.def_item(p_version, 1), 'parent_id', pg_temp.def_item(p_version, 0),
      'item_type', 'line', 'position', 1, 'title', 'L1', 'k_fo', 1, 'h_mo_majoration', 1, 'k_mo', 1,
      'pricing_status', 'priced', 'quantity', 1, 'unit_price_ht_cents', 1000, 'tax_rate_bp', 2000,
      'h_mo_per_unit', 0, 'unit_code', 'u', 'pu_ht_cents', p_pu, 'line_total_ht_cents', p_pu,
      'line_tax_cents', round(p_pu * 0.2)::integer, 'line_total_ttc_cents', p_pu + round(p_pu * 0.2)::integer)
  )
$$;

create function pg_temp.def_versions_of(p_tenant integer)
returns integer
language sql
stable
as $$
  select count(*)::integer from public.estimate_versions
  where project_id = ('a32a0000-0000-4000-8000-00000000001' || p_tenant)::uuid
$$;

-- ---------------------------------------------------------------------------
select is(
  (select count(*)::integer from public.tenant_calc_policies
   where tenant_id in (pg_temp.fx('tenant_1'), pg_temp.fx('tenant_2'), pg_temp.fx('tenant_3'))),
  0,
  'F210-09 a new tenant has no policy row: nothing backfills one'
);

-- ---------------------------------------------------------------------------
-- F210-01: absent policy + expectation 3, no coefficients -> v3 at 1,3000 / 1,2000 (red before M8).
-- The line has no supply type, so it takes the default FO provision 1,010 (TI-534): PU = 1000 × 1,010 × c_FO.
-- ---------------------------------------------------------------------------
select is(
  pg_temp.def_try(array[
    'set local role service_role',
    pg_temp.def_create_sql(1,
      pg_temp.def_v3_version('a32a0000-0000-4000-8000-000000000101', 'Défaut absent v3', 1326),
      pg_temp.def_v3_items('a32a0000-0000-4000-8000-000000000101', 1326))
  ]),
  'ok',
  'F210-01 without a policy row, a creation expecting engine 3 succeeds'
);

select is(
  (select concat_ws('|', calc_engine_version, sale_coefficient_fo, sale_coefficient_mo, gross_ht_cents,
     total_ht_cents, total_tax_cents, total_ttc_cents)
   from public.estimate_versions where id = 'a32a0000-0000-4000-8000-000000000101'),
  '3|1.3000|1.2000|1326|1326|265|1591',
  'F210-01 the absent policy gives engine 3 with the documented defaults 1,30 FO and 1,20 MO (P-02)'
);

select is(
  (select count(*)::integer from public.tenant_calc_policies where tenant_id = pg_temp.fx('tenant_1'))
    + (select count(*)::integer from public.tenant_calc_policy_events where tenant_id = pg_temp.fx('tenant_1')),
  0,
  'F210-01 the creation under an absent policy writes no policy row and no policy event'
);

-- ---------------------------------------------------------------------------
-- F210-02, F210-03: absent policy + no expectation (old bundle) or expectation 2 -> CONTEXT_CHANGED,
-- nothing written. An absent expectation is never read as 3 (D3).
-- ---------------------------------------------------------------------------
select is(
  pg_temp.def_try(array[
    'set local role service_role',
    pg_temp.def_create_sql(1,
      pg_temp.def_v3_version('a32a0000-0000-4000-8000-000000000102', 'Ancien bundle', 1326) - 'calc_engine_version',
      pg_temp.def_v3_items('a32a0000-0000-4000-8000-000000000102', 1326))
  ]),
  '40001 ESTIMATE_CALC_POLICY_CONTEXT_CHANGED',
  'F210-02 without a policy row, a creation without engine expectation fails closed with CONTEXT_CHANGED'
);

select is(
  pg_temp.def_try(array[
    'set local role service_role',
    pg_temp.def_create_sql(1,
      pg_temp.def_v3_version('a32a0000-0000-4000-8000-000000000103', 'Moteur retiré', 1326)
        || '{"calc_engine_version":2}'::jsonb,
      pg_temp.def_v3_items('a32a0000-0000-4000-8000-000000000103', 1326))
  ]),
  '40001 ESTIMATE_CALC_POLICY_CONTEXT_CHANGED',
  'F210-03 without a policy row, a creation expecting engine 2 is refused, never silently given a v3'
);

select is(
  pg_temp.def_versions_of(1),
  1,
  'F210-02 a refused creation writes no version: the affaire of tenant 1 holds only the F210-01 v3'
);

-- ---------------------------------------------------------------------------
-- Reproduce the stored settings of an upgraded company. The guard is restored
-- before the application writer runs. This fixture rolls back with the suite.
do $fixture$
declare
  guard text;
begin
  select pg_get_constraintdef(oid) into guard
  from pg_constraint where conrelid = 'public.tenant_calc_policies'::regclass
    and conname = 'tenant_calc_policy_current_engine';
  if guard is not null then
    alter table public.tenant_calc_policies drop constraint tenant_calc_policy_current_engine;
  end if;
  insert into public.tenant_calc_policies (tenant_id, new_estimate_calc_engine, change_reason, updated_by)
  values (pg_temp.fx('tenant_2'), 2, 'Réglages antérieurs au retrait', 'a32a0000-0000-4000-8000-000000000002');
  if guard is not null then
    execute format('alter table public.tenant_calc_policies add constraint tenant_calc_policy_current_engine %s', guard);
  end if;
end
$fixture$;

select is(
  pg_temp.def_try(array[
    'set local role service_role',
    pg_temp.def_create_sql(2,
      pg_temp.def_v3_version('a32a0000-0000-4000-8000-000000000202', 'Création après retrait', 1326),
      pg_temp.def_v3_items('a32a0000-0000-4000-8000-000000000202', 1326))
  ]),
  'ok',
  'an upgraded company creates a quote with the current engine'
);

select is(
  (select concat_ws('|', calc_engine_version, sale_coefficient_fo, sale_coefficient_mo, total_ht_cents)
   from public.estimate_versions where id = 'a32a0000-0000-4000-8000-000000000202'),
  '3|1.3000|1.2000|1326',
  'missing coefficients on old settings use the documented defaults'
);

-- ---------------------------------------------------------------------------
-- F210-06: explicit row 3 at 1,10 / 1,05 -> v3 with the row's coefficients, not the absent defaults.
-- ---------------------------------------------------------------------------
select is(
  pg_temp.def_try(array['set local role service_role', pg_temp.def_policy_sql(3, 3, 1.10, 1.05)]),
  'ok',
  'F210-06 fixture: service_role sets tenant 3 to an explicit policy 3 at 1,10 / 1,05'
);

select is(
  pg_temp.def_try(array[
    'set local role service_role',
    pg_temp.def_create_sql(3,
      pg_temp.def_v3_version('a32a0000-0000-4000-8000-000000000301', 'Politique 3 explicite', 1122),
      pg_temp.def_v3_items('a32a0000-0000-4000-8000-000000000301', 1122))
  ]),
  'ok',
  'F210-06 under an explicit row 3, a creation expecting engine 3 succeeds'
);

select is(
  (select concat_ws('|', calc_engine_version, sale_coefficient_fo, sale_coefficient_mo, total_ht_cents)
   from public.estimate_versions where id = 'a32a0000-0000-4000-8000-000000000301'),
  '3|1.1000|1.0500|1122',
  'F210-06 an explicit row 3 keeps its own coefficients (1,10 / 1,05)'
);

-- ---------------------------------------------------------------------------
-- F210-08: no version or line that existed before the suite is rewritten by creations under the new
-- default, and no other tenant's policy row changes (D17).
-- ---------------------------------------------------------------------------
select is(
  (select count(*)::integer from def_before before
   where before.image is distinct from (
     case before.kind
       when 'version' then (select to_jsonb(version) from public.estimate_versions version where version.id = before.id)
       else (select to_jsonb(item) from public.estimate_items item where item.id = before.id)
     end)),
  0,
  'F210-08 every pre-existing version and line keeps its exact stored row'
);

select is(
  (select count(*)::integer from def_policy_before before
   where before.image is distinct from (
     select to_jsonb(policy) from public.tenant_calc_policies policy where policy.tenant_id = before.tenant_id)),
  0,
  'F210-08 every pre-existing policy row is unchanged'
);

select * from finish();
rollback;
