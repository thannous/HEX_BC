begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

create function pg_temp.fx(n integer) returns uuid language sql immutable as $$
  select ('71000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid
$$;

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token,
  email_change, email_change_token_new, recovery_token
)
select '00000000-0000-0000-0000-000000000000', pg_temp.fx(fixture.id), 'authenticated', 'authenticated',
  fixture.email, 'unused', now(), '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''
from (values (1, 'legacy-owner@example.test'), (2, 'legacy-reviewer@example.test')) fixture(id, email);

select set_config('test.legacy_tenant_id', tenant_id::text, true)
from public.tenant_memberships where user_id = pg_temp.fx(1) and is_default;

update public.tenant_memberships set is_default = false where user_id = pg_temp.fx(2) and is_default;
insert into public.tenant_memberships (tenant_id, user_id, role, is_default)
values (current_setting('test.legacy_tenant_id')::uuid, pg_temp.fx(2), 'admin', true);

insert into public.estimate_projects (id, tenant_id, user_id, name) values
  (pg_temp.fx(10), current_setting('test.legacy_tenant_id')::uuid, pg_temp.fx(1), 'Devis historiques fictifs');

insert into public.estimate_versions (
  id, tenant_id, project_id, version_number, status, calc_engine_version, seal_hash, margin_bp
)
select pg_temp.fx(fixture.id), current_setting('test.legacy_tenant_id')::uuid, pg_temp.fx(10),
  fixture.number, fixture.status::public.estimate_status, 1, fixture.seal, 4321
from (values (101, 1, 'draft', null), (102, 2, 'sent', repeat('a', 64)),
  (103, 3, 'accepted', repeat('b', 64))) fixture(id, number, status, seal);

insert into public.labor_roles (id, tenant_id, user_id, name, hourly_rate_cents, is_active, position)
values (pg_temp.fx(20), current_setting('test.legacy_tenant_id')::uuid, pg_temp.fx(1), 'Rôle historique', 4200, true, 2);

insert into public.estimate_items (id, tenant_id, version_id, item_type, position, title)
values (pg_temp.fx(30), current_setting('test.legacy_tenant_id')::uuid, pg_temp.fx(101), 'section', 1, 'Lot fictif');
insert into public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title, aid,
  labor_role_id, quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, h_mo_majoration, k_mo,
  pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents)
values (pg_temp.fx(31), current_setting('test.legacy_tenant_id')::uuid, pg_temp.fx(101), pg_temp.fx(30),
  'line', 1, 'Ligne fictive', 'V1-AID-LIGNE', pg_temp.fx(20), 1, 0, 0, 1, 0, 1, 1, 0, 0, 0, 0);

delete from public.labor_roles where id = pg_temp.fx(20);
select results_eq(
  $$select id, labor_role_id from public.estimate_items where id = pg_temp.fx(31)$$,
  $$values (pg_temp.fx(31), null::uuid)$$,
  'deleting a role referenced only by a legacy draft keeps the line with the role cleared'
);

select set_config('request.jwt.claim.sub', pg_temp.fx(1)::text, true);
set local role authenticated;
select set_config('test.legacy_copy', public.duplicate_estimate_version(pg_temp.fx(101), false)::text, true);
select results_eq(
  $$select version.calc_engine_version::integer, item.aid
    from public.estimate_versions version join public.estimate_items item on item.version_id = version.id
    where version.id = current_setting('test.legacy_copy')::uuid and item.item_type = 'line'$$,
  $$values (1, 'V1-AID-LIGNE'::text)$$,
  'duplicating a legacy draft keeps its engine and line identifier'
);
select throws_ok(
  format('update public.estimate_versions set calc_engine_version = 3 where id = %L', pg_temp.fx(fixture.id)),
  '42501', 'ESTIMATE_CALC_ENGINE_VERSION_IMMUTABLE',
  'the stored engine cannot change on a legacy ' || fixture.status || ' estimate'
)
from (values (101, 'draft'), (102, 'sent'), (103, 'accepted')) fixture(id, status);
reset role;

insert into public.estimate_rules (id, tenant_id, rule_type, scope_type, threshold_value, action)
values (pg_temp.fx(60), current_setting('test.legacy_tenant_id')::uuid,
  'require_approval', 'global', 0, 'require_approval');

set local role service_role;
select public.open_estimate_review_cycle(
  pg_temp.fx(101), current_setting('test.legacy_tenant_id')::uuid, pg_temp.fx(1), pg_temp.fx(2),
  array[pg_temp.fx(60)], 'Revue fictive', '{}'::jsonb
);
reset role;

select set_config('request.jwt.claim.sub', pg_temp.fx(2)::text, true);
set local role authenticated;
select is(
  (select margin_bp from public.list_approval_queue('margin') where version_id = pg_temp.fx(101)),
  4321,
  'the approval queue reads the stored legacy margin'
);
reset role;

select * from finish();
rollback;
