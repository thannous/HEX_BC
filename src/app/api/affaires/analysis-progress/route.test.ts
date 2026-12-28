import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ANALYSIS_PROGRESS_MARKER_LARGEST_EMBED } from "@/lib/affaires/analysis-progress-marker";

import { createAnalysisProgressSupabaseFake } from "@/test/analysis-progress-supabase-fake";

// The poll's conditional read through the route, on a real supabase-js client whose fetch records each PostgREST
// request and answers it from fictional rows. Fictional identifiers only.
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const TENANT = uuid(1), USER = uuid(2), PROJECT = uuid(3), DOCUMENT = uuid(4);
const T0 = new Date("2026-11-30T09:00:00.000Z");
const MINUTE = 60_000;

/** The signed-in viewer; the tests change it to show that one viewer's tag never answers another. */
const viewer = { tenantId: TENANT, userId: USER, tenantRole: "engineer" };
const { supabase, state } = createAnalysisProgressSupabaseFake({
  projectId: PROJECT, viewer: () => ({ tenantId: viewer.tenantId, owner: viewer.tenantRole === "engineer" ? viewer.userId : null }),
});
const { sent } = state;
vi.mock("@/lib/auth/tenant-context", () => ({
  getAuthenticatedContext: async () => ({ supabase, ...viewer, isTenantAdmin: false, membership: null }),
}));

const pendingQuestions = vi.hoisted(() => vi.fn().mockResolvedValue([]));
vi.mock("@/lib/takeoff/estimate-outline-alerts", () => ({ readOutlineAlerts: pendingQuestions }));
const checkpoints = vi.hoisted(() => vi.fn().mockResolvedValue({ data: [], error: null }));
vi.mock("@/lib/supabase/service-role", () => ({
  createServiceRoleClient: () => ({ rpc: () => ({ abortSignal: checkpoints }) }),
}));

const { GET } = await import("./route");

it("invalide le suivi dès une question puis sa réponse, sans changement du plan", async () => {
  const first = await poll();
  expect(state.sent[0].params.get("select")).toContain("takeoff_outline_marker");
  const alert = { key: "a".repeat(24), projectId: PROJECT, name: "Affaire fictive", target: { kind: "job", id: uuid(11) } };
  pendingQuestions.mockResolvedValueOnce([alert]);
  state.markerRow.takeoff_outline_marker = "nouvelle-question";
  const updated = await poll(first.headers.get("etag"));
  expect((await updated.json()).data.questions).toEqual([alert]);
  expect((await poll(updated.headers.get("etag"))).status).toBe(304);
  state.markerRow.takeoff_outline_marker = null;
  const cleared = await poll(updated.headers.get("etag"));
  expect((await cleared.json()).data.questions).toBeUndefined();
});

it("follows a change of stage alone, with stable masked plans and only public failure reasons", async () => {
  const project = { id: PROJECT, name: "Chantier fictif" };
  const time = T0.toISOString();
  const common = { plan_set_id: uuid(7), status: "processing", execution_provider: "chatgpt_local", processing_strategy: "sync",
    started_at: time, created_at: time, analysis_outcome: null, exceptions: [] };
  const running = { ...common, unit_ordinal: 2, id: uuid(11), launch_unit_key: `plan:${uuid(21)}`, reading_progress: { stage: "measuring" } };
  const blocked = { ...common, unit_ordinal: 1, id: uuid(12), launch_unit_key: `plan:${uuid(22)}`, status: "failed", error_message: "brut interdit",
    error_code: "TAKEOFF_WORKER_HOST_SILENT", analysis_outcome: "failure" };
  const row = { project, id: uuid(8), origin: "automatic", intent: "initial", state: "admitted", reason_code: null, payer_id: USER,
    confirmed_by: USER, units_expected: 2, units_succeeded: 0, units_failed: 1, units_canceled: 0, jobs: [running, blocked],
    created_at: time, updated_at: time, admitted_at: time, closed_at: null };
  state.requests = [row];
  state.markerRow.requests = [{ ...project, launches: [row] }];
  state.files = [{ id: uuid(21), plan_set_id: uuid(7), file_name: "Façade.pdf" },
    { id: uuid(22), plan_set_id: uuid(9), file_name: "nom interdit" }];
  const first = await poll();
  expect(first.status).toBe(200);
  expect(sent[0].params.get("select")).toContain("reading_progress");
  const tag = first.headers.get("etag");
  const body = await first.json();
  expect(body.data.affaires[0].lines[0]).toMatchObject({
    href: `/dashboard/affaires/${PROJECT}/takeoff?request=${row.id}`, state: "reading",
    readings: [{ name: "Plan 1", state: "failed", label: "Lecture non démarrée", reason: expect.stringContaining("poste autorisé") },
      { name: "Façade.pdf", state: "running", label: "Identification et mesure IA" }],
  });
  expect(JSON.stringify(body)).not.toContain("interdit");
  expect((await poll(tag)).status).toBe(304);
  running.reading_progress.stage = "checking";
  const changed = await poll(tag);
  expect(changed.status).toBe(200);
  expect((await changed.json()).data.affaires[0].lines[0].readings[1].label).toBe("Contrôle indépendant");
});

it("rechecks an unreadable checkpoint and retires only the replaced failure after recovery", async () => {
  const project = { id: PROJECT, name: "Chantier fictif" };
  const time = T0.toISOString();
  const failure = { id: uuid(44), plan_set_id: uuid(7), launch_unit_key: `plan:${uuid(21)}`,
    status: "failed", error_code: "AI_TIMEOUT", error_message: "secret brut", analysis_outcome: "failure",
    execution_provider: "chatgpt_local", processing_strategy: "sync", created_at: time, started_at: time, exceptions: [] };
  const row = { project, id: uuid(42), origin: "automatic", intent: "initial", state: "closed", outcome: "failure",
    payer_id: USER, confirmed_by: USER, units_expected: 1, units_succeeded: 0, units_failed: 1, units_canceled: 0,
    jobs: [failure], updated_at: time, created_at: time, admitted_at: time, closed_at: time };
  state.requests = [row];
  state.markerRow.requests = [{ ...project, launches: [row] }];
  state.files = [{ id: uuid(21), plan_set_id: uuid(7), file_name: "Façade.pdf" }];
  const reading = { job_id: failure.id, stopped: { stage: "checking" },
    recovery: { requestId: row.id, planId: uuid(21), revision: 1, mode: "automatic", calls: 1, total: 2 } };
  checkpoints.mockResolvedValueOnce({ data: [{ ...reading, recovery: { calls: -1 } }], error: null })
    .mockResolvedValueOnce({ data: [reading], error: null });
  const first = await poll();
  const unsafe = (await first.json()).data.affaires[0].lines[0].readings[0];
  expect(unsafe.issue).toBe("unavailable");
  expect(unsafe.rereadJobId).toBeUndefined();
  const second = await poll(first.headers.get("etag"));
  expect(second.status).toBe(200);
  const data = (await second.json()).data;
  expect(data.affaires[0].lines[0].readings[0]).toMatchObject({
    name: "Façade.pdf", issue: "retry", recovery: { jobId: failure.id, calls: 1, total: 2 },
  });
  expect(JSON.stringify(data)).not.toContain("secret brut");
  const newer = { ...row, id: uuid(43), outcome: "success", units_succeeded: 1, units_failed: 0,
    jobs: [{ ...failure, id: uuid(45), status: "completed", analysis_outcome: "success", error_message: null, error_code: null }] };
  state.requests = [row, newer];
  state.markerRow.requests = [{ ...project, launches: [row, newer] }];
  const next = await poll(second.headers.get("etag"));
  const lines = (await next.json()).data.affaires[0].lines;
  expect(lines).toContainEqual(expect.objectContaining({ id: row.id,
    readings: [{ name: "Façade.pdf", state: "stopped", label: "Plan déjà relancé", replaced: true }] }));
  expect(lines).toContainEqual(expect.objectContaining({ id: newer.id,
    readings: [expect.objectContaining({ state: "review", reviewHref: expect.stringContaining(newer.jobs[0].id) })] }));
});

function poll(etag?: string | null) {
  return GET(new Request("http://localhost/api/affaires/analysis-progress", { headers: etag ? { "if-none-match": etag } : {} }));
}

beforeEach(() => {
  vi.stubEnv("TAKEOFF_MODULE_FORCE_ENABLED", "");
  vi.stubEnv("TAKEOFF_MODULE_ENABLED_BY_DEFAULT", "");
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(T0);
  state.reset();
  Object.assign(viewer, { tenantId: TENANT, userId: USER, tenantRole: "engineer" });
});

afterEach(() => {
  // Every read carried the tenant, the owner scope, the deletion and archive filters and the date windows.
  expect(state.violations).toEqual([]);
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("keeps a separate task per plan for the same item, and paginates all pending controls together", async () => {
  state.markerRow.gaps = [71, 72].map(n => ({ id: uuid(n), item_id: uuid(16), job_id: uuid(n + 10),
    project_id: PROJECT, designation: "WC", name: "Affaire fictive" }));
  state.markerRow.controls = Array.from({ length: 40 }, (_, i) => ({ id: uuid(100 + i), designation: "Tube " + i,
    job: { id: uuid(44), project: { id: PROJECT, name: "Affaire fictive" } } }));
  const first = await poll();
  const { data } = await first.json();
  expect(data.controls).toHaveLength(40);
  expect(data.moreControls).toBe(true);
  expect(data.controls.slice(0, 2).map((control: { answerId: string }) => control.answerId)).toEqual([uuid(71), uuid(72)]);
  for (const { params } of sent.filter(row => row.table === "tenants")) {
    expect(params.get("gaps.user_id")).toBe("eq." + USER);
    expect(params.get("gaps.limit")).toBe("41");
  }
  state.markerRow.gaps = [];
  expect((await (await poll(first.headers.get("etag"))).json()).data.moreControls).toBe(false);
});

it("expires the conditional response at each running item deadline with no database write", async () => {
  const held = (n: number, age: number) => ({
    id: uuid(n), designation: "Siphon de sol", quantity: 1, unit: "u", file_id: uuid(30), source_page: 1,
    updated_at: T0.toISOString(), check_data: { attempt: uuid(n), actor: USER, source: "plan", model: "fixture",
      started: T0.getTime() - age, state: "running", subject: JSON.stringify([uuid(30), 1, "Siphon de sol", 1, "u"]) },
    job: { id: uuid(44), project: { id: PROJECT, name: "Affaire fictive" } },
  });
  state.markerRow.controls = [held(71, 0), held(72, MINUTE)];
  const first = await poll();
  const statuses = async (response: Response) => (await response.json()).data.controls.map((row: { check: string }) => row.check);
  expect(await statuses(first)).toEqual(["running", "running"]);
  const tag = first.headers.get("etag");
  vi.setSystemTime(T0.getTime() + 2 * MINUTE - 1);
  expect((await poll(tag)).status).toBe(304);
  vi.setSystemTime(T0.getTime() + 2 * MINUTE);
  const partial = await poll(tag);
  expect(partial.status).toBe(200);
  expect(await statuses(partial)).toEqual(["running", "failed"]);
  vi.setSystemTime(T0.getTime() + 3 * MINUTE);
  const expired = await poll(partial.headers.get("etag"));
  expect(await statuses(expired)).toEqual(["failed", "failed"]);
  expect((await poll(expired.headers.get("etag"))).status).toBe(304);
});

it("keeps held items outside the history window, scopes both reads, and retires only the decision made", async () => {
  const held = (n: number) => ({ id: uuid(n), designation: "Tube " + n, updated_at: T0.toISOString(),
    job: { id: uuid(44), project: { id: PROJECT, name: "Affaire fictive" } } });
  state.markerRow.controls = [held(71), held(72)];
  const first = await poll();
  const data = (await first.json()).data;
  expect(data.controls).toHaveLength(2);
  expect(data.controls[0]).toEqual({ itemId: uuid(71), designation: "Tube 71", jobId: uuid(44), projectId: PROJECT, name: "Affaire fictive" });
  const reads = sent.filter(row => row.table === "tenants");
  expect(reads).toHaveLength(2);
  for (const { params } of reads) {
    expect(params.get("controls.tenant_id")).toBe("eq." + TENANT);
    expect(params.get("controls.job.project.user_id")).toBe("eq." + USER);
    expect(params.get("controls.job.project.is_archived")).toBe("is.false");
    expect(params.get("controls.job.status")).toBe("eq.completed");
    expect(params.get("controls.limit")).toBe("41");
  }
  const etag = first.headers.get("etag");
  expect((await poll(etag)).status).toBe(304);
  state.markerRow.controls = [held(72)];
  const next = await poll(etag);
  expect((await next.json()).data.controls).toEqual([data.controls[1]]);
  viewer.tenantRole = "director";
  expect((await (await poll(next.headers.get("etag"))).json()).data.controls).toBeUndefined();
});

it("reports the current selection position independently of deferred readings and the 16-row page", async () => {
  const pending = "Analyse IA en cours.";
  const row = { classification_status: "classified", updated_at: T0.toISOString(), created_at: T0.toISOString(),
    created_by: USER, project: { id: PROJECT, name: "Affaire fictive" }, issues: [pending] };
  const read = async (position: string, etag?: string | null) => {
    state.markerRow.documentLive = state.documents.live = [
      { ...row, id: DOCUMENT, classification_status: "processing", issues: [pending, position] },
      ...Array.from({ length: 16 }, (_, i) => ({ ...row, id: uuid(30 + i) })),
    ];
    const response = await poll(etag);
    const { data } = await response.json();
    return { line: data.affaires[0].lines[0], tag: response.headers.get("etag") };
  };
  const first = await read("[Sélection] Pièce 17 sur 28");
  expect(first.line).toMatchObject({ kind: "dossier", state: "reading", detail: "Pièce 17 sur 28" });
  expect(sent[0].params.get("documentLive.order")).toBe("updated_at.desc,id.desc");
  expect(sent.find(item => item.table === "affaire_intake_documents" && item.params.get("or")?.includes("queued"))?.params.get("order"))
    .toBe("updated_at.desc,id.desc");
  expect((await poll(first.tag)).status).toBe(304);
  const next = await read("[Sélection] Pièce 18 sur 28", first.tag);
  expect(next.line.detail).toBe("Pièce 18 sur 28");
  expect((await read("Pièce 18 sur 28", next.tag)).line.detail).toBe("16 pièces en cours");
  expect((await read("[Sélection] Pièce 29 sur 28", next.tag)).line.detail).toBe("16 pièces en cours");
});

it("suit la seule synthèse du brief sans pièce, écarte les essais précédents et retire le brief confirmé", async () => {
  const project = { id: PROJECT, name: "Affaire fictive" };
  const time = T0.toISOString();
  const row = { id: uuid(21), status: "launch_queued", updated_at: time, created_by: USER, completed_at: null, project,
    processing_lease_expires_at: new Date(T0.getTime() + MINUTE).toISOString() };
  const draft = { upload_id: uuid(20), status: "a_confirmer" };
  const last = { ...project, latest: [{ id: row.id }], draft };
  const previous = { ...row, project: last, id: uuid(20), completed_at: time, status: "ready" };
  state.markerRow.briefLive = [row];
  state.markerRow.briefEnd = [previous];
  let tag: string | null = null;
  async function change() {
    const response = await poll(tag);
    expect(response.status).toBe(200);
    tag = response.headers.get("etag");
    const { data } = await response.json();
    return data.affaires;
  }
  const line = { id: "brief", kind: "dossier", href: `/dashboard/affaires/${PROJECT}?view=dossier#brief` };
  expect(await change()).toEqual([{ ...project, lines: [{ ...line, state: "waiting", status: "Brief en attente de traitement",
    detail: null, updatedAt: time, completionKeys: [] }] }]);
  expect((await poll(tag)).status).toBe(304);
  row.status = "launch_processing";
  expect(await change()).toMatchObject([{ lines: [{ ...line, state: "reading", status: "Synthèse du brief en cours" }] }]);
  vi.setSystemTime(T0.getTime() + MINUTE);
  expect(await change()).toMatchObject([{ lines: [{ ...line, state: "waiting", completionKeys: [] }] }]);
  state.markerRow.briefLive = [];
  state.markerRow.briefEnd = [previous, { ...row, project: last, completed_at: time, status: "ready" }];
  expect(await change()).toEqual([]);
  draft.upload_id = row.id;
  expect(await change()).toMatchObject([{ lines: [{ ...line, state: "finished", status: "Brief prêt à relire",
    completionKeys: [expect.stringMatching(/^[a-f0-9]{64}$/)] }] }]);
  draft.status = "confirme";
  expect(await change()).toEqual([]);
});

it.each([
  ["ai_connection_unavailable", "connexion"],
  ["payer_access_lost", "accès"],
  ["Des pièces restent à valider.", "valider"],
  ["diagnostic confidentiel", "synthèse"],
])("affiche seulement le motif public d’une synthèse interrompue (%s)", async (last_error, message) => {
  const project = { id: PROJECT, name: "Projet test", latest: [{ id: uuid(31) }] };
  state.markerRow.briefEnd = [{ id: uuid(31), status: "failed", last_error, project, completed_at: T0.toISOString() }];
  const body = await (await poll()).json();
  expect(body.data.affaires[0].lines).toMatchObject([{ state: "finished", status: "Analyse interrompue",
    detail: expect.stringContaining(message) }]);
  expect(JSON.stringify(body)).not.toContain("confidentiel");
});

it("answers an unchanged poll with 304 after a single PostgREST request carrying the lanes' filters", async () => {
  const first = await poll();
  expect(first.status).toBe(200);
  const etag = first.headers.get("etag");
  expect(etag).toMatch(/^"ap1\.[A-Za-z0-9_-]{43}\.[0-9a-z]+"$/);
  // The marker is read before the payload, so a change between the two reads changes the next marker.
  expect(sent[0].params.get("select")).toContain("documentLive:");
  expect(sent.slice(1).map(({ table }) => table).sort()).toEqual(["affaire_intake_documents", "affaire_intake_documents",
    "estimate_projects", "feature_flags", "takeoff_launch_requests", "takeoff_launch_requests", "tenants"]);

  sent.length = 0;
  const second = await poll(etag);
  expect(second.status).toBe(304);
  expect(second.headers.get("etag")).toBe(etag);
  expect(second.headers.get("cache-control")).toBe("private, no-store");
  expect(await second.text()).toBe("");
  expect(sent).toHaveLength(1);
  const [{ table, params }] = sent;
  expect(table).toBe("tenants");
  expect(params.get("id")).toBe(`eq.${TENANT}`);
  for (const lane of ["documentLive", "documentEnd", "briefLive", "briefEnd", "jobLive", "jobRetry", "jobAnalysisEnd", "jobCompletedEnd", "jobLegacyEnd"]) {
    expect(params.get(`${lane}.project.user_id`)).toBe(`eq.${USER}`);
    expect(params.get(`${lane}.project.is_archived`)).toMatch(/^(eq|is)\.false$/);
    expect(params.get(`${lane}.limit`)).toBe("17");
  }
  expect(params.get("documentEnd.or")).toContain("classification_status.in.(classified,ambiguous,failed)");
  expect(params.get("documentEnd.or")).toContain(`updated_at.gt.${new Date(T0.getTime() - 24 * 60 * MINUTE).toISOString()}`);
  expect(params.get("requests.user_id")).toBe(`eq.${USER}`);
  expect(params.get("requests.is_archived")).toBe("eq.false");
  expect(params.getAll("requests.launches.or")).toEqual([
    "(reason_code.is.null,reason_code.neq.ANALYSIS_NOT_REQUESTED)",
    `(state.in.(evaluating,not_eligible,blocked,admitted),and(state.eq.closed,closed_at.gt.${new Date(T0.getTime() - 24 * 60 * MINUTE).toISOString()}),and(state.eq.superseded,updated_at.gt.${new Date(T0.getTime() - 24 * 60 * MINUTE).toISOString()}))`,
  ]);
  expect(params.get("flag.flag_key")).toBe("eq.TAKEOFF_MODULE_ENABLED");
  // The marker does not depend on the member's project prefilter.
  expect(params.get("jobLive.project_id")).toBeNull();
});

it("reads the payload again when a row of the marker changed", async () => {
  const etag = (await poll()).headers.get("etag");
  state.markerRow.jobLive = [{ id: uuid(9), status: "processing", exceptions: [] }];
  sent.length = 0;
  const response = await poll(etag);
  expect(response.status).toBe(200);
  expect(response.headers.get("etag")).not.toBe(etag);
  expect(sent.filter(({ table }) => table === "affaire_intake_documents")).toHaveLength(2);
});

it("reads the payload again once the clock alone changes it", async () => {
  // A piece classified 23 h 50 min ago is shown for 10 more minutes; its row does not change when it leaves.
  const classifiedAt = new Date(T0.getTime() - 24 * 60 * MINUTE + 10 * MINUTE).toISOString();
  state.documents.ended = [{ id: DOCUMENT, classification_status: "classified", classified_at: classifiedAt, updated_at: classifiedAt,
    created_at: classifiedAt, issues: [], created_by: USER, proposal_at: null, project: { id: PROJECT, name: "Affaire fictive" } }];
  const first = await poll();
  const { data } = await first.json() as { data: { affaires: Array<{ lines: Array<{ status: string }> }> } };
  expect(data.affaires.flatMap(({ lines }) => lines.map(({ status }) => status))).toEqual(["1 pièce classée"]);
  const etag = first.headers.get("etag");

  vi.setSystemTime(T0.getTime() + 9 * MINUTE);
  expect((await poll(etag)).status).toBe(304);
  vi.setSystemTime(T0.getTime() + 10 * MINUTE);
  const expired = await poll(etag);
  expect(expired.status).toBe(200);
  const { data: after } = await expired.json() as { data: { affaires: unknown[] } };
  expect(after.affaires).toEqual([]);
});

it("reads the full payload at least every 30 minutes even when the marker never changes", async () => {
  const etag = (await poll()).headers.get("etag");
  vi.setSystemTime(T0.getTime() + 29 * MINUTE);
  expect((await poll(etag)).status).toBe(304);
  vi.setSystemTime(T0.getTime() + 30 * MINUTE);
  expect((await poll(etag)).status).toBe(200);
});

it.each([
  // Both read every affaire: only the member tells their tags apart.
  ["another member", { tenantRole: "director" }, { userId: uuid(20) }],
  ["the same member in another tenant", {}, { tenantId: uuid(21) }],
  ["the same member with a role that reads every affaire", {}, { tenantRole: "director" }],
])("never answers %s with the tag of the same rows read by this member", async (_label, first, other) => {
  Object.assign(viewer, first);
  const etag = (await poll()).headers.get("etag");
  expect((await poll(etag)).status).toBe(304);
  Object.assign(viewer, other);
  const response = await poll(etag);
  expect(response.status).toBe(200);
  expect(response.headers.get("etag")).not.toBe(etag);
});

it.each([
  ["vouches for 50 launch requests of one affaire", 50, true],
  ["cannot vouch for 51, the collection that may be cut short", 51, false],
])("%s", async (_label, launches, marked) => {
  state.markerRow.requests = [{ id: PROJECT, name: "Affaire fictive", launches: Array.from({ length: launches }, (_, index) => ({ id: uuid(200 + index), jobs: [] })) }];
  const first = await poll();
  expect(first.status).toBe(200);
  expect(sent[0].params.get("requests.launches.limit")).toBe("51");
  expect(first.headers.get("etag")).toMatch(marked ? /^"ap1\.[A-Za-z0-9_-]{43}\./ : /^"ap1\.none\./);
});

it("asks the database for fewer rows per collection than its row limit", () => {
  const maxRows = Number(readFileSync("supabase/config.toml", "utf8").match(/^max_rows\s*=\s*(\d+)/m)?.[1]);
  expect(maxRows).toBeGreaterThan(ANALYSIS_PROGRESS_MARKER_LARGEST_EMBED);
});

it("skips the marker while it cannot vouch for every affaire with launch requests, at most one marker per 30 minutes", async () => {
  state.markerRow.requests = Array.from({ length: 65 }, (_, index) => ({ id: uuid(100 + index), name: "Affaire fictive", launches: [] }));
  const first = await poll();
  expect(first.status).toBe(200);
  const etag = first.headers.get("etag");
  expect(etag).toMatch(/^"ap1\.none\.[0-9a-z]+"$/);
  expect(sent).toHaveLength(8);

  // The next polls cost the payload's own reads, as before the marker existed: no marker read, never 304.
  sent.length = 0;
  vi.setSystemTime(T0.getTime() + 29 * MINUTE);
  const next = await poll(etag);
  expect(next.status).toBe(200);
  expect(next.headers.get("etag")).toBe(etag);
  expect(sent.map(({ table }) => table).sort()).toEqual(["affaire_intake_documents", "affaire_intake_documents",
    "estimate_projects", "feature_flags", "takeoff_launch_requests", "takeoff_launch_requests", "tenants", "tenants"]);
  expect(sent.filter(({ params }) => params.get("select")?.includes("briefLive:"))).toHaveLength(1);
  expect(sent.some(({ params }) => params.get("select")?.includes("documentLive:"))).toBe(false);

  // Once the tag expires, the marker is read again and may vouch for the page.
  sent.length = 0;
  state.markerRow.requests = [];
  vi.setSystemTime(T0.getTime() + 30 * MINUTE);
  const marked = await poll(etag);
  expect(sent[0].params.get("select")).toContain("documentLive:");
  expect(marked.headers.get("etag")).toMatch(/^"ap1\.[A-Za-z0-9_-]{43}\./);
});
