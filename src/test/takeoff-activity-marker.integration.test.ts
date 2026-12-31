import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { TenantRole } from "@/lib/auth/tenant-context";
import { readTakeoffActivityMarker } from "@/lib/takeoff/activity-marker-server";
import { listActivityCenterJobs } from "@/lib/takeoff/activity-center";
import { readAffaireTakeoffZone } from "@/lib/takeoff/affaire-takeoff-zone-server";
import { readTakeoffRequestActivity } from "@/lib/takeoff/request-activity-server";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { Database } from "@/types/database";
import { assertLoopbackSupabaseUrl } from "./local-supabase-status";

// The takeoff activity marker of an affaire on a real PostgREST and PostgreSQL under RLS: for each kind of change that
// alters what the affaire's takeoff zone, its request activity or its list of analyses shows the member, the marker moves; a lease renewed
// while a plan is read moves neither. Every change is written with triggers off and its own updated_at, so the marker
// is proven on the rows' columns, not on a trigger. Run by `npm run db:ci:local` after the RLS matrix; a quicker local
// run: `npm run db:ci:local -- --files takeoff-progress-poll-indexes.test.sql`. Fictional fixtures only.

const enabled = process.env.MERGEONE_TEST_ANALYSIS_PROGRESS_PARITY === "1";
type Context = { supabase: SupabaseClient<Database>; tenantId: string; userId: string; tenantRole: TenantRole };
let context: Context | null = null;
const member = () => {
  if (!context) throw new Error("No viewer");
  return { ...context, isTenantAdmin: context.tenantRole === "admin", membership: null };
};
vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedContext: async () => member(),
  readAuthenticatedUser: async () => ({ supabase: member().supabase, user: { id: member().userId }, error: null }),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ host: "127.0.0.1:3000" }) }));

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const T0 = new Date(Math.floor(Date.now() / 1000) * 1000);
const at = (offsetMs: number) => `'${new Date(T0.getTime() + offsetMs).toISOString()}'::timestamptz`;
const id = () => randomUUID();
const ids = { tenant: id(), project: id(), version: id(), request: id(), relaunch: id(), job: id(), standalone: id(), failed: id(), host: `urn:uuid:${id()}` };
const owner = { email: "", password: "", userId: "", client: null as SupabaseClient<Database> | null };
const evidence: string[] = [];

function psql(sql: string) {
  return execFileSync(process.env.E2E_ARMY_LOCAL_PSQL!, ["-X", "-v", "ON_ERROR_STOP=1", "-At", "-d", process.env.E2E_ARMY_LOCAL_DB_URL!], {
    input: sql, encoding: "utf8",
  }).trim();
}
/** A change written with triggers off, as one transaction. */
const write = (sql: string) => psql(`begin; set local session_replication_role = replica; ${sql}; commit;`);
let clock = 0;
/** A later instant for each change, so that every changed row carries its own updated_at. */
const now = () => at((clock += 1_000));

function fixtureSql() {
  return `\\set ON_ERROR_STOP on
begin;
insert into public.tenants (id, name, slug) values ('${ids.tenant}', 'Métré fictif', 'metre-fictif-${ids.tenant}');
update public.tenant_memberships set is_default = false where user_id = '${owner.userId}';
insert into public.tenant_memberships (tenant_id, user_id, role, is_default) values ('${ids.tenant}', '${owner.userId}', 'engineer', true);
update public.feature_flags set enabled = true where tenant_id = '${ids.tenant}' and flag_key = 'TAKEOFF_MODULE_ENABLED';
insert into public.estimate_projects (id, tenant_id, user_id, name) values ('${ids.project}', '${ids.tenant}', '${owner.userId}', 'Affaire fictive');
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version)
  values ('${ids.version}', '${ids.tenant}', '${ids.project}', 1, 1);
set local session_replication_role = replica;
insert into public.takeoff_launch_requests (id, tenant_id, project_id, origin, intent, intent_key, state, created_at, updated_at)
  values ('${ids.request}', '${ids.tenant}', '${ids.project}', 'automatic', 'initial', '${ids.request}', 'evaluating', ${at(-HOUR)}, ${at(-HOUR)});
commit;`;
}

beforeAll(async () => {
  if (!enabled) return;
  expect(process.env.RLS_E2E_EPHEMERAL).toBe("1");
  assertLoopbackSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  const service = createServiceRoleClient();
  owner.email = `metre-${randomUUID()}@example.test`;
  owner.password = `Metre-${randomUUID()}-A1!`;
  const created = await service.auth.admin.createUser({ email: owner.email, password: owner.password, email_confirm: true });
  if (created.error || !created.data.user) throw new Error("Could not create the affaire's owner");
  owner.userId = created.data.user.id;
  psql(fixtureSql());
  owner.client = createClient<Database>(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await owner.client.auth.signInWithPassword({ email: owner.email, password: owner.password });
  if (error) throw new Error("Could not sign the affaire's owner in");
  context = { supabase: owner.client, tenantId: ids.tenant, userId: owner.userId, tenantRole: "engineer" };
  vi.stubEnv("TAKEOFF_MODULE_FORCE_ENABLED", "");
  vi.stubEnv("TAKEOFF_MODULE_ENABLED_BY_DEFAULT", "");
}, 120_000);

afterAll(() => {
  vi.unstubAllEnvs();
  if (enabled && process.env.ANALYSIS_PROGRESS_PARITY_EVIDENCE) {
    appendFileSync(process.env.ANALYSIS_PROGRESS_PARITY_EVIDENCE, `${evidence.join("\n")}\n`);
  }
});

/** What the member is shown: each screen's answer without the instant of its read, its marker and its reuse hints. */
async function screens() {
  const activity = await readTakeoffRequestActivity({ projectId: ids.project, view: "current" });
  const zone = await readAffaireTakeoffZone(member() as never, ids.project);
  const list = await listActivityCenterJobs({ project_id: ids.project, tracking: true });
  return {
    activity: { ...activity, observedAt: null, activityMarker: null, signature: null, reused: null },
    zone: { ...zone, activityMarker: null },
    list: { ...list, activityMarker: null },
  };
}
const markerNow = async () => (await readTakeoffActivityMarker(member() as never, ids.project)).marker;

/** Each screen the change alters moves the marker, and the change alters at least one of them. */
async function expectSeen(label: string, change: () => void) {
  const before = { marker: await markerNow(), shown: await screens() };
  expect(before.marker, `${label}: a marker to compare`).toEqual(expect.any(String));
  expect(await markerNow(), `${label}: the marker is stable`).toBe(before.marker);
  change();
  const after = { marker: await markerNow(), shown: await screens() };
  const moved = (["activity", "zone", "list"] as const).filter((screen) => JSON.stringify(after.shown[screen]) !== JSON.stringify(before.shown[screen]));
  expect(moved, `${label} alters a screen`).not.toEqual([]);
  expect(after.marker, `${label} moves the marker`).not.toBe(before.marker);
  evidence.push(`takeoff marker: ${label} → ${moved.join(" and ")} changed, marker moved`);
}

/** A change no screen shows moves no marker. */
async function expectUnseen(label: string, change: () => void) {
  const before = { marker: await markerNow(), shown: await screens() };
  change();
  expect(await screens(), `${label} alters no screen`).toEqual(before.shown);
  expect(await markerNow(), `${label} keeps the marker`).toBe(before.marker);
  evidence.push(`takeoff marker: ${label} → nothing shown changed, marker kept`);
}

it.runIf(enabled)("moves the affaire's takeoff marker with every change its screens show, never with a lease", async () => {
  // The database offers to take a request on 15 minutes after its last change while its Mac is awaited: the clock alone.
  // Its age is driven through its own updated_at (written with triggers off), which the marker never reads: only what
  // the database answers by its clock moves it.
  await expectSeen("the request is evaluated again: nothing to take on yet", () => write(`update public.takeoff_launch_requests
    set updated_at = clock_timestamp() where id = '${ids.request}'`));
  // Evaluated by its Mac, it is what the zone followed every 15 s.
  expect((await readTakeoffActivityMarker(member() as never, ids.project)).pace).toBe("watching");
  await expectUnseen("14 minutes pass", () => write(`update public.takeoff_launch_requests
    set updated_at = clock_timestamp() - interval '14 minutes' where id = '${ids.request}'`));
  await expectSeen("15 minutes pass: the database's clock offers to take it on", () => write(`update public.takeoff_launch_requests
    set updated_at = clock_timestamp() - interval '16 minutes' where id = '${ids.request}'`));
  await expectSeen("the request is held for another analysis", () => write(`update public.takeoff_launch_requests
    set state = 'blocked', reason_code = 'ANOTHER_ANALYSIS_RUNNING', updated_at = ${now()} where id = '${ids.request}'`));
  expect((await readTakeoffActivityMarker(member() as never, ids.project)).pace).toBe("watching");
  // Held for the member's brief: its Mac evaluates it again once the brief is confirmed, so it is still followed.
  await expectSeen("the request is held for its brief", () => write(`update public.takeoff_launch_requests
    set reason_code = 'BRIEF_NOT_CONFIRMED', updated_at = ${now()} where id = '${ids.request}'`));
  expect((await readTakeoffActivityMarker(member() as never, ids.project)).pace).toBe("waiting");
  await expectSeen("the request is admitted with its plan's analysis queued", () => write(`update public.takeoff_launch_requests
    set state = 'admitted', reason_code = null, confirmed_by = '${owner.userId}', payer_id = '${owner.userId}', mandate_kind = 'confirmation',
      mandated_at = ${now()}, execution_host_id = '${ids.host}', mandate_selection = '{"hostId":"${ids.host}"}',
      manifest = '{"format_version":2,"plans":[]}', manifest_digest = repeat('a', 64), preparation_snapshot = '{}', admitted_at = ${now()},
      units_expected = 1, units_succeeded = 0, token_budget = 1000, cost_budget_cents = 0, updated_at = ${now()}
    where id = '${ids.request}';
    insert into public.takeoff_jobs (id, tenant_id, project_id, estimate_version_id, created_by, level, status, launch_request_id,
      launch_unit_key, execution_provider, execution_host_id, processing_strategy, created_at, updated_at)
    values ('${ids.job}', '${ids.tenant}', '${ids.project}', '${ids.version}', '${owner.userId}', 'C', 'pending',
      '${ids.request}', 'grouped', 'chatgpt_local', '${ids.host}', 'sync', ${now()}, ${now()})`));
  await expectSeen("the plan's analysis starts reading", () => write(`update public.takeoff_jobs
    set status = 'processing', started_at = ${now()}, updated_at = ${now()} where id = '${ids.job}'`));
  await expectUnseen("the analysis renews its lease", () => write(`update public.takeoff_jobs
    set processing_lease_expires_at = ${at(HOUR)}, processing_lease_token = gen_random_uuid(), updated_at = ${now()}
    where id = '${ids.job}'`));
  await expectSeen("the plan's analysis fails with a retry scheduled", () => write(`update public.takeoff_jobs
    set status = 'failed', error_code = 'PROVIDER_FAILED', retry_count = 1, next_retry_at = ${at(HOUR)}, updated_at = ${now()}
    where id = '${ids.job}'`));
  await expectSeen("the retry puts it back in its queue", () => write(`update public.takeoff_jobs
    set status = 'pending', error_code = null, next_retry_at = null, updated_at = ${now()} where id = '${ids.job}'`));
  await expectSeen("the plan's analysis ends", () => write(`update public.takeoff_jobs
    set status = 'completed', completed_at = ${now()}, analysis_finished_at = ${now()}, analysis_outcome = 'success',
      analysis_completion_event_id = gen_random_uuid(), updated_at = ${now()} where id = '${ids.job}'`));
  await expectSeen("the request counts its plan read", () => write(`update public.takeoff_launch_requests
    set units_succeeded = 1, updated_at = ${now()} where id = '${ids.request}'`));
  await expectSeen("the request closes", () => write(`update public.takeoff_launch_requests
    set state = 'closed', closed_at = ${now()}, outcome = 'success', completion_event_id = gen_random_uuid(), updated_at = ${now()}
    where id = '${ids.request}'`));
  await expectSeen("the analysis is reported to the estimate", () => write(`update public.takeoff_jobs
    set status = 'applied', updated_at = ${now()} where id = '${ids.job}'`));
  // The request shown is closed: a plan a colleague adds to the dossier since its analysis is still told (« le dossier a
  // changé »), and moves the marker.
  await expectSeen("a colleague adds a plan to the dossier after the request closed", () => write(`insert into
    public.affaire_intake_documents (id, tenant_id, project_id, upload_id, file_name, upload_status, classification_status,
      document_kind, mime_type, created_at, updated_at)
    values (gen_random_uuid(), '${ids.tenant}', '${ids.project}', gen_random_uuid(), 'Plan ajouté fictif.pdf', 'uploaded',
      'classified', 'plans', 'application/pdf', ${now()}, ${now()})`));
  await expectSeen("another member queues an analysis outside any request", () => write(`insert into public.takeoff_jobs
    (id, tenant_id, project_id, estimate_version_id, created_by, level, status, created_at, updated_at)
    values ('${ids.standalone}', '${ids.tenant}', '${ids.project}', '${ids.version}', '${owner.userId}', 'B', 'pending', ${now()}, ${now()})`));
  await expectSeen("that analysis starts reading", () => write(`update public.takeoff_jobs
    set status = 'processing', started_at = ${now()}, updated_at = ${now()} where id = '${ids.standalone}'`));
  await expectSeen("that analysis ends", () => write(`update public.takeoff_jobs
    set status = 'completed', completed_at = ${now()}, analysis_finished_at = ${now()}, analysis_outcome = 'success',
      analysis_completion_event_id = gen_random_uuid(), updated_at = ${now()} where id = '${ids.standalone}'`));
  // Between two final states: a failure nothing retries, then stopped for good.
  await expectSeen("an analysis outside any request fails for good", () => write(`insert into public.takeoff_jobs
    (id, tenant_id, project_id, estimate_version_id, created_by, level, status, error_code, completed_at, created_at, updated_at)
    values ('${ids.failed}', '${ids.tenant}', '${ids.project}', '${ids.version}', '${owner.userId}', 'B', 'failed', 'PROVIDER_FAILED',
      ${now()}, ${now()}, ${now()})`));
  await expectSeen("that failure is stopped", () => write(`update public.takeoff_jobs
    set status = 'canceled', updated_at = ${now()} where id = '${ids.failed}'`));
  // A closed request stays as it was: a member's relaunch is a new request, of its own command.
  await expectSeen("a member relaunches the takeoff", () => write(`insert into public.takeoff_launch_requests
    (id, tenant_id, project_id, origin, intent, intent_key, command_digest, state, created_at, updated_at) values
    ('${ids.relaunch}', '${ids.tenant}', '${ids.project}', 'manual', 'initial', '${ids.relaunch}', repeat('b', 64), 'evaluating',
      ${now()}, ${now()})`));
}, 120_000);
