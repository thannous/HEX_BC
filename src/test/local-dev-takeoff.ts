import { registryIdPattern } from "./local-dev-supabase-owner";

// Only the developer's persistent native stack uses these bodies. Keep the two admission
// ledgers (including the unique attempt number), the batch polling exception and the lock.
// The dispatcher, payment mandate, budgets and plan limits are separate and unchanged.
const admissionLock = `perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('takeoff-admission:' || new.tenant_id::text, 0));`;

// Fingerprints of the original pg_proc.prosrc from 20261121231238 and 20261121020321.
// Stop on schema drift instead of silently overriding a new check from a later migration.
const rules = [
  {
    signature: "public.enforce_takeoff_job_admission()",
    original: "615bdea2d38b0ccfcffd0ff88cc33b13",
    body: `begin
  if new.status <> 'pending' then return null; end if;
  ${admissionLock}
  insert into public.takeoff_job_admissions (job_id, tenant_id, created_by)
    values (new.id, new.tenant_id, new.created_by);
  return null;
end;`,
  },
  {
    signature: "public.enforce_takeoff_job_reactivation()",
    original: "4f44d15498792785b0131de58a108ef8",
    body: `begin
  if new.status = 'pending' and old.status <> 'pending' then
    ${admissionLock}
  end if;
  return null;
end;`,
  },
  {
    signature: "public.enforce_takeoff_processing_admission()",
    original: "0729a1c1a2ad9c32971c2ec347d97c07",
    body: `begin
  if new.status <> 'processing' or old.status = 'processing' then return null; end if;
  ${admissionLock}
  if old.status = 'failed' and new.processing_strategy = 'batch' and new.provider_batch_id is not null
    and new.provider_batch_id is not distinct from old.provider_batch_id and new.retry_count = old.retry_count
  then return null; end if;
  insert into public.takeoff_processing_admissions (job_id, attempt_number, tenant_id, created_by)
    values (new.id, new.retry_count, new.tenant_id, new.created_by);
  return null;
end;`,
  },
  {
    signature: "private.takeoff_job_claim_admissible(uuid)",
    original: "a76a7c990c9ea9bb972fd45d6d9c50c1",
    body: "select exists (select 1 from public.takeoff_jobs where id = p_job_id)",
  },
  {
    signature: "private.local_takeoff_claim_admissible(uuid,uuid,boolean)",
    original: "78ee10262650b4ac481ba6ccdbb15ad5",
    body: "select true",
  },
];

/** One atomic, repeatable statement, outside the migration history and CI stacks. */
export function localTakeoffAdmissionSql(registryId: string) {
  if (!registryIdPattern.test(registryId)) throw new Error("Invalid native stack identity.");
  const rows = rules.map(({ signature, original, body }) =>
    `('${signature}'::regprocedure, '${original}', $dev$${body}$dev$)`).join(",\n    ");
  return `do $local$
declare
  rule record;
  source text;
begin
  if pg_catalog.strpos(current_setting('data_directory'), '/.supabase/stacks/${registryId}/') = 0
    or (inet_client_addr() is not null and inet_client_addr() not in ('127.0.0.1'::inet, '::1'::inet)) then
    raise exception 'Expected the owned native development stack';
  end if;
  for rule in select * from (values
    ${rows}
  ) as rules(routine, original, body) loop
    select prosrc into strict source from pg_catalog.pg_proc where oid = rule.routine;
    if source = rule.body then continue; end if;
    if pg_catalog.md5(source) <> rule.original then
      raise exception 'Review changed takeoff admission routine %', rule.routine;
    end if;
    -- Preserve the existing signature, security, volatility, search path, triggers and grants.
    execute pg_catalog.replace(pg_catalog.pg_get_functiondef(rule.routine), source, rule.body);
    if (select prosrc from pg_catalog.pg_proc where oid = rule.routine) is distinct from rule.body then
      raise exception 'Could not configure local takeoff admission routine %', rule.routine;
    end if;
  end loop;
end;
$local$;`;
}
