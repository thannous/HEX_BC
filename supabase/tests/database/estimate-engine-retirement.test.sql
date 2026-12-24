begin;

create extension if not exists pgtap with schema extensions;
set local search_path = extensions, public, pg_catalog;
select plan(12);

insert into auth.users (
  instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
  raw_app_meta_data, raw_user_meta_data, created_at, updated_at, confirmation_token,
  email_change, email_change_token_new, recovery_token
)
values (
  '00000000-0000-0000-0000-000000000000', '912e0000-0000-4000-8000-000000000001',
  'authenticated', 'authenticated', 'engine-retirement@example.test', 'unused', now(),
  '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''
);

select set_config('test.retirement_tenant_id', tenant_id::text, true)
from public.tenant_memberships
where user_id = '912e0000-0000-4000-8000-000000000001' and is_default;

insert into public.estimate_projects (id, tenant_id, user_id, name) values (
  '912e0000-0000-4000-8000-000000000011', current_setting('test.retirement_tenant_id')::uuid,
  '912e0000-0000-4000-8000-000000000001', 'Historique et devis courant'
);

-- Reproduce rows that existed before this constraint. The fixture and DDL roll back together.
do $fixtures$
declare
  guard text;
begin
  select pg_get_constraintdef(oid) into guard
  from pg_constraint where conrelid = 'public.estimate_versions'::regclass
    and conname = 'estimate_version_supported_engine';
  if guard is not null then
    alter table public.estimate_versions drop constraint estimate_version_supported_engine;
  end if;
  set local session_replication_role = replica;
  insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version, total_ht_cents, total_ttc_cents) values
    ('912e0000-0000-4000-8000-000000000021', current_setting('test.retirement_tenant_id')::uuid,
      '912e0000-0000-4000-8000-000000000011', 1, 2, 12345, 12345);
  insert into public.estimate_versions (id, calc_engine_version, tenant_id, project_id, version_number, total_ht_cents, total_ttc_cents) values
    ('912e0000-0000-4000-8000-000000000022', 1, current_setting('test.retirement_tenant_id')::uuid,
      '912e0000-0000-4000-8000-000000000011', 2, 15000, 15000);
  insert into public.estimate_items (id, tenant_id, version_id, item_type, title, position, fo_provision) values
    ('912e0000-0000-4000-8000-000000000031', current_setting('test.retirement_tenant_id')::uuid,
      '912e0000-0000-4000-8000-000000000021', 'section', 'Lot conservé', 1, 1);
  insert into public.estimate_review_cycles (tenant_id, version_id, cycle_number, requested_by) values
    (current_setting('test.retirement_tenant_id')::uuid, '912e0000-0000-4000-8000-000000000021',
      1, '912e0000-0000-4000-8000-000000000001'),
    (current_setting('test.retirement_tenant_id')::uuid, '912e0000-0000-4000-8000-000000000022',
      1, '912e0000-0000-4000-8000-000000000001');
  insert into public.estimate_emails (
    id, tenant_id, version_id, recipient, subject, type, status, request_id, payload_hash,
    idempotency_key, created_by, version_content_revision, from_address, request_contract_version
  ) values (
    '912e0000-0000-4000-8000-000000000051', current_setting('test.retirement_tenant_id')::uuid,
    '912e0000-0000-4000-8000-000000000021', 'retired@example.test', 'Ancien devis', 'initial', 'queued',
    '912e0000-0000-4000-8000-000000000052', repeat('a', 64), 'retirement/old',
    '912e0000-0000-4000-8000-000000000001', 1, 'fixture@example.test', 1
  );
  insert into public.takeoff_jobs (
    id, tenant_id, project_id, estimate_version_id, level, status, source_file_name, created_by
  ) values (
    '912e0000-0000-4000-8000-000000000061', current_setting('test.retirement_tenant_id')::uuid,
    '912e0000-0000-4000-8000-000000000011', '912e0000-0000-4000-8000-000000000021',
    'B', 'completed', 'historique.pdf', '912e0000-0000-4000-8000-000000000001'
  );
  insert into public.takeoff_send_receipts (
    tenant_id, project_id, job_id, request_id, format_version, actor_id, payload_hash,
    preview_fingerprint, destination, target_version_id, write_plan, result
  ) values (
    current_setting('test.retirement_tenant_id')::uuid, '912e0000-0000-4000-8000-000000000011',
    '912e0000-0000-4000-8000-000000000061', '912e0000-0000-4000-8000-000000000062', 1,
    '912e0000-0000-4000-8000-000000000001', repeat('a', 64), repeat('b', 64), '{}',
    '912e0000-0000-4000-8000-000000000021', '{"unit_price_ht_cents":12345}', '{}'
  );
  set local session_replication_role = origin;
  if guard is not null then
    execute format('alter table public.estimate_versions add constraint estimate_version_supported_engine %s', guard);
  end if;
end
$fixtures$;

insert into private.estimate_batch_receipts (
  version_id, operation_key, tenant_id, project_id, actor_id, canonical_request, response
) values (
  '912e0000-0000-4000-8000-000000000021', '912e0000-0000-4000-8000-000000000041',
  current_setting('test.retirement_tenant_id')::uuid, '912e0000-0000-4000-8000-000000000011',
  '912e0000-0000-4000-8000-000000000001', '{}', '{"outcome":"committed"}'
);

select set_config('request.jwt.claim.sub', '912e0000-0000-4000-8000-000000000001', true);
set local role authenticated;
select is(
  (select array_agg(version_number order by version_number) from public.estimate_versions
   where project_id = '912e0000-0000-4000-8000-000000000011'),
  array[2], 'the owner sees the supported estimate in the same project'
);
select is(
  (select count(*) from public.read_estimate_version_items(current_setting('test.retirement_tenant_id')::uuid,
     '912e0000-0000-4000-8000-000000000021')),
  0::bigint, 'the owner cannot read retired lines through the item RPC'
);
select is(
  (select count(write_plan) from public.takeoff_send_receipts
   where request_id = '912e0000-0000-4000-8000-000000000062'),
  0::bigint, 'an archived takeoff receipt does not disclose its quote pricing'
);
select is(
  public.has_takeoff_send_attestation(current_setting('test.retirement_tenant_id')::uuid,
    '912e0000-0000-4000-8000-000000000061'),
  true, 'the owner keeps the attestation that a takeoff sent its plan'
);
select throws_ok(
  $$select public.get_estimate_batch_receipt('912e0000-0000-4000-8000-000000000021',
     '912e0000-0000-4000-8000-000000000041')$$,
  '22023', 'ESTIMATE_BATCH_NOT_FOUND', 'the owner cannot replay a saved receipt for the retired estimate'
);
select is(
  (select array_agg(version_number order by version_number) from public.list_approval_queue('priority')
   where project_id = '912e0000-0000-4000-8000-000000000011'),
  array[2], 'the company approver sees the supported pending review only'
);
reset role;

set local role service_role;
select is(
  (select count(*) from jsonb_array_elements(public.list_due_estimate_email_dispatches(now(), 100)->'dispatches') as due
   where due->>'id' = '912e0000-0000-4000-8000-000000000051'),
  0::bigint, 'the email recovery worker does not select dispatches for a retired estimate'
);
select throws_ok(
  $$select public.claim_estimate_email_dispatch(
    '912e0000-0000-4000-8000-000000000051', current_setting('test.retirement_tenant_id')::uuid,
    '912e0000-0000-4000-8000-000000000001', '912e0000-0000-4000-8000-000000000053')$$,
  'P0001', 'ESTIMATE_EMAIL_DISPATCH_NOT_FOUND', 'a previously scheduled dispatch cannot be claimed for the retired estimate'
);
select is(
  (select count(*) from public.read_estimate_version_items(current_setting('test.retirement_tenant_id')::uuid,
     '912e0000-0000-4000-8000-000000000021')),
  0::bigint, 'the application service cannot read retired lines through the item RPC'
);
select throws_ok(
  $$select public.set_tenant_calc_policy(current_setting('test.retirement_tenant_id')::uuid,
      2::smallint, null, null, null, 'Politique retirée', '912e0000-0000-4000-8000-000000000001')$$,
  '22023', 'TENANT_CALC_POLICY_INVALID', 'a policy cannot reactivate creation with the retired engine'
);
reset role;

select throws_ok(
  $$delete from public.estimate_projects where id = '912e0000-0000-4000-8000-000000000011'$$,
  '55000', 'ESTIMATE_ENGINE_RETIRED', 'the project cannot cascade-delete the historical quote'
);
select is(
  (select total_ht_cents from public.estimate_versions where id = '912e0000-0000-4000-8000-000000000021'),
  12345, 'the historical amount remains in the database'
);

select * from finish();
rollback;
