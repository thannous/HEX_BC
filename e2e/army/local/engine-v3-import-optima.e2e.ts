import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile } from "node:fs/promises";
import path from "node:path";

import type { Browser } from "@e2e-dev/web";
import { expect, type App, type Screen } from "e2e";
import * as XLSX from "xlsx";

import {
  apiRequest, armyTest, ownEstimate, readEstimate, recordEvidence, resolveDownload,
  type ArmyEstimate, type ArmyItem, type ArmyState,
} from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
// The 2.4 reading of the OPTIMA control cells (15 significant digits, half up), shared with optima-lot-check.
import { controlCents } from "../../../src/lib/imports/optima-control";
import { querySql } from "./calculation-gate-support";
import { seedLegacyAffaire } from "./engine-v3-creators-support";
import { switchToExpertMode, waitForDraftLease } from "./engine-v3-editor-support";
// Aliased: not a React hook, despite its name.
import { insertCompletedTakeoffJob, setTenantCalcPolicy, useDedicatedV3Owner as signUpDedicatedV3Owner, type V3Owner } from "./engine-v3-persistence-support";
import { businessCorpus } from "../../fixtures/business/corpus";

// Lot 2, sous-lot 2.8 — chemins d'entrée v3 (docs/testing/estimate-engine-v3-2.8.md). Défaillances
// observables, écrites avant le code :
//  E1  Créer un chiffrage depuis un import sous politique 3 est refusé (moteur indisponible).
//  E2  « Tps pose unitaire » est converti en heures de ligne (h/u × Q).
//  E3  L'unité importée va dans la description ; une mention de statut reste une unité.
//  E4  Les coefficients de la ligne de paramètres ne sont pas proposés pour la v3.
//  E5  Le contrôle « Prix Unitaire » est calculé par le moteur v1.
//  E6  Un collage OPTIMA avec heures est refusé sur une v3 ; aucune cible h/u.
//  E7  Un ouvrage de bibliothèque est refusé dans une v3.
//  E9  Un modèle est refusé dans une v3.
//  E10 La lecture d'un lot complet bloque ~60 s une fois sur trois : les enrichissements de provenance filtrent
//      `.in()` sur tous les éléments, URL au-delà de la limite d'en-têtes de la passerelle (431).
// Chiffres d'acceptation : conception §5.4 (lots OPTIMA complets, P-03), aussi contrôlés hors navigateur par
// scripts/engine-v3/optima-lot-check.ts for the original private corpus. The default public workbooks
// are wholly fictitious and keep these volumes with independently pinned numeric expectations.
const options = { session: "army", tags: ["critical", "local", "engine-v3", "import"], timeout: 900_000 } as const;
type Envelope<T> = { ok: boolean; data: T; error?: { code: string; message: string } };
type Created = { project: { id: string }; version: ArmyEstimate["version"] };
type Ui = { app: App; screen: Screen; browser: Browser };

const corpus = businessCorpus();
const LOTS = corpus.lots;
type Lot = (typeof LOTS)[keyof typeof LOTS];
const NEUTRAL_VERSION = {
  margin_mode: "fixed", margin_multiplier: 1, margin_bp: 0, discount_bp: 0, discount_mode: "simple", discount_steps: [],
  global_coefficient: 1, tax_rate_bp: 2000, rounding_mode: "none", rounding_step_cents: 1, max_section_depth: 3,
  currency: "EUR", contractor_role: "principal",
};
const EDITOR_URL = /\/dashboard\/estimates\/[0-9a-f-]{36}\/edit(?:[?#].*)?$/i;
const STATUS_MENTIONS = /^(HL|inc|NC|PM|CP|SO)$/i;
const field = (item: object, key: string) => (item as Record<string, unknown>)[key];
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Import provenance of an XLSX line, as dpgf-import asserts it (no PDF page provenance). */
function hasImportProvenance(line: ArmyItem) {
  const meta = (field(line, "source_metadata") ?? {}) as Record<string, unknown>;
  const structure = (meta._timax_structure ?? {}) as Record<string, unknown>;
  return field(line, "source_provider") === "dpgf" && UUID.test(String(meta.import_id)) && UUID.test(String(meta.mapping_id)) &&
    UUID.test(String(meta.mapped_row_id)) && typeof structure.source_row_number === "number" && !("_timax_provenance" in meta);
}
const num = (value: unknown) => (value === null || value === undefined ? null : Number(value));

/**
 * The control prices of the priced lines and the status mentions of a workbook (§5.4 reading). Rows are read as the
 * import parser numbers them (blank rows kept, row 1 = header), so `controlsByRow` matches `source_row_number`.
 */
async function readLot(lot: Lot) {
  const workbook = XLSX.read(await readFile(lot.path), { type: "buffer" });
  const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[workbook.SheetNames[0]!]!,
    { header: 1, raw: true, defval: null, blankrows: true });
  const headers = (rows[0] ?? []).map((cell) => String(cell ?? "").replace(/\s+/g, " ").trim());
  const column = (name: string) => headers.findIndex((header) => header.toLowerCase() === name.toLowerCase());
  const [label, unit, quantity, price] = [column("Désignation"), column("Uté"), column("Qté"), column("Prix Unitaire")];
  if ([label, unit, quantity, price].some((index) => index < 0)) throw new Error(`${lot.file}: OPTIMA headers missing.`);
  const controls: number[] = [];
  const controlsByRow = new Map<number, number>();
  let statuses = 0;
  rows.forEach((row, index) => {
    if (index === 0) return;
    const text = String(row[label] ?? "").trim();
    if (!text || /^Sous-total|^Total/i.test(text)) return;
    if (STATUS_MENTIONS.test(String(row[unit] ?? "").trim())) { statuses += 1; return; }
    const q = row[quantity];
    const pu = row[price];
    if (typeof q === "number" && q > 0 && typeof pu === "number" && pu > 0) {
      controls.push(controlCents(pu));
      controlsByRow.set(index + 1, controlCents(pu));
    }
  });
  return { controls: controls.sort((a, b) => a - b), controlsByRow, statuses };
}

async function createVersion(browser: Browser, body: Record<string, unknown>) {
  return apiRequest<Envelope<Created>>(browser, "POST", "/api/estimates", body);
}

async function retakeLease(browser: Browser, versionId: string) {
  const lease = await apiRequest(browser, "PATCH", `/api/estimates/${versionId}/lock?force=true`);
  expect([200, 201]).toContain(lease.status);
}

/**
 * The insert routes (/api/estimates/assemblies/…, /api/estimates/templates/…) carry no version in their
 * path, so the fixture does not attach this page's draft lease session: send it explicitly.
 */
async function leaseSession(browser: Browser, versionId: string) {
  const sessionId = await browser.evaluate((id) => sessionStorage.getItem(`__miaouffrageEstimateDraftLockSession:${id}`), versionId);
  if (!sessionId) throw new Error("The draft lease session of this page is missing.");
  return { "x-estimate-draft-lock-session-id": sessionId };
}

/** E10: well above a normal read of a full lot (~0,2 to 1,2 s locally), well below the ~60 s stall. */
const READ_BUDGET_MS = 10_000;

/**
 * GET /api/estimates/{id} started in the page and awaited by polling, so that a stalled read is measured
 * instead of failing on one browser.evaluate budget. A failed fetch is reported, not left to the poll timeout.
 * Callers record the duration, then bound it with expectReadsWithinBudget (E10).
 */
async function waitForEstimateRead(browser: Browser, versionId: string, summary: boolean) {
  type Pending = { started: number; done: { status: number; ms: number; completeMs: number; text: string } | null };
  await browser.evaluate((path) => {
    const scope = globalThis as typeof globalThis & { __ioRead?: Pending };
    const pending: Pending = { started: performance.now(), done: null };
    scope.__ioRead = pending;
    void fetch(path, { credentials: "same-origin" }).then(async (response) => {
      // Keep E10 comparable. Also record when Chromium has received the complete body.
      const ms = Math.round(performance.now() - pending.started);
      const text = await response.text();
      pending.done = { status: response.status, ms, text, completeMs: Math.round(performance.now() - pending.started) };
    }).catch((error: unknown) => {
      const ms = Math.round(performance.now() - pending.started);
      pending.done = { status: -1, ms, completeMs: ms, text: String(error) };
    });
    return 1;
  }, `/api/estimates/${versionId}`);
  await expect.poll(() => browser.evaluate(() =>
    (globalThis as typeof globalThis & { __ioRead?: Pending }).__ioRead?.done !== null),
    { timeout: 180_000, intervals: [75, 100, 150, 200, 300, 500] }).toBe(true);
  // Keep the entire GET and the same timer in Chromium. Transfer the full lot
  // only to assertions that actually inspect its lines, not to the ten reads
  // per workbook that inspect the version and count.
  const done = await browser.evaluate((compact) => {
    const result = (globalThis as typeof globalThis & { __ioRead?: Pending }).__ioRead?.done;
    if (!result) throw new Error("The document changed before the estimate read was collected.");
    if (!compact || result.status !== 200) return result;
    const body = JSON.parse(result.text) as Envelope<{ version: ArmyEstimate["version"]; items: ArmyItem[] }>;
    if (!Array.isArray(body.data.items) || !body.data.version) throw new Error("Invalid estimate read");
    return { ...result, text: JSON.stringify({ version: body.data.version, itemCount: body.data.items.length }) };
  }, summary);
  expect({ status: done.status, error: done.status === 200 ? null : done.text.slice(0, 300) }).toEqual({ status: 200, error: null });
  return done;
}

async function readEstimateSummary(browser: Browser, versionId: string) {
  const { text, ms, completeMs } = await waitForEstimateRead(browser, versionId, true);
  const { version, itemCount } = JSON.parse(text) as { version: ArmyEstimate["version"]; itemCount: number };
  return { version, itemCount, ms, completeMs };
}

async function readEstimatePatiently(browser: Browser, versionId: string) {
  const done = await waitForEstimateRead(browser, versionId, false);
  const body = JSON.parse(done.text) as Envelope<{ version: ArmyEstimate["version"]; items: ArmyItem[] }>;
  return { state: { project: body.data.version.estimate_projects, version: body.data.version, items: body.data.items } as ArmyEstimate,
    ms: done.ms };
}

/** E10, after the durations are recorded: a failing run keeps every measured read. */
function expectReadsWithinBudget(...ms: number[]) {
  expect(ms.filter((value) => value >= READ_BUDGET_MS)).toEqual([]);
}

async function saveSettings(browser: Browser, army: ArmyState, versionId: string, label: string, patch: Record<string, unknown>) {
  const started = Date.now();
  const mark = (step: string) => recordEvidence(army, `io-settings-${label}-progress`, { step, elapsedMs: Date.now() - started });
  await mark("lease");
  await retakeLease(browser, versionId);
  await mark("read");
  const before = await readEstimateSummary(browser, versionId);
  await mark("save");
  const sent = Date.now();
  const response = await apiRequest<Envelope<unknown>>(browser, "PATCH", `/api/estimates/${versionId}`,
    { ...patch, expected_content_revision: before.version.content_revision }, { "if-match": before.version.updated_at });
  await recordEvidence(army, `io-settings-${label}`, { versionId, patch, status: response.status, ok: response.body.ok, errorCode: response.body.error?.code ?? null,
    elapsedMs: { leaseAndRead: sent - started, read: before.ms, save: Date.now() - sent } });
  expectReadsWithinBudget(before.ms);
  expect([response.status, response.body.ok]).toEqual([200, true]);
  const reread = await readEstimateSummary(browser, versionId);
  await recordEvidence(army, `io-settings-${label}-reread`, { versionId, rereadMs: reread.ms });
  expectReadsWithinBudget(reread.ms);
  return reread;
}

/** Owner, Tuyauteur role at 40 €/h and an affaire with a v1 anchor, then the tenant policy at 3. */
async function prepareV3Owner(ui: Ui, army: ArmyState, label: string, anchorDepth = 1) {
  const { app, browser } = ui;
  const dedicated = await signUpDedicatedV3Owner(browser, app.baseUrl!, army.runPrefix);
  await app.open("/dashboard/affaires");
  const owner: V3Owner = { tenantId: dedicated.tenantId, userId: dedicated.userId };
  const { projectId, versionId: anchorId } = await seedLegacyAffaire(army, owner, `ARMY-L2-IO-${label}-${army.runPrefix}`, {
    max_section_depth: anchorDepth,
  });
  await retakeLease(browser, anchorId);
  const role = await apiRequest<Envelope<{ labor_role: { id: string } }>>(browser, "POST",
    `/api/estimates/${anchorId}/labor-roles`, { name: "Tuyauteur", hourly_rate_cents: 4000 });
  expect([role.status, role.body.ok]).toEqual([201, true]);
  await setTenantCalcPolicy(owner, { engine: 3, fo: "1.30", mo: "1.20", reason: `${army.runPrefix} recette 2.8 ${label}` });
  return { owner, projectId, anchorId, roleId: role.body.data.labor_role.id };
}

/** Imports a workbook copy through the affaire's import flow and returns the version it creates. */
async function importWorkbook(ui: Ui, army: ArmyState, projectId: string, lot: Lot) {
  const { app, screen, browser } = ui;
  const directory = path.resolve(".e2e/army/local/artifacts/fixtures");
  await mkdir(directory, { recursive: true });
  const fixturePath = path.join(directory, `${army.runPrefix}-${path.basename(lot.file)}`);
  await copyFile(lot.path, fixturePath);
  await recordEvidence(army, `io-${path.basename(lot.file, ".xlsx")}-corpus`, {
    corpus: corpus.identity, mode: corpus.mode, file: lot.file,
  });
  await app.open(`/dashboard/affaires/${projectId}?created=1`);
  await screen.getByRole("button", "Importer la DPGF", { exact: true }).tap();
  await expect(screen.getByText("Glissez-déposez votre fichier DPGF ici", { exact: true })).toBeVisible({ timeout: 30_000 });
  const workbookInput = browser.locator('input[type="file"]:not([multiple])');
  const launch = screen.getByRole("button", "Lancer l'import", { exact: true });
  await expect.poll(async () => {
    if (!(await launch.isVisible())) await workbookInput.setInputFiles(fixturePath);
    return launch.isVisible();
  }, { timeout: 30_000 }).toBe(true);
  await launch.tap();
  const nextMapping = screen.getByRole("button", "Suivant : Aperçu", { exact: true });
  const editMapping = screen.getByRole("button", "Modifier les colonnes", { exact: true });
  await expect.poll(async () => (await nextMapping.isVisible()) || (await editMapping.isVisible()), { timeout: 60_000 }).toBe(true);
  if (await editMapping.isVisible()) await editMapping.tap();
  await expect(nextMapping).toBeEnabled();
  await nextMapping.tap();
  // E4, E5: the preview proposes the workbook coefficients for the v3 and lists no control gap.
  await expect(screen.getByText("Coefficients du classeur proposés : FO 1,3 · MO 1,3", { exact: true })).toBeVisible({ timeout: 120_000 });
  await expect(screen.getByText("Aucun écart supérieur à 0,5 c avec « Prix Unitaire »", { exact: true })).toBeVisible();
  // TI-534 : l'aperçu annonce le K FO 1,02 des lignes créées, que le contrôle (provision 1) ne voit pas.
  await expect(screen.getByText("Le K FO paramétré est appliqué à la création. Sans famille FO, sa base est 1,02 : " +
    "le prix créé inclut alors 2 % sur la part fourniture.", { exact: true })).toBeVisible();
  const nextPreview = screen.getByRole("button", "Suivant : Confirmation", { exact: true });
  await expect(nextPreview).toBeEnabled({ timeout: 30_000 });
  await nextPreview.tap();
  const confirm = screen.getByRole("button", "Créer le chiffrage", { exact: true });
  await expect(confirm).toBeEnabled();
  await confirm.tap();
  await expect(screen.getByRole("heading", "Devis créé", { exact: true })).toBeVisible({ timeout: 120_000 });
  await screen.getByRole("button", "Continuer", { exact: true }).tap();
  const skipPlans = screen.getByRole("button", "Ouvrir le chiffrage", { exact: true });
  await expect.poll(async () => EDITOR_URL.test(await browser.url()) || await skipPlans.isVisible(), { timeout: 30_000 }).toBe(true);
  if (await skipPlans.isVisible()) await skipPlans.tap();
  await expect(browser).toHaveURL(EDITOR_URL, { timeout: 30_000 });
  const versionId = (await browser.url()).match(/\/estimates\/([0-9a-f-]{36})\/edit/i)![1]!;
  ownEstimate(army, { projectId, versionId });
  return versionId;
}

function lineItems(state: ArmyEstimate) {
  return state.items.filter((item) => item.item_type === "line");
}

/**
 * §5.4 at the workbook coefficients, statuses at 0 €. TI-534 : chaque ligne importée reçoit le K FO 1,02
 * (sans type FO), donc PU = « Prix Unitaire » + 2 % de la part FO de vente (P × K FO × coefficient FO), à 1 c près
 * (deux arrondis au demi-centime). Le contrôle du classeur à provision 1 reste l'aperçu « Aucun écart ».
 */
async function expectImportedLot(browser: Browser, army: ArmyState, versionId: string, lot: Lot, label: string) {
  const { state, ms: readMs } = await readEstimatePatiently(browser, versionId);
  const workbook = await readLot(lot);
  const lines = lineItems(state);
  const priced = lines.filter((line) => field(line, "pricing_status") === "priced" && Number(line.quantity) > 0 && Number(line.pu_ht_cents) > 0);
  const statuses: Record<string, number> = {};
  for (const line of lines) {
    const status = String(field(line, "pricing_status"));
    if (status !== "priced") statuses[status] = (statuses[status] ?? 0) + 1;
  }
  const observed = {
    engine: state.version.calc_engine_version,
    coefficients: [num(field(state.version, "sale_coefficient_fo")), num(field(state.version, "sale_coefficient_mo"))],
    priced: priced.length,
    pricesAtControlPlusProvision: priced.filter((line) => {
      const control = workbook.controlsByRow.get(Number(((field(line, "source_metadata") ?? {}) as { _timax_structure?: { source_row_number?: unknown } })
        ._timax_structure?.source_row_number));
      const provisionCents = 0.02 * Number(line.unit_price_ht_cents) * Number(field(state.version, "sale_coefficient_fo"));
      return control !== undefined && Math.abs(Number(line.pu_ht_cents) - control - provisionCents) <= 1;
    }).length,
    foProvisions: [...new Set(lines.map((line) => num(field(line, "fo_provision"))))],
    statuses,
    statusLinesAtZero: lines.filter((line) => field(line, "pricing_status") !== "priced").every((line) => Number(line.line_total_ht_cents) === 0),
    priceAsUnit: lines.filter((line) => /^\d+(?:[.,]\d+)?$/.test(String(field(line, "unit_code") ?? line.description ?? ""))).length,
    hoursPerUnitRead: lines.filter((line) => num(field(line, "h_mo_per_unit")) !== null).length > 0,
    provenanceOnEveryLine: lines.every(hasImportProvenance),
    totalHtCents: state.version.total_ht_cents,
  };
  await recordEvidence(army, `io-${label}-imported`, { versionId, readMs, workbookPriced: workbook.controls.length, workbookStatuses: workbook.statuses, observed });
  expectReadsWithinBudget(readMs);
  expect(observed).toEqual({
    engine: 3, coefficients: [1.3, 1.3], priced: lot.priced, pricesAtControlPlusProvision: lot.priced, foProvisions: [1],
    statuses: lot.statuses,
    statusLinesAtZero: true, priceAsUnit: 0, hoursPerUnitRead: true, provenanceOnEveryLine: true,
    totalHtCents: lot.sumAtWorkbookCoefficientsCents,
  });
}

/** §5.4 at the offer coefficients, then at 1 / 1 (the cost): Σ HT and the realized sale coefficient. */
async function expectOfferAndCost(browser: Browser, army: ArmyState, versionId: string, lot: Lot, label: string) {
  const offer = await saveSettings(browser, army, versionId, `${label}-offer`, { sale_coefficient_fo: 1.3, sale_coefficient_mo: 1.2 });
  const cost = await saveSettings(browser, army, versionId, `${label}-cost`, { sale_coefficient_fo: 1, sale_coefficient_mo: 1 });
  const realized = (Number(offer.version.total_ht_cents) / Number(cost.version.total_ht_cents)).toFixed(6);
  expect([offer.version.total_ht_cents, cost.version.total_ht_cents, realized])
    .toEqual([lot.sumAtOfferCoefficientsCents, lot.costCents, lot.realizedSaleCoefficient]);
}

/** E10: consecutive reads of the same lot stay within budget and return the same items and totals. */
async function expectConsecutiveReads(browser: Browser, army: ArmyState, versionId: string, label: string) {
  const reads: Array<{ ms: number; completeMs: number; items: number; totalHtCents: unknown }> = [];
  for (let index = 0; index < 6; index += 1) {
    const { version, itemCount, ms, completeMs } = await readEstimateSummary(browser, versionId);
    reads.push({ ms, completeMs, items: itemCount, totalHtCents: version.total_ht_cents });
  }
  await recordEvidence(army, `io-${label}-consecutive-reads`, { versionId, budgetMs: READ_BUDGET_MS, reads });
  expectReadsWithinBudget(...reads.map((read) => read.ms));
  expect(new Set(reads.map((read) => `${read.items}:${read.totalHtCents}`)).size).toBe(1);
}

// Export regression defined before the production fix: the real 2,031-item
// workbook must deliver every line and exact cent amounts, within 10 s locally.
// A ready PDF job alone is insufficient: Chrome must receive the actual file.
async function expectLargeDownloads(ui: Ui, army: ArmyState, projectId: string, versionId: string) {
  const { state } = await readEstimatePatiently(ui.browser, versionId);
  const lines = lineItems(state).sort((a, b) => a.position - b.position);
  // The detail page keeps the whole workbook searchable even while off-screen
  // groups skip layout. Check the last group before opening the editor.
  await ui.app.open(`/dashboard/estimates/${versionId}`);
  await waitForHydration(ui.browser);
  await expect(ui.screen.getByRole("table", "Lignes du devis", { exact: true })).toBeVisible();
  const shown = await ui.browser.evaluate(async () => {
    const table = document.querySelector<HTMLTableElement>('[data-testid="estimate-v3-draft-summary"] table');
    if (!table) throw new Error("Tableau du devis absent.");
    const last = table.rows[table.rows.length - 1];
    last.scrollIntoView({ block: "center" });
    await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
    const rect = last.getBoundingClientRect();
    return {
      visible: rect.width > 0 && rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight
        && getComputedStyle(last).visibility === "visible",
      titles: Array.from(table.rows).slice(1).map((row) => row.cells[0].textContent),
    };
  });
  expect(shown.titles).toEqual(lines.map((line) => line.title));
  expect(shown.visible).toBe(true);
  await ui.app.open(`/dashboard/estimates/${versionId}/edit`);
  await waitForDraftLease(ui);
  await ui.screen.getByRole("button", "Exporter", { exact: true }).tap();
  const started = Date.now();
  const download = await ui.browser.waitForDownload(() =>
    ui.screen.getByRole("button", "Fichier CSV (.csv)", { exact: true }).tap());
  const elapsedMs = Date.now() - started;
  const file = await resolveDownload(download);
  const bytes = await readFile(file);
  const csv = XLSX.read(bytes, { type: "buffer", raw: true, FS: ";" });
  const rows = XLSX.utils.sheet_to_json<string[]>(csv.Sheets[csv.SheetNames[0]], { header: 1, raw: true, defval: "" });
  const header = rows[0];
  const cell = (row: string[], name: string) => row[header.indexOf(name)];
  const data = rows.slice(1, lines.length + 1);
  await recordEvidence(army, "io-hydraulique-large-csv", {
    versionId, elapsedMs, budgetMs: 10_000, expectedLines: lines.length, actualLines: data.length,
    path: file, sha256: createHash("sha256").update(bytes).digest("hex"), bytes: bytes.length,
  });
  expect(elapsedMs).toBeLessThan(10_000);
  expect(data).toHaveLength(1900);
  data.forEach((row, index) => {
    const line = lines[index];
    expect([cell(row, "Désignation"), String(cell(row, "Quantité")), cell(row, "Unité")])
      .toEqual([line.title, String(line.quantity ?? ""), String(line.unit_code ?? "")]);
    if (line.pricing_status === "priced") {
      expect(Math.round(Number(cell(row, "Total HT (EUR)")) * 100)).toEqual(line.line_total_ht_cents);
    }
  });
  const footer = rows.find(row => cell(row, "Désignation") === "Total HT net");
  expect(footer).toBeDefined();
  expect(Math.round(Number(cell(footer!, "Total HT (EUR)")) * 100)).toBe(state.version.total_ht_cents);

  await ui.app.open(`/dashboard/affaires/${projectId}?view=overview`);
  // The server HTML shows the journey before React handles it, and its panel (a lazy chunk) hydrates after the
  // rest of the hub: a press on « Préparer le PDF » is lost until then.
  await waitForHydration(ui.browser);
  // Pricing checks keep the draft at Chiffrage. Remise still offers the draft PDF.
  const steps = ui.screen.getByRole("region", "Du plan au prix", { exact: true });
  await steps.getByRole("button", "Détail du parcours", { exact: true }).tap();
  await expect(steps.getByText("1900 lignes", { exact: true })).toBeVisible();
  await expect(steps.getByRole("link", "6. Chiffrage V2", { exact: true })).toHaveAttribute("aria-current", "step");
  const navigation = ui.screen.getByRole("navigation", "Navigation de l'affaire", { exact: true });
  await navigation.getByRole("link", "Remise", { exact: true }).tap();
  const submission = ui.screen.getByRole("region", "Remise et commandes", { exact: true });
  await submission.getByRole("button", "Préparer le PDF", { exact: true }).tap();
  const generate = ui.screen.getByRole("button", "Générer et télécharger", { exact: true });
  await expect(generate).toBeEnabled({ timeout: 30_000 });
  const pdfDownload = await ui.browser.waitForDownload(() => generate.tap());
  const pdfPath = await resolveDownload(pdfDownload);
  const pdf = await readFile(pdfPath);
  expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  expect(pdf.subarray(-30).toString()).toContain("%%EOF");
  expect(pdf.byteLength).toBeGreaterThan(10_000);
  await recordEvidence(army, "io-hydraulique-large-pdf", {
    versionId, path: pdfPath, bytes: pdf.byteLength, sha256: createHash("sha256").update(pdf).digest("hex"),
    proof: "actual browser file download; content/amount inspection also runs on the production PDF",
  });
  // PDF success refreshes the hub. Close that UI lease before the API actor
  // acquires its own lease and reprices this version in expectOfferAndCost.
  await ui.app.open("/dashboard/affaires");
}

armyTest("IO01 the hydraulic OPTIMA lot imports into a v3 at its workbook prices plus the FO provision (785/785), then IO02 at 1,30 / 1,20 and at cost", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { projectId } = await prepareV3Owner(ui, army, "hydraulique");
    const versionId = await importWorkbook(ui, army, projectId, LOTS.HYDRAULIQUE);
    await expectImportedLot(browser, army, versionId, LOTS.HYDRAULIQUE, "hydraulique");
    await expectLargeDownloads(ui, army, projectId, versionId);
    await expectOfferAndCost(browser, army, versionId, LOTS.HYDRAULIQUE, "hydraulique");
    await expectConsecutiveReads(browser, army, versionId, "hydraulique");
  });

armyTest("IO03 the plumbing OPTIMA lot imports into a v3 at its workbook prices plus the FO provision (656/656), then at 1,30 / 1,20", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { projectId } = await prepareV3Owner(ui, army, "plomberie");
    const versionId = await importWorkbook(ui, army, projectId, LOTS.PLOMBERIE);
    await expectImportedLot(browser, army, versionId, LOTS.PLOMBERIE, "plomberie");
    await expectOfferAndCost(browser, army, versionId, LOTS.PLOMBERIE, "plomberie");
    await expectConsecutiveReads(browser, army, versionId, "plomberie");
  });

// Lot 2, sous-lot 2.6b, revue (docs/testing/estimate-engine-v3-2.6b.md, G1) : les lignes de statut du lot hydraulique
// (HL, inc, NC, PM ; 46 sur 79 sans quantité dans le classeur) ne lèvent aucun drapeau de qualité, ni à la porte
// d'envoi ni au radar de risque du métré (alerte « prix atypique », la seule qu'il tire des drapeaux de qualité ;
// « preuve absente » ne dépend pas du statut). Les lignes chiffrées sans quantité du classeur restent hors de G1.
// The radar of V3E20 once answered 400/57014 (one statement over the API roles' 8 s timeout) on an otherwise
// idle shard, and its call takes 8-14 s in CI while the same RLS read of ~2 000 lines takes tens of ms locally.
// Sample what the database backends wait on during the call: wait events, blockers and statement heads only.
// Recorded whatever the call returns or throws, before any assertion on it, so a timed-out call keeps its samples.
async function recordDatabaseWaits<T extends { status: number; body: { error?: unknown } }>(
  army: ArmyState, label: string, run: () => Promise<T>) {
  const samples: { atMs: number; rows: string[] }[] = [];
  const started = Date.now();
  let done = false;
  let outcome: unknown = null;
  const sampler = (async () => {
    while (!done) {
      const rows = await querySql(`SELECT concat_ws(' | ', backend_type, usename, state, wait_event_type, wait_event,
  (extract(epoch FROM clock_timestamp() - query_start) * 1000)::bigint || ' ms',
  'blocked by ' || nullif(array_to_string(pg_catalog.pg_blocking_pids(pid), ','), ''),
  left(regexp_replace(query, '\\s+', ' ', 'g'), 100))
FROM pg_catalog.pg_stat_activity
WHERE pid <> pg_catalog.pg_backend_pid() AND (state = 'active' OR wait_event_type = 'Lock' OR backend_type <> 'client backend');
`).catch((error: unknown) => [`sampling failed: ${error instanceof Error ? error.message : String(error)}`]);
      samples.push({ atMs: Date.now() - started, rows });
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  })();
  try {
    const response = await run();
    outcome = { status: response.status, error: response.body.error ?? null };
    return response;
  } catch (error) {
    outcome = { rejected: error instanceof Error ? error.message : String(error) };
    throw error;
  } finally {
    done = true;
    await sampler;
    await recordEvidence(army, label, { outcome, samples });
  }
}

type GatingFlag = { key: string; severity: string; count?: number; item_ids: string[] };
type RiskAlert = { alert_id: string; status: string; line_id: string | null; cause_code: string; reason_labels: string[] };
armyTest("V3E20 the status lines of the hydraulic OPTIMA lot imported into a v3 raise no quality flag in the send gating or the takeoff risk radar, except the « Non chiffrée » lines left to classify (TI-682) and the PM and HL lines to recall in the limits", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { owner, projectId } = await prepareV3Owner(ui, army, "v3e20");
    const versionId = await importWorkbook(ui, army, projectId, LOTS.HYDRAULIQUE);
    const { state } = await readEstimatePatiently(browser, versionId);
    const statusLines = lineItems(state).filter((line) => field(line, "pricing_status") !== "priced");
    const statusIds = new Set(statusLines.map((line) => line.id));
    const onStatusLines = (entries: Array<{ key: string; ids: Array<string | null> }>) => {
      const counts: Record<string, number> = {};
      for (const entry of entries) {
        const hits = entry.ids.filter((id) => id !== null && statusIds.has(id)).length;
        if (hits > 0) counts[entry.key] = (counts[entry.key] ?? 0) + hits;
      }
      return counts;
    };
    const gating = await recordDatabaseWaits(army, "v3e20-gating-database-waits", () => apiRequest<Envelope<{
      gating: { canSend: boolean; blockingFlags: GatingFlag[]; warningFlags: GatingFlag[] } }>>(
      browser, "GET", `/api/estimates/${versionId}/gating`));
    expect([gating.status, gating.body.ok]).toEqual([200, true]);
    const flags = [...gating.body.data.gating.blockingFlags, ...gating.body.data.gating.warningFlags];
    const takeoffJobId = await insertCompletedTakeoffJob(owner, versionId);
    const radarStarted = Date.now();
    const radar = await recordDatabaseWaits(army, "v3e20-radar-database-waits", () => apiRequest<Envelope<{ items: RiskAlert[] }>>(
      browser, "GET", `/api/takeoff/jobs/${takeoffJobId}/risk-radar?version_id=${versionId}`));
    const radarMs = Date.now() - radarStarted;
    const radarItems = radar.body.data?.items ?? [];
    // The exceptions tab and the DPGF comparison call the radar again on every visit: the second call
    // refreshes the stored projection and shows the same alerts.
    const reopenedStarted = Date.now();
    const reopened = await recordDatabaseWaits(army, "v3e20-radar-reopened-database-waits", () => apiRequest<Envelope<{ items: RiskAlert[] }>>(
      browser, "GET", `/api/takeoff/jobs/${takeoffJobId}/risk-radar?version_id=${versionId}`));
    const reopenedMs = Date.now() - reopenedStarted;
    const alertKeys = (items: RiskAlert[]) => new Set(items.map((alert) => `${alert.alert_id}:${alert.cause_code}:${alert.status}`));
    const firstKeys = alertKeys(radarItems);
    const reopenedKeys = alertKeys(reopened.body.data?.items ?? []);
    const observed = {
      statusLines: statusLines.length,
      statusLinesWithoutQuantity: statusLines.filter((line) => !(Number(line.quantity) > 0)).length,
      gatingOnStatusLines: onStatusLines(flags.map((flag) => ({ key: `${flag.severity}:${flag.key}`, ids: flag.item_ids }))),
      radar: [radar.status, radar.body.ok],
      radarPriceAlertsOnStatusLines: onStatusLines(radarItems.filter((alert) => alert.cause_code === "atypical_price")
        .map((alert) => ({ key: alert.cause_code, ids: [alert.line_id] }))),
      reopenedRadar: {
        response: [reopened.status, reopened.body.ok],
        alerts: reopenedKeys.size,
        changed: [...reopenedKeys].filter((key) => !firstKeys.has(key)).length,
      },
    };
    await recordEvidence(army, "v3e20-status-lines", { versionId, takeoffJobId,
      pricedLinesWithoutQuantity: lineItems(state).filter((line) => !statusIds.has(line.id) && !(Number(line.quantity) > 0)).length,
      blocking: gating.body.data.gating.blockingFlags.map((flag) => [flag.key, flag.count ?? flag.item_ids.length]),
      warnings: gating.body.data.gating.warningFlags.map((flag) => [flag.key, flag.count ?? flag.item_ids.length]),
      radarAlerts: radarItems.filter((alert) => alert.line_id !== null && statusIds.has(alert.line_id) && alert.cause_code === "atypical_price").slice(0, 20),
      radarError: radar.body.error ?? null, reopenedError: reopened.body.error ?? null, radarMs, reopenedMs, observed });
    // TI-682 (D25): the 7 « Non chiffrée » lines of the lot block the send until each is priced or given a stated status.
    // The 61 « Hors lot » and the « Pour mémoire » line are only warned about: the empty limits text does not recall them.
    expect(observed, "status lines of an imported v3 raise no quality flag in the send gating or the risk radar, except the lines to classify and the PM/HL lines to recall").toEqual({
      statusLines: 79, statusLinesWithoutQuantity: 46,
      gatingOnStatusLines: { "blocking:not_priced_unclassified": 7, "warning:exclusion_recall_missing": 62 }, radar: [200, true], radarPriceAlertsOnStatusLines: {},
      reopenedRadar: { response: [200, true], alerts: firstKeys.size, changed: 0 },
    });
  });

/** A blank v3 draft under the policy (1,30 / 1,20) with one section. */
async function blankV3(ui: Ui, army: ArmyState, projectId: string, label: string, maxSectionDepth = 1) {
  const { browser } = ui;
  const created = await createVersion(browser, { project_id: projectId,
    version: { ...NEUTRAL_VERSION, title: `${army.runPrefix} ${label} v3`, expected_calc_engine_version: 3, max_section_depth: maxSectionDepth } });
  expect([created.status, created.body.ok, created.body.data.version.calc_engine_version]).toEqual([201, true, 3]);
  const versionId = created.body.data.version.id;
  ownEstimate(army, { projectId, versionId });
  await retakeLease(browser, versionId);
  const empty = await readEstimate(browser, versionId);
  const section = await apiRequest<Envelope<{ item: ArmyItem }>>(browser, "POST", `/api/estimates/${versionId}/items`,
    { item_type: "section", position: 1, title: `${label} lot` }, { "if-match": empty.version.updated_at });
  expect([section.status, section.body.ok]).toEqual([201, true]);
  return versionId;
}

armyTest("IO04 pasting the OPTIMA header and line O1 into a v3 shows h/u 1,991 and the control, and prices 167,34 € at 1,30 / 1,20", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { projectId, roleId } = await prepareV3Owner(ui, army, "collage");
    const versionId = await blankV3(ui, army, projectId, "collage");
    const sectionId = (await readEstimate(browser, versionId)).items.find((item) => item.item_type === "section")!.id;
    // The lease taken by the API (blankV3) is handed back, so that the editor page takes it and becomes editable.
    const released = await apiRequest(browser, "DELETE", `/api/estimates/${versionId}/lock`);
    expect(released.status).toBe(200);
    await app.open(`/dashboard/estimates/${versionId}/edit`);
    await expect(screen.getByRole("grid", "Lignes de devis", { exact: true })).toBeVisible({ timeout: 60_000 });
    // The pasted lines go into the selected section: a v3 line belongs to a section.
    const sectionTitle = browser.locator(`[data-estimate-item-id="${sectionId}"] [data-testid="estimate-section-title-input"]`);
    await expect(sectionTitle).toBeEnabled({ timeout: 150_000 });
    await sectionTitle.click();
    await browser.evaluate(() => new Promise<boolean>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
    const title = `${army.runPrefix} O1`;
    const tsv = [
      // The workbook header as Excel copies it: « Prix⏎Unitaire » and « Prix⏎Total » hold a line break, quoted.
      ["N°", "Désignation", "Uté", "Qté", "\"Prix\r\nUnitaire\"", "\"Prix\r\nTotal\"", "PR Fourniture unitaire", "PR Total fourniture",
        "Tps pose unitaire", "Tps pose unitaire majoré", "Tps pose total", "Coeff FO", "Coeff MO", "Majoration MO", "Taux horaire"].join("\t"),
      // The workbook layout: the parameters on row 2 only (L2:O2, « Taux horaire » 40), none on line O1.
      ["", "", "", "0", "", "", "", "", "", "", "", "1,3", "1,3", "0", "40"].join("\t"),
      ["1", title, "ml", "20", "174,59", "3 491,80", "54,66", "1 093,20", "1,991", "1,991", "39,82", "", "", "", ""].join("\t"),
    ].join("\r\n");
    await browser.evaluate((text) => {
      const target = document.querySelector('[role="grid"][aria-label="Lignes de devis"]');
      if (!(target instanceof HTMLElement)) throw new Error("Estimate paste target missing.");
      const transfer = new DataTransfer();
      transfer.setData("text/plain", text);
      target.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData: transfer }));
      return true;
    }, tsv);
    const dialog = screen.getByRole("dialog", "Aperçu du collage", { exact: true });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText("h/u 1,991", { exact: true })).toBeVisible();
    await expect(dialog.getByText("Prix Unitaire 174,59 : contrôle", { exact: true })).toBeVisible();
    await expect(dialog.getByText("Paramètres du classeur : taux horaire 40,00 €/h, non collés", { exact: true })).toBeVisible();
    // The labour role follows the import rule: the single active role at the sheet's « Taux horaire » (40 €/h),
    // read on its parameter row.
    await expect(screen.getByLabel("Rôle MO des lignes collées", { exact: true })).toHaveValue(roleId);
    await screen.getByTestId("paste-preview-dialog-confirm-button").click();
    await expect.poll(async () => lineItems(await readEstimate(browser, versionId)).some((line) => line.title === title), { timeout: 30_000 }).toBe(true);
    const line = lineItems(await readEstimate(browser, versionId)).find((entry) => entry.title === title)!;
    const observed = { unitCode: field(line, "unit_code"), hoursPerUnit: num(field(line, "h_mo_per_unit")), hMo: num(line.h_mo),
      roleId: field(line, "labor_role_id"), pu: line.pu_ht_cents, parentId: field(line, "parent_id") };
    await recordEvidence(army, "io-paste", { versionId, observed });
    // 54,66 € × provision 1,01 × FO 1,30 + 1,991 h/u × 40 €/h × MO 1,20 = 167,34 € per unit (TI-534 : ligne collée sans type FO).
    expect(observed).toEqual({ unitCode: "ml", hoursPerUnit: 1.991, hMo: 39.82, roleId, pu: 16805, parentId: sectionId });
  });

armyTest("IO05 a library assembly enters a v3 per unit: its MO doubles from Q = 10 to Q = 20", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { projectId, roleId } = await prepareV3Owner(ui, army, "ouvrage");
    const versionId = await blankV3(ui, army, projectId, "ouvrage");
    const assembly = await apiRequest<Envelope<{ assembly: { id: string; updated_at: string } }>>(browser, "POST", "/api/estimates/assemblies", {
      name: `${army.runPrefix} ouvrage tube`, unit: "ml",
      items: [{ title: `${army.runPrefix} pose tube`, unit: "ml", default_quantity: 10, h_mo: 5, position: 1, cost_type: "labor",
        labor_role_id: roleId, k_mo: 1 }],
    });
    expect([assembly.status, assembly.body.ok]).toEqual([201, true]);
    const approval = await apiRequest(browser, "POST", "/api/estimates/assemblies/review", {
      validate: true, entries: [{ id: assembly.body.data.assembly.id, updated_at: assembly.body.data.assembly.updated_at,
        checks: { composition: true, prices: true, time: true } }],
    });
    expect(approval.status).toBe(200);
    await retakeLease(browser, versionId);
    const inserted = await apiRequest<Envelope<unknown>>(browser, "POST", `/api/estimates/assemblies/${assembly.body.data.assembly.id}/insert`,
      { version_id: versionId }, await leaseSession(browser, versionId));
    await recordEvidence(army, "io-assembly-insert", { versionId, status: inserted.status, body: inserted.body });
    expect([inserted.status, inserted.body.ok]).toEqual([200, true]);
    const atTen = lineItems(await readEstimate(browser, versionId)).find((line) => line.title === `${army.runPrefix} pose tube`)!;
    const before = await readEstimate(browser, versionId);
    const update = await apiRequest<Envelope<{ committed: boolean }>>(browser, "POST", `/api/estimates/${versionId}/batch`,
      { operation_key: randomUUID(), operations: [{ op: "update", id: atTen.id, data: { quantity: 20 } }] },
      { "if-match": before.version.updated_at });
    expect([update.status, update.body.ok]).toEqual([200, true]);
    const atTwenty = lineItems(await readEstimate(browser, versionId)).find((line) => line.id === atTen.id)!;
    const observed = {
      ten: [num(atTen.quantity), field(atTen, "unit_code"), num(field(atTen, "h_mo_per_unit")), num(atTen.h_mo)],
      twenty: [num(atTwenty.quantity), num(atTwenty.h_mo)],
      // 0,5 h/u × 40 €/h × MO 1,20 = 24,00 € per unit, at Q = 10 then 20.
      amounts: [num(atTen.pu_ht_cents), num(atTen.line_total_ht_cents), num(atTwenty.line_total_ht_cents)],
    };
    await recordEvidence(army, "io-assembly-quantities", { versionId, observed });
    expect(observed).toEqual({ ten: [10, "ml", 0.5, 5], twenty: [20, 10], amounts: [2400, 24000, 48000] });
  });

armyTest("IO06 a v1 template enters a v3 with the same MO and lists its converted lines", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { projectId, anchorId, roleId } = await prepareV3Owner(ui, army, "modele");
    // The template comes from the v1 anchor of the affaire: 3 000 u × 1 h gives 0,0003 h/u (0,900 h, listed).
    await retakeLease(browser, anchorId);
    const anchor = await readEstimate(browser, anchorId);
    const section = await apiRequest<Envelope<{ item: ArmyItem }>>(browser, "POST", `/api/estimates/${anchorId}/items`,
      { item_type: "section", position: 1, title: "Modèle lot" }, { "if-match": anchor.version.updated_at });
    expect([section.status, section.body.ok]).toEqual([201, true]);
    for (const [index, line] of [
      { title: `${army.runPrefix} tube`, description: "ml", quantity: 10, h_mo: 5 },
      { title: `${army.runPrefix} collier`, description: "u", quantity: 3000, h_mo: 1 },
    ].entries()) {
      const current = await readEstimate(browser, anchorId);
      const created = await apiRequest<Envelope<{ item: ArmyItem }>>(browser, "POST", `/api/estimates/${anchorId}/items`,
        { item_type: "line", parent_id: section.body.data.item.id, position: index + 1, unit_price_ht_cents: 1000, labor_role_id: roleId, ...line },
        { "if-match": current.version.updated_at });
      expect([created.status, created.body.ok]).toEqual([201, true]);
    }
    const template = await apiRequest<Envelope<{ template: { id: string } }>>(browser, "POST", "/api/estimates/templates",
      { source_version_id: anchorId, name: `${army.runPrefix} modèle v1` });
    expect([template.status, template.body.ok]).toEqual([201, true]);
    const versionId = await blankV3(ui, army, projectId, "modele");
    await retakeLease(browser, versionId);
    const inserted = await apiRequest<Envelope<{ converted_lines?: Array<{ title: string; template_hours: number; converted_hours: number }> }>>(
      browser, "POST", `/api/estimates/templates/${template.body.data.template.id}/insert`, { version_id: versionId },
      await leaseSession(browser, versionId));
    await recordEvidence(army, "io-template-insert", { versionId, status: inserted.status, body: inserted.body });
    expect([inserted.status, inserted.body.ok]).toEqual([200, true]);
    const lines = lineItems(await readEstimate(browser, versionId));
    const observed = {
      perUnit: lines.map((line) => [line.title, num(field(line, "h_mo_per_unit")), num(line.h_mo)]),
      converted: inserted.body.data.converted_lines?.map((line) => [line.title, line.template_hours, line.converted_hours]) ?? null,
      // Tube: 10,00 € × provision 1,01 × FO 1,30 + 0,5 h/u × 40 €/h × MO 1,20 = 37,13 € per unit, the template's 5 h kept.
      tube: lines.filter((line) => line.title === `${army.runPrefix} tube`)
        .map((line) => [num(line.pu_ht_cents), num(line.line_total_ht_cents)])[0] ?? null,
    };
    expect(observed).toEqual({
      perUnit: [[`${army.runPrefix} tube`, 0.5, 5], [`${army.runPrefix} collier`, 0.0003, 0.9]],
      converted: [[`${army.runPrefix} collier`, 1, 0.9]],
      tube: [3726, 37260],
    });
  });

/** v3 inputs and stored amounts of a line, compared between a source and its copy (2.8b). */
function v3LineInputs(line: ArmyItem) {
  return [line.title, field(line, "unit_code"), field(line, "pricing_status"), num(field(line, "h_mo_per_unit")), num(line.quantity),
    num(line.unit_price_ht_cents), field(line, "labor_role_id"), num(field(line, "pu_ht_cents")), num(line.line_total_ht_cents)];
}

/** A v1 section of the anchor with the IO06 lines (tube 10 ml × 5 h, collier 3 000 u × 1 h, Tuyauteur). */
async function anchorV1Section(browser: Browser, army: ArmyState, anchorId: string, roleId: string, title: string) {
  await retakeLease(browser, anchorId);
  const anchor = await readEstimate(browser, anchorId);
  const position = anchor.items.filter((item) => item.parent_id === null).length + 1;
  const section = await apiRequest<Envelope<{ item: ArmyItem }>>(browser, "POST", `/api/estimates/${anchorId}/items`,
    { item_type: "section", position, title }, { "if-match": anchor.version.updated_at });
  expect([section.status, section.body.ok]).toEqual([201, true]);
  for (const [index, line] of [
    { title: `${army.runPrefix} tube`, description: "ml", quantity: 10, h_mo: 5 },
    { title: `${army.runPrefix} collier`, description: "u", quantity: 3000, h_mo: 1 },
  ].entries()) {
    const current = await readEstimate(browser, anchorId);
    const created = await apiRequest<Envelope<{ item: ArmyItem }>>(browser, "POST", `/api/estimates/${anchorId}/items`,
      { item_type: "line", parent_id: section.body.data.item.id, position: index + 1, unit_price_ht_cents: 1000, labor_role_id: roleId, ...line },
      { "if-match": current.version.updated_at });
    expect([created.status, created.body.ok]).toEqual([201, true]);
  }
  return section.body.data.item.id;
}

function subtreeLines(state: ArmyEstimate, sectionId: string) {
  return lineItems(state).filter((line) => line.parent_id === sectionId).sort((a, b) => a.position - b.position);
}

type CopyReport = { title: string; template_hours: number; converted_hours: number };

// Sous-lot 2.8b (A7, P-12, D-e ; docs/testing/estimate-engine-v3-2.8b.md) : IO07 vérifiait le refus du 2.8.
// Une section v1 importée dans une v3 est convertie comme un modèle (mêmes valeurs qu'IO06) avec son rapport ;
// v3 → v3 copie les saisies v3 ; v3 → v1 est refusé par son nom, rien n'est écrit.
armyTest("IO07 sections enter a v3 from a v1 (converted, listed) and from a v3 (copied); a v3 section into a v1 is refused by name", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { projectId, anchorId, roleId } = await prepareV3Owner(ui, army, "section");
    const v1SectionId = await anchorV1Section(browser, army, anchorId, roleId, `${army.runPrefix} lot à importer`);
    const versionId = await blankV3(ui, army, projectId, "section");
    await retakeLease(browser, versionId);
    type Imported = { created_section_ids: string[]; converted_lines?: CopyReport[] };
    const fromV1 = await apiRequest<Envelope<Imported>>(browser, "POST", `/api/estimates/${versionId}/import-sections`,
      { source_version_id: anchorId, section_ids: [v1SectionId] });
    await recordEvidence(army, "io-section-import-v1", { versionId, status: fromV1.status, body: fromV1.body });
    expect([fromV1.status, fromV1.body.ok, fromV1.body.error?.code ?? null]).toEqual([201, true, null]);
    const imported = await readEstimate(browser, versionId);
    const importedSectionId = fromV1.body.data.created_section_ids[0]!;
    const importedLines = subtreeLines(imported, importedSectionId);
    const observedV1 = {
      engine: imported.version.calc_engine_version,
      perUnit: importedLines.map((line) => [line.title, field(line, "unit_code"), num(field(line, "h_mo_per_unit")), num(line.h_mo)]),
      converted: fromV1.body.data.converted_lines?.map((line) => [line.title, line.template_hours, line.converted_hours]) ?? null,
      tube: importedLines.filter((line) => line.title === `${army.runPrefix} tube`)
        .map((line) => [num(line.pu_ht_cents), num(line.line_total_ht_cents)])[0] ?? null,
      footer: num(imported.version.total_ht_cents) === lineItems(imported).reduce((sum, line) => sum + Number(line.line_total_ht_cents), 0),
    };
    await recordEvidence(army, "io-section-import-v1-observed", { versionId, observedV1 });
    expect(observedV1).toEqual({
      engine: 3,
      perUnit: [[`${army.runPrefix} tube`, "ml", 0.5, 5], [`${army.runPrefix} collier`, "u", 0.0003, 0.9]],
      converted: [[`${army.runPrefix} collier`, 1, 0.9]],
      tube: [3726, 37260],
      footer: true,
    });

    // Revue 2.8b (F3) : la même section par « Importer depuis un autre devis » de l'éditeur ; le résumé liste la ligne
    // dont les heures changent, comme l'insertion d'un modèle.
    const uiTargetId = await blankV3(ui, army, projectId, "section-ui");
    const releasedUi = await apiRequest(browser, "DELETE", `/api/estimates/${uiTargetId}/lock`);
    expect(releasedUi.status).toBe(200);
    await app.open(`/dashboard/estimates/${uiTargetId}/edit`);
    await expect(screen.getByRole("grid", "Lignes de devis", { exact: true })).toBeVisible({ timeout: 60_000 });
    await switchToExpertMode(ui);
    await expect(screen.getByRole("grid", "Lignes de devis", { exact: true })).toBeVisible({ timeout: 60_000 });
    await waitForDraftLease(ui);
    await screen.getByTestId("estimate-editor-insert-button").tap();
    await screen.getByTestId("estimate-editor-import-from-estimate-button").tap();
    const importDialog = screen.getByRole("dialog", "Importer depuis un autre devis", { exact: true });
    const sourceSelect = importDialog.getByLabel("Devis source", { exact: true });
    await expect(sourceSelect).toBeVisible({ timeout: 30_000 });
    await sourceSelect.selectOption({ value: anchorId });
    await importDialog.getByRole("button", "Continuer", { exact: true }).tap();
    const sectionTitle = `${army.runPrefix} lot à importer`;
    await importDialog.getByRole("checkbox", new RegExp(`^${sectionTitle.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`)).check();
    await importDialog.getByRole("button", "Continuer", { exact: true }).tap();
    await importDialog.getByRole("button", "Importer", { exact: true }).tap();
    const importSummary = screen.getByTestId("estimate-editor-alert-import-summary");
    await expect(importSummary).toBeVisible({ timeout: 60_000 });
    const summaryText = (await importSummary.textContent())?.replace(/\s+/g, " ").trim() ?? null;
    await recordEvidence(army, "io-section-import-v1-ui", { uiTargetId, summaryText });
    expect(summaryText).toBe(`1 section(s) et 2 ligne(s) importées. Heures converties au moteur de calcul 3 (h / Q au demi ` +
      `supérieur) : ${army.runPrefix} collier : 1 h → 0,9 h.`);

    // v3 → v3: the inputs are copied as they are, the amounts recomputed by the writer (same coefficients).
    const otherId = await blankV3(ui, army, projectId, "section-b");
    await retakeLease(browser, otherId);
    const fromV3 = await apiRequest<Envelope<Imported>>(browser, "POST", `/api/estimates/${otherId}/import-sections`,
      { source_version_id: versionId, section_ids: [importedSectionId] });
    await recordEvidence(army, "io-section-import-v3", { otherId, status: fromV3.status, body: fromV3.body });
    expect([fromV3.status, fromV3.body.ok, fromV3.body.error?.code ?? null]).toEqual([201, true, null]);
    const copied = await readEstimate(browser, otherId);
    expect({
      lines: subtreeLines(copied, fromV3.body.data.created_section_ids[0]!).map(v3LineInputs),
      converted: fromV3.body.data.converted_lines ?? [],
    }).toEqual({ lines: importedLines.map(v3LineInputs), converted: [] });

    // v3 → v1 (D-e): refused by name before any write, by import and by duplication.
    await retakeLease(browser, anchorId);
    const anchorBefore = await readEstimate(browser, anchorId);
    const v3Before = await readEstimate(browser, versionId);
    const refusals = {
      importFrom: await apiRequest<Envelope<unknown>>(browser, "POST", `/api/estimates/${anchorId}/import-sections`,
        { source_version_id: versionId, section_ids: [importedSectionId] }),
      duplicateTo: await apiRequest<Envelope<unknown>>(browser, "POST",
        `/api/estimates/${versionId}/sections/${importedSectionId}/duplicate`, { target_version_id: anchorId },
        await leaseSession(browser, anchorId)),
    };
    const anchorAfter = await readEstimate(browser, anchorId);
    const v3After = await readEstimate(browser, versionId);
    const observed = {
      responses: Object.fromEntries(Object.entries(refusals).map(([name, response]) =>
        [name, [response.status, response.body.ok, response.body.error?.code ?? null]])),
      unchanged: anchorAfter.items.length === anchorBefore.items.length && anchorAfter.version.updated_at === anchorBefore.version.updated_at &&
        v3After.items.length === v3Before.items.length && v3After.version.updated_at === v3Before.version.updated_at,
    };
    await recordEvidence(army, "io-section-import-refused", { versionId, anchorId, observed });
    const refused = [409, false, "ESTIMATE_V3_SECTION_COPY_TO_HISTORICAL"];
    expect(observed).toEqual({ responses: { importFrom: refused, duplicateTo: refused }, unchanged: true });
  });

/**
 * Lot 3.2, entrée 2 : les nœuds d'une preview de structure IA générée, posés en SQL comme la génération les écrit
 * (l'IA est coupée en recette) : le lot existant et son sous-lot fusionnés, un sous-sous-lot créé, un lot neuf.
 */
async function seedStructureNodes(draftId: string, sectionId: string, subSectionId: string, prefix: string) {
  if (![draftId, sectionId, subSectionId].every((id) => UUID.test(id)) || !/^[A-Za-z0-9 .-]{1,120}$/.test(prefix)) {
    throw new Error("Invalid structure draft input.");
  }
  const ids = { merge: randomUUID(), subMerge: randomUUID(), child: randomUUID(), root: randomUUID() };
  const output = await querySql(`BEGIN;
INSERT INTO public.estimate_structure_draft_nodes (id, tenant_id, draft_id, parent_node_id, order_index, hierarchy_level, label,
  normalized_label, confidence, default_action, duplicate_match_item_id)
SELECT n.id, d.tenant_id, d.id, n.parent_id, n.order_index, n.level, n.label, lower(n.label), 0.8, n.action, n.match_id
FROM public.estimate_structure_drafts d
CROSS JOIN (VALUES
  ('${ids.merge}'::uuid, NULL::uuid, 100, 1, '${prefix} lot IA', 'merge', '${sectionId}'::uuid),
  ('${ids.subMerge}'::uuid, '${ids.merge}'::uuid, 0, 2, '${prefix} sous-lot', 'merge', '${subSectionId}'::uuid),
  ('${ids.child}'::uuid, '${ids.subMerge}'::uuid, 0, 3, '${prefix} réseau IA', 'create', NULL::uuid),
  ('${ids.root}'::uuid, NULL::uuid, 101, 1, '${prefix} lot neuf IA', 'create', NULL::uuid)
) AS n(id, parent_id, order_index, level, label, action, match_id)
WHERE d.id = '${draftId}'::uuid AND d.status = 'pending';
COMMIT;
SELECT count(*) FROM public.estimate_structure_draft_nodes
WHERE draft_id = '${draftId}'::uuid AND id IN ('${ids.merge}', '${ids.subMerge}', '${ids.child}', '${ids.root}');
`);
  if (output.at(-1) !== "4") throw new Error("The structure draft nodes were not persisted.");
  return ids;
}

// Lot 3.2, entrée 2 (P-14, recommandation suivie le 24/10/2026) : une v3 génère sa preview de structure IA et l'applique
// sous le contrat d'écrivain (20261025163000). Seules des sections entrent : lignes, montants et totaux restent ceux
// d'avant, la révision de contenu avance, une section créée se place après la dernière ligne de son parent. La version
// zéro reste refusée par son nom (TI-582), sans écriture.
armyTest("IO08 an AI structure preview applies to a v3: a section renamed, sections added after the lines, amounts unchanged; version zero still refused", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { projectId, roleId } = await prepareV3Owner(ui, army, "p14");
    const versionId = await blankV3(ui, army, projectId, "p14", 3);
    const sectionId = await seedV3Section(browser, army, versionId, roleId);
    const before = await readEstimate(browser, versionId);
    const subSectionId = before.items.find((item) => item.item_type === "section" && item.parent_id === sectionId)!.id;
    const [revisionBefore] = await querySql(`SELECT content_revision FROM public.estimate_versions WHERE id = '${versionId}'::uuid;\n`);
    const generated = await apiRequest<Envelope<{ draft_id: string; version_id: string }>>(browser, "POST",
      `/api/estimates/${versionId}/structure-drafts`, { strategy: "hybrid", ai: { source: "fallback" } });
    const generation = [generated.status, generated.body.ok, generated.body.error?.code ?? null];
    await recordEvidence(army, "io-p14-generate", { versionId, generation, data: generated.body.data ?? null });
    expect(generation).toEqual([201, true, null]);
    const draftId = generated.body.data.draft_id;
    const nodes = await seedStructureNodes(draftId, sectionId, subSectionId, army.runPrefix);
    const renamed = `${army.runPrefix} lot renommé IA`;
    const body = { mode: "merge_existing", selected_root_node_ids: [nodes.merge, nodes.root],
      overrides: [{ node_id: nodes.merge, action: "merge", merge_into_item_id: sectionId, rename_to: renamed }] };
    type Applied = { created_count: number; merged_count: number; skipped_count: number; created_item_ids: string[]; merged_item_ids: string[] };
    const applied = await apiRequest<Envelope<Applied>>(browser, "POST", `/api/estimates/${versionId}/structure-drafts/${draftId}/apply`, body);
    const replay = await apiRequest<Envelope<unknown>>(browser, "POST", `/api/estimates/${versionId}/structure-drafts/${draftId}/apply`, body);
    const after = await readEstimate(browser, versionId);
    const [revisionAfter, draftStatus] = await querySql(`SELECT content_revision FROM public.estimate_versions WHERE id = '${versionId}'::uuid;
SELECT status FROM public.estimate_structure_drafts WHERE id = '${draftId}'::uuid;
`);
    const probes = {
      versionZeroGenerate: await apiRequest<Envelope<unknown>>(browser, "POST", `/api/estimates/${versionId}/version-zero-drafts`, { ai: { source: "fallback" } }),
      versionZeroMaterialize: await apiRequest<Envelope<unknown>>(browser, "POST",
        `/api/estimates/${versionId}/version-zero-drafts/${randomUUID()}/materialize`, {}),
    };
    const settled = await readEstimate(browser, versionId);
    const byId = new Map(after.items.map((item) => [item.id, item] as const));
    const parents = new Map<string | null, string>([[null, "root"], [sectionId, "lot"], [subSectionId, "sous-lot"]]);
    const section = (item: ArmyItem | undefined) => item ? [item.item_type, parents.get(item.parent_id) ?? item.parent_id, item.position, item.title, field(item, "source_provider"), field(item, "source_file_name"), num(item.line_total_ht_cents)] : null;
    const provenance = (item: ArmyItem | undefined) => {
      const meta = (item ? field(item, "source_metadata") : null) as { kind?: string; applications?: Array<Record<string, unknown>> } | null;
      return meta ? [meta.kind ?? null, ...(meta.applications ?? []).map((entry) => [entry.draft_id === draftId, entry.draft_node_id, entry.applied_action])] : null;
    };
    const createdIds = applied.body.data?.created_item_ids ?? [];
    const child = createdIds.map((id) => byId.get(id)).find((item) => item?.parent_id === subSectionId);
    const root = createdIds.map((id) => byId.get(id)).find((item) => item?.parent_id === null);
    const linesOf = (state: ArmyEstimate) => state.items.filter((item) => item.item_type === "line")
      .map((item) => [item.id, item.parent_id, item.position, ...v3LineInputs(item)]).sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    const totals = (state: ArmyEstimate) => [state.version.total_ht_cents, state.version.total_tax_cents, state.version.total_ttc_cents];
    const observed = {
      applied: [applied.status, applied.body.ok, applied.body.error?.code ?? null, applied.body.data?.created_count ?? null,
        applied.body.data?.merged_count ?? null, applied.body.data?.skipped_count ?? null, applied.body.data?.merged_item_ids ?? null],
      replay: [replay.status, replay.body.ok, replay.body.error?.code ?? null],
      draftStatus,
      merged: section(byId.get(sectionId)),
      mergedProvenance: provenance(byId.get(sectionId)),
      subMerged: section(byId.get(subSectionId)),
      subMergedProvenance: provenance(byId.get(subSectionId)),
      child: section(child),
      childProvenance: provenance(child),
      root: section(root),
      rootProvenance: provenance(root),
      itemCount: after.items.length - before.items.length,
      linesUnchanged: JSON.stringify(linesOf(after)) === JSON.stringify(linesOf(before)),
      totalsUnchanged: JSON.stringify(totals(after)) === JSON.stringify(totals(before)) && Number(before.version.total_ht_cents) > 0,
      revisionAdvanced: Number(revisionAfter) > Number(revisionBefore),
      versionZero: Object.fromEntries(Object.entries(probes).map(([name, response]) =>
        [name, [response.status, response.body.ok, response.body.error?.code ?? null]])),
      versionZeroUnchanged: settled.items.length === after.items.length && settled.version.updated_at === after.version.updated_at,
    };
    await recordEvidence(army, "io-p14", { versionId, draftId, nodes, observed, before: subtreeShape(before, sectionId),
      after: subtreeShape(after, sectionId) });
    const refused = [409, false, "ESTIMATE_ENGINE_UNAVAILABLE"];
    expect(observed).toEqual({
      applied: [201, true, null, 2, 2, 0, [sectionId, subSectionId]],
      replay: [409, false, "ESTIMATE_STRUCTURE_DRAFT_NOT_PENDING"],
      draftStatus: "applied",
      merged: ["section", "root", 1, renamed, "ai_structure", "Structure IA", null],
      mergedProvenance: ["ai_structure", [true, nodes.merge, "merge"]],
      // Fusionné sans renommage : titre et source d'origine (saisie du lot) gardés, provenance IA à la lecture.
      subMerged: ["section", "lot", 3, `${army.runPrefix} sous-lot`, "manual", "Structure IA", null],
      subMergedProvenance: ["ai_structure", [true, nodes.subMerge, "merge"]],
      // Après le coude (1) : lignes et sections partagent les positions d'un parent.
      child: ["section", "sous-lot", 2, `${army.runPrefix} réseau IA`, "ai_structure", "Structure IA", null],
      childProvenance: ["ai_structure", [true, nodes.child, "create"]],
      root: ["section", "root", 2, `${army.runPrefix} lot neuf IA`, "ai_structure", "Structure IA", null],
      rootProvenance: ["ai_structure", [true, nodes.root, "create"]],
      itemCount: 2,
      linesUnchanged: true,
      totalsUnchanged: true,
      revisionAdvanced: true,
      versionZero: { versionZeroGenerate: refused, versionZeroMaterialize: refused },
      versionZeroUnchanged: true,
    });
  });

// Règles 3 et 5 (P-12) : les refus SQL de M6 atteignent l'utilisateur par leur nom, avec la ligne nommée.
armyTest("IO09 a v3 refuses by name an inexact assembly and a template line with hours but no quantity, nothing written", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { projectId, anchorId, roleId } = await prepareV3Owner(ui, army, "refus");
    const robinet = `${army.runPrefix} robinet`;
    const assembly = await apiRequest<Envelope<{ assembly: { id: string; updated_at: string } }>>(browser, "POST", "/api/estimates/assemblies", {
      name: `${army.runPrefix} ouvrage inexact`, unit: "u",
      items: [{ title: robinet, unit: "u", default_quantity: 3, h_mo: 1, position: 1, cost_type: "labor", labor_role_id: roleId, k_mo: 1 }],
    });
    expect([assembly.status, assembly.body.ok]).toEqual([201, true]);
    const approval = await apiRequest(browser, "POST", "/api/estimates/assemblies/review", {
      validate: true, entries: [{ id: assembly.body.data.assembly.id, updated_at: assembly.body.data.assembly.updated_at,
        checks: { composition: true, prices: true, time: true } }],
    });
    expect(approval.status).toBe(200);
    const sansQuantite = `${army.runPrefix} sans quantité`;
    await retakeLease(browser, anchorId);
    const anchor = await readEstimate(browser, anchorId);
    const section = await apiRequest<Envelope<{ item: ArmyItem }>>(browser, "POST", `/api/estimates/${anchorId}/items`,
      { item_type: "section", position: 1, title: "Modèle refus" }, { "if-match": anchor.version.updated_at });
    expect([section.status, section.body.ok]).toEqual([201, true]);
    const current = await readEstimate(browser, anchorId);
    const line = await apiRequest<Envelope<{ item: ArmyItem }>>(browser, "POST", `/api/estimates/${anchorId}/items`,
      { item_type: "line", parent_id: section.body.data.item.id, position: 1, title: sansQuantite, description: "u",
        quantity: 0, unit_price_ht_cents: 1000, h_mo: 2, labor_role_id: roleId }, { "if-match": current.version.updated_at });
    expect([line.status, line.body.ok]).toEqual([201, true]);
    const template = await apiRequest<Envelope<{ template: { id: string } }>>(browser, "POST", "/api/estimates/templates",
      { source_version_id: anchorId, name: `${army.runPrefix} modèle sans quantité` });
    expect([template.status, template.body.ok]).toEqual([201, true]);
    const versionId = await blankV3(ui, army, projectId, "refus");
    await retakeLease(browser, versionId);
    const before = await readEstimate(browser, versionId);
    const insertedAssembly = await apiRequest<Envelope<unknown>>(browser, "POST",
      `/api/estimates/assemblies/${assembly.body.data.assembly.id}/insert`, { version_id: versionId }, await leaseSession(browser, versionId));
    const insertedTemplate = await apiRequest<Envelope<unknown>>(browser, "POST",
      `/api/estimates/templates/${template.body.data.template.id}/insert`, { version_id: versionId }, await leaseSession(browser, versionId));
    const after = await readEstimate(browser, versionId);
    const named = (response: typeof insertedAssembly, title: string) =>
      [response.status, response.body.ok, response.body.error?.code ?? null, (response.body.error?.message ?? "").includes(title)];
    const observed = {
      assembly: named(insertedAssembly, robinet),
      template: named(insertedTemplate, sansQuantite),
      unchanged: after.items.length === before.items.length && after.version.updated_at === before.version.updated_at,
    };
    await recordEvidence(army, "io-named-refusals", { versionId, observed,
      bodies: { assembly: insertedAssembly.body, template: insertedTemplate.body } });
    expect(observed).toEqual({
      assembly: [400, false, "ESTIMATE_V3_ASSEMBLY_HOURS_PER_UNIT_INEXACT", true],
      template: [400, false, "ESTIMATE_V3_TEMPLATE_HOURS_WITHOUT_QUANTITY", true],
      unchanged: true,
    });
  });

// ---------------------------------------------------------------------------------------------------------------
// Sous-lot 2.8b (docs/testing/estimate-engine-v3-2.8b.md) : copies vers une v3. Défaillances observables, écrites
// avant le code :
//  C1  Le DPGF lié importé dans un brouillon v3 existant est refusé (insertion directe, 400 générique du garde SQL).
//  C2  Une fois ouvert, il serait normalisé en v1 (unité dans `description`, statut chiffré) ou aux coefficients de la
//      politique au lieu de ceux du brouillon ; provenance perdue.
//  C3  Dupliquer une section d'une v3 (sur place ou vers une autre v3) est refusé (409 moteur indisponible).
//  C4  Une copie perd `unit_code`, le statut ou les h/u, multiplie les heures par Q deux fois, ou écrit en plusieurs
//      lots (écriture partielle).
//  C5  Une section v1 entre dans une v3 sans conversion P-12 ni rapport ; une section v3 entre dans une v1 (D-e).
//  C6  La conversion ligne ↔ section reste proposée sur une v3, puis échoue par un message générique (D-b). Ouverte
//      par le lot 3.2 (entrée 1) : voir IO12.
//  C7  Une copie v1 → v1 change de montants.

/** A linked DPGF of the owned affaire (A5): an import and its mapped rows, as the import mapping stores them. */
async function seedLinkedDpgf(owner: V3Owner, projectId: string, filename: string, rows: ReadonlyArray<Record<string, unknown>>) {
  if (!UUID.test(projectId) || !/^ARMY-[A-Za-z0-9 .-]{1,120}\.xlsx$/.test(filename)) throw new Error("Invalid linked DPGF fixture input.");
  const importId = randomUUID();
  const payloads = rows.map((row, index) => `'${JSON.stringify({ row_index: index + 1, ...row }).replaceAll("'", "''")}'::jsonb`);
  const output = await querySql(`BEGIN;
INSERT INTO public.dpgf_imports (id, tenant_id, user_id, filename, source_format, status, row_count, parse_mode, project_id)
SELECT '${importId}'::uuid, p.tenant_id, p.user_id, '${filename}', 'xlsx', 'completed', ${rows.length}, 'server', p.id
FROM public.estimate_projects p WHERE p.id = '${projectId}' AND p.tenant_id = '${owner.tenantId}' AND p.user_id = '${owner.userId}';
INSERT INTO public.dpgf_rows_mapped (tenant_id, import_id, payload, status, created_at)
SELECT '${owner.tenantId}'::uuid, '${importId}'::uuid, r.payload, 'mapped', now() + r.ord * interval '1 millisecond'
FROM unnest(ARRAY[${payloads.join(", ")}]) WITH ORDINALITY AS r(payload, ord)
WHERE EXISTS (SELECT 1 FROM public.dpgf_imports i WHERE i.id = '${importId}'::uuid);
COMMIT;
SELECT count(*) FROM public.dpgf_rows_mapped WHERE import_id = '${importId}';
`);
  if (output.at(-1) !== String(rows.length)) throw new Error("The linked DPGF fixture was not persisted.");
  return importId;
}

/** Revue 2.8b (F4) : la provenance stockée des enfants d'une section, par position (SQL : la lecture de l'API la résume). */
async function storedSourceMetadata(parentId: string) {
  if (!UUID.test(parentId)) throw new Error("Invalid section identity.");
  return querySql(`SELECT concat_ws('|', coalesce(source_metadata->>'import_id', '-'), coalesce(source_metadata->>'row_index', '-'),
  source_metadata ? 'mapped_row_id', coalesce(source_metadata->'_timax_provenance'->>'sourceDocumentId', '-'))
FROM public.estimate_items WHERE parent_id = '${parentId}'::uuid AND item_type = 'line' ORDER BY position;
`);
}

/**
 * Revue 2.8b (F4) : une provenance PDF (`_timax_provenance`, `sourceDocumentId`) posée en SQL sur une ligne v3, sous
 * le contrat d'écrivain de sa version (seule colonne changée, aucun montant), comme l'import de l'affaire l'écrit.
 */
async function seedV3LineProvenance(versionId: string, title: string, documentId: string) {
  if (!UUID.test(versionId) || !UUID.test(documentId) || !/^[A-Za-z0-9 .-]{1,160}$/.test(title)) throw new Error("Invalid provenance input.");
  const output = await querySql(`BEGIN;
SELECT set_config('miaouffrage.estimate_v3_writer', '${versionId}', true);
UPDATE public.estimate_items SET source_metadata = jsonb_build_object('import_id', '${documentId}',
  '_timax_provenance', jsonb_build_object('sourceDocumentId', '${documentId}', 'page', 3))
WHERE version_id = '${versionId}'::uuid AND title = '${title}' AND item_type = 'line';
COMMIT;
SELECT count(*) FROM public.estimate_items WHERE version_id = '${versionId}'::uuid AND source_metadata ? '_timax_provenance';
`);
  if (output.at(-1) !== "1") throw new Error("The v3 line provenance was not persisted.");
}

async function storedTotalHtCents(versionId: string) {
  if (!UUID.test(versionId)) throw new Error("Invalid version identity.");
  const [total] = await querySql(`SELECT total_ht_cents FROM public.estimate_versions WHERE id = '${versionId}';\n`);
  return Number(total);
}

armyTest("IO10 the linked DPGF imported into a v3 draft keeps units and statuses, prices at the draft coefficients, keeps provenance", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { owner, projectId } = await prepareV3Owner(ui, army, "dpgf-lie");
    const filename = `${army.runPrefix}-dpgf-lie.xlsx`;
    const versionId = await blankV3(ui, army, projectId, "dpgf-lie");
    // The draft's own coefficients (1,25 / 1,15), not the policy's (1,30 / 1,20), price the imported lines.
    await saveSettings(browser, army, versionId, "dpgf-lie", { sale_coefficient_fo: 1.25, sale_coefficient_mo: 1.15 });
    const before = await readEstimate(browser, versionId);
    const importId = await seedLinkedDpgf(owner, projectId, filename, [
      { designation: `${army.runPrefix} tube`, unit: "ml", quantity: "10", unit_price_ht: "12,00" },
      // Revue Codex de la PR #59 (G1) : une ligne issue d'un tableau PDF porte sa page dans `raw_row._timax_provenance`
      // (import tabulaire PDF) ; une ligne de classeur n'a pas de page.
      { designation: `${army.runPrefix} collier`, unit: "u", quantity: "3", unit_price_ht: "4,00",
        raw_row: { _timax_provenance: { source_page: 7, table_index: 0, source_file_name: null, source_document_id: null } } },
      { designation: `${army.runPrefix} provision`, unit: "PM", quantity: "1" },
      { designation: `${army.runPrefix} hors lot`, unit: "HL", quantity: "1" },
    ]);
    // The editor's own action (toolbar « Importer le DPGF source »), as a user reaches it on a v3 draft.
    const released = await apiRequest(browser, "DELETE", `/api/estimates/${versionId}/lock`);
    expect(released.status).toBe(200);
    await app.open(`/dashboard/estimates/${versionId}/edit`);
    await expect(screen.getByRole("grid", "Lignes de devis", { exact: true })).toBeVisible({ timeout: 60_000 });
    const firstSectionId = before.items.find((item) => item.item_type === "section" && item.parent_id === null)!.id;
    await expect(browser.locator(`[data-estimate-item-id="${firstSectionId}"] [data-testid="estimate-section-title-input"]`))
      .toBeEnabled({ timeout: 150_000 });
    await screen.getByTestId("estimate-page-toolbar-more-actions-button").tap();
    const importButton = screen.getByTestId("estimate-page-toolbar-import-dpgf-source-button");
    await expect(importButton).toBeEnabled({ timeout: 30_000 });
    await importButton.tap();
    const summary = screen.getByText("4 lignes importées depuis le DPGF source.", { exact: true }).first();
    await expect(summary).toBeVisible({ timeout: 60_000 });
    const after = await readEstimate(browser, versionId);
    const section = after.items.find((item) => item.item_type === "section" && field(item, "source_provider") === "dpgf");
    await recordEvidence(army, "io-linked-dpgf", { versionId, summary: await summary.textContent(), sectionId: section?.id ?? null });
    const lines = section ? subtreeLines(after, section.id) : [];
    const observed = {
      engine: after.version.calc_engine_version,
      coefficients: [num(field(after.version, "sale_coefficient_fo")), num(field(after.version, "sale_coefficient_mo"))],
      lines: lines.map((line) => [line.title, field(line, "unit_code"), field(line, "pricing_status"), num(field(line, "h_mo_per_unit")),
        num(line.line_total_ht_cents)]),
      pricedPu: lines.filter((line) => field(line, "pricing_status") === "priced").map((line) => num(field(line, "pu_ht_cents"))),
      provenance: lines.map((line) => [field(line, "source_provider"), field(line, "source_file_name"), field(line, "source_page")]),
      sectionProvenance: section ? [field(section, "source_provider"), field(section, "source_file_name")] : null,
      // Revue 2.8b (F4) : la provenance de la ligne mappée (import, ligne, `mapped_row_id`) suit la ligne.
      metadata: section ? await storedSourceMetadata(section.id) : null,
      previousItemsKept: before.items.every((item) => after.items.some((next) => next.id === item.id && next.title === item.title)),
      apiTotal: num(after.version.total_ht_cents),
      sqlTotal: await storedTotalHtCents(versionId),
    };
    await recordEvidence(army, "io-linked-dpgf-observed", { versionId, observed });
    // 12,00 € × provision 1,01 × FO 1,25 = 15,15 € × 10 ml ; 4,00 € × 1,01 × 1,25 = 5,05 € × 3 u ; PM and HL at 0 € :
    // 166,65 € HT.
    expect(observed).toEqual({
      engine: 3,
      coefficients: [1.25, 1.15],
      lines: [
        [`${army.runPrefix} tube`, "ml", "priced", null, 15300],
        [`${army.runPrefix} collier`, "u", "priced", null, 1530],
        [`${army.runPrefix} provision`, null, "for_memory", null, 0],
        [`${army.runPrefix} hors lot`, null, "out_of_scope", null, 0],
      ],
      pricedPu: [1530, 510],
      // G1 : la page du document source (`line.sourcePage`, comme le sérialiseur commun), jamais le numéro de ligne.
      provenance: [null, 7, null, null].map((page) => ["dpgf", filename, page]),
      sectionProvenance: ["dpgf", filename],
      metadata: [1, 2, 3, 4].map((row) => `${importId}|${row}|t|-`),
      previousItemsKept: true,
      apiTotal: 16830,
      sqlTotal: 16830,
    });
  });

/** v3 lines written by the batch writer under the first section: tube, PM provision and a sub-section with a coude. */
async function seedV3Section(browser: Browser, army: ArmyState, versionId: string, roleId: string) {
  const state = await readEstimate(browser, versionId);
  const sectionId = state.items.find((item) => item.item_type === "section" && item.parent_id === null)!.id;
  const line = (title: string, parentId: string, position: number, input: Record<string, unknown>) => ({ op: "create", data: {
    item_type: "line", parent_id: parentId, position, title, tax_rate_bp: 2000, k_fo: 1, h_mo_majoration: 1, k_mo: 1, ...input } });
  const first = await apiRequest<Envelope<{ committed: boolean; results: Array<{ data: { item: ArmyItem } }> }>>(browser, "POST",
    `/api/estimates/${versionId}/batch`, { operation_key: randomUUID(), operations: [
      line(`${army.runPrefix} tube`, sectionId, 1,
        { quantity: 10, unit_price_ht_cents: 1000, unit_code: "ml", pricing_status: "priced", h_mo_per_unit: 0.5, labor_role_id: roleId }),
      line(`${army.runPrefix} provision`, sectionId, 2, { quantity: 1, unit_price_ht_cents: 0, unit_code: null, pricing_status: "for_memory" }),
      { op: "create", data: { item_type: "section", parent_id: sectionId, position: 3, title: `${army.runPrefix} sous-lot` } },
    ] }, { "if-match": state.version.updated_at });
  expect([first.status, first.body.ok, first.body.data?.committed]).toEqual([200, true, true]);
  const subSection = first.body.data.results[2]!.data.item.id;
  const current = await readEstimate(browser, versionId);
  const second = await apiRequest<Envelope<{ committed: boolean }>>(browser, "POST", `/api/estimates/${versionId}/batch`,
    { operation_key: randomUUID(), operations: [line(`${army.runPrefix} coude`, subSection, 1,
      { quantity: 4, unit_price_ht_cents: 250, unit_code: "u", pricing_status: "priced", h_mo_per_unit: 0.25, labor_role_id: roleId })] },
    { "if-match": current.version.updated_at });
  expect([second.status, second.body.ok, second.body.data?.committed]).toEqual([200, true, true]);
  return sectionId;
}

/** The subtree of a section in order: [depth, type, title or v3 inputs and amounts], titles of the root excepted. */
function subtreeShape(state: ArmyEstimate, rootId: string) {
  const rows: unknown[] = [];
  const visit = (parentId: string, depth: number) => {
    for (const item of state.items.filter((entry) => entry.parent_id === parentId).sort((a, b) => a.position - b.position)) {
      rows.push(item.item_type === "line" ? [depth, ...v3LineInputs(item)] : [depth, "section", item.title]);
      if (item.item_type === "section") visit(item.id, depth + 1);
    }
  };
  visit(rootId, 1);
  return rows;
}

armyTest("IO11 a v3 section is duplicated in place and to another v3 with the same inputs and amounts; a v1 copy keeps its amounts", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { projectId, anchorId, roleId } = await prepareV3Owner(ui, army, "duplication");
    const versionId = await blankV3(ui, army, projectId, "duplication", 2);
    const sectionId = await seedV3Section(browser, army, versionId, roleId);
    const documentId = randomUUID();
    await seedV3LineProvenance(versionId, `${army.runPrefix} tube`, documentId);
    const source = await readEstimate(browser, versionId);
    const sourceShape = subtreeShape(source, sectionId);
    type Duplicated = { duplicated_section_id: string; copied_item_count: number; converted_lines?: CopyReport[] };

    // In place through the editor's section menu (« Dupliquer la section »), as a user reaches it.
    const released = await apiRequest(browser, "DELETE", `/api/estimates/${versionId}/lock`);
    expect(released.status).toBe(200);
    await app.open(`/dashboard/estimates/${versionId}/edit`);
    await expect(screen.getByRole("grid", "Lignes de devis", { exact: true })).toBeVisible({ timeout: 60_000 });
    await expect(browser.locator(`[data-estimate-item-id="${sectionId}"] [data-testid="estimate-section-title-input"]`))
      .toBeEnabled({ timeout: 150_000 });
    await browser.evaluate((id) => {
      const row = document.querySelector(`[data-estimate-item-id="${id}"]`);
      if (!(row instanceof HTMLElement)) throw new Error("Section row missing.");
      const box = row.getBoundingClientRect();
      row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: box.left + 40, clientY: box.top + 10 }));
      return true;
    }, sectionId);
    const duplicateButton = browser.locator('[data-testid="estimate-section-context-duplicate-button"]');
    await expect(duplicateButton).toBeEnabled();
    await duplicateButton.click();
    const copyTitle = "duplication lot (copie)";
    await expect.poll(async () => (await readEstimate(browser, versionId)).items.some((item) => item.title === copyTitle),
      { timeout: 60_000, intervals: [500] }).toBe(true);
    const afterInPlace = await readEstimate(browser, versionId);
    const copyId = afterInPlace.items.find((item) => item.title === copyTitle)!.id;
    await recordEvidence(army, "io-duplicate-in-place", { versionId, copyId, items: afterInPlace.items.length });

    const otherId = await blankV3(ui, army, projectId, "duplication-b", 2);
    await retakeLease(browser, otherId);
    const toOther = await apiRequest<Envelope<Duplicated>>(browser, "POST",
      `/api/estimates/${versionId}/sections/${sectionId}/duplicate`, { target_version_id: otherId }, await leaseSession(browser, otherId));
    await recordEvidence(army, "io-duplicate-to-v3", { otherId, status: toOther.status, body: toOther.body });
    expect([toOther.status, toOther.body.ok, toOther.body.error?.code ?? null]).toEqual([201, true, null]);
    const other = await readEstimate(browser, otherId);

    const observed = {
      inPlace: {
        title: afterInPlace.items.find((item) => item.id === copyId)?.title ?? null,
        shape: subtreeShape(afterInPlace, copyId),
        count: 1 + subtreeShape(afterInPlace, copyId).length,
        sourceUnchanged: JSON.stringify(subtreeShape(afterInPlace, sectionId)) === JSON.stringify(sourceShape),
        total: num(afterInPlace.version.total_ht_cents),
        sqlTotal: await storedTotalHtCents(versionId),
      },
      toOther: { shape: subtreeShape(other, toOther.body.data.duplicated_section_id), total: num(other.version.total_ht_cents),
        count: toOther.body.data.copied_item_count, converted: toOther.body.data.converted_lines ?? null },
      // Revue 2.8b (F4) : la provenance PDF du tube (`_timax_provenance.sourceDocumentId`) suit les deux copies.
      provenance: { inPlace: await storedSourceMetadata(copyId), toOther: await storedSourceMetadata(toOther.body.data.duplicated_section_id) },
    };
    await recordEvidence(army, "io-duplicate-observed", { versionId, otherId, sourceShape, sourceTotal: source.version.total_ht_cents, observed });
    const sourceTotal = num(source.version.total_ht_cents)!;
    expect(observed).toEqual({
      inPlace: { title: `duplication lot (copie)`, shape: sourceShape, count: 5, sourceUnchanged: true,
        total: sourceTotal * 2, sqlTotal: sourceTotal * 2 },
      toOther: { shape: sourceShape, total: sourceTotal, count: 5, converted: [] },
      provenance: { inPlace: [`${documentId}|-|f|${documentId}`, "-|-|f|-"],
        toOther: [`${documentId}|-|f|${documentId}`, "-|-|f|-"] },
    });
    // Tube: 10,00 € × 1,01 × 1,30 + 0,5 h/u × 40 €/h × 1,20 = 37,26 € × 10 ml ; coude: 2,50 € × 1,01 × 1,30 + 0,25 × 40 × 1,20
    // = 15,315 €, soit 15,32 € × 4 u (K FO 1,02 des lignes sans type, TI-534).
    expect(sourceTotal).toBe(37_260 + 6_128);

    // C7 guard (green before): a v1 section duplicated in place keeps its amounts.
    const v1SectionId = await anchorV1Section(browser, army, anchorId, roleId, `${army.runPrefix} lot v1`);
    const anchorBefore = await readEstimate(browser, anchorId);
    const v1Copy = await apiRequest<Envelope<Duplicated>>(browser, "POST", `/api/estimates/${anchorId}/sections/${v1SectionId}/duplicate`, {});
    expect([v1Copy.status, v1Copy.body.ok]).toEqual([201, true]);
    const anchorAfter = await readEstimate(browser, anchorId);
    const v1Amounts = (state: ArmyEstimate, id: string) => subtreeLines(state, id).map((line) =>
      [line.title, num(line.quantity), num(line.unit_price_ht_cents), num(line.h_mo), num(field(line, "pu_ht_cents")), num(line.line_total_ht_cents)]);
    const v1Observed = {
      copy: v1Amounts(anchorAfter, v1Copy.body.data.duplicated_section_id),
      total: Number(anchorAfter.version.total_ht_cents) - Number(anchorBefore.version.total_ht_cents),
      converted: v1Copy.body.data.converted_lines ?? [],
    };
    await recordEvidence(army, "io-duplicate-v1-guard", { anchorId, v1Observed });
    expect(v1Observed).toEqual({
      copy: v1Amounts(anchorBefore, v1SectionId),
      total: v1Amounts(anchorBefore, v1SectionId).reduce((sum, line) => sum + Number(line[5]), 0),
      converted: [],
    });
  });

// Lot 3.2, entrée 1 (D-b) : la conversion ligne ↔ section d'une v3 passe par un lot de l'écrivain v3 qui supprime puis
// recrée l'élément à la même place. Défaillances observables, écrites avant le code :
//  K1  « Convertir en section » et « Convertir en ligne » restent désactivés sur une v3, avec le motif « supprimez
//      l'élément puis recréez-le ».
//  K2  Une ligne devenue section garde son montant dans les totaux, l'élément converti change de place, ou une sélection
//      de lignes part en plusieurs lots.
//  K3  Une section devenue ligne n'est pas une fourniture seule à Q 1 et PR FO 0, sans unité.
//  K4  La route directe `PATCH /items` convertit une v3 sans recalcul (elle doit refuser par son nom, rien d'écrit).
armyTest("IO12 line ↔ section conversion on a v3 runs as one batch in place with totals recomputed; the direct route still refuses by name", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { projectId, roleId } = await prepareV3Owner(ui, army, "conversion");
    const versionId = await blankV3(ui, army, projectId, "conversion", 2);
    const sectionId = await seedV3Section(browser, army, versionId, roleId);
    let state = await readEstimate(browser, versionId);
    const empty = await apiRequest<Envelope<{ item: ArmyItem }>>(browser, "POST", `/api/estimates/${versionId}/items`,
      { item_type: "section", parent_id: sectionId, position: 4, title: `${army.runPrefix} vide`, aid: "LOT.VID.01" },
      { "if-match": state.version.updated_at });
    expect([empty.status, empty.body.ok]).toEqual([201, true]);
    state = await readEstimate(browser, versionId);
    const byTitle = (estimate: ArmyEstimate, title: string) => estimate.items.find((item) => item.title === `${army.runPrefix} ${title}`)!;
    const tube = byTitle(state, "tube");
    const provision = byTitle(state, "provision");
    const coude = byTitle(state, "coude");
    const kept = ["sous-lot", "coude"].map((title) => byTitle(state, title));
    // K4: the direct route still refuses both conversions by name, before any write.
    const probes = {
      lineToSection: await apiRequest<Envelope<unknown>>(browser, "PATCH", `/api/estimates/${versionId}/items`,
        { id: tube.id, item_type: "section" }, { "if-match": state.version.updated_at }),
      sectionToLine: await apiRequest<Envelope<unknown>>(browser, "PATCH", `/api/estimates/${versionId}/items`,
        { id: empty.body.data.item.id, item_type: "line" }, { "if-match": state.version.updated_at }),
    };
    const afterProbes = await readEstimate(browser, versionId);

    const released = await apiRequest(browser, "DELETE", `/api/estimates/${versionId}/lock`);
    expect(released.status).toBe(200);
    await app.open(`/dashboard/estimates/${versionId}/edit`);
    await expect(screen.getByRole("grid", "Lignes de devis", { exact: true })).toBeVisible({ timeout: 60_000 });
    const sectionTitle = browser.locator(`[data-estimate-item-id="${sectionId}"] [data-testid="estimate-section-title-input"]`);
    await expect(sectionTitle).toBeEnabled({ timeout: 150_000 });
    const waitState = async (done: (estimate: ArmyEstimate) => boolean) => {
      let latest = state;
      await expect.poll(async () => done(latest = await readEstimate(browser, versionId)), { timeout: 60_000 }).toBe(true);
      return latest;
    };
    const openSectionMenu = async (id: string) => {
      await browser.evaluate((rowId) => {
        const row = document.querySelector(`[data-estimate-item-id="${rowId}"]`);
        if (!(row instanceof HTMLElement)) throw new Error("Section row missing.");
        const box = row.getBoundingClientRect();
        row.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: box.left + 40, clientY: box.top + 10 }));
        return true;
      }, id);
      const convert = browser.locator('[data-testid="estimate-section-context-convert-to-line-button"]');
      await expect(convert).toBeVisible();
      return convert;
    };
    // Every batch the editor sends from here on, by its operations.
    const batches: string[][] = [];
    await browser.route(`**/api/estimates/${versionId}/batch`, async (route) => {
      if (route.request.method === "POST") {
        const body = JSON.parse(route.request.postData ?? "{}") as { operations?: Array<{ op: string }> };
        batches.push(body.operations?.map((operation) => operation.op) ?? []);
      }
      await route.fallback();
    });

    // K1, K2: the selected lines become empty sections at their places, through one batch.
    for (const title of ["tube", "provision"]) {
      await screen.getByLabel(`Sélectionner la ligne ${army.runPrefix} ${title}`, { exact: true }).check();
    }
    await screen.getByRole("button", `Plus d'actions pour ${army.runPrefix} tube`, { exact: true }).tap();
    const lineConvert = screen.getByRole("menuitem", "Convertir en section", { exact: true });
    await expect(lineConvert).toBeEnabled();
    await lineConvert.tap();
    const toSection = screen.getByRole("alertdialog", "Convertir 2 lignes sélectionnées en sections ?", { exact: true });
    await expect(toSection.getByText("Chaque ligne est recréée en section vide à sa place : prix, quantité, unité, statut et heures " +
      "ne sont pas gardés, ni ce qui est rattaché à la ligne (métré, justificatifs, détail d’import).", { exact: true })).toBeVisible();
    await toSection.getByRole("button", "Convertir", { exact: true }).tap();
    await expect(toSection).toBeHidden();
    const afterLine = await waitState((estimate) => !estimate.items.some((item) => item.id === tube.id || item.id === provision.id));
    const tubeSection = afterLine.items.find((item) => item.parent_id === sectionId && item.position === 1)!;
    const provisionSection = afterLine.items.find((item) => item.parent_id === sectionId && item.position === 2)!;
    await expect(browser.locator(`[data-estimate-item-id="${tubeSection.id}"] [data-testid="estimate-section-title-input"]`))
      .toHaveValue(`${army.runPrefix} tube`, { timeout: 30_000 });

    // A section with children still cannot become a line (v1 rule).
    const parentConvert = await openSectionMenu(sectionId);
    const parentMenu = { disabled: await parentConvert.isDisabled(), reason: await parentConvert.getAttribute("title") };
    await browser.keyboard.press("Escape");

    // K1, K3: the empty section's menu converts it into a line at its place.
    const sectionConvert = await openSectionMenu(empty.body.data.item.id);
    await expect(sectionConvert).toBeEnabled();
    await sectionConvert.tap();
    const toLine = screen.getByRole("alertdialog", "Convertir cette section en ligne ?", { exact: true });
    await expect(toLine.getByText("La section est recréée en ligne à sa place, en fourniture seule, à Q 1 et PR FO 0, sans " +
      "unité : saisissez-la avant le gel. Ce qui est rattaché à la section n’est pas gardé.", { exact: true })).toBeVisible();
    await toLine.getByRole("button", "Convertir", { exact: true }).tap();
    await expect(toLine).toBeHidden();
    const final = await waitState((estimate) => !estimate.items.some((item) => item.id === empty.body.data.item.id));
    const emptyLine = final.items.find((item) => item.parent_id === sectionId && item.position === 4)!;
    await expect(screen.getByRole("button", `Plus d'actions pour ${army.runPrefix} vide`, { exact: true })).toBeVisible({ timeout: 30_000 });

    const observed = {
      responses: Object.fromEntries(Object.entries(probes).map(([name, response]) =>
        [name, [response.status, response.body.ok, response.body.error?.code ?? null]])),
      directUnchanged: afterProbes.version.updated_at === state.version.updated_at && afterProbes.items.length === state.items.length &&
        afterProbes.items.every((item) => state.items.some((previous) => previous.id === item.id && previous.item_type === item.item_type)),
      totalsBefore: [Number(state.version.total_ht_cents), Number(tube.line_total_ht_cents) + Number(coude.line_total_ht_cents)],
      lineToSection: {
        type: tubeSection.item_type, title: tubeSection.title, newId: tubeSection.id !== tube.id,
        children: afterLine.items.filter((item) => item.parent_id === tubeSection.id).length,
        amounts: [tubeSection.quantity, tubeSection.unit_price_ht_cents, tubeSection.line_total_ht_cents, field(tubeSection, "unit_code")],
        totalHt: Number(afterLine.version.total_ht_cents),
      },
      provisionSection: [provisionSection.item_type, provisionSection.title, provisionSection.id !== provision.id],
      batches,
      parentMenu,
      sectionToLine: {
        type: emptyLine.item_type, title: emptyLine.title, aid: field(emptyLine, "aid"), newId: emptyLine.id !== empty.body.data.item.id,
        inputs: [num(emptyLine.quantity), num(emptyLine.unit_price_ht_cents), field(emptyLine, "unit_code"),
          field(emptyLine, "pricing_status"), field(emptyLine, "line_nature"), num(field(emptyLine, "h_mo_per_unit") ?? 0)],
        net: num(emptyLine.line_total_ht_cents),
      },
      // The rest of the version keeps its ids, places and amounts; the footer is the sum of the stored lines.
      kept: kept.map((item) => final.items.some((after) => after.id === item.id && after.parent_id === item.parent_id &&
        after.position === item.position && after.line_total_ht_cents === item.line_total_ht_cents)),
      totalHt: [Number(final.version.total_ht_cents), final.items.filter((item) => item.item_type === "line")
        .reduce((sum, item) => sum + Number(item.line_total_ht_cents ?? 0), 0)],
    };
    await recordEvidence(army, "io-conversion-batch", { versionId, observed });
    const refused = [409, false, "ESTIMATE_V3_ITEM_CONVERSION_UNAVAILABLE"];
    const coudeNet = Number(coude.line_total_ht_cents);
    expect(observed).toEqual({
      responses: { lineToSection: refused, sectionToLine: refused },
      directUnchanged: true,
      totalsBefore: [observed.totalsBefore[1], observed.totalsBefore[1]],
      lineToSection: { type: "section", title: `${army.runPrefix} tube`, newId: true, children: 0,
        amounts: [null, null, null, null], totalHt: coudeNet },
      provisionSection: ["section", `${army.runPrefix} provision`, true],
      batches: [["delete", "create", "delete", "create"], ["delete", "create"]],
      parentMenu: { disabled: true, reason: "Conversion impossible: la section contient des enfants." },
      sectionToLine: { type: "line", title: `${army.runPrefix} vide`, aid: "LOT.VID.01", newId: true,
        inputs: [1, 0, null, "priced", "supply_only", 0], net: 0 },
      kept: [true, true],
      totalHt: [coudeNet, coudeNet],
    });
    expect(coudeNet).toBeGreaterThan(0);
  });

/**
 * A v1 section of `count` lines written in SQL on the anchor (a v1: no v3 writer guard), for the batch limit. Line
 * titles are `titleLength` characters long (the writer accepts 500); the v1 writers never bounded them. With
 * `provenance`, each line carries the source_metadata of an imported workbook row (import, mapping, mapped row, OPTIMA
 * structure), as the affaire import writes it: the copy carries it to the v3 (F2), and the receipt must not echo it.
 * Descriptions are `descriptionLength` characters long (`u`, a unit, by default; longer, no unit).
 */
async function seedLargeV1Section(owner: V3Owner, anchorId: string, count: number, position: number, titleLength = 55,
  provenance = false, descriptionLength = 1) {
  if (!UUID.test(anchorId) || !Number.isSafeInteger(count) || count < 1 || count > 5000 || !Number.isSafeInteger(position) ||
    !Number.isSafeInteger(titleLength) || titleLength < 55 || titleLength > 1000 || !Number.isSafeInteger(descriptionLength) ||
    descriptionLength < 1 || descriptionLength > 2000) throw new Error("Invalid large section input.");
  const sectionId = randomUUID();
  const output = await querySql(`BEGIN;
INSERT INTO public.estimate_items (id, tenant_id, version_id, item_type, position, title)
SELECT '${sectionId}'::uuid, v.tenant_id, v.id, 'section', ${position}, 'Lot volumineux ${count}'
FROM public.estimate_versions v WHERE v.id = '${anchorId}'::uuid AND v.tenant_id = '${owner.tenantId}'::uuid;
INSERT INTO public.estimate_items (tenant_id, version_id, parent_id, item_type, position, title, description,
  quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, h_mo_majoration, k_mo,
  pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents, source_metadata)
SELECT v.tenant_id, v.id, '${sectionId}'::uuid, 'line', g,
  rpad('Fourniture et pose de canalisation PVC 110 mm, ligne ' || g || ' ', ${titleLength}, 'x'), rpad('u', ${descriptionLength}, 'd'), 1, 100, 2000, 1, 0, 1, 1, 130, 130, 26, 156,
  ${provenance ? `jsonb_build_object('import_id', '${randomUUID()}', 'mapping_id', '${randomUUID()}', 'mapped_row_id', gen_random_uuid(),
    'row_index', g, 'notes', null, 'sheet_name', 'PLOMBERIE', 'source_row_number', g + 12, 'bold_columns', '[]'::jsonb,
    'merged_columns', '[]'::jsonb, 'outline_level', null, '_timax_structure', jsonb_build_object('sheet_name', 'PLOMBERIE',
      'source_row_number', g + 12, 'bold_columns', '[]'::jsonb, 'merged_columns', '[]'::jsonb, 'outline_level', null,
      'column_order', '["N°","Désignation","Uté","Qté","PR Fourniture unitaire"]'::jsonb))` : "'{}'::jsonb"}
FROM public.estimate_versions v CROSS JOIN generate_series(1, ${count}) AS g
WHERE v.id = '${anchorId}'::uuid AND EXISTS (SELECT 1 FROM public.estimate_items s WHERE s.id = '${sectionId}'::uuid);
COMMIT;
SELECT count(*) FROM public.estimate_items WHERE parent_id = '${sectionId}'::uuid;
`);
  if (output.at(-1) !== String(count)) throw new Error("The large v1 section was not persisted.");
  return sectionId;
}

/**
 * Lot 3.1: a v1 section of the anchor with one direct line and a sub-section of two lines, written in SQL like
 * seedLargeV1Section. The copy reads only the selected subtrees of the source.
 */
async function seedNestedV1Section(owner: V3Owner, anchorId: string, position: number) {
  if (!UUID.test(anchorId) || !Number.isSafeInteger(position)) throw new Error("Invalid nested section input.");
  const rootId = randomUUID();
  const childId = randomUUID();
  const line = (parentId: string, linePosition: number, title: string) => `SELECT v.tenant_id, v.id, '${parentId}'::uuid, 'line'::public.estimate_item_type,
  ${linePosition}, '${title}', 'u', 1, 100, 2000, 1, 0, 1, 1, 130, 130, 26, 156
FROM public.estimate_versions v WHERE v.id = '${anchorId}'::uuid`;
  const output = await querySql(`BEGIN;
INSERT INTO public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title)
SELECT '${rootId}'::uuid, v.tenant_id, v.id, NULL, 'section', ${position}, 'Lot imbriqué'
FROM public.estimate_versions v WHERE v.id = '${anchorId}'::uuid AND v.tenant_id = '${owner.tenantId}'::uuid;
INSERT INTO public.estimate_items (id, tenant_id, version_id, parent_id, item_type, position, title)
SELECT '${childId}'::uuid, v.tenant_id, v.id, '${rootId}'::uuid, 'section', 2, 'Sous-lot imbriqué'
FROM public.estimate_versions v WHERE v.id = '${anchorId}'::uuid;
INSERT INTO public.estimate_items (tenant_id, version_id, parent_id, item_type, position, title, description,
  quantity, unit_price_ht_cents, tax_rate_bp, k_fo, h_mo, h_mo_majoration, k_mo,
  pu_ht_cents, line_total_ht_cents, line_tax_cents, line_total_ttc_cents)
${line(rootId, 1, "Ligne directe")}
UNION ALL ${line(childId, 1, "Ligne imbriquée a")}
UNION ALL ${line(childId, 2, "Ligne imbriquée b")};
COMMIT;
SELECT count(*) FROM public.estimate_items WHERE parent_id IN ('${rootId}'::uuid, '${childId}'::uuid);
`);
  if (output.at(-1) !== "4") throw new Error("The nested v1 section was not persisted.");
  return { rootId, childId };
}

/**
 * Lot 3.1: as stored after a copy, the content revision of the version, the item audit rows of the copied section and
 * its lines, and how many copied lines carry exactly the source_metadata of their source line (same position; the writer
 * trims the titles).
 */
async function storedCopyEffects(versionId: string, copiedSectionId: string, sourceSectionId: string) {
  if (![versionId, copiedSectionId, sourceSectionId].every((id) => UUID.test(id))) throw new Error("Invalid copy identity.");
  const [revision, itemAudits, provenanceExact] = await querySql(`SELECT content_revision FROM public.estimate_versions WHERE id = '${versionId}'::uuid;
SELECT count(*) FROM public.audit_logs a JOIN public.estimate_items i ON i.id = a.record_id
WHERE a.table_name = 'estimate_items' AND a.action = 'INSERT' AND (i.id = '${copiedSectionId}'::uuid OR i.parent_id = '${copiedSectionId}'::uuid);
SELECT count(*) FROM public.estimate_items c JOIN public.estimate_items s
  ON s.parent_id = '${sourceSectionId}'::uuid AND s.position = c.position
WHERE c.parent_id = '${copiedSectionId}'::uuid AND c.item_type = 'line' AND c.source_metadata = s.source_metadata;
`);
  return { revision: Number(revision), itemAudits: Number(itemAudits), provenanceExact: Number(provenanceExact) };
}

// C8 (2.8b) : une copie vers une v3 est un seul lot atomique de l'écrivain v3, jusqu'à 1 000 opérations (décision du
// propriétaire du 18/10, option A : médiane WSL au plus 875 ms pour l'instruction de 1 000 opérations, au plus 3,5 s
// en CI/production, sous le délai de 8 s des rôles de l'API ; run 39138950745 rouge avant 20261018180306) ; au-delà,
// refus nommé qui renvoie vers l'import de l'affaire, jamais une écriture en plusieurs lots. C9 (revue) : un titre
// au-delà de 500 caractères est refusé par son nom, rien n'est écrit.
armyTest("IO13 a section copy into a v3 is one atomic batch up to 1 000 operations and refused by name beyond it, pointing to the affaire import, nothing written", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { owner, projectId, anchorId } = await prepareV3Owner(ui, army, "limite", 2);
    const largeSectionId = await seedLargeV1Section(owner, anchorId, 1000, 900);
    // At the limit, every line carries the provenance of an imported row: the copy keeps it (F2), the receipt of the
    // writer does not echo it (owner decision of 18/10: no limit is raised for it).
    const boundarySectionId = await seedLargeV1Section(owner, anchorId, 999, 901, 55, true);
    const longTitleSectionId = await seedLargeV1Section(owner, anchorId, 1, 902, 501);
    // 1 000 operations whose receipt (the stored rows, 200-character titles) goes over the writer's 2 Mio.
    const heavyReceiptSectionId = await seedLargeV1Section(owner, anchorId, 999, 903, 200);
    // 1 000 operations under the compact 1 Mio (about 1,02 Mo with 500-character titles and 161-character
    // descriptions) but over it as the jsonb text the database measures (« ": " and ", », about 37 Ko more).
    const spacedSectionId = await seedLargeV1Section(owner, anchorId, 999, 904, 500, false, 161);
    const versionId = await blankV3(ui, army, projectId, "limite", 2);
    await retakeLease(browser, versionId);
    const before = await readEstimate(browser, versionId);
    const response = await apiRequest<Envelope<unknown>>(browser, "POST", `/api/estimates/${versionId}/import-sections`,
      { source_version_id: anchorId, section_ids: [largeSectionId] });
    const after = await readEstimate(browser, versionId);
    const observed = {
      response: [response.status, response.body.ok, response.body.error?.code ?? null],
      pointsToAffaireImport: (response.body.error?.message ?? "").includes("depuis l’affaire"),
      unchanged: after.items.length === before.items.length && after.version.updated_at === before.version.updated_at,
    };
    await recordEvidence(army, "io-copy-too-large", { versionId, anchorId, largeSectionId, message: response.body.error?.message, observed });
    expect(observed).toEqual({ response: [413, false, "ESTIMATE_V3_COPY_TOO_LARGE"], pointsToAffaireImport: true, unchanged: true });

    // C9: a line title over the writer's 500 characters is refused by name before any write.
    const longTitle = await apiRequest<Envelope<unknown>>(browser, "POST", `/api/estimates/${versionId}/import-sections`,
      { source_version_id: anchorId, section_ids: [longTitleSectionId] });
    const afterLongTitle = await readEstimate(browser, versionId);
    const named = {
      response: [longTitle.status, longTitle.body.ok, longTitle.body.error?.code ?? null],
      namesTheLine: (longTitle.body.error?.message ?? "").startsWith("« Fourniture et pose de canalisation PVC 110 mm, ligne 1 "),
      unchanged: afterLongTitle.items.length === before.items.length && afterLongTitle.version.updated_at === before.version.updated_at,
    };
    await recordEvidence(army, "io-copy-long-title", { versionId, longTitleSectionId, message: longTitle.body.error?.message, named });
    expect(named).toEqual({ response: [400, false, "ESTIMATE_V3_COPY_ITEM_INVALID"], namesTheLine: true, unchanged: true });

    // Within 1 000 operations but over the 2 Mio receipt (known only at the write): the database refuses it by name
    // inside the transaction, the copy answers its named 413, nothing written (never the generic 400).
    const heavy = await apiRequest<Envelope<unknown>>(browser, "POST", `/api/estimates/${versionId}/import-sections`,
      { source_version_id: anchorId, section_ids: [heavyReceiptSectionId] });
    const afterHeavy = await readEstimate(browser, versionId);
    const heavyObserved = {
      response: [heavy.status, heavy.body.ok, heavy.body.error?.code ?? null],
      pointsToAffaireImport: (heavy.body.error?.message ?? "").includes("depuis l’affaire"),
      unchanged: afterHeavy.items.length === before.items.length && afterHeavy.version.updated_at === before.version.updated_at,
    };
    await recordEvidence(army, "io-copy-heavy-receipt", { versionId, heavyReceiptSectionId, message: heavy.body.error?.message, heavyObserved });
    expect(heavyObserved).toEqual({ response: [413, false, "ESTIMATE_V3_COPY_TOO_LARGE"], pointsToAffaireImport: true, unchanged: true });

    // Review of #59: within the compact 1 Mio but over it as the database measures its jsonb text, the copy is refused
    // by its name before any write, never the generic 400 of the writer.
    const spaced = await apiRequest<Envelope<unknown>>(browser, "POST", `/api/estimates/${versionId}/import-sections`,
      { source_version_id: anchorId, section_ids: [spacedSectionId] });
    const afterSpaced = await readEstimate(browser, versionId);
    const spacedObserved = {
      response: [spaced.status, spaced.body.ok, spaced.body.error?.code ?? null],
      pointsToAffaireImport: (spaced.body.error?.message ?? "").includes("depuis l’affaire"),
      unchanged: afterSpaced.items.length === before.items.length && afterSpaced.version.updated_at === before.version.updated_at,
    };
    await recordEvidence(army, "io-copy-jsonb-size", { versionId, spacedSectionId, message: spaced.body.error?.message, spacedObserved });
    expect(spacedObserved).toEqual({ response: [413, false, "ESTIMATE_V3_COPY_TOO_LARGE"], pointsToAffaireImport: true, unchanged: true });

    // At the limit (1 section + 999 lines = 1 000 operations): one atomic batch, every line, amounts of the writer.
    type Imported = { created_section_ids: string[]; created_line_ids: string[] };
    const [revisionBefore] = await querySql(`SELECT content_revision FROM public.estimate_versions WHERE id = '${versionId}'::uuid;
`);
    const started = Date.now();
    const atLimit = await apiRequest<Envelope<Imported>>(browser, "POST", `/api/estimates/${versionId}/import-sections`,
      { source_version_id: anchorId, section_ids: [boundarySectionId] });
    const elapsedMs = Date.now() - started;
    const copied = await readEstimate(browser, versionId);
    const copiedSectionId = atLimit.body.data?.created_section_ids?.[0] ?? null;
    const copiedLines = copiedSectionId ? subtreeLines(copied, copiedSectionId) : [];
    const [withProvenance] = copiedSectionId && UUID.test(copiedSectionId) ? await querySql(`SELECT count(*) FROM public.estimate_items
WHERE parent_id = '${copiedSectionId}'::uuid AND item_type = 'line' AND source_metadata ? 'mapped_row_id'
  AND source_metadata->'_timax_structure'->>'sheet_name' = 'PLOMBERIE';
`) : [null];
    // Lot 3.1: after the reload, every amount of every line, the footer, the provenance of each line equal to its source
    // row's, one content revision step per created item plus one for the footer, one item audit row per created item.
    const effects = copiedSectionId && UUID.test(copiedSectionId)
      ? await storedCopyEffects(versionId, copiedSectionId, boundarySectionId) : null;
    const boundary = {
      response: [atLimit.status, atLimit.body.ok, atLimit.body.error?.code ?? null],
      lines: copiedLines.length,
      withProvenance: Number(withProvenance),
      priced: copiedLines.filter((line) => num(line.line_total_ht_cents) === 133).length,
      amounts: copiedLines.reduce<Record<string, number>>((counts, line) => {
        const key = [num(field(line, "pu_ht_cents")), num(line.line_total_ht_cents), num(field(line, "line_tax_cents")),
          num(field(line, "line_total_ttc_cents"))].join();
        counts[key] = (counts[key] ?? 0) + 1;
        return counts;
      }, {}),
      total: num(copied.version.total_ht_cents),
      footer: [num(copied.version.total_tax_cents), num(copied.version.total_ttc_cents)],
      sqlTotal: await storedTotalHtCents(versionId),
      provenanceExact: effects?.provenanceExact ?? null,
      revisionSteps: effects ? effects.revision - Number(revisionBefore) : null,
      itemAudits: effects?.itemAudits ?? null,
    };
    // elapsedMs: the whole route (reads, preparation, commit_estimate_batch), reported for the CI runner, not asserted:
    // a wall-clock threshold in a journey is not deterministic (docs/testing/lot3-1-v3-copy-scale.md).
    await recordEvidence(army, "io-copy-at-limit", { versionId, boundarySectionId, boundary, elapsedMs });
    // 999 × (1,00 € × provision 1,01 × FO 1,30 = 1,313 €, soit 1,31 €) = 1 308,69 € HT ; TVA 20 % : 261,738 €, soit 261,74 €,
    // répartie au plus fort reste (D13) : 26 c sur 799 lignes, 27 c sur 200 ; TTC 1 570,43 €.
    expect(boundary).toEqual({ response: [201, true, null], lines: 999, withProvenance: 999, priced: 999,
      amounts: { "133,133,26,159": 400, "133,133,27,160": 599 },
      total: 132_867, footer: [26_573, 159_440], sqlTotal: 132_867, provenanceExact: 999, revisionSteps: 1001, itemAudits: 1000 });

    // Lot 3.1: the copy reads only the selected subtrees of the source. A section selected with its own sub-section is
    // copied once, with its direct line, its sub-section and the two lines of the latter, in their order.
    const nested = await seedNestedV1Section(owner, anchorId, 905);
    const nestedCopy = await apiRequest<Envelope<Imported>>(browser, "POST", `/api/estimates/${versionId}/import-sections`,
      { source_version_id: anchorId, section_ids: [nested.childId, nested.rootId] });
    const afterNested = await readEstimate(browser, versionId);
    const rootCopyId = nestedCopy.body.data?.created_section_ids?.[0] ?? null;
    const childCopy = afterNested.items.find((item) => item.parent_id === rootCopyId && item.item_type === "section");
    const nestedObserved = {
      response: [nestedCopy.status, nestedCopy.body.ok, nestedCopy.body.error?.code ?? null],
      sections: nestedCopy.body.data?.created_section_ids?.length ?? null,
      items: afterNested.items.length - copied.items.length,
      rootLines: rootCopyId ? subtreeLines(afterNested, rootCopyId).map((line) => line.title) : null,
      child: childCopy ? [childCopy.title, subtreeLines(afterNested, childCopy.id).map((line) => line.title)] : null,
    };
    await recordEvidence(army, "io-copy-nested-selection", { versionId, nested, nestedObserved });
    expect(nestedObserved).toEqual({ response: [201, true, null], sections: 2, items: 5, rootLines: ["Ligne directe"],
      child: ["Sous-lot imbriqué", ["Ligne imbriquée a", "Ligne imbriquée b"]] });

    // Lot 3.1 (review): merged into the same-titled section, the lines land after its own in the source order (direct
    // line, then the sub-section's), as a read of the whole source orders them, whatever the order of section_ids.
    const merged = await apiRequest<Envelope<Imported>>(browser, "POST", `/api/estimates/${versionId}/import-sections`,
      { source_version_id: anchorId, section_ids: [nested.childId, nested.rootId], mode: "merge" });
    const afterMerge = await readEstimate(browser, versionId);
    const mergedObserved = {
      response: [merged.status, merged.body.ok, merged.body.error?.code ?? null],
      sections: merged.body.data?.created_section_ids?.length ?? null,
      rootLines: rootCopyId ? subtreeLines(afterMerge, rootCopyId).map((line) => [line.position, line.title]) : null,
    };
    await recordEvidence(army, "io-copy-nested-merge", { versionId, nested, mergedObserved });
    expect(mergedObserved).toEqual({ response: [201, true, null], sections: 0, rootLines: [[1, "Ligne directe"],
      [3, "Ligne directe"], [4, "Ligne imbriquée a"], [5, "Ligne imbriquée b"]] });
  });

// Revue 2.8b (Codex, P1) : une v3 créée depuis le DPGF lié lit la source par pages ; PostgREST s'arrête à
// max_rows = 1000 et la création gardait en silence les 1 000 premières lignes d'une source plus longue.
armyTest("IO14 a v3 created from a linked DPGF of 1 001 lines keeps every line", options,
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const { owner, projectId } = await prepareV3Owner(ui, army, "dpgf-long");
    const filename = `${army.runPrefix}-dpgf-long.xlsx`;
    const importId = await seedLinkedDpgf(owner, projectId, filename, Array.from({ length: 1001 }, (_, index) =>
      ({ designation: `${army.runPrefix} ligne ${index + 1}`, unit: "u", quantity: "1", unit_price_ht: "1,00" })));
    const created = await createVersion(browser, { creation_mode: "linked_dpgf_source", project_id: projectId,
      version: { ...NEUTRAL_VERSION, title: `${army.runPrefix} dpgf long v3`, expected_calc_engine_version: 3 } });
    const versionId = created.body.data?.version?.id ?? null;
    if (versionId) ownEstimate(army, { projectId, versionId });
    const [lines, rows] = versionId && UUID.test(versionId) ? await querySql(`SELECT count(*) FROM public.estimate_items
WHERE version_id = '${versionId}'::uuid AND item_type = 'line' AND source_provider = 'dpgf';
SELECT count(*) FROM public.dpgf_rows_mapped WHERE import_id = '${importId}'::uuid;
`) : [null, null];
    const observed = {
      response: [created.status, created.body.ok, created.body.error?.code ?? null, created.body.data?.version?.calc_engine_version ?? null],
      rows: Number(rows), lines: Number(lines),
      total: num(created.body.data?.version?.total_ht_cents),
      sqlTotal: versionId ? await storedTotalHtCents(versionId) : null,
    };
    await recordEvidence(army, "io-linked-dpgf-long", { versionId, importId, observed });
    // 1 001 × (1,00 € × provision 1,01 × FO 1,30 = 1,313 €, soit 1,31 €) = 1 311,31 € HT.
    expect(observed).toEqual({ response: [201, true, null, 3], rows: 1001, lines: 1001, total: 133_133, sqlTotal: 133_133 });
  });
