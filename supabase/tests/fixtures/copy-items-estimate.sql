-- Shared fixture of the legacy copy probes (included with \ir, not a test file):
-- supabase/tests/database/estimate-copy-items-atomic.test.sql (every run) and
-- supabase/tests/budget/estimate-copy-statement-budget.test.sql (opt-in wall-clock budget).
-- Contract: docs/testing/copy-large-v2.md. Runs inside the caller's transaction.
-- Users: 01 owner (engineer) of the affaire, 02 admin, 03 engineer and 04 viewer of the owner's tenant, 05 outsider.
insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at, raw_app_meta_data,
  raw_user_meta_data, created_at, updated_at, confirmation_token, email_change, email_change_token_new, recovery_token)
select '00000000-0000-0000-0000-000000000000', ('29300000-0000-4000-8000-00000000000' || n)::uuid, 'authenticated',
  'authenticated', 'copy-items-' || n || '@example.test', crypt('test-password', gen_salt('bf')), now(),
  '{"provider":"email","providers":["email"]}'::jsonb, '{}'::jsonb, now(), now(), '', '', '', ''
from generate_series(1, 5) n;
update public.tenant_memberships set role = 'engineer'::public.tenant_role
where user_id = '29300000-0000-4000-8000-000000000001';
select set_config('test.tenant_id', (select tenant_id::text from public.tenant_memberships
  where user_id = '29300000-0000-4000-8000-000000000001' limit 1), true);
insert into public.tenant_memberships (tenant_id, user_id, role)
select current_setting('test.tenant_id')::uuid, member.user_id, member.role
from (values ('29300000-0000-4000-8000-000000000002'::uuid, 'admin'::public.tenant_role),
  ('29300000-0000-4000-8000-000000000003'::uuid, 'engineer'::public.tenant_role),
  ('29300000-0000-4000-8000-000000000004'::uuid, 'viewer'::public.tenant_role)) as member(user_id, role);
insert into public.estimate_projects (id, tenant_id, user_id, name) values
  ('29300000-0000-4000-8000-000000000010', current_setting('test.tenant_id')::uuid,
   '29300000-0000-4000-8000-000000000001', 'CP29 affaire');
-- Three labor roles of the owner, so that every copied column of a line carries a distinct value.
insert into public.labor_roles (id, tenant_id, user_id, name, hourly_rate_cents)
select ('29300000-0000-4000-8000-00000000040' || n)::uuid, current_setting('test.tenant_id')::uuid,
  '29300000-0000-4000-8000-000000000001', 'CP29 rôle ' || n, 4000 + n
from generate_series(1, 3) n;

create temporary table cp29_budget as select 330::numeric as budget_ms, clock_timestamp() as started_at;
create temporary table cp29_sample (operation text, run integer, outcome text, duration_ms numeric, updates bigint);
grant all on cp29_sample to authenticated;
grant select on cp29_budget to authenticated;

-- A historical draft of the affaire with `p_lines` lines under one section titled 'Lot'
-- (line g: 1 u at 5·g cents, 20 % VAT, stored totals as given; the other copied columns hold distinct values).
-- Its draft lock, held by `p_holder` under session `p_session`.
create function pg_temp.cp29_version(p_id uuid, p_lines integer, p_holder uuid, p_session uuid) returns uuid
language plpgsql as $$
declare
  section_id uuid := gen_random_uuid();
begin
  insert into public.estimate_versions (
    id, tenant_id, project_id, version_number, title, calc_engine_version, total_ht_cents, total_tax_cents, total_ttc_cents
  )
  select p_id, current_setting('test.tenant_id')::uuid, '29300000-0000-4000-8000-000000000010',
    coalesce(max(version_number), 0) + 1, 'CP29', 1,
    5 * p_lines * (p_lines + 1) / 2, p_lines * (p_lines + 1) / 2, 6 * p_lines * (p_lines + 1) / 2
  from public.estimate_versions
  where project_id = '29300000-0000-4000-8000-000000000010';

  if p_lines > 0 then
    insert into public.estimate_items (id, version_id, item_type, position, title)
    values (section_id, p_id, 'section', 1, 'Lot');

    insert into public.estimate_items (
      version_id, parent_id, item_type, position, title, description, quantity, unit_price_ht_cents,
      tax_rate_bp, k_fo, h_mo, h_mo_majoration, k_mo, pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents,
      aid, h_mo_atelier, k_mo_atelier, h_mo_chantier, k_mo_chantier,
      labor_role_id, labor_role_atelier_id, labor_role_chantier_id,
      source_file_name, source_page, source_provider, source_metadata
    )
    select p_id, section_id, 'line', g, 'Lot ligne ' || g, 'u', 1, 5 * g,
      2000, 1, 0, 1, 1, 5 * g, 5 * g, g, 6 * g,
      'CP-' || g, 0.5, 1.2, 0.25, 1.1,
      '29300000-0000-4000-8000-000000000401', '29300000-0000-4000-8000-000000000402', '29300000-0000-4000-8000-000000000403',
      'CP29.xlsx', g, 'dpgf', jsonb_build_object('row_index', g)
    from generate_series(1, p_lines) g;
  end if;
  insert into public.draft_locks (version_id, user_id, tenant_id, expires_at, session_id)
  values (p_id, p_holder, current_setting('test.tenant_id')::uuid, statement_timestamp() + interval '30 minutes', p_session);
  return case when p_lines = 0 then null else section_id end;
end
$$;

\ir estimate-section-copy-payload.sql

-- One call as `p_actor` through the API role (null: no user); its outcome, the version kept unless the call fails.
create function pg_temp.cp29_call(p_actor uuid, p_version uuid, p_session uuid, p_items jsonb) returns text
language plpgsql as $$
begin
  perform set_config('request.jwt.claims', jsonb_build_object('sub', p_actor, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
  perform public.copy_estimate_items_atomic(p_version, p_session, p_items);
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return 'ok';
exception when others then
  perform set_config('role', 'none', true);
  perform set_config('request.jwt.claims', '', true);
  return sqlstate || ' ' || sqlerrm;
end
$$;

create function pg_temp.cp29_updates() returns bigint language sql as $$
  select coalesce(sum(t.n_tup_upd), 0)::bigint from pg_stat_xact_user_tables t
  where t.schemaname = 'public' and t.relname = 'estimate_versions'
$$;

-- One copy of a prepared payload by the owner, measured and rolled back.
create function pg_temp.cp29_measure(p_operation text, p_run integer, p_version uuid, p_session uuid, p_items jsonb)
returns void language plpgsql as $$
declare
  started_at timestamptz;
  duration numeric;
  updates_before bigint;
  updates bigint;
  outcome text;
begin
  begin
    updates_before := pg_temp.cp29_updates();
    started_at := clock_timestamp();
    outcome := pg_temp.cp29_call('29300000-0000-4000-8000-000000000001', p_version, p_session, p_items);
    duration := round(extract(epoch from clock_timestamp() - started_at) * 1000, 1);
    updates := pg_temp.cp29_updates() - updates_before;
    raise exception using errcode = 'P0001', message = 'CP29_ROLLBACK';
  exception when others then
    insert into cp29_sample values (p_operation, p_run,
      case when sqlerrm = 'CP29_ROLLBACK' then outcome else sqlstate || ' ' || sqlerrm end, duration, updates);
  end;
end
$$;

create function pg_temp.cp29_median(p_operation text) returns numeric language sql as $$
  select percentile_cont(0.5) within group (order by duration_ms)::numeric from cp29_sample where operation = p_operation
$$;
create function pg_temp.cp29_report(p_operation text) returns text language sql as $$
  select format('%s: median %s ms over %s runs (%s), budget %s ms', p_operation,
    pg_temp.cp29_median(p_operation), count(*), string_agg(duration_ms::text, ' ' order by run),
    (select budget_ms from cp29_budget))
  from cp29_sample where operation = p_operation
$$;
