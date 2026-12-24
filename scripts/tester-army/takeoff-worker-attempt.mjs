import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { register } from "tsx/cjs/api";
import { createClient } from "@supabase/supabase-js";

import { controlAnswer, isControlPrompt } from "./takeoff-worker-control-answer.mjs";

// Test-only worker entrypoint. The application keeps its Edge dispatch guard.
// Invoke exactly one newly owned job; never scan a queue or seed its outcome.
const [projectId, rawVersionId, jobId, prefix, mode = "success"] = process.argv.slice(2);
const versionId = rawVersionId === "-" ? null : rawVersionId;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
assert([projectId, jobId].every((value) => uuid.test(value ?? "")));
assert(versionId === null || uuid.test(versionId ?? ""));
assert(/^ARMY-[A-Za-z0-9-]+$/.test(prefix ?? ""));
assert(["success", "transient", "terminal", "hold", "crash-after-result"].includes(mode));
assert.equal(process.env.E2E_ARMY_TAKEOFF_WORKER, "1", "Dedicated owned-worker profile required.");
assert.equal(process.env.E2E_ARMY_BLOCK_WORKERS, "1", "The ordinary app must keep blocking Edge workers.");
assert.equal(process.env.MERGEONE_CHATGPT_LOCAL, "1", "The owned worker claims local jobs as this host.");
const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
const database = new URL(process.env.E2E_ARMY_LOCAL_DB_URL ?? "");
for (const url of [backend, database]) assert(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
assert.equal(backend.protocol, "http:");
assert(["postgres:", "postgresql:"].includes(database.protocol));
assert.equal(backend.hostname, process.env.E2E_ALLOWED_SUPABASE_HOST);
assert(!["45585", "33485"].includes(backend.port) && !["45585", "33485"].includes(database.port), "Long-lived recipe stack is not a worker target.");
await import("./coverage-network-guard.mjs");
if (mode === "crash-after-result") {
  const guardedFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const response = await guardedFetch(input, init);
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const writesResult = url.pathname === "/rest/v1/takeoff_items" || url.pathname === "/rest/v1/rpc/finalize_local_takeoff_result";
    if (url.origin === backend.origin && writesResult && init?.method === "POST" && response.ok) {
      await response.arrayBuffer();
      process.exit(70);
    }
    return response;
  };
}
assert(!process.env.OPENAI_DECISIONS_API_KEY, "The owned worker holds no Decisions key.");
process.env.SENTRY_DSN = "";

const clientOptions = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const user = createClient(backend.origin, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, clientOptions);
const login = await user.auth.signInWithPassword({ email: process.env.E2E_LOGIN_EMAIL, password: process.env.E2E_LOGIN_PASSWORD });
assert.equal(login.error, null, "Ordinary fixture authentication failed.");
const project = await user.from("estimate_projects").select("id, name, user_id, tenant_id").eq("id", projectId).single();
assert.equal(project.error, null);
assert(project.data.name.startsWith(prefix));
assert.equal(project.data.user_id, login.data.user.id);
const tenantId = project.data.tenant_id;
if (versionId !== null) {
  const version = await user.from("estimate_versions").select("id, project_id, tenant_id, calc_engine_version").eq("id", versionId).single();
  assert.equal(version.error, null);
  assert.equal(version.data.project_id, projectId);
  assert.equal(version.data.tenant_id, tenantId);
  assert.equal(version.data.calc_engine_version, 3, "The worker journey requires a current estimate.");
} else if (process.env.ARMY_TAKEOFF_AFFAIRE_WITHOUT_VERSION === "1") {
  // The journeys of an affaire without an estimate (TKAW01, TKAW02) begin without any version at all.
  const versions = await user.from("estimate_versions").select("id", { count: "exact", head: true }).eq("project_id", projectId);
  assert.equal(versions.error, null);
  assert.equal(versions.count, 0, "An affaire-only test must begin without any estimate version.");
}
// An affaire-level job is read without touching any estimate: the affaire's versions and their lines, as they are before
// the run (none for an affaire without a version; lot 2 M2 sends later takeoffs to the drafts an earlier send created),
// are the same after it.
const estimateState = async () => {
  const read = await user.from("estimate_versions").select("id, updated_at, estimate_items(id, updated_at)").eq("project_id", projectId)
    .order("id");
  assert.equal(read.error, null);
  return JSON.stringify(read.data.map((version) => [version.id, version.updated_at,
    version.estimate_items.map((item) => [item.id, item.updated_at]).sort()]));
};
const estimateBefore = versionId === null ? await estimateState() : null;
const tenant = await user.from("tenants").select("name").eq("id", tenantId).single();
assert.equal(tenant.error, null);
assert(/^ARMY\b/.test(tenant.data.name));
const visibleJob = await user.from("takeoff_jobs").select("id, tenant_id, project_id, estimate_version_id, created_by").eq("project_id", projectId).eq("id", jobId).single();
assert.equal(visibleJob.error, null);
assert.equal(visibleJob.data.estimate_version_id, versionId);
assert.equal(visibleJob.data.tenant_id, tenantId);
assert.equal(visibleJob.data.created_by, login.data.user.id);

const worker = createClient(backend.origin, process.env.SUPABASE_SERVICE_ROLE_KEY, clientOptions);
const readJob = async () => {
  const { data, error } = await worker.from("takeoff_jobs").select("id, status, level, estimate_version_id, tenant_id, source_file_name, source_file_path, retry_count, error_code, next_retry_at, processing_lease_token").eq("id", jobId).single();
  assert.equal(error, null);
  assert.equal(data.estimate_version_id, versionId);
  assert.equal(data.tenant_id, tenantId);
  return data;
};
// One module graph preserves TakeoffError identity across provider, processor
// and async worker. Separate tsImport calls create separate namespaces and can
// mistakenly reclassify an explicitly non-retryable provider error.
const runtime = register({ namespace: "army-owned-takeoff-worker" });
const load = (file) => runtime.require(file, import.meta.url);
const { processTakeoffJobAttempt } = load("../../src/lib/takeoff/async-worker.ts");
const { processLevelC } = load("../../src/lib/takeoff/processor.ts");
const { TakeoffError, TakeoffErrorCode } = load("../../src/lib/takeoff/errors.ts");
const events = [];
const emit = (event) => process.stdout.write("ARMY_WORKER " + JSON.stringify(event) + "\n");
let release;
const released = new Promise((resolve) => { release = resolve; });
const input = createInterface({ input: process.stdin });
input.on("line", (line) => { if (line === "release") release(); });
let timer;
const timeout = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Owned worker provider barrier timed out.")), 45_000); });
// The job's local provider, controlled: the processor resolves it in place of the creator's ChatGPT plan, then claims
// the job as this host and calls it like the plan.
const providerSelection = { profileId: "army-worker-profile", model: "army-worker-model", reasoningEffort: null };
let readItems = [];
// A journey's own lines; `control_quantity` gives one a second count that disagrees with the first.
const givenItems = process.env.ARMY_TAKEOFF_PROVIDER_ITEMS ? JSON.parse(process.env.ARMY_TAKEOFF_PROVIDER_ITEMS) : null;
const controlQuantities = givenItems?.map((item) => item.control_quantity) ?? [];
for (const item of givenItems ?? []) delete item.control_quantity;
const answer = (options, data) => ({ data, tokenCount: 0, tokenUsage: { inputTokens: 0, reasoningTokens: 0, outputTokens: 0, totalTokens: 0 },
  costCents: 0, durationMs: 1, model: options.context.model, promptVersion: options.context.promptVersion });
const call = async (options) => {
  assert.equal(options.context.jobId, jobId);
  assert.equal(options.context.tenantId, tenantId);
  const current = await readJob();
  assert.equal(current.status, "processing");
  assert(current.processing_lease_token, "Real processing lease required before provider.");
  if (isControlPrompt(options.prompt)) return answer(options, options.schema.parse(await controlAnswer(options.files.at(-1).data,
    options.prompt, (_, index) => controlQuantities[index] ?? readItems[index].quantity)));
  const sourceProof = options.files?.map((file) => ({ mimeType: file.mimeType, bytes: Buffer.from(file.data, "base64").length,
    sha256: createHash("sha256").update(Buffer.from(file.data, "base64")).digest("hex") })) ?? [];
  assert(sourceProof.some((file) => file.mimeType === "application/pdf" && file.bytes > 100), "Real stored PDF must reach the provider boundary.");
  const event = { event: "provider", jobId, status: current.status, mode, sourceProof };
  events.push(event);
  emit(event);
  if (mode === "hold") await Promise.race([released, timeout]);
  if (mode === "transient" || mode === "terminal") throw new TakeoffError({
    code: mode === "transient" ? TakeoffErrorCode.AI_TIMEOUT : TakeoffErrorCode.AI_PROVIDER,
    message: mode === "transient" ? "ARMY controlled provider timeout" : "ARMY controlled terminal provider failure",
    retryable: mode === "transient", jobId, level: current.level,
  });
  const data = options.schema.parse({
    items: givenItems ?? [
      ...(current.source_file_name === "revue-A-R+1-Z1.pdf" ? [
        { designation: "Soudures atelier", quantity: 2, unit: "kg", source_page: 1, confidence: 0.99, evidence: "Fiche atelier A-07" },
      ] : []),
      { designation: "ARMY worker pipe", quantity: 12.5, unit: "m", source_page: 1, confidence: 0.99, evidence: "Pipe row, page 1" },
      { designation: "ARMY worker valve", quantity: 3, unit: "u", source_page: 1, confidence: 0.99, evidence: "Valve row, page 1" },
    ],
    warnings: [],
    tables: [{ page: 1, title: "ARMY quantities", headers: ["designation", "quantity", "unit"],
      rows: [{ row_index: 0, cells: ["ARMY worker pipe", "12.5", "m"] }, { row_index: 1, cells: ["ARMY worker valve", "3", "u"] }] }],
    metadata: { level: current.level, prompt_version: options.context.promptVersion, file_type: "pdf", schema_version: "v1" },
    confidence: 0.95,
  });
  readItems = data.items;
  return answer(options, data);
};
const resolveProvider = async (_supabase, job) => {
  assert.equal(job.id, jobId);
  assert.equal(job.execution_provider, "chatgpt_local");
  return { model: providerSelection.model, reasoningEffort: null, selection: providerSelection, assertOwnerActive: async () => {}, call };
};
const trigger = process.env.ARMY_TAKEOFF_WORKER_TRIGGER ?? "create";
assert(["create", "retry"].includes(trigger));
try {
  const outcome = await processTakeoffJobAttempt(jobId, {
    correlationId: randomUUID(), trigger,
    processLevelCFn: (id, options) => processLevelC(id, { ...options, resolveProvider }),
  });
  if (process.env.E2E_TAKEOFF_MAIL_COLLECTOR_ORIGIN) {
    const { data: event, error } = await worker.from("takeoff_completion_notifications").select("id")
      .eq("subject_kind", "job").eq("job_id", jobId).maybeSingle();
    assert.equal(error, null);
    if (event) {
      const { drainTakeoffCompletionEmails } = load("../../src/lib/takeoff/completion-email.ts");
      assert.equal((await drainTakeoffCompletionEmails({ id: event.id })).failed, false);
    }
  }
  const job = await readJob();
  if (estimateBefore !== null) assert.equal(await estimateState(), estimateBefore, "An affaire-level job must leave the affaire's estimates as they were.");
  const results = await worker.from("takeoff_results").select("id, extracted_json, warnings, provider_meta").eq("job_id", jobId);
  const items = await worker.from("takeoff_items").select("id, designation, quantity, unit, source_file_name, source_page, is_excluded, exclusion_reason").eq("job_id", jobId).order("designation");
  // TI-662: the vector reading persisted beside the level C result (MERGEONE_TAKEOFF_VECTORS=1 only).
  const vectorPages = await worker.from("takeoff_vector_pages").select("id, tenant_id, result_id, plan_file_id, source_file_name, source_page, reading").eq("job_id", jobId).order("source_page");
  const geometries = await worker.from("takeoff_item_geometries").select("takeoff_item_id, tenant_id, vector_page_id, geometry").eq("job_id", jobId);
  assert.equal(results.error, null);
  assert.equal(items.error, null);
  assert.equal(vectorPages.error, null);
  assert.equal(geometries.error, null);
  emit({ event: "result", outcome, job: { id: job.id, status: job.status, level: job.level, retryCount: job.retry_count,
    errorCode: job.error_code, nextRetryAt: job.next_retry_at }, resultIds: results.data.map((row) => row.id), results: results.data.map((row) => ({ id: row.id, failed: row.provider_meta?.status === "failed",
      errorCode: row.provider_meta?.error_code ?? null, extractedJson: row.extracted_json,
      warningCodes: row.warnings.map((entry) => entry.code) })), items: items.data, providerCalls: events.length,
    vectorPages: vectorPages.data.map((row) => ({ id: row.id, tenantId: row.tenant_id, resultId: row.result_id, planFileId: row.plan_file_id,
      sourceFileName: row.source_file_name, sourcePage: row.source_page, scale: { status: row.reading.scale.status, denominator: row.reading.scale.denominator },
      detection: row.reading.detection, classes: row.reading.groups.map((group) => group.class),
      sources: row.reading.groups.map((group) => group.source), confidences: row.reading.groups.map((group) => group.confidence),
      decisions: row.reading.decisions ?? null })),
    geometries: geometries.data.map((row) => ({ itemId: row.takeoff_item_id, tenantId: row.tenant_id, pageId: row.vector_page_id,
      kind: row.geometry.kind, network: row.geometry.network, lengthM: row.geometry.length_m, segments: row.geometry.segments_m.length })) });
} finally {
  clearTimeout(timer);
  input.close();
  runtime.unregister();
}
