import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { register } from "tsx/cjs/api";
import { createClient } from "@supabase/supabase-js";

import { agreeingControl, isControlPrompt } from "./takeoff-worker-control-answer.mjs";

// Test-only worker of the owned takeoff journeys (lot 3, one analysis per plan): one pass of this Mac's dispatcher
// (runLocalTakeoffDispatcherPass), the real claim, slot, ledger, processor, persistence and end of each unit, with a
// controlled local provider in place of the creator's ChatGPT plan. The provider keeps its contract with the worker: it
// reserves each paid call in the job's ledger before « sending » it and settles it with its usage after. Its outcome per
// job comes from ARMY_TAKEOFF_PLAN_MODES: success, terminal (a definitive failure), hold (its call is held, a barrier
// the journey observes, until its job is no longer processing, then settled), or release (its call is held until the
// journey creates ARMY_TAKEOFF_HOLD_RELEASE_FILE, then answered as a success); each call lasts
// ARMY_TAKEOFF_PROVIDER_DELAY_MS. ARMY_TAKEOFF_PLAN_ITEMS may give a job the lines its reading returns (designation,
// quantity, unit, page local to the copied PDF). The automatic method counts each plan again in a second call, answered
// with the same figures and reported apart from the readings (`controls`). A job that reads its plan against its request's sealed list (lot 4, the
// second measuring order) is answered item by item from the manifest of each call, as the model would
// (poste-reading.test-fixtures.ts): « not found » on every page the call owns unless ARMY_TAKEOFF_ITEM_ANSWERS gives the
// job, by item label, a measure, an uncertain answer or « omit » (no answer for the item). Pages are local to the copied PDF;
// its `truncate` cuts the answer in half, as a reading cut short. ARMY_TAKEOFF_PROMPT_MARKERS lists texts a journey looks
// for in what a call sends the reader: every call records the ones its pieces contain, their names and metadata, their
// bytes (as latin1 and as UTF-8) and the text of each PDF page, its fragments joined by a space and without one
// (`pieceMarkers`); each reading also records the ones its prompt contains (`promptMarkers`). Neither the prompt nor
// the pieces themselves are recorded.
const [projectId, prefix] = process.argv.slice(2);
assert(/^[0-9a-f-]{36}$/.test(projectId ?? ""));
assert(/^ARMY-[A-Za-z0-9-]+$/.test(prefix ?? ""));
assert.equal(process.env.E2E_ARMY_TAKEOFF_WORKER, "1", "Dedicated owned-worker profile required.");
assert.equal(process.env.E2E_ARMY_BLOCK_WORKERS, "1", "The ordinary app must keep blocking Edge workers.");
assert.equal(process.env.MERGEONE_CHATGPT_LOCAL, "1", "The owned worker claims local jobs as this host.");
const backend = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL ?? "");
const database = new URL(process.env.E2E_ARMY_LOCAL_DB_URL ?? "");
for (const url of [backend, database]) assert(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
assert.equal(backend.protocol, "http:");
assert.equal(backend.hostname, process.env.E2E_ALLOWED_SUPABASE_HOST);
assert(!["45585", "33485"].includes(backend.port) && !["45585", "33485"].includes(database.port), "Long-lived recipe stack is not a worker target.");
await import("./coverage-network-guard.mjs");
// The port is part of the instance a development server signs its requests with (src/lib/supabase/local-instance.ts).
if (process.env.NODE_ENV === "development") process.env.PORT = new URL(process.env.E2E_ARMY_BASE_URL ?? "").port;
assert(!process.env.OPENAI_DECISIONS_API_KEY, "The owned worker holds no Decisions key.");
process.env.SENTRY_DSN = "";
const modes = JSON.parse(process.env.ARMY_TAKEOFF_PLAN_MODES ?? "{}");
assert(Object.values(modes).every((mode) => ["success", "terminal", "timeout", "hold", "release"].includes(mode)));
const releaseFile = process.env.ARMY_TAKEOFF_HOLD_RELEASE_FILE ?? "";
assert(!Object.values(modes).includes("release") || releaseFile.length > 0, "A released hold names its release file.");
const planItems = JSON.parse(process.env.ARMY_TAKEOFF_PLAN_ITEMS ?? "{}");
assert(Object.values(planItems).every((items) => Array.isArray(items) && items.every((item) => typeof item.designation === "string"
  && Number.isFinite(item.quantity) && typeof item.unit === "string" && Number.isInteger(item.source_page))));
const itemAnswers = JSON.parse(process.env.ARMY_TAKEOFF_ITEM_ANSWERS ?? "{}");
const hasFigure = (answer) => Number.isFinite(answer?.quantity) && typeof answer.unit === "string";
const isItemAnswer = (answer) => {
  if (answer === "omit") return true;
  if (!Number.isInteger(answer?.page)) return false;
  if (!answer.uncertain) return hasFigure(answer);
  return typeof answer.text === "string" && (answer.uncertain === "PARTIAL_QUANTITY" ? hasFigure(answer.figure)
    : answer.uncertain === "QUALIFIER_UNREADABLE" && (answer.figure === undefined || hasFigure(answer.figure)));
};
assert(Object.values(itemAnswers).every((spec) => spec && typeof spec === "object" && Object.values(spec.items ?? {}).every(isItemAnswer)));
const promptMarkers = JSON.parse(process.env.ARMY_TAKEOFF_PROMPT_MARKERS ?? "[]");
assert(Array.isArray(promptMarkers) && promptMarkers.every((marker) => typeof marker === "string" && marker.length > 0));
const delayMs = Number(process.env.ARMY_TAKEOFF_PROVIDER_DELAY_MS ?? "0");
assert(Number.isInteger(delayMs) && delayMs >= 0 && delayMs <= 5_000);

const clientOptions = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const user = createClient(backend.origin, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY, clientOptions);
const login = await user.auth.signInWithPassword({ email: process.env.E2E_LOGIN_EMAIL, password: process.env.E2E_LOGIN_PASSWORD });
assert.equal(login.error, null, "Ordinary fixture authentication failed.");
const project = await user.from("estimate_projects").select("id, name, user_id, tenant_id").eq("id", projectId).single();
assert.equal(project.error, null);
assert(project.data.name.startsWith(prefix));
assert.equal(project.data.user_id, login.data.user.id);
const tenantId = project.data.tenant_id;
const worker = createClient(backend.origin, process.env.SUPABASE_SERVICE_ROLE_KEY, clientOptions);

const runtime = register({ namespace: "army-owned-takeoff-dispatch" });
const load = (file) => runtime.require(file, import.meta.url);
const { processTakeoffJobAttempt } = load("../../src/lib/takeoff/async-worker.ts");
const { processLevelC } = load("../../src/lib/takeoff/processor.ts");
const { runLocalTakeoffDispatcherPass } = load("../../src/lib/takeoff/local-dispatcher.ts");
const { TakeoffError, TakeoffErrorCode } = load("../../src/lib/takeoff/errors.ts");
const { parseChatGptAnswerText } = load("../../src/lib/ai/chatgpt-answer-diagnostic.ts");
const { rejectedTakeoffProviderAnswer } = load("../../src/lib/takeoff/rejected-provider-answer.ts");
const { POSTE_EXCHANGE_PROMPT_VERSION } = load("../../src/lib/takeoff/poste-exchange.ts");
const { posteMeasured, posteNotFound, readPosteManifest } = load("../../src/lib/takeoff/poste-reading.test-fixtures.ts");
const emit = (event) => process.stdout.write("ARMY_DISPATCH " + JSON.stringify(event) + "\n");
const calls = [];
const controls = [];
const readItems = new Map();
let inFlight = 0;
let maxInFlight = 0;

/** The markers found in the pieces of a call: their metadata, their raw bytes and, for a PDF, the text of every page. */
async function markersInPieces(files) {
  const texts = [];
  for (const file of files) {
    const bytes = Buffer.from(file.data, "base64");
    texts.push(JSON.stringify({ ...file, data: undefined }), bytes.toString("latin1"), bytes.toString("utf8"));
    if (file.mimeType !== "application/pdf") continue;
    const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
    const loading = getDocument({ data: new Uint8Array(bytes), useSystemFonts: true });
    try {
      const pdf = await loading.promise;
      for (let page = 1; page <= pdf.numPages; page += 1) {
        const fragments = (await (await pdf.getPage(page)).getTextContent()).items.map((item) => item.str ?? "");
        // A number drawn in two fragments (« 13 » and « ,7 ») is found in the text joined without a separator.
        texts.push(fragments.join(" "), fragments.join(""));
      }
    } finally {
      await loading.destroy();
    }
  }
  return promptMarkers.filter((marker) => texts.some((text) => text.includes(marker)));
}

const resolveProvider = async (_supabase, job, hooks) => {
  assert.equal(job.tenant_id, tenantId);
  assert.equal(job.execution_provider, "chatgpt_local");
  assert(hooks?.ledger, "The execution scope gives every attempt its ledger.");
  const selection = { profileId: "army-worker-profile", model: "army-worker-model", reasoningEffort: null };
  // The second count of the automatic method: it agrees with the reading, on its own paid call.
  const control = async (options) => {
    const startedAt = Date.now();
    const paid = await hooks.ledger.beforePaidCall("pdf");
    controls.push(job.id);
    await hooks.ledger.recordPaidUsage(paid, { totalTokens: 1_000, costCents: 0 });
    const items = readItems.get(job.id);
    const data = options.schema.parse(await agreeingControl(options.files.at(-1).data, options.prompt, (_, index) => items[index].quantity));
    return { data, tokenCount: 1_000, tokenUsage: { inputTokens: 900, reasoningTokens: 0, outputTokens: 100, totalTokens: 1_000 },
      costCents: 0, durationMs: Math.max(1, Date.now() - startedAt), model: options.context.model, promptVersion: options.context.promptVersion };
  };
  const call = async (options) => {
    assert.equal(options.context.jobId, job.id);
    const { data: current, error } = await worker.from("takeoff_jobs").select("status, processing_lease_token, preparation_snapshot")
      .eq("id", job.id).single();
    assert.equal(error, null);
    assert.equal(current.status, "processing");
    assert(current.processing_lease_token, "Real processing lease required before provider.");
    if (isControlPrompt(options.prompt)) return control(options);
    const paid = await hooks.ledger.beforePaidCall("pdf");
    inFlight += 1;
    maxInFlight = Math.max(maxInFlight, inFlight);
    const startedAt = Date.now();
    const files = (options.files ?? []).map((file) => ({ mimeType: file.mimeType, bytes: Buffer.from(file.data, "base64").length,
      sha256: createHash("sha256").update(Buffer.from(file.data, "base64")).digest("hex") }));
    if (delayMs) await sleep(delayMs);
    const mode = modes[job.id] ?? "success";
    if (mode === "hold") {
      for (let waited = 0; waited < 60_000; waited += 100) {
        const { data: held } = await worker.from("takeoff_jobs").select("status").eq("id", job.id).single();
        if (held?.status !== "processing") break;
        await sleep(100);
      }
    }
    if (mode === "release") {
      for (let waited = 0; waited < 120_000 && !existsSync(releaseFile); waited += 100) await sleep(100);
      assert(existsSync(releaseFile), "The journey never released the held reading.");
    }
    inFlight -= 1;
    const record = { jobId: job.id, startedAt, endedAt: Date.now(), files, mode };
    calls.push(record);
    if (mode === "timeout") {
      await hooks.ledger.recordUnknownUsage(paid);
      throw new TakeoffError({ code: TakeoffErrorCode.AI_PROVIDER, message: "ARMY controlled provider timeout", retryable: false,
        jobId: job.id, level: "C" });
    }
    await hooks.ledger.recordPaidUsage(paid, { totalTokens: 1_000, costCents: 0 });
    if (mode === "terminal") {
      throw new TakeoffError({ code: TakeoffErrorCode.AI_PROVIDER, message: "ARMY controlled terminal provider failure", retryable: false,
        jobId: job.id, level: "C" });
    }
    if (promptMarkers.length) {
      record.promptMarkers = promptMarkers.filter((marker) => options.prompt.includes(marker));
      // A piece that cannot be decoded is said, never taken for a piece without the markers.
      try {
        record.pieceMarkers = await markersInPieces(options.files ?? []);
      } catch (error) {
        record.pieceError = String(error?.stack ?? error).slice(0, 1500);
      }
    }
    if (options.context.promptVersion === POSTE_EXCHANGE_PROMPT_VERSION) {
      const manifest = readPosteManifest(options.prompt);
      // What the reader was asked, as intercepted: each item as the model reads it (TI-741: its synonyms, never a quantity).
      record.requested = manifest.requested_posts;
      const spec = itemAnswers[job.id] ?? {};
      const unreadable = manifest.page_scope.owned_pages.filter(page => spec.unreadablePages?.includes(page));
      const searched = manifest.page_scope.owned_pages.filter(page => !unreadable.includes(page));
      const responses = manifest.requested_posts.flatMap((post) => {
        const entry = { key: post.post_id, owned: searched };
        const answer = spec.items?.[post.label];
        if (answer === "omit") return [];
        if (unreadable.length && !answer) return [{ ...posteNotFound(entry), outcome: "uncertain",
          reason_code: "QUALIFIER_UNREADABLE", reason_text: "Une page du plan fictif est illisible." }];
        if (answer?.uncertain) return [{ ...posteNotFound(entry), outcome: "uncertain", reason_code: answer.uncertain, reason_text: answer.text,
          observations: [{ page: answer.page, evidence: answer.text, method: answer.figure ? "symbol_count" : "annotation", confidence: 0.5,
            quantity: answer.figure?.quantity ?? null, unit: answer.figure?.unit ?? null, measurement_basis: null,
            counts_as: "distinct", basis_as_requested: false }] }];
        return [answer ? posteMeasured(entry, [{ page: answer.page, quantity: answer.quantity, unit: answer.unit }]) : posteNotFound(entry)];
      });
      if (spec.invalidQuantity) responses[0].observations[0].quantity = "FICTIONAL_PLAN_MARKER";
      const text = JSON.stringify({ ...(spec.truncate && { annotation: "FICTIONAL_PLAN_MARKER" }),
        schema_version: manifest.schema_version, prompt_version: manifest.prompt_version,
        chunk_id: manifest.chunk_id, responses, unreadable_pages: unreadable, unlisted_findings: (spec.finds ?? []).filter(f => searched.includes(f.page)),
        warnings: spec.findsTruncated ? [{ code: "POSTE_HORS_LISTE_TRONQUE", severity: "warning", message: "Liste fictive tronquée." }] : [] });
      const tokenUsage = { inputTokens: 900, reasoningTokens: 25, outputTokens: 75, totalTokens: 1_000 };
      const durationMs = Math.max(1, Date.now() - startedAt);
      let data;
      try {
        data = parseChatGptAnswerText(options.schema, spec.truncate ? text.slice(0, Math.floor(text.length / 2)) : text, tokenUsage);
      } catch (error) {
        throw rejectedTakeoffProviderAnswer(error, job.id, durationMs) ?? error;
      }
      return { data, tokenCount: 1_000, tokenUsage, costCents: 0, durationMs, model: options.context.model, promptVersion: options.context.promptVersion };
    }
    const plan = (current.preparation_snapshot?.preparation?.sources ?? []).find((source) => source.kind === "plan" && source.active);
    const data = options.schema.parse({
      // Pages local to the PDF the worker copied from the retained pages (1, 2): it gives them back as the plan's originals.
      items: planItems[job.id]
        ? planItems[job.id].map((item) => ({ ...item, confidence: 0.99, evidence: `${item.designation}, page ${item.source_page}` }))
        : [
          { designation: `ARMY ${plan?.document_name} réseau`, quantity: 4, unit: "m", source_page: 1, confidence: 0.99, evidence: "Ligne page 1" },
          ...((plan?.pages ?? []).length > 1
            ? [{ designation: `ARMY ${plan.document_name} vanne`, quantity: 2, unit: "u", source_page: 2, confidence: 0.99, evidence: "Vanne page 2" }] : []),
        ],
      warnings: [], tables: [],
      metadata: { level: "C", prompt_version: options.context.promptVersion, file_type: "pdf", schema_version: "v1" },
      confidence: 0.95,
    });
    readItems.set(job.id, data.items);
    return { data, tokenCount: 1_000, tokenUsage: { inputTokens: 900, reasoningTokens: 0, outputTokens: 100, totalTokens: 1_000 },
      costCents: 0, durationMs: Math.max(1, Date.now() - startedAt), model: options.context.model, promptVersion: options.context.promptVersion };
  };
  return { model: selection.model, reasoningEffort: null, selection, assertOwnerActive: async () => {}, call };
};

try {
  const pass = await runLocalTakeoffDispatcherPass({
    attempt: (jobId, trigger) => processTakeoffJobAttempt(jobId, { trigger, correlationId: randomUUID(),
      processLevelCFn: (id, options) => processLevelC(id, { ...options, resolveProvider }) }),
  });
  if (process.env.E2E_TAKEOFF_MAIL_COLLECTOR_ORIGIN) {
    const { data: notices, error } = await worker.from("takeoff_completion_notifications").select("id")
      .eq("project_id", projectId).eq("subject_kind", "request").eq("delivery_state", "pending");
    assert.equal(error, null);
    const { drainTakeoffCompletionEmails } = load("../../src/lib/takeoff/completion-email.ts");
    for (const notice of notices) assert.equal((await drainTakeoffCompletionEmails({ id: notice.id })).failed, false);
  }
  emit({ event: "result", pass, calls, controls, maxInFlight });
} finally {
  runtime.unregister();
}
