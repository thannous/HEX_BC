begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select no_plan();

select ok(
  relation.relrowsecurity,
  format('public.%I has row level security enabled', relation.relname)
)
from pg_class as relation
join pg_namespace as namespace on namespace.oid = relation.relnamespace
where namespace.nspname = 'public'
  and relation.relkind in ('r', 'p');

with required_service_role_privileges(privilege_name) as (
  values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')
)
-- The personal-template recorder exposes a single project-scoped operation
-- to the service role. Direct access to the private definitions is revoked.
-- A confirmed external quote is append-only, even for the application server.
-- Finance exposes a single checked write to the server, no direct table access.
-- The sheets counted by a reader, their book and the looks at a whole sheet are written by their checked functions only.
select is(
  has_table_privilege('service_role', relation.oid, required.privilege_name),
  case when relation.relname='affaire_accepted_quotes' then required.privilege_name in ('SELECT', 'INSERT')
    when relation.relname in ('takeoff_item_vertical_send_parts', 'takeoff_object_books', 'takeoff_object_readings',
      'takeoff_object_reading_tiles', 'takeoff_sheet_looks') then required.privilege_name='SELECT'
    else relation.relname not in ('takeoff_personal_item_templates', 'finance_plans') end,
  format(
    'service_role %s %s on public.%I',
    case when relation.relname in ('takeoff_personal_item_templates', 'finance_plans')
      or (relation.relname='affaire_accepted_quotes' and required.privilege_name in ('UPDATE','DELETE'))
      or (relation.relname in ('takeoff_item_vertical_send_parts', 'takeoff_object_books', 'takeoff_object_readings',
        'takeoff_object_reading_tiles', 'takeoff_sheet_looks') and required.privilege_name<>'SELECT') then 'does not receive' else 'keeps' end,
    required.privilege_name,
    relation.relname
  )
)
from pg_class as relation
join pg_namespace as namespace on namespace.oid = relation.relnamespace
cross join required_service_role_privileges as required
where namespace.nspname = 'public'
  and relation.relkind in ('r', 'p');

select ok(
  coalesce(relation.reloptions @> array['security_invoker=true'], false)
    or (
      not has_table_privilege('anon', relation.oid, 'SELECT')
      and not has_table_privilege('authenticated', relation.oid, 'SELECT')
    ),
  format('public.%I is security invoker or revoked from Data API roles', relation.relname)
)
from pg_class as relation
join pg_namespace as namespace on namespace.oid = relation.relnamespace
where namespace.nspname = 'public'
  and relation.relkind in ('v', 'm');

select ok(
  exists (
    select 1
    from unnest(coalesce(procedure.proconfig, array[]::text[])) as setting
    where setting like 'search_path=%'
  ),
  format(
    'security definer function public.%I(%s) pins search_path',
    procedure.proname,
    pg_get_function_identity_arguments(procedure.oid)
  )
)
from pg_proc as procedure
join pg_namespace as namespace on namespace.oid = procedure.pronamespace
where namespace.nspname = 'public'
  and procedure.prosecdef;

select ok(
  (select relrowsecurity from pg_class where oid = 'storage.objects'::regclass),
  'storage.objects has row level security enabled'
);

-- Purchase-order documents (bucket devis) are reached only through the tenant- and author-scoped policies
-- (20260708120000, 20260713140454). A policy on the bucket alone would open every tenant's documents to any member
-- (drift found on 13/11/2026, removed by 20261113195311_drop_broad_devis_storage_policies.sql).
select set_eq(
  $$select policyname::text from pg_policies
    where schemaname = 'storage' and tablename = 'objects'
      and (coalesce(qual, '') || ' ' || coalesce(with_check, '')) like '%''devis''%'$$,
  $$values ('Authorized users can view purchase order devis'), ('Authorized users can upload purchase order devis'),
    ('Authorized users can delete purchase order devis')$$,
  'storage.objects grants on bucket devis only through the tenant- and author-scoped policies'
);

with expected_buckets(bucket_id) as (
  values
    ('affaire-intake'),
    ('devis'),
    ('dpgf-imports'),
    ('estimate-documents'),
    ('material-requests'),
    ('plan-files'),
    ('takeoff-files')
)
select ok(
  bucket.id is not null and not bucket.public,
  format('storage bucket %s exists and is private', expected.bucket_id)
)
from expected_buckets as expected
left join storage.buckets as bucket on bucket.id = expected.bucket_id;

with expected_buckets(bucket_id) as (
  values
    ('affaire-intake'),
    ('devis'),
    ('dpgf-imports'),
    ('estimate-documents'),
    ('material-requests'),
    ('plan-files'),
    ('takeoff-files')
)
select ok(
  exists (
    select 1
    from pg_policies as policy
    where policy.schemaname = 'storage'
      and policy.tablename = 'objects'
      and (
        coalesce(policy.qual, '') || ' ' || coalesce(policy.with_check, '')
      ) like '%' || quote_literal(expected.bucket_id) || '%'
  ),
  format('storage bucket %s has an object policy', expected.bucket_id)
)
from expected_buckets as expected;

-- Relation privileges are a prerequisite to RLS. Keep this allowlist aligned
-- with the behavioral matrix and avoid granting authenticated access to every
-- public table, because several relations are intentionally server-only.
with expected_authenticated_grants(table_name, privilege_name) as (
  values
    ('finance_plans', 'SELECT'),
    ('estimate_projects', 'SELECT'),
    ('estimate_projects', 'INSERT'),
    ('estimate_projects', 'UPDATE'),
    ('estimate_projects', 'DELETE'),
    ('estimate_versions', 'SELECT'),
    ('estimate_versions', 'UPDATE'),
    ('estimate_versions', 'DELETE'),
    ('estimate_items', 'SELECT'),
    ('estimate_items', 'INSERT'),
    ('estimate_items', 'UPDATE'),
    ('estimate_items', 'DELETE'),
    ('estimate_categories', 'SELECT'),
    ('estimate_categories', 'INSERT'),
    ('estimate_categories', 'UPDATE'),
    ('estimate_categories', 'DELETE'),
    ('labor_roles', 'SELECT'),
    ('labor_roles', 'INSERT'),
    ('labor_roles', 'UPDATE'),
    ('labor_roles', 'DELETE'),
    ('estimate_suggestion_rules', 'SELECT'),
    ('estimate_suggestion_rules', 'INSERT'),
    ('estimate_suggestion_rules', 'UPDATE'),
    ('estimate_suggestion_rules', 'DELETE'),
    ('suppliers', 'SELECT'),
    ('suppliers', 'INSERT'),
    ('suppliers', 'UPDATE'),
    ('suppliers', 'DELETE'),
    ('delivery_sites', 'SELECT'),
    ('delivery_sites', 'INSERT'),
    ('delivery_sites', 'UPDATE'),
    ('delivery_sites', 'DELETE'),
    ('products', 'SELECT'),
    ('products', 'INSERT'),
    ('products', 'UPDATE'),
    ('products', 'DELETE'),
    ('purchase_orders', 'SELECT'),
    ('purchase_orders', 'INSERT'),
    ('purchase_orders', 'UPDATE'),
    ('purchase_orders', 'DELETE'),
    ('purchase_order_items', 'SELECT'),
    ('purchase_order_items', 'INSERT'),
    ('purchase_order_items', 'UPDATE'),
    ('purchase_order_items', 'DELETE'),
    ('purchase_order_devis', 'SELECT'),
    ('purchase_order_devis', 'INSERT'),
    ('purchase_order_devis', 'UPDATE'),
    ('purchase_order_devis', 'DELETE'),
    ('procurement_storage_cleanup_outbox', 'SELECT'),
    ('audit_logs', 'SELECT'),
    ('audit_logs', 'INSERT'),
    ('plan_sets', 'SELECT'),
    ('plan_sets', 'INSERT'),
    ('plan_sets', 'UPDATE'),
    ('plan_sets', 'DELETE'),
    ('plan_files', 'SELECT'),
    ('plan_files', 'INSERT'),
    ('plan_files', 'UPDATE'),
    ('plan_files', 'DELETE'),
    ('takeoff_jobs', 'SELECT'),
    ('takeoff_jobs', 'INSERT'),
    ('takeoff_jobs', 'UPDATE'),
    ('takeoff_jobs', 'DELETE'),
    ('takeoff_items', 'SELECT'),
    ('takeoff_items', 'UPDATE'),
    ('takeoff_results', 'SELECT'),
    ('material_requests', 'SELECT'),
    ('material_requests', 'INSERT'),
    ('material_requests', 'UPDATE'),
    ('material_requests', 'DELETE'),
    ('material_request_lines', 'SELECT'),
    ('material_request_lines', 'INSERT'),
    ('material_request_lines', 'UPDATE'),
    ('material_request_lines', 'DELETE'),
    ('material_request_files', 'SELECT'),
    ('material_request_files', 'INSERT'),
    ('material_request_files', 'UPDATE'),
    ('material_request_files', 'DELETE'),
    ('material_request_technicians', 'SELECT'),
    ('material_request_technicians', 'INSERT'),
    ('material_request_technicians', 'UPDATE'),
    ('material_request_quotes', 'SELECT'),
    ('material_request_quotes', 'INSERT'),
    ('material_request_quotes', 'UPDATE'),
    ('material_request_quote_lines', 'SELECT'),
    ('material_request_quote_lines', 'INSERT'),
    ('material_request_quote_lines', 'UPDATE'),
    ('product_aliases', 'SELECT'),
    ('product_aliases', 'INSERT'),
    ('product_aliases', 'DELETE'),
    ('supplier_aliases', 'SELECT'),
    ('supplier_aliases', 'INSERT'),
    ('supplier_aliases', 'DELETE'),
    ('catalogue_import_batches', 'SELECT'),
    ('product_packagings', 'SELECT'),
    ('product_packagings', 'INSERT'),
    ('product_packagings', 'UPDATE'),
    ('product_packagings', 'DELETE'),
    ('assistant_threads', 'SELECT'),
    ('assistant_threads', 'INSERT'),
    ('assistant_threads', 'UPDATE'),
    ('assistant_threads', 'DELETE'),
    ('assistant_messages', 'SELECT'),
    ('assistant_messages', 'INSERT'),
    ('purchase_order_confirmations', 'SELECT'),
    ('purchase_order_receptions', 'SELECT'),
    ('purchase_order_sends', 'SELECT')
)
select ok(
  has_table_privilege(
    'authenticated',
    format('public.%I', expected.table_name),
    expected.privilege_name
  ),
  format(
    'authenticated keeps %s on public.%I before RLS evaluation',
    expected.privilege_name,
    expected.table_name
  )
)
from expected_authenticated_grants as expected;

with authenticated_data_api_tables(table_name) as (
  values
    ('estimate_projects'),
    ('estimate_versions'),
    ('estimate_items'),
    ('estimate_categories'),
    ('labor_roles'),
    ('estimate_suggestion_rules'),
    ('suppliers'),
    ('delivery_sites'),
    ('products'),
    ('purchase_orders'),
    ('purchase_order_items'),
    ('purchase_order_devis'),
    ('procurement_storage_cleanup_outbox'),
    ('audit_logs'),
    ('plan_sets'),
    ('plan_files'),
    ('takeoff_jobs'),
    ('takeoff_items'),
    ('takeoff_results'),
    ('material_requests'),
    ('material_request_lines'),
    ('material_request_files'),
    ('material_request_technicians'),
    ('material_request_quotes'),
    ('material_request_quote_lines'),
    ('product_aliases'),
    ('supplier_aliases'),
    ('catalogue_import_batches'),
    ('product_packagings'),
    ('assistant_threads'),
    ('assistant_messages'),
    ('purchase_order_confirmations'),
    ('purchase_order_receptions'),
    ('purchase_order_sends')
),
forbidden_authenticated_grants(privilege_name) as (
  values ('TRUNCATE'), ('REFERENCES'), ('TRIGGER')
)
select ok(
  not has_table_privilege(
    'authenticated',
    format('public.%I', expected_table.table_name),
    expected_privilege.privilege_name
  ),
  format(
    'authenticated does not receive %s on public.%I',
    expected_privilege.privilege_name,
    expected_table.table_name
  )
)
from authenticated_data_api_tables as expected_table
cross join forbidden_authenticated_grants as expected_privilege;

with forbidden_authenticated_dml(table_name, privilege_name) as (
  values
    ('estimate_versions', 'INSERT'),
    ('audit_logs', 'UPDATE'),
    ('audit_logs', 'DELETE'),
    ('takeoff_items', 'INSERT'),
    ('takeoff_items', 'DELETE'),
    ('takeoff_results', 'INSERT'),
    ('takeoff_results', 'UPDATE'),
    ('takeoff_results', 'DELETE'),
    ('procurement_storage_cleanup_outbox', 'INSERT'),
    ('procurement_storage_cleanup_outbox', 'UPDATE'),
    ('procurement_storage_cleanup_outbox', 'DELETE'),
    ('material_request_technicians', 'DELETE'),
    ('assistant_messages', 'UPDATE'),
    ('assistant_messages', 'DELETE'),
    ('material_request_quotes', 'DELETE'),
    ('material_request_quote_lines', 'DELETE'),
    ('product_aliases', 'UPDATE'),
    ('supplier_aliases', 'UPDATE'),
    ('catalogue_import_batches', 'INSERT'),
    ('catalogue_import_batches', 'UPDATE'),
    ('catalogue_import_batches', 'DELETE')
)
select ok(
  not has_table_privilege(
    'authenticated',
    format('public.%I', expected.table_name),
    expected.privilege_name
  ),
  format(
    'authenticated does not receive %s on public.%I',
    expected.privilege_name,
    expected.table_name
  )
)
from forbidden_authenticated_dml as expected;

-- Server writers retain explicit DML exceptions on the import tables, as on product aliases.
with expected_server_privileges(table_name, privilege_name) as (
  values
    ('product_aliases', 'UPDATE'),
    ('supplier_aliases', 'UPDATE'),
    ('catalogue_import_batches', 'SELECT'),
    ('catalogue_import_batches', 'INSERT'),
    ('catalogue_import_batches', 'UPDATE'),
    ('catalogue_import_batches', 'DELETE')
)
select ok(
  has_table_privilege('service_role', format('public.%I', expected.table_name), expected.privilege_name),
  format('service_role retains %s on public.%I', expected.privilege_name, expected.table_name)
)
from expected_server_privileges as expected;

with expected_restrictive_policies(table_name, policy_name, command_name) as (
  values
    ('estimate_projects', 'Operators can insert estimate rows', 'INSERT'),
    ('estimate_projects', 'Operators can update estimate rows', 'UPDATE'),
    ('estimate_projects', 'Governed estimate project deletes', 'DELETE'),
    ('estimate_versions', 'Operators can insert estimate rows', 'INSERT'),
    ('estimate_versions', 'Operators can update estimate rows', 'UPDATE'),
    ('estimate_versions', 'Operators can delete estimate rows', 'DELETE'),
    ('estimate_categories', 'Operators can insert estimate rows', 'INSERT'),
    ('estimate_categories', 'Operators can update estimate rows', 'UPDATE'),
    ('estimate_categories', 'Operators can delete estimate rows', 'DELETE'),
    ('labor_roles', 'Operators can insert estimate rows', 'INSERT'),
    ('labor_roles', 'Operators can update estimate rows', 'UPDATE'),
    ('labor_roles', 'Operators can delete estimate rows', 'DELETE'),
    ('estimate_suggestion_rules', 'Operators can insert estimate rows', 'INSERT'),
    ('estimate_suggestion_rules', 'Operators can update estimate rows', 'UPDATE'),
    ('estimate_suggestion_rules', 'Operators can delete estimate rows', 'DELETE'),
    ('purchase_orders', 'Draft purchase orders can be deleted', 'DELETE'),
    ('purchase_order_items', 'Draft purchase orders accept inserted items', 'INSERT'),
    ('purchase_order_items', 'Draft purchase orders accept updated items', 'UPDATE'),
    ('purchase_order_items', 'Draft purchase orders accept deleted items', 'DELETE'),
    ('plan_sets', 'Operators can insert plan sets', 'INSERT'),
    ('plan_sets', 'Operators can update plan sets', 'UPDATE'),
    ('plan_sets', 'Operators can delete plan sets', 'DELETE'),
    ('plan_files', 'Operators can insert plan files', 'INSERT'),
    ('plan_files', 'Operators can update plan files', 'UPDATE'),
    ('plan_files', 'Operators can delete plan files', 'DELETE'),
    ('takeoff_jobs', 'Operators can insert takeoff jobs', 'INSERT'),
    ('takeoff_jobs', 'Operators can update takeoff jobs', 'UPDATE'),
    ('takeoff_jobs', 'Operators can delete takeoff jobs', 'DELETE')
)
select ok(
  exists (
    select 1
    from pg_policies as policy
    where policy.schemaname = 'public'
      and policy.tablename = expected.table_name
      and policy.policyname = expected.policy_name
      and upper(policy.permissive) = 'RESTRICTIVE'
      and upper(policy.cmd) = expected.command_name
      and 'authenticated' = any(policy.roles)
  ),
  format(
    'public.%I policy %s is restrictive for authenticated %s',
    expected.table_name,
    expected.policy_name,
    expected.command_name
  )
)
from expected_restrictive_policies as expected;

select ok(
  exists (
    select 1
    from pg_policies as policy
    where policy.schemaname = 'public'
      and policy.tablename = 'procurement_storage_cleanup_outbox'
      and policy.policyname = 'Tenant admins can view procurement storage cleanup'
      and upper(policy.cmd) = 'SELECT'
      and 'authenticated' = any(policy.roles)
      and position('has_tenant_role' in coalesce(policy.qual, '')) > 0
  ),
  'only tenant admins receive authenticated cleanup outbox visibility'
);

select ok(
  exists (
    select 1
    from pg_indexes as index_definition
    where index_definition.schemaname = 'public'
      and index_definition.tablename = 'procurement_storage_cleanup_outbox'
      and index_definition.indexname =
        'procurement_storage_cleanup_outbox_active_path_key'
      and position(
        'where ((completed_at is null) and (abandoned_at is null))'
        in lower(index_definition.indexdef)
      ) > 0
  ),
  'cleanup outbox keeps one active row per tenant and Storage path'
);

select ok(
  exists (
    select 1
    from pg_proc as procedure
    where procedure.oid =
      'public.delete_purchase_order_draft_atomic(uuid)'::regprocedure
      and procedure.prosecdef
      and position('for update' in lower(procedure.prosrc)) > 0
      and position(
        'insert into public.procurement_storage_cleanup_outbox'
        in lower(procedure.prosrc)
      ) > 0
      and position(
        'insert into public.procurement_storage_cleanup_outbox'
        in lower(procedure.prosrc)
      ) < position(
        'delete from public.purchase_orders'
        in lower(procedure.prosrc)
      )
      and exists (
        select 1
        from unnest(coalesce(procedure.proconfig, array[]::text[])) as setting
        where setting like 'search_path=%'
      )
  )
  and has_function_privilege(
    'authenticated',
    'public.delete_purchase_order_draft_atomic(uuid)'::regprocedure,
    'EXECUTE'
  )
  and not has_function_privilege(
    'anon',
    'public.delete_purchase_order_draft_atomic(uuid)'::regprocedure,
    'EXECUTE'
  ),
  'ordinary draft deletion locks, captures Storage cleanup, then deletes'
);

select ok(
  to_regprocedure('public.delete_tenant_purchase_orders_for_reset(uuid)') is null
  and exists (
    select 1
    from pg_proc as procedure
    where procedure.oid =
      'public.reset_tenant_procurement_data(uuid)'::regprocedure
      and procedure.prosecdef
      and exists (
        select 1
        from unnest(coalesce(procedure.proconfig, array[]::text[])) as setting
        where setting like 'search_path=%'
      )
  )
  and has_function_privilege(
    'authenticated',
    'public.reset_tenant_procurement_data(uuid)'::regprocedure,
    'EXECUTE'
  )
  and not has_function_privilege(
    'anon',
    'public.reset_tenant_procurement_data(uuid)'::regprocedure,
    'EXECUTE'
  ),
  'one authenticated guarded RPC owns the complete procurement reset'
);

select ok(
  exists (
    select 1
    from pg_proc as procedure
    where procedure.oid =
      'public.claim_procurement_storage_cleanup_for_bucket(uuid,integer,integer,text)'::regprocedure
      and not procedure.prosecdef
      and position('for update skip locked' in lower(procedure.prosrc)) > 0
      and exists (
        select 1
        from unnest(coalesce(procedure.proconfig, array[]::text[])) as setting
        where setting like 'search_path=%'
      )
  )
  and has_function_privilege(
    'service_role',
    'public.claim_procurement_storage_cleanup_for_bucket(uuid,integer,integer,text)'::regprocedure,
    'EXECUTE'
  )
  and not has_function_privilege(
    'authenticated',
    'public.claim_procurement_storage_cleanup_for_bucket(uuid,integer,integer,text)'::regprocedure,
    'EXECUTE'
  )
  and not has_function_privilege(
    'anon',
    'public.claim_procurement_storage_cleanup_for_bucket(uuid,integer,integer,text)'::regprocedure,
    'EXECUTE'
  ),
  'cleanup claims are fenced, skip locked and service-role only'
);

with cleanup_mutation_functions(signature) as (
  values
    ('public.complete_procurement_storage_cleanup(uuid,uuid)'),
    ('public.fail_procurement_storage_cleanup(uuid,uuid,text,integer)')
)
select ok(
  has_function_privilege(
    'service_role',
    signature::regprocedure,
    'EXECUTE'
  )
  and not has_function_privilege(
    'authenticated',
    signature::regprocedure,
    'EXECUTE'
  )
  and not has_function_privilege(
    'anon',
    signature::regprocedure,
    'EXECUTE'
  ),
  format('%s remains service-role only', signature)
)
from cleanup_mutation_functions;

select ok(
  exists (
    select 1
    from pg_trigger as trigger_definition
    join pg_proc as procedure
      on procedure.oid = trigger_definition.tgfoid
    join pg_namespace as namespace
      on namespace.oid = procedure.pronamespace
    where trigger_definition.tgrelid = 'public.takeoff_jobs'::regclass
      and trigger_definition.tgname = 'aac_enforce_authenticated_takeoff_job_fields'
      and not trigger_definition.tgisinternal
      and trigger_definition.tgenabled <> 'D'
      and namespace.nspname = 'public'
      and procedure.proname = 'enforce_authenticated_takeoff_job_fields'
  ),
  'authenticated takeoff job field guard remains enabled'
);

select ok(
  exists (
    select 1
    from pg_trigger as trigger_definition
    join pg_proc as procedure
      on procedure.oid = trigger_definition.tgfoid
    join pg_namespace as namespace
      on namespace.oid = procedure.pronamespace
    where trigger_definition.tgrelid = 'public.takeoff_items'::regclass
      and trigger_definition.tgname = 'aac_enforce_authenticated_takeoff_item_fields'
      and not trigger_definition.tgisinternal
      and trigger_definition.tgenabled <> 'D'
      and namespace.nspname = 'public'
      and procedure.proname = 'enforce_authenticated_takeoff_item_fields'
  ),
  'authenticated takeoff item field guard remains enabled'
);

select ok(
  exists (
    select 1
    from pg_proc as procedure
    join pg_namespace as namespace
      on namespace.oid = procedure.pronamespace
    where namespace.nspname = 'public'
      and procedure.proname = 'enforce_authenticated_takeoff_item_fields'
      and position(
        'TAKEOFF_ITEM_VERIFICATION_PROOF_REQUIRED'
        in procedure.prosrc
      ) > 0
      and position('nullif(btrim(new.evidence), '''') is null' in procedure.prosrc) > 0
      and position('new.source_page is null' in procedure.prosrc) > 0
  ),
  'Level C item verification requires localized proof in the database guard'
);

select ok(
  exists (
    select 1
    from pg_proc as procedure
    join pg_namespace as namespace
      on namespace.oid = procedure.pronamespace
    where namespace.nspname = 'public'
      and procedure.proname = 'enforce_takeoff_apply_security'
      and position('nullif(btrim(ti.evidence), '''') is null' in procedure.prosrc) > 0
      and position('ti.source_page is null' in procedure.prosrc) > 0
      and position('ti.source_page < 1' in procedure.prosrc) > 0
  ),
  'Level C apply guard rejects included items without localized proof'
);

select ok(
  exists (
    select 1
    from pg_proc as procedure
    where procedure.oid =
      'public.apply_takeoff_job_guarded_atomic(uuid,text,uuid,jsonb)'::regprocedure
      and procedure.prosecdef = true
      and position(
        'set_config(''app.takeoff_apply_job'', ''on'', true)'
        in procedure.prosrc
      ) > 0
      and position(
        'set_config(''app.takeoff_apply_atomic'', ''on'', true)'
        in procedure.prosrc
      ) > 0
      and position('TAKEOFF_ROOT_REPLACE_DISABLED' in procedure.prosrc) > 0
      and exists (
        select 1
        from unnest(coalesce(procedure.proconfig, array[]::text[])) as setting
        where setting = 'search_path=pg_catalog'
      )
  ),
  'atomic takeoff apply RPC sets both boundaries and blocks root replacement'
);

select ok(
  exists (
    select 1
    from pg_proc as procedure
    where procedure.oid =
      'public.apply_takeoff_job_guarded_atomic(uuid,text,uuid,jsonb,text)'::regprocedure
      and procedure.prosecdef = true
      and position('authorization_token_hash' in procedure.prosrc) > 0
      and position('permit.user_id = caller_id' in procedure.prosrc) > 0
      and position('permit.consumed_at is null' in procedure.prosrc) > 0
      and position(
        'permit.expires_at > statement_timestamp()'
        in procedure.prosrc
      ) > 0
      and position('for update' in lower(procedure.prosrc)) > 0
      and position('authorization_token_hash = null' in procedure.prosrc) > 0
      and position('consumed_at = statement_timestamp()' in procedure.prosrc) > 0
      and exists (
        select 1
        from unnest(coalesce(procedure.proconfig, array[]::text[])) as setting
        where setting = 'search_path=pg_catalog'
      )
  ),
  'DPGF apply authorization is caller-bound, expiring and consumed atomically'
);

select ok(
  has_function_privilege(
    'authenticated',
    'public.apply_takeoff_job_guarded_atomic(uuid,text,uuid,jsonb,text)'::regprocedure,
    'EXECUTE'
  )
  and not has_function_privilege(
    'anon',
    'public.apply_takeoff_job_guarded_atomic(uuid,text,uuid,jsonb,text)'::regprocedure,
    'EXECUTE'
  ),
  'token-bound DPGF apply RPC is exposed only to authenticated callers'
);

select ok(
  exists (
    select 1
    from pg_class as relation
    where relation.oid = 'public.takeoff_apply_authorizations'::regclass
      and relation.relrowsecurity
      and relation.relforcerowsecurity
  )
  and has_table_privilege(
    'service_role',
    'public.takeoff_apply_authorizations',
    'SELECT,INSERT,UPDATE,DELETE'
  )
  and not has_table_privilege(
    'authenticated',
    'public.takeoff_apply_authorizations',
    'SELECT'
  )
  and not has_table_privilege(
    'authenticated',
    'public.takeoff_apply_authorizations',
    'INSERT'
  )
  and not has_table_privilege(
    'authenticated',
    'public.takeoff_apply_authorizations',
    'UPDATE'
  )
  and not has_table_privilege(
    'authenticated',
    'public.takeoff_apply_authorizations',
    'DELETE'
  ),
  'DPGF apply authorizations remain service-role only behind forced RLS'
);

select ok(
  has_function_privilege(
    'authenticated',
    'public.apply_takeoff_job_guarded_atomic(uuid,text,uuid,jsonb)'::regprocedure,
    'EXECUTE'
  )
  and not has_function_privilege(
    'authenticated',
    'public.apply_takeoff_job(uuid,text,uuid)'::regprocedure,
    'EXECUTE'
  )
  and not has_function_privilege(
    'authenticated',
    'public.apply_takeoff_job_guarded(uuid,text,uuid)'::regprocedure,
    'EXECUTE'
  )
  and not has_function_privilege(
    'anon',
    'public.apply_takeoff_job_guarded_atomic(uuid,text,uuid,jsonb)'::regprocedure,
    'EXECUTE'
  ),
  'only the atomic guarded takeoff wrapper remains exposed to authenticated callers'
);

select ok(
  exists (
    select 1
    from pg_policies as policy
    where policy.schemaname = 'public'
      and policy.tablename = 'tenant_memberships'
      and policy.policyname = 'Users can view memberships in own tenants'
      and upper(policy.cmd) = 'SELECT'
      and 'authenticated' = any(policy.roles)
      and position('is_tenant_member' in lower(coalesce(policy.qual, ''))) > 0
      and position('has_tenant_role' in lower(coalesce(policy.qual, ''))) > 0
  ),
  'membership discovery delegates active-tenant checks to hardened helpers'
);

with tenant_privileges(privilege_name, authenticated_expected) as (
  values
    ('SELECT', true),
    ('INSERT', false),
    ('UPDATE', false),
    ('DELETE', false),
    ('TRUNCATE', false),
    ('REFERENCES', false),
    ('TRIGGER', false)
)
select ok(
  has_table_privilege(
    'authenticated',
    'public.tenants',
    expected.privilege_name
  ) = expected.authenticated_expected
    and not has_table_privilege(
      'anon',
      'public.tenants',
      expected.privilege_name
    ),
  format(
    'tenant privilege %s is least-privilege for authenticated and revoked from anon',
    expected.privilege_name
  )
)
from tenant_privileges as expected;

select ok(
  exists (
    select 1
    from pg_policies as policy
    where policy.schemaname = 'public'
      and policy.tablename = 'tenants'
      and policy.policyname = 'Users can view own tenants'
      and upper(policy.cmd) = 'SELECT'
      and 'authenticated' = any(policy.roles)
      and position('is_active' in lower(coalesce(policy.qual, ''))) > 0
      and position('is_tenant_member' in lower(coalesce(policy.qual, ''))) > 0
  ),
  'tenant discovery hides inactive tenants before returning metadata'
);

with expected_membership_privileges(privilege_name) as (
  values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')
)
select ok(
  has_table_privilege(
    'authenticated',
    'public.tenant_memberships',
    expected.privilege_name
  ),
  format(
    'authenticated keeps %s on tenant_memberships before RLS filters rows',
    expected.privilege_name
  )
)
from expected_membership_privileges as expected;

with forbidden_membership_privileges(privilege_name) as (
  values
    ('SELECT'),
    ('INSERT'),
    ('UPDATE'),
    ('DELETE'),
    ('TRUNCATE'),
    ('REFERENCES'),
    ('TRIGGER')
)
select ok(
  not has_table_privilege('anon', 'public.tenant_memberships', forbidden.privilege_name)
    and (
      forbidden.privilege_name in ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
      or not has_table_privilege(
        'authenticated',
        'public.tenant_memberships',
        forbidden.privilege_name
      )
    ),
  format(
    'tenant_memberships privilege %s remains least-privilege',
    forbidden.privilege_name
  )
)
from forbidden_membership_privileges as forbidden;

select ok(
  exists (
    select 1
    from pg_proc as procedure
    where procedure.oid =
      'public.set_active_tenant_membership_default(uuid)'::regprocedure
      and procedure.prosecdef
      and position('tenant.is_active' in procedure.prosrc) > 0
      and position('for update' in lower(procedure.prosrc)) > 0
      and position('is_default = false' in procedure.prosrc) > 0
      and position('is_default = true' in procedure.prosrc) > 0
      and exists (
        select 1
        from unnest(coalesce(procedure.proconfig, array[]::text[])) as setting
        where setting like 'search_path=%'
      )
  )
  and has_function_privilege(
    'authenticated',
    'public.set_active_tenant_membership_default(uuid)'::regprocedure,
    'EXECUTE'
  )
  and not has_function_privilege(
    'anon',
    'public.set_active_tenant_membership_default(uuid)'::regprocedure,
    'EXECUTE'
  ),
  'default-tenant switch is atomic, active-only and authenticated-only'
);

-- CLI 2.109.1 executes these four legacy date-only migrations during reset,
-- but leaves their versions blank in the tracked-history column. Prove their
-- surviving schema effects instead of rewriting deployed filenames.
with expected_indexes(index_name, table_name, key_fragment, predicate_fragment) as (
  values
    ('audit_logs_tenant_table_created_idx', 'audit_logs', '(tenant_id, table_name, created_at desc)', null),
    ('estimate_versions_tenant_project_version_updated_id_idx', 'estimate_versions', '(tenant_id, project_id, version_number desc, updated_at desc, id desc)', null),
    -- PostgreSQL truncates the 64-character source identifier to 63 bytes.
    ('estimate_versions_tenant_project_accepted_version_updated_id_id', 'estimate_versions', '(tenant_id, project_id, version_number desc, updated_at desc, id desc)', 'status = ''accepted'''),
    ('dpgf_imports_tenant_project_created_at_idx', 'dpgf_imports', '(tenant_id, project_id, created_at desc)', 'project_id is not null'),
    ('dpgf_imports_project_id_idx', 'dpgf_imports', '(project_id)', 'project_id is not null'),
    ('mapping_memory_tenant_user_source_idx', 'mapping_memory', '(tenant_id, user_id, source_column)', null),
    ('estimate_projects_tenant_user_created_at_idx', 'estimate_projects', '(tenant_id, user_id, created_at desc)', null),
    ('estimate_projects_tenant_created_at_idx', 'estimate_projects', '(tenant_id, created_at desc)', null),
    ('estimate_versions_tenant_status_project_updated_idx', 'estimate_versions', '(tenant_id, status, project_id, updated_at desc)', 'status = any')
)
select ok(
  index_relation.oid is not null
    and table_relation.relname = expected.table_name
    and position(
      expected.key_fragment
      in lower(regexp_replace(pg_get_indexdef(index_relation.oid), '\s+', ' ', 'g'))
    ) > 0
    and case
      when expected.predicate_fragment is null then index_metadata.indpred is null
      else position(
        expected.predicate_fragment
        in lower(regexp_replace(pg_get_expr(index_metadata.indpred, index_metadata.indrelid), '\s+', ' ', 'g'))
      ) > 0
    end,
  format(
    'legacy index %s keeps its table, keys and predicate [definition=%s predicate=%s]',
    expected.index_name,
    pg_get_indexdef(index_relation.oid),
    pg_get_expr(index_metadata.indpred, index_metadata.indrelid)
  )
)
from expected_indexes as expected
left join pg_class as index_relation
  on index_relation.relname = expected.index_name
  and index_relation.relnamespace = 'public'::regnamespace
left join pg_index as index_metadata
  on index_metadata.indexrelid = index_relation.oid
left join pg_class as table_relation
  on table_relation.oid = index_metadata.indrelid;

select ok(
  exists (
    select 1
    from information_schema.columns
    where table_schema = 'public'
      and table_name = 'dpgf_imports'
      and column_name = 'project_id'
      and data_type = 'uuid'
      and is_nullable = 'YES'
  ),
  'legacy DPGF project_id column remains nullable uuid'
);

select ok(
  exists (
    select 1
    from pg_constraint as constraint_definition
    where constraint_definition.conname = 'dpgf_imports_project_id_fkey'
      and constraint_definition.contype = 'f'
      and constraint_definition.conrelid = 'public.dpgf_imports'::regclass
      and constraint_definition.confrelid = 'public.estimate_projects'::regclass
      and constraint_definition.confdeltype = 'n'
      and pg_get_constraintdef(constraint_definition.oid) like
        'FOREIGN KEY (project_id) REFERENCES estimate_projects(id) ON DELETE SET NULL%'
  ),
  'legacy DPGF project foreign key keeps ON DELETE SET NULL'
);

select ok(
  exists (
    select 1
    from pg_constraint as constraint_definition
    where constraint_definition.conname = 'mapping_memory_tenant_user_source_target_key'
      and constraint_definition.contype = 'u'
      and constraint_definition.conrelid = 'public.mapping_memory'::regclass
      and pg_get_constraintdef(constraint_definition.oid) =
        'UNIQUE (tenant_id, user_id, source_column, target_field)'
  ),
  'legacy mapping memory uniqueness remains tenant-aware'
);

with expected_functions(signature) as (
  values
    ('public.get_chiffreur_analytics_kpis(uuid,uuid)'),
    ('public.list_chiffreur_analytics_trend(uuid,uuid,integer)'),
    ('public.list_chiffreur_analytics_owners(uuid)')
)
select ok(
  procedure.oid is not null
    and not procedure.prosecdef
    and procedure.provolatile = 's'
    and has_function_privilege('authenticated', procedure.oid, 'EXECUTE'),
  format('legacy analytics RPC %s remains stable, invoker and executable', expected.signature)
)
from expected_functions as expected
left join pg_proc as procedure
  on procedure.oid = to_regprocedure(expected.signature);

select ok(
  not exists (
    select 1
    from pg_constraint
    where conname = 'mapping_memory_user_id_source_column_target_field_key'
      and conrelid = 'public.mapping_memory'::regclass
  ),
  'obsolete non-tenant mapping memory uniqueness remains absent'
);

-- Supabase advisor 0028. A SECURITY DEFINER function of public runs as its
-- owner and is reachable through /rest/v1/rpc. No caller of the Data API is
-- anonymous: the portal and the workers use the service role on the server.
-- EXECUTE for PUBLIC or anon would let an unauthenticated request reach it.
select ok(
  not has_function_privilege('anon', procedure.oid, 'EXECUTE')
    and not exists (
      select 1
      from aclexplode(coalesce(procedure.proacl, acldefault('f', procedure.proowner))) as grant_entry
      where grant_entry.grantee = 0
        and grant_entry.privilege_type = 'EXECUTE'
    ),
  format(
    'PUBLIC and anon cannot execute security definer function public.%I(%s)',
    procedure.proname,
    pg_get_function_identity_arguments(procedure.oid)
  )
)
from pg_proc as procedure
join pg_namespace as namespace on namespace.oid = procedure.pronamespace
where namespace.nspname = 'public'
  and procedure.prosecdef;

-- RLS policies evaluate these helpers as the signed-in caller, and the app
-- calls cleanup_expired_draft_locks and current_tenant_id with the user's client.
with signed_in_functions(signature) as (
  values
    ('public.can_access_affaire_intake_project(uuid,uuid)'),
    ('public.can_access_takeoff_estimate_version(uuid,uuid)'),
    ('public.can_access_takeoff_project(uuid,uuid)'),
    ('public.can_bootstrap_tenant_membership(uuid,uuid,public.tenant_role)'),
    ('public.can_read_affaire_intake_project(uuid,uuid)'),
    ('public.cleanup_expired_draft_locks(uuid)'),
    ('public.current_tenant_id()'),
    ('public.has_tenant_role(uuid,public.tenant_role[])'),
    ('public.is_tenant_member(uuid)'),
    ('public.log_estimate_batch_audit(uuid,jsonb)')
)
select ok(
  to_regprocedure(signed_in_functions.signature) is not null
    and has_function_privilege('authenticated', to_regprocedure(signed_in_functions.signature), 'EXECUTE'),
  format('authenticated keeps EXECUTE on %s', signed_in_functions.signature)
)
from signed_in_functions;

-- Without a JWT, auth.uid() is null and cleanup_expired_draft_locks deleted
-- the expired locks of every tenant, as the definer, past RLS.
insert into auth.users (instance_id,id,aud,role,email,encrypted_password,email_confirmed_at,
  raw_app_meta_data,raw_user_meta_data,created_at,updated_at,confirmation_token,email_change,email_change_token_new,recovery_token)
values ('00000000-0000-0000-0000-000000000000','33000000-0000-4000-8000-000000000001',
  'authenticated','authenticated','lot33-draft-lock@example.test',crypt('test-password',gen_salt('bf')),now(),
  '{"provider":"email","providers":["email"]}','{}',now(),now(),'','','','');
select set_config('test.lot33_tenant',(select tenant_id::text from public.tenant_memberships
  where user_id='33000000-0000-4000-8000-000000000001' and is_default),true);
insert into public.estimate_projects(id,tenant_id,user_id,name) values
  ('33000000-0000-4000-8000-000000000010',current_setting('test.lot33_tenant')::uuid,
   '33000000-0000-4000-8000-000000000001','Lot 3.3 draft lock');
insert into public.estimate_versions(id,tenant_id,project_id,version_number,calc_engine_version) values
  ('33000000-0000-4000-8000-000000000011',current_setting('test.lot33_tenant')::uuid,
   '33000000-0000-4000-8000-000000000010',1,1);
insert into public.draft_locks(id,version_id,user_id,tenant_id,locked_at,expires_at,session_id) values
  ('33000000-0000-4000-8000-000000000012','33000000-0000-4000-8000-000000000011',
   '33000000-0000-4000-8000-000000000001',current_setting('test.lot33_tenant')::uuid,
   now() - interval '2 hours',now() - interval '1 hour',gen_random_uuid());

select set_config('request.jwt.claims','',true);
set local role anon;
select throws_ok(
  'select public.cleanup_expired_draft_locks(null)',
  '42501',
  null,
  'anon cannot run the draft lock cleanup'
);
reset role;
select is(
  (select count(*) from public.draft_locks where id='33000000-0000-4000-8000-000000000012'),
  1::bigint,
  'the expired draft lock survives an anonymous cleanup call'
);

select set_config('request.jwt.claims','{"sub":"33000000-0000-4000-8000-000000000001","role":"authenticated"}',true);
set local role authenticated;
select is(
  public.cleanup_expired_draft_locks(current_setting('test.lot33_tenant')::uuid),
  1,
  'a tenant member still removes the expired draft lock of their tenant'
);
reset role;
select set_config('request.jwt.claims','',true);

select * from finish();
rollback;
