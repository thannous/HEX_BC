import { createHash, randomUUID } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Browser } from "@e2e-dev/web";
import { expect, type App, type JsonValue, type Screen } from "e2e";

import { COLLECTOR_SENTINEL } from "../../../scripts/tester-army/offer-collector.mjs";
import { sdkResultsRoot } from "../local/sdk-results";
import { hydratingTest } from "./hydrated-navigation";
import { allowsOwnedPurchaseRead, type OwnedPurchaseOrder } from "./owned-purchase-reads";

export type OwnedEstimate = { projectId: string; versionId: string };
type ManualEstimateStatus = "sent" | "accepted";
export type ArmyState = {
  runPrefix: string;
  projectName: string;
  ownedEstimates: OwnedEstimate[];
  ownedTakeoffAffaires?: string[];
  ownedPlanSets?: Array<{ projectId: string; planSetId: string; tenantId: string }>;
  /** Takeoff jobs whose source PDF a journey stored as a direct upload (TI-662): `takeoff-files/<tenant>/<job>/`. */
  ownedTakeoffUploads?: Array<{ projectId: string; tenantId: string; jobId: string }>;
  ownedIntakeCopies?: Array<{ projectId: string; storagePath: string }>;
  ownedQuote?: OwnedEstimate & { tenantId: string; userId: string; hash: string };
  ownedPriceLookupProjects?: string[];
  ownedPurchaseOrders?: OwnedPurchaseOrder[];
};
export type ArmyItem = {
  id: string;
  item_type: "section" | "line";
  parent_id: string | null;
  position: number;
  title: string;
  quantity: number | null;
  unit_price_ht_cents: number | null;
  tax_rate_bp: number | null;
  line_total_ht_cents: number | null;
  line_tax_cents: number | null;
  line_total_ttc_cents: number | null;
  [key: string]: unknown;
};
export type ArmyVersion = {
  id: string;
  project_id: string;
  title: string | null;
  status: string;
  updated_at: string;
  // Exigée par tout PATCH du devis : la révision de contenu lue avant l'écriture.
  content_revision: number;
  total_ht_cents: number;
  total_tax_cents: number;
  total_ttc_cents: number;
  max_section_depth: number;
  margin_multiplier: number;
  margin_mode: string;
  margin_bp: number | null;
  discount_bp: number;
  tax_rate_bp: number;
  currency: string;
  rounding_mode: string;
  rounding_step_cents: number;
  estimate_projects: { id: string; name: string };
  [key: string]: unknown;
};
export type ArmyEstimate = {
  project: { id: string; name: string };
  version: ArmyVersion;
  items: ArmyItem[];
};
type Ui = { app: App; screen: Screen; browser: Browser };
export type ArmyUi = Ui & { army: ArmyState };
export type ApiEnvelope<T> = { ok: boolean; data: T; error?: { code: string; message: string } };

const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);
const manualEstimateAdmissions = new WeakMap<ArmyState, { versionId: string; status: ManualEstimateStatus }>();

/** Authorizes one manual status transition for the journey's own fictional estimate. */
export function allowOwnedManualEstimateStatus(army: ArmyState, versionId: string, status: ManualEstimateStatus) {
  if (!army.ownedEstimates.some(estimate => estimate.versionId === versionId) || manualEstimateAdmissions.has(army)) {
    throw new Error("Manual status admission requires a campaign estimate and no pending admission.");
  }
  manualEstimateAdmissions.set(army, { versionId, status });
}

/**
 * The e-mail provider of this campaign is the local collector (a calc-v3 phase with its sentinel, on 127.0.0.1):
 * the only place where a journey of this guard may send anything.
 */
function providerIsLocalCollector(): boolean {
  const collector = process.env.E2E_OFFER_COLLECTOR_ORIGIN;
  if (!collector || process.env.RESEND_BASE_URL !== collector || process.env.RESEND_API_KEY !== COLLECTOR_SENTINEL) return false;
  try {
    const url = new URL(collector);
    return url.protocol === "http:" && url.hostname === "127.0.0.1" && Boolean(url.port) && url.origin === collector;
  } catch {
    return false;
  }
}

export async function restrictCriticalBrowser(browser: Browser, app: App, army?: ArmyState) {
  const origin = new URL(app.baseUrl!).origin;
  const supabaseUrl = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!);
  const supabaseOrigin = supabaseUrl.origin;
  await browser.route("**/*", async (route) => {
    const url = new URL(route.request.url);
    if (url.hostname === "api.fontshare.com" && url.pathname === "/v2/css" && route.request.method === "GET") {
      await route.fulfill({ headers: { "content-type": "text/css" }, body: "" });
      return;
    }
    const readOnly = ["GET", "HEAD", "OPTIONS"].includes(route.request.method);
    const auth = url.origin === supabaseOrigin && url.pathname.startsWith("/auth/v1/");
    // The affaire fiche's delivery-site selector reads this existing RLS-protected
    // lookup directly. Allow only that read in the explicit hub campaigns.
    const performanceLookup = ["performance", "coverage"].includes(process.env.E2E_ARMY_SUITE ?? "") && readOnly &&
      url.origin === supabaseOrigin && url.pathname === "/rest/v1/delivery_sites";
    const localBackend = loopbackHosts.has(url.hostname) &&
      url.hostname === process.env.E2E_ALLOWED_SUPABASE_HOST && url.origin === supabaseOrigin;
    const ownedPriceLookup = localBackend && route.request.method === "GET" &&
      (army?.ownedPriceLookupProjects ?? []).some((projectId) =>
        army?.ownedEstimates.some((estimate) => estimate.projectId === projectId)) &&
      ((url.pathname === "/rest/v1/suppliers" && url.searchParams.get("select")?.replaceAll(" ", "") === "id,name") ||
        (url.pathname === "/rest/v1/products" && url.searchParams.get("select")?.replaceAll(" ", "") === "id,designation,reference"));
    const ownedPlanUpload = localBackend && ["PUT", "OPTIONS"].includes(route.request.method) &&
      (army?.ownedPlanSets ?? []).some((set) =>
        army?.ownedEstimates.some((estimate) => estimate.projectId === set.projectId) &&
        url.pathname.startsWith(`/storage/v1/object/upload/sign/plan-files/${set.tenantId}/${set.planSetId}/`));
    // The takeoff review's plan viewer (TI-662) reads an owned plan file through its signed URL (pdfjs may use range requests).
    const ownedPlanRead = localBackend && readOnly &&
      (army?.ownedPlanSets ?? []).some((set) =>
        (army?.ownedEstimates.some((estimate) => estimate.projectId === set.projectId) ||
          army?.ownedTakeoffAffaires?.includes(set.projectId)) &&
        url.pathname.startsWith(`/storage/v1/object/sign/plan-files/${set.tenantId}/${set.planSetId}/`));
    // Its direct-upload variant reads the job's own source PDF, signed by the vector-pages read.
    const ownedTakeoffUploadRead = localBackend && readOnly &&
      (army?.ownedTakeoffUploads ?? []).some((upload) =>
        army?.ownedEstimates.some((estimate) => estimate.projectId === upload.projectId) &&
        url.pathname.startsWith(`/storage/v1/object/sign/takeoff-files/${upload.tenantId}/${upload.jobId}/`));
    const ownedIntakeRead = localBackend && route.request.method === "GET" &&
      (army?.ownedIntakeCopies ?? []).some((copy) =>
        army?.ownedEstimates.some((estimate) => estimate.projectId === copy.projectId) &&
        url.pathname === `/storage/v1/object/sign/affaire-intake/${copy.storagePath.split("/").map(encodeURIComponent).join("/")}`);
    // Only the exact synthetic PDF generated for this journey's own estimate, on its loopback stack.
    const quote = army?.ownedQuote;
    const ownedQuoteFile = localBackend && quote && ["POST", "GET", "OPTIONS"].includes(route.request.method) &&
      army.ownedEstimates.some(e => e.versionId === quote.versionId && e.projectId === quote.projectId) &&
      /^[a-f0-9]{64}$/.test(quote.hash) &&
      url.pathname === `/storage/v1/object/supplier-consultation-quotes/${quote.tenantId}/${quote.userId}/${quote.versionId}/${quote.hash}.pdf`;
    // A material request original (TI-690) goes straight to storage through a signed upload URL: bodies are
    // capped by the proxy and by the hosting platform. Only the bucket path of a campaign affaire is allowed.
    const materialRequestUpload = /^\/storage\/v1\/object\/upload\/sign\/material-requests\/[0-9a-f-]{36}\/([0-9a-f-]{36})\/[0-9a-f-]{36}\/[0-9a-f-]{36}\/[^/]+$/i.exec(url.pathname);
    const ownedMaterialRequestUpload = localBackend && ["PUT", "OPTIONS"].includes(route.request.method) &&
      materialRequestUpload !== null &&
      (army?.ownedEstimates ?? []).some((estimate) => estimate.projectId === materialRequestUpload[1]);
    const ownedPurchaseRead = localBackend && allowsOwnedPurchaseRead(
      url, route.request.method, army?.ownedEstimates ?? [], army?.ownedPurchaseOrders ?? [],
    );
    // The requested PDF download redirects to its signed object on this owned
    // loopback stack. Permit only a campaign project's exact version and hash.
    const pdfObject = /^\/storage\/v1\/object\/sign\/estimate-documents\/([0-9a-f-]{36})\/([0-9a-f-]{36})\/([0-9a-f-]{36})\/[0-9a-f]{64}\.pdf$/i.exec(url.pathname);
    const ownedPdfRead = localBackend && route.request.method === "GET" && pdfObject !== null &&
      (army?.ownedEstimates ?? []).some(estimate =>
        estimate.projectId === pdfObject[2] && estimate.versionId === pdfObject[3]);
    // The send of a purchase order this journey made, and only where the provider is the local collector.
    const collectedOrderSend = route.request.method === "POST" && url.origin === origin && providerIsLocalCollector() &&
      (army?.ownedPurchaseOrders ?? []).some((order) => url.pathname === `/api/purchase-orders/${order.orderId}/send`);
    // Consumed by the same guard as the network and email restrictions. Match the exact loopback
    // endpoint and JSON body, including the absence of force and other emission options.
    const admission = army && manualEstimateAdmissions.get(army);
    const ownedManualStatus = army && admission && process.env.E2E_ARMY_TAKEOFF_WORKER === "1" &&
      loopbackHosts.has(supabaseUrl.hostname) && supabaseUrl.hostname === process.env.E2E_ALLOWED_SUPABASE_HOST &&
      loopbackHosts.has(url.hostname) && route.request.method === "PATCH" &&
      url.href === `${origin}/api/estimates/${admission.versionId}/status` &&
      route.request.postData === JSON.stringify({ status: admission.status });
    if (ownedManualStatus) manualEstimateAdmissions.delete(army);
    const forbiddenMutation = !readOnly && !collectedOrderSend && !ownedManualStatus &&
      /\/(send|email-dispatch|approve|status|invite|invitations|portal-tokens)(\/|$)/.test(url.pathname);
    if ((url.origin !== origin && !auth && !performanceLookup && !ownedPriceLookup && !ownedPlanUpload && !ownedMaterialRequestUpload && !ownedPlanRead && !ownedTakeoffUploadRead && !ownedPurchaseRead && !ownedPdfRead && !ownedIntakeRead && !ownedQuoteFile) || forbiddenMutation) {
      await route.abort();
      const safePath = url.pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, "[id]");
      throw new Error(`Critical campaign blocked ${route.request.method} ${url.hostname}${safePath}; external request or email/status mutation.`);
    }
    await route.continue();
  });
}

export async function recordEvidence(army: ArmyState, label: string, data: unknown) {
  if (!/^[a-z0-9-]+$/i.test(label)) throw new Error("Evidence label must be a simple filename.");
  const suite = process.env.E2E_ARMY_SUITE === "coverage" ? "coverage" : process.env.E2E_ARMY_SUITE === "performance" ? "performance" : "critical";
  const directory = path.resolve(`.e2e/army/${suite}/artifacts/business`);
  await mkdir(directory, { recursive: true });
  const body = `${JSON.stringify({
    schemaVersion: "miaouffrage-army-business-1",
    recordedAt: new Date().toISOString(),
    fixturePrefix: army.runPrefix,
    projectName: army.projectName,
    ownedEstimates: army.ownedEstimates,
    ...(army.ownedPurchaseOrders?.length ? { ownedPurchaseOrders: army.ownedPurchaseOrders } : {}),
    data,
  }, null, 2)}\n`;
  const file = path.join(directory, `${army.runPrefix}-${label}.json`);
  await writeFile(file, body);
  return { path: file, sha256: createHash("sha256").update(body).digest("hex") };
}

// web 0.15 identifies the exact download; never search other attempts by filename.
// Resolve real paths so a link outside this run cannot become export evidence.
export async function resolveDownload(download: { absolutePath: string }) {
  expect(path.isAbsolute(download.absolutePath), "SDK download must have an absolute path").toBe(true);
  const root = await realpath(sdkResultsRoot(".e2e/army/critical/results"));
  const file = await realpath(download.absolutePath);
  const relative = path.relative(root, file).split(path.sep).join("/");
  expect(relative.startsWith("../") || path.isAbsolute(relative), "Download must remain inside this run").toBe(false);
  expect(relative, "Download must belong to a retained attempt").toMatch(/^[^/]+\/(?:rerun-\d+\/)?attempt-\d+\/.+/);
  return file;
}

export function ownEstimate(army: ArmyState, estimate: OwnedEstimate) {
  if (!army.ownedEstimates.some((existing) => existing.versionId === estimate.versionId)) {
    army.ownedEstimates.push(estimate);
  }
}

// Built on hydratingTest: every full-page navigation of its journeys waits for hydration (hydrated-navigation.ts).
export const armyTest = hydratingTest.extend<{ army: ArmyState }>({
  army: async ({ app, browser }, provideFixture) => {
    const runPrefix = `ARMY-${Date.now()}-${randomUUID().slice(0, 8)}`;
    const army = { runPrefix, projectName: runPrefix, ownedEstimates: [] };
    await restrictCriticalBrowser(browser, app, army);
    try {
      await provideFixture(army);
    } finally {
      // Keep the IDs even when the business assertion fails. Shared data is retained.
      await recordEvidence(army, "fixtures", { retained: true, cleanup: "none", emails: "none" });
    }
  },
});

export async function apiRequest<T = unknown>(
  browser: Browser,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  pathname: string,
  body?: unknown,
  headers: Record<string, string> = {}
): Promise<{ status: number; body: T }> {
  if (!pathname.startsWith("/api/") || pathname.startsWith("//")) {
    throw new Error("Business requests must use a same-origin application API.");
  }
  const result = await browser.evaluate(async (request) => {
    const requestHeaders: Record<string, string> = { ...request.headers };
    if (request.body !== null) requestHeaders["content-type"] = "application/json";
    const versionId = request.pathname.match(/^\/api\/estimates\/([0-9a-f-]{36})(?:\/|$)/i)?.[1];
    if (versionId && request.method !== "GET") {
      const scope = globalThis as typeof globalThis & { __miaouffrageEstimateDraftLockSessions?: Map<string, string> };
      const store = scope.__miaouffrageEstimateDraftLockSessions ?? new Map<string, string>();
      scope.__miaouffrageEstimateDraftLockSessions = store;
      let sessionId = store.get(versionId);
      if (!sessionId) {
        sessionId = crypto.randomUUID();
        store.set(versionId, sessionId);
        sessionStorage.setItem(`__miaouffrageEstimateDraftLockSession:${versionId}`, sessionId);
      }
      requestHeaders["x-estimate-draft-lock-session-id"] ??= sessionId;
    }
    const response = await fetch(request.pathname, {
      method: request.method,
      credentials: "same-origin",
      headers: requestHeaders,
      ...(request.body === null ? {} : { body: request.body }),
    });
    const text = await response.text();
    let payload: JsonValue = null;
    try { payload = JSON.parse(text) as JsonValue; } catch { payload = { invalidJson: true }; }
    return { status: response.status, body: payload };
  }, { method, pathname, body: body === undefined ? null : JSON.stringify(body), headers });
  return result as { status: number; body: T };
}

export async function readEstimate(browser: Browser, versionId: string): Promise<ArmyEstimate> {
  const read = () => apiRequest<ApiEnvelope<{ version: ArmyVersion; items: ArmyItem[] }>>(
    browser, "GET", `/api/estimates/${versionId}`
  );
  let response = await read();
  // The read refuses a version that changed while it paginated (409 VERSION_CONFLICT).
  // When the editor saves at the same moment, read again; a lasting conflict still fails.
  for (let attempt = 1; attempt < 5 && response.status === 409 && response.body.error?.code === "VERSION_CONFLICT"; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    response = await read();
  }
  expect(response.status).toBe(200);
  expect(response.body.ok).toBe(true);
  const { version, items } = response.body.data;
  return { project: version.estimate_projects, version, items };
}

export async function createEstimateViaWizard(
  { app, screen, browser }: Ui,
  { projectName, title, marginPercent = "0" }: { projectName: string; title: string; marginPercent?: string },
  army: ArmyState
): Promise<OwnedEstimate> {
  if (!projectName.startsWith("ARMY-")) throw new Error("Campaign projects must start with ARMY-.");
  await app.open("/dashboard/estimates/new");
  await expect(screen.getByRole("heading", "Nouveau chiffrage", { exact: true })).toBeVisible();
  await screen.getByLabel(/Nom du projet/).fill(projectName);
  await screen.getByLabel(/Titre de la version/).fill(title);
  await screen.getByRole("button", "Suivant", { exact: true }).tap();
  await expect(screen.getByLabel(/Date devis/)).toBeVisible();
  // The run day in Paris civil time: emission refuses an offer whose validity
  // (date_devis + validite_jours, Europe/Paris) has passed, so a fixed date expires.
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date());
  await screen.getByLabel(/Date devis/).fill(today);
  await screen.getByLabel(/Validité/).fill("30");
  if (await screen.getByLabel("Coefficient de vente FO", { exact: true }).isVisible()) {
    const coefficient = String(1 + Number(marginPercent) / 100);
    for (const component of ["FO", "MO"]) {
      await screen.getByLabel(`Coefficient de vente ${component}`, { exact: true }).fill(coefficient);
      await screen.getByLabel(`Coefficient de vente ${component}`, { exact: true }).press("Tab");
    }
  } else {
    await screen.getByRole("button", "Marge fixe", { exact: true }).tap();
    // A fixed margin of N % is stored as the multiplier 1 + N / 100.
    await screen.getByLabel("Marge (%)", { exact: true }).fill(marginPercent);
    await screen.getByLabel("Marge (%)", { exact: true }).press("Tab");
  }
  await screen.getByLabel(/TVA \(%\)/).fill("20");
  await screen.getByLabel(/TVA \(%\)/).press("Tab");
  await screen.getByLabel("Arrondi", { exact: true }).selectOption({ value: "none" });
  await screen.getByRole("button", "Suivant", { exact: true }).tap();
  await expect(screen.getByRole("heading", "Import", { exact: true })).toBeVisible();
  const [created] = await Promise.all([
    browser.waitForResponse("**/api/estimates", { timeout: 60_000 }),
    screen.getByRole("button", /Créer le chiffrage|Creer le chiffrage/).tap(),
  ]);
  expect(created.status).toBe(201);
  const createdBody = await created.json<ApiEnvelope<{ project: { id: string }; version: { id: string } }>>();
  expect(createdBody.ok).toBe(true);
  const ids = { projectId: createdBody.data.project.id, versionId: createdBody.data.version.id };
  ownEstimate(army, ids);
  await recordEvidence(army, "creation-observed", { ...ids, projectName, title, status: created.status });
  await expect(browser).toHaveURL(/\/dashboard\/estimates\/[0-9a-f-]{36}\/edit(?:[?#].*)?$/, { timeout: 60_000 });
  await expect(screen.getByRole("heading", "Éditer le chiffrage", { exact: true })).toBeVisible({ timeout: 30_000 });
  const versionId = (await browser.url()).match(/\/estimates\/([0-9a-f-]{36})\/edit/i)![1];
  expect(versionId).toBe(ids.versionId);
  const snapshot = await readEstimate(browser, versionId);
  expect(snapshot.project.name).toBe(projectName);
  expect(snapshot.version.title).toBe(title);
  expect(snapshot.project.id).toBe(ids.projectId);
  return ids;
}

/** The refused write's error code and message, for the assertion that fails on it. */
function refusal(response: { status: number; body: ApiEnvelope<unknown> }) {
  const error = response.body?.error;
  return error ? `${response.status} ${error.code}: ${error.message}` : `${response.status} without error code`;
}

export async function createLineViaApi(
  browser: Browser,
  versionId: string,
  title: string,
  options: Partial<ArmyItem> = {}
): Promise<ArmyItem> {
  const snapshot = await readEstimate(browser, versionId);
  if (!snapshot.project.name.startsWith("ARMY-")) throw new Error("Only ARMY drafts may be seeded.");
  const lock = await apiRequest<ApiEnvelope<unknown>>(browser, "POST", `/api/estimates/${versionId}/lock`);
  expect(lock.status, refusal(lock)).toBe(201);
  let parentId: string | null = null;
  for (let level = 1; level <= snapshot.version.max_section_depth; level += 1) {
    const section = snapshot.items.find((item) => item.item_type === "section" && item.parent_id === parentId);
    if (section) {
      parentId = section.id;
    } else {
      const response: { status: number; body: ApiEnvelope<{ item: ArmyItem }> } = await apiRequest(browser, "POST", `/api/estimates/${versionId}/items`, {
        item_type: "section", parent_id: parentId, title: `ARMY section ${level}`,
      });
      expect(response.status, refusal(response)).toBe(201);
      parentId = response.body.data.item.id;
    }
  }
  const line = {
    item_type: "line", parent_id: parentId, title, line_nature: "supply_only",
    quantity: 1, unit_price_ht_cents: 1000, tax_rate_bp: 2000,
    k_fo: 1, h_mo: 0, h_mo_majoration: 1, k_mo: 1, ...options,
  };
  const quantity = line.quantity ?? 0;
  const perUnit = (hours: unknown) => quantity > 0 && typeof hours === "number" ? hours / quantity : 0;
  const payload = snapshot.version.calc_engine_version === 3 ? {
    ...line,
    unit_code: options.unit_code !== undefined ? options.unit_code : (typeof options.description === "string" ? options.description : "u"),
    pricing_status: options.pricing_status ?? "priced",
    k_fo_manual: options.k_fo_manual ?? true,
    h_mo: undefined, h_mo_atelier: undefined, h_mo_chantier: undefined,
    h_mo_per_unit: options.h_mo_per_unit ?? perUnit(line.h_mo),
    ...(options.h_mo_atelier !== undefined ? { h_mo_atelier_per_unit: perUnit(options.h_mo_atelier) } : {}),
    ...(options.h_mo_chantier !== undefined ? { h_mo_chantier_per_unit: perUnit(options.h_mo_chantier) } : {}),
  } : line;
  const response = await apiRequest<ApiEnvelope<{ item: ArmyItem }>>(browser, "POST", `/api/estimates/${versionId}/items`, payload);
  expect(response.status, refusal(response)).toBe(201);
  return response.body.data.item;
}

export async function setLineCoreValues(
  { screen }: Pick<Ui, "screen" | "browser">,
  title: string,
  values: { quantity: string; unitPriceHt: string }
) {
  await screen.getByLabel(`Quantité pour ${title}`, { exact: true }).fill(values.quantity);
  await screen.getByLabel(`Quantité pour ${title}`, { exact: true }).press("Tab");
  await screen.getByLabel(`Prix d’achat unitaire HT pour ${title}`, { exact: true }).fill(values.unitPriceHt);
  await screen.getByLabel(`Prix d’achat unitaire HT pour ${title}`, { exact: true }).press("Tab");
}

export async function showEstimateColumn(screen: Screen, label: string) {
  const display = screen.getByTestId("estimate-editor-display-button", { visible: true });
  await display.click();
  await screen.getByRole("button", "Personnalisé", { exact: true }).click();
  await screen.getByRole("checkbox", label, { exact: true }).check();
  await display.click();
}

// Line autosave is debounced for 60 s (AUTOSAVE_DEBOUNCE_MS). A journey that does not test
// that cadence flushes its buffered line edits with Ctrl+S, the editor's manual save, and
// still proves persistence with waitForAutoSave: same API predicate, same "Enregistré" or
// "À jour" toolbar state. The shortcut does nothing without buffered edits or while the
// draft lock is pending ("Connexion…"), so first wait until the toolbar reports buffered
// edits ("En attente") or a save in flight. If it were still ignored, the 60 s autosave
// would persist the edits within waitForAutoSave's deadline: slower, never weaker. Press it
// from the line's price input, as commercial-rounding.e2e.ts does: the controls that Tab
// reaches next in the row stop keydown propagation before the editor's window listener.
export async function saveLineEditsWithShortcut(
  { screen }: Pick<Ui, "screen">,
  versionId: string,
  lineTitle: string,
  army?: ArmyState
) {
  const syncStatus = screen.getByTestId("estimate-page-toolbar-autosave-status");
  await expect(syncStatus).toHaveText(/^(En attente|Synchronisation…)$/, { timeout: 30_000 });
  const statusBefore = await syncStatus.textContent();
  await screen.getByLabel(`Prix d’achat unitaire HT pour ${lineTitle}`, { exact: true }).press("ControlOrMeta+s");
  if (army) await recordEvidence(army, `save-shortcut-${versionId}`, {
    versionId, trigger: "ControlOrMeta+s", lineTitle, statusBefore,
  });
}

/**
 * Saves the editor's pending edits as a member's Ctrl+S does, when the badge says some are waiting. For a journey
 * whose subject is what gets saved: the 60 s automatic save itself is the subject of LEP03 and of
 * estimate-integrity, which never call this.
 */
export async function saveEditorNowIfPending({ screen, browser }: Pick<Ui, "screen" | "browser">) {
  const pending = await screen.getByTestId("estimate-page-toolbar-autosave-status").textContent() === "En attente";
  if (pending) await browser.keyboard.press("ControlOrMeta+s");
  return pending;
}

/** Waits for the editor's badge to acknowledge a save, saving with Ctrl+S while edits are waiting. */
export async function expectEditorSavedByShortcut(ui: Pick<Ui, "screen" | "browser">, timeout = 90_000) {
  await expect.poll(async () => {
    await saveEditorNowIfPending(ui);
    return ui.screen.getByTestId("estimate-page-toolbar-autosave-status").textContent();
  }, { timeout, intervals: [500] }).toMatch(/^(À jour|Enregistré)$/);
}
