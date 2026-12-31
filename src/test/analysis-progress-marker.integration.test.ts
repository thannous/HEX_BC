import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync } from "node:fs";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { AnalysisProgress } from "@/lib/affaires/analysis-progress-contract";
import { readAffaireAnalysisProgress, readAffaireAnalysisProgressConditional } from "@/lib/affaires/analysis-progress-server";
import type { TenantRole } from "@/lib/auth/tenant-context";
import { createServiceRoleClient } from "@/lib/supabase/service-role";
import type { Database } from "@/types/database";
import { assertLoopbackSupabaseUrl } from "./local-supabase-status";

// The marker of the analysis progress poll on a real PostgREST and PostgreSQL under RLS: for each kind of change that
// alters a member's payload, the conditional read answers with the new payload, never 304. Every change is written
// with triggers off and its own updated_at, so the marker is proven on the rows' columns, not on a trigger.
// Run by `npm run db:ci:local` after the RLS matrix (E2E RLS Matrix workflow); a quicker local run:
// `npm run db:ci:local -- --files takeoff-progress-poll-indexes.test.sql`. Fictional fixtures only.

const enabled = process.env.MERGEONE_TEST_ANALYSIS_PROGRESS_PARITY === "1";
type Context = { supabase: SupabaseClient<Database>; tenantId: string; userId: string; tenantRole: TenantRole };
let context: Context | null = null;
vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedContext: async () => {
    if (!context) throw new Error("No viewer");
    return { ...context, isTenantAdmin: context.tenantRole === "admin", membership: null };
  },
}));

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const T0 = new Date(Math.floor(Date.now() / 1000) * 1000);
const at = (offsetMs: number) => `'${new Date(T0.getTime() + offsetMs).toISOString()}'::timestamptz`;
const id = () => randomUUID();
const ids = {
  tenant: id(), own: id(), other: id(), ownVersion: id(), otherVersion: id(), ownUpload: id(), otherUpload: id(),
  reading: id(), classified: id(), leaving: id(), request: id(), requestJob: id(), standalone: id(), host: `urn:uuid:${id()}`,
  item: id(), requestsOnly: id(), requestsOnlyRequest: id(),
};
type Viewer = { label: string; email: string; password: string; userId: string; role: TenantRole; client?: SupabaseClient<Database> };
const viewers: Record<"admin" | "engineer" | "colleague", Viewer> = {
  admin: { label: "administrator", role: "admin" } as Viewer,
  engineer: { label: "engineer who owns the affaire", role: "engineer" } as Viewer,
  colleague: { label: "engineer who owns another affaire", role: "engineer" } as Viewer,
};
const evidence: string[] = [];
const note = (line: string) => {
  evidence.push(line);
  console.info(line);
};

function psql(sql: string) {
  return execFileSync(process.env.E2E_ARMY_LOCAL_PSQL!, ["-X", "-v", "ON_ERROR_STOP=1", "-At", "-d", process.env.E2E_ARMY_LOCAL_DB_URL!], {
    input: sql, encoding: "utf8",
  }).trim();
}
/** A change written with triggers off, as one transaction. */
const write = (sql: string) => psql(`begin; set local session_replication_role = replica; ${sql}; commit;`);

function document(idValue: string, project: "own" | "other", status: string, extra: { classifiedAt?: string; updatedAt?: string; createdAt?: string } = {}) {
  const upload = project === "own" ? ids.ownUpload : ids.otherUpload;
  const projectId = project === "own" ? ids.own : ids.other;
  const owner = project === "own" ? viewers.engineer.userId : viewers.colleague.userId;
  return `insert into public.affaire_intake_documents (id, tenant_id, project_id, upload_id, created_by, file_name, mime_type, size_bytes,
    storage_path, upload_status, classification_status, classified_at, created_at, updated_at)
    values ('${idValue}', '${ids.tenant}', '${projectId}', '${upload}', '${owner}', 'piece-fictive.pdf', 'application/pdf', 14,
      '${projectId}/${idValue}.pdf', 'uploaded', '${status}', ${extra.classifiedAt ?? "null"}, ${extra.createdAt ?? at(-2 * HOUR)},
      ${extra.updatedAt ?? at(-MINUTE)})`;
}

function fixtureSql() {
  const { admin, engineer, colleague } = viewers;
  return `\\set ON_ERROR_STOP on
begin;
insert into public.tenants (id, name, slug) values ('${ids.tenant}', 'Marqueur fictif', 'marqueur-fictif-${ids.tenant}');
update public.tenant_memberships set is_default = false where user_id in ('${admin.userId}', '${engineer.userId}', '${colleague.userId}');
insert into public.tenant_memberships (tenant_id, user_id, role, is_default) values
  ('${ids.tenant}', '${admin.userId}', 'admin', true), ('${ids.tenant}', '${engineer.userId}', 'engineer', true),
  ('${ids.tenant}', '${colleague.userId}', 'engineer', true);
update public.feature_flags set enabled = true where tenant_id = '${ids.tenant}' and flag_key = 'TAKEOFF_MODULE_ENABLED';
insert into public.estimate_projects (id, tenant_id, user_id, name) values
  ('${ids.own}', '${ids.tenant}', '${engineer.userId}', 'Affaire fictive du membre'),
  ('${ids.other}', '${ids.tenant}', '${colleague.userId}', 'Affaire fictive de la collègue'),
  ('${ids.requestsOnly}', '${ids.tenant}', '${engineer.userId}', 'Affaire fictive au seul métré');
insert into public.estimate_versions (id, tenant_id, project_id, version_number, calc_engine_version) values
  ('${ids.ownVersion}', '${ids.tenant}', '${ids.own}', 1, 1), ('${ids.otherVersion}', '${ids.tenant}', '${ids.other}', 1, 1);
set local session_replication_role = replica;
insert into public.affaire_intake_uploads (id, tenant_id, project_id, created_by, status) values
  ('${ids.ownUpload}', '${ids.tenant}', '${ids.own}', '${engineer.userId}', 'ready'),
  ('${ids.otherUpload}', '${ids.tenant}', '${ids.other}', '${colleague.userId}', 'ready');
${document(ids.reading, "own", "processing")};
${document(ids.classified, "own", "classified", { classifiedAt: at(-HOUR), updatedAt: at(-HOUR) })};
insert into public.takeoff_launch_requests (id, tenant_id, project_id, origin, intent, intent_key, state, created_at, updated_at)
  values ('${ids.request}', '${ids.tenant}', '${ids.own}', 'automatic', 'initial', '${ids.request}', 'evaluating', ${at(-HOUR)}, ${at(-HOUR)}),
  -- An affaire whose only rows in the poll are its launch request: its name reaches the marker through that request.
    ('${ids.requestsOnlyRequest}', '${ids.tenant}', '${ids.requestsOnly}', 'automatic', 'initial', '${ids.requestsOnlyRequest}', 'evaluating',
      ${at(-HOUR)}, ${at(-HOUR)});
insert into public.takeoff_jobs (id, tenant_id, project_id, estimate_version_id, created_by, level, status, created_at, updated_at)
  values ('${ids.standalone}', '${ids.tenant}', '${ids.own}', '${ids.ownVersion}', '${engineer.userId}', 'B', 'pending', ${at(-HOUR)}, ${at(-MINUTE)});
-- Eighteen ends of standalone jobs: the completed lane has a second page.
insert into public.takeoff_jobs (id, tenant_id, project_id, estimate_version_id, created_by, level, status, created_at, updated_at, completed_at)
  select gen_random_uuid(), '${ids.tenant}', '${ids.own}', '${ids.ownVersion}', '${engineer.userId}', 'B', 'completed',
    ${at(-5 * HOUR)}, ${at(-4 * HOUR)}, ${at(-3 * HOUR)} - n * interval '1 minute'
  from generate_series(1, 18) n;
commit;`;
}

async function signIn(viewer: Viewer) {
  const client = createClient<Database>(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { error } = await client.auth.signInWithPassword({ email: viewer.email, password: viewer.password });
  if (error) throw new Error(`Could not sign the ${viewer.label} in`);
  viewer.client = client;
}

function as(viewer: Viewer) {
  context = { supabase: viewer.client!, tenantId: ids.tenant, userId: viewer.userId, tenantRole: viewer.role };
}
/** The payload without the instant of its read. */
const shown = (payload: AnalysisProgress) => ({ ...payload, observedAt: null });

beforeAll(async () => {
  if (!enabled) return;
  expect(process.env.RLS_E2E_EPHEMERAL).toBe("1");
  assertLoopbackSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  const service = createServiceRoleClient();
  for (const [key, viewer] of Object.entries(viewers)) {
    viewer.email = `marqueur-${key}-${randomUUID()}@example.test`;
    viewer.password = `Marqueur-${randomUUID()}-A1!`;
    const created = await service.auth.admin.createUser({ email: viewer.email, password: viewer.password, email_confirm: true });
    if (created.error || !created.data.user) throw new Error(`Could not create the ${viewer.label}`);
    viewer.userId = created.data.user.id;
  }
  psql(fixtureSql());
  for (const viewer of Object.values(viewers)) await signIn(viewer);
  // The tenant's flag is read, so turning it off is one of the changes.
  vi.stubEnv("TAKEOFF_MODULE_FORCE_ENABLED", "");
  vi.stubEnv("TAKEOFF_MODULE_ENABLED_BY_DEFAULT", "");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(T0.getTime() + 1_000));
}, 120_000);

afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  if (enabled && process.env.ANALYSIS_PROGRESS_PARITY_EVIDENCE) {
    appendFileSync(process.env.ANALYSIS_PROGRESS_PARITY_EVIDENCE, `${evidence.join("\n")}\n`);
  }
});

/**
 * The viewer's page before and after the change: the unchanged page answers 304 to its tag (the marker is stable),
 * the change alters the payload, and the conditional read with the old tag then answers the new payload.
 */
async function expectSeen(label: string, viewer: Viewer, change: () => void, cursor?: string) {
  as(viewer);
  const before = await readAffaireAnalysisProgressConditional(cursor, null);
  if (before.notModified || !before.etag) throw new Error(`${label}: no entity tag to compare`);
  expect((await readAffaireAnalysisProgressConditional(cursor, before.etag)).notModified).toBe(true);
  change();
  const truth = await readAffaireAnalysisProgress(cursor);
  expect(shown(truth), `${label} alters the payload`).not.toEqual(shown(before.data));
  const after = await readAffaireAnalysisProgressConditional(cursor, before.etag);
  expect(after.notModified, `${label} is not answered 304`).toBe(false);
  if (after.notModified) return;
  expect(shown(after.data)).toEqual(shown(truth));
  note(`${viewer.label}${cursor ? ", second page" : ""}: ${label} → 200, new tag ${after.etag === before.etag ? "unchanged" : "different"}`);
}

it.runIf(enabled)("answers a changed payload, never 304, for each kind of change", async () => {
  const { engineer, colleague, admin } = viewers;
  const now = () => at(Date.now() - T0.getTime());

  const launch = id();
  await expectSeen("a brief is queued without reading any document", engineer, () => write(`insert into public.affaire_intake_uploads
    (id, tenant_id, project_id, created_by, status, launch_read_scans) values
    ('${launch}', '${ids.tenant}', '${ids.own}', '${engineer.userId}', 'launch_queued', false)`));
  await expectSeen("rules-only classification has a piece and is not a brief", engineer, () => write(`update public.affaire_intake_documents
    set analysis_launch_id = '${launch}' where id = '${ids.classified}'`));
  await expectSeen("a brief starts without reading pieces", engineer, () => write(`update public.affaire_intake_documents
    set analysis_launch_id = null where id = '${ids.classified}';
    update public.affaire_intake_uploads set status = 'launch_processing', processing_lease_token = gen_random_uuid(),
    processing_lease_expires_at = ${at(HOUR)} where id = '${launch}'`));
  await expectSeen("the brief linked to the launch is ready", engineer, () => write(`update public.affaire_intake_uploads
    set status = 'ready', completed_at = ${now()}, processing_lease_token = null, processing_lease_expires_at = null where id = '${launch}';
    insert into public.affaire_briefs (tenant_id, project_id, upload_id, summary, project_object)
    values ('${ids.tenant}', '${ids.own}', '${launch}', 'Synthèse fictive', 'Affaire fictive')`));

  await expectSeen("another member queues a piece in the affaire", engineer, () => write(document(id(), "own", "queued")));
  await expectSeen("a piece being read is classified", engineer, () => write(`update public.affaire_intake_documents
    set classification_status = 'classified', classified_at = ${now()}, updated_at = ${now()} where id = '${ids.reading}'`));
  await expectSeen("the AI proposal of a classified piece is dated later", engineer, () => write(`update public.affaire_intake_documents
    set extracted_metadata = jsonb_build_object('aiCategoryProposal', jsonb_build_object('analyzedAt', ${now()})), updated_at = ${now()}
    where id = '${ids.classified}'`));
  await expectSeen("a classified piece is read again", engineer, () => write(`update public.affaire_intake_documents
    set issues = '{"Analyse IA en cours."}', updated_at = ${now()} where id = '${ids.classified}'`));
  await expectSeen("a piece is deleted", engineer, () => write(`update public.affaire_intake_documents
    set deleted_at = ${now()}, storage_path = null, upload_status = 'rejected', document_priority = 'secondary', updated_at = ${now()}
    where id = '${ids.reading}'`));
  await expectSeen("the affaire is renamed", engineer, () => write(`update public.estimate_projects
    set name = 'Affaire fictive renommée', updated_at = ${now()} where id = '${ids.own}'`));

  await expectSeen("an affaire with launch requests only is renamed", engineer, () => write(`update public.estimate_projects
    set name = 'Affaire fictive au seul métré renommée', updated_at = ${now()} where id = '${ids.requestsOnly}'`));
  await expectSeen("the launch request is admitted with its job", engineer, () => write(`update public.takeoff_launch_requests
    set state = 'admitted', confirmed_by = '${engineer.userId}', payer_id = '${engineer.userId}', mandate_kind = 'confirmation',
      mandated_at = ${now()}, execution_host_id = '${ids.host}', mandate_selection = '{"hostId":"${ids.host}"}',
      manifest = '{"format_version":2}', manifest_digest = repeat('a', 64), preparation_snapshot = '{}', admitted_at = ${now()},
      units_expected = 1, units_succeeded = 0, token_budget = 1000, cost_budget_cents = 0, updated_at = ${now()}
    where id = '${ids.request}';
    insert into public.takeoff_jobs (id, tenant_id, project_id, estimate_version_id, created_by, level, status, launch_request_id,
      launch_unit_key, execution_provider, execution_host_id, processing_strategy, created_at, updated_at)
    values ('${ids.requestJob}', '${ids.tenant}', '${ids.own}', '${ids.ownVersion}', '${engineer.userId}', 'C', 'pending',
      '${ids.request}', 'grouped', 'chatgpt_local', '${ids.host}', 'sync', ${now()}, ${now()})`));
  await expectSeen("the request's job starts reading", engineer, () => write(`update public.takeoff_jobs
    set status = 'processing', updated_at = ${now()} where id = '${ids.requestJob}'`));
  await expectSeen("the request's job ends", engineer, () => write(`update public.takeoff_jobs
    set status = 'completed', completed_at = ${now()}, analysis_finished_at = ${now()}, analysis_outcome = 'success',
      analysis_completion_event_id = gen_random_uuid(), updated_at = ${now()} where id = '${ids.requestJob}'`));
  await expectSeen("the request closes", engineer, () => write(`update public.takeoff_launch_requests
    set state = 'closed', closed_at = ${now()}, outcome = 'success', completion_event_id = gen_random_uuid(), units_succeeded = 1,
      updated_at = ${now()} where id = '${ids.request}'`));
  await expectSeen("a review decision is recorded on the request's job", engineer, () => write(`insert into public.takeoff_dpgf_review_decisions
    (tenant_id, version_id, takeoff_job_id, estimate_item_id, review_reference, line_label, line_position, decision)
    values ('${ids.tenant}', '${ids.ownVersion}', '${ids.requestJob}', '${ids.item}', 'revue-fictive', 'Ligne fictive', 1, 'keep_dpgf')`));

  await expectSeen("a standalone job starts reading", engineer, () => write(`update public.takeoff_jobs
    set status = 'processing', updated_at = ${now()} where id = '${ids.standalone}'`));
  await expectSeen("a standalone job fails with a retry scheduled", engineer, () => write(`update public.takeoff_jobs
    set status = 'failed', error_code = 'PROVIDER_FAILED', execution_provider = 'chatgpt_local', execution_host_id = '${ids.host}',
      next_retry_at = ${at(HOUR)}, updated_at = ${now()} where id = '${ids.standalone}'`));
  await expectSeen("a standalone job ends", engineer, () => write(`update public.takeoff_jobs
    set status = 'completed', next_retry_at = null, error_code = null, completed_at = ${now()}, analysis_finished_at = ${now()},
      analysis_outcome = 'success', analysis_completion_event_id = gen_random_uuid(), updated_at = ${now()} where id = '${ids.standalone}'`));

  // The completed lane's second page: its oldest end turns out canceled.
  as(engineer);
  const cursor = (await readAffaireAnalysisProgress(undefined)).nextCursor;
  if (!cursor) throw new Error("Expected a second page");
  await expectSeen("a job of an older page is canceled", engineer, () => write(`update public.takeoff_jobs set status = 'canceled',
    updated_at = ${at(-4 * HOUR)} where id = (select id from public.takeoff_jobs where project_id = '${ids.own}'
    and completed_at is not null order by completed_at, id limit 1)`), cursor);

  await expectSeen("a colleague's affaire gets a piece, for an administrator", admin, () => write(document(id(), "other", "queued")));
  await expectSeen("the affaire changes hands", colleague, () => write(`update public.estimate_projects
    set user_id = '${colleague.userId}', updated_at = ${now()} where id = '${ids.own}'`));
  await expectSeen("the takeoff module is turned off for the tenant", admin, () => write(`update public.feature_flags
    set enabled = false where tenant_id = '${ids.tenant}' and flag_key = 'TAKEOFF_MODULE_ENABLED'`));
  await expectSeen("the affaire is archived", admin, () => write(`update public.estimate_projects
    set is_archived = true, updated_at = ${now()} where id = '${ids.own}'`));
}, 120_000);

it.runIf(enabled)("answers a payload the clock alone changed, never 304", async () => {
  const { admin } = viewers;
  const offset = () => Date.now() - T0.getTime();
  // A piece classified 23 h 55 min ago whose row changed since: it stays in its lane but leaves the 24-hour window.
  write(document(ids.leaving, "other", "classified", { classifiedAt: at(offset() - 24 * HOUR + 5 * MINUTE), updatedAt: at(offset()) }));
  await expectSeen("a classified piece leaves the 24-hour window", admin, () => vi.setSystemTime(Date.now() + 6 * MINUTE));
  // A piece being read for 9 minutes turns stale a minute later.
  write(document(id(), "other", "processing", { updatedAt: at(offset() - 9 * MINUTE) }));
  await expectSeen("a piece being read turns stale", admin, () => vi.setSystemTime(Date.now() + 2 * MINUTE));
});
