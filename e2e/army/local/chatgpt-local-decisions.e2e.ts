import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { afterAll, beforeAll } from "@e2e-dev/web";
import { hydratingTest as test } from "../critical/hydrated-navigation";
import { expect } from "e2e";
import * as XLSX from "xlsx";

import { COSTING_WORKBOOK_SHEET } from "@/lib/catalogue/costing-workbook";

import {
  apiRequest,
  createEstimateViaWizard,
  recordEvidence,
  restrictCriticalBrowser,
} from "../critical/fixtures";
import { hydratedUi, signIn } from "../critical/hydration-support";
import { fillTakeoffPreparation, openAdvancedSettings, openPreparationStep, openScopeFilters, openStepContent, openTakeoffPreparation, saveTakeoffPreparation, takeoffZone, validateTakeoffPreparation } from "../critical/preparation-support";
import { createPlanSet, ownedTakeoffJobs, readPlanFiles, uploadSamplePlan } from "../critical/plans-support";
import type { TakeoffPreparation } from "@/lib/takeoff/preparation";
import {
  chatGptLocalServer,
  isAbsorbedClientAbort,
  LAB_VECTOR_DOCUMENT,
  liveProbePath,
  localChatGptClient,
  writeDecisionsControl,
  writePlanFixture,
  type ChatGptLiveProbe,
} from "./chatgpt-local-journey-support";
import { compileChatGptRoutes, createLocalChatGptOwner, TAKEOFF_JOURNEY_WAVES } from "./chatgpt-server-support";
import { verifyPriceReuseArbitration } from "./engine-v3-price-reuse-support";
import { querySql } from "./calculation-gate-support";
import { LAB_VECTOR_PLAN } from "./lab-vector-plan-fixture";
import { labSessionCookies, launchLabRun, rawLabRequest } from "./takeoff-lab-support";

// Decisions proposals, the vectors lab, price reuse, material requests and the estimate assistant.
// Each chatgpt-local-intake-* journey file starts its own server.
const server = chatGptLocalServer();
let localOrigin: string;
let fixtureStore: string | undefined;
let liveProbe: ChatGptLiveProbe | null = null;
let transportLog: string;
let decisionsControl: string;
let fixtureEmail: string;
let labOutputDir: string;
// These requests share the CI runner with the other worker and the built application.
const DEV_SERVER_WORK = { timeout: 60_000 };
const localClient = () => localChatGptClient(fixtureEmail);
const setDecisionsControl = (input: Parameters<typeof writeDecisionsControl>[1]) => writeDecisionsControl(decisionsControl, input);
/** Writes the owner's temporary ChatGPT profile unless a test of this file already left one. */
async function preparePlanFixture(unsetPreferences = false) {
  if (fixtureStore) return false;
  fixtureStore = await writePlanFixture(fixtureEmail, liveProbe, unsetPreferences);
  return true;
}

beforeAll(async () => {
  ({ origin: localOrigin, email: fixtureEmail, liveProbe, transportLog, decisionsControl, labOutputDir } = await server.start());
});
// ASSIST02 launches a job and reads its review. Warm the takeoff routes in bounded waves.
for (const wave of TAKEOFF_JOURNEY_WAVES) beforeAll(() => server.compileTakeoffRoutes(wave));
beforeAll(() => compileChatGptRoutes(localOrigin, fixtureEmail, "takeoff-activity"));
// LOCALREV01 opens the same preparation panel as LOCAL01, including the deferred dashboard poll.
beforeAll(() => compileChatGptRoutes(localOrigin, fixtureEmail, "takeoff-launch-panel"));

afterAll(() => server.stop(fixtureStore));

test("ASSIST05 workbook reliability filters Excel in the assistant and requires confirmation", {
  tags: ["critical", "local", "chatgpt", "catalogue"], session: "army", timeout: 180_000,
}, async ({ app, screen, browser }) => {
  const prefix = "ARMY-assistant-reliability-" + Date.now();
  const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
  const directory = path.join(path.dirname(transportLog), "workbook-reliability");
  await mkdir(directory, { recursive: true });
  const filename = path.join(directory, "fiabilite.xlsx");
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ["ID", "Type_ligne", "Caractéristique", "Matériau", "Unité", "PR. FO", "Fiabilité (/10)"],
    [prefix + "-ZERO", "Art", "Tube à écarter", "Inox", "m", 10, 0],
    [prefix + "-NOTE", "Art", "Tube à garder", "Inox", "m", 10, 8],
    [prefix + "-VIDE", "Art", "Tube sans note", "Inox", "m", 10, null],
  ]), COSTING_WORKBOOK_SHEET);
  await writeFile(filename, XLSX.write(workbook, { bookType: "xlsx", type: "buffer" }) as Buffer);
  const callsBefore = await readFile(transportLog, "utf8");

  await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
  await hydratedUi({ app, screen, browser }, localOrigin).app.open("/dashboard/products/import-workbook");
  await screen.getByRole("button", "Choisir un fichier Excel", { exact: true }).setInputFiles(filename);
  await screen.getByRole("dialog", "Colonnes à afficher", { exact: true })
    .getByRole("button", "Afficher l’aperçu", { exact: true }).tap(DEV_SERVER_WORK);
  const importThree = screen.getByRole("button", "Importer 3 articles en brouillon", { exact: true });
  await expect(importThree).toBeEnabled(DEV_SERVER_WORK);
  const entry = screen.getByRole("banner").getByTestId("assistant-toggle");
  await expect(entry).toHaveAttribute("aria-expanded", "false");
  // Lot 4b: the page itself leads to the analysis of its rows, in the assistant's panel.
  await screen.getByRole("button", "Écarter des lignes avec l’IA", { exact: true }).click();
  await expect(entry).toHaveAttribute("aria-expanded", "true");
  await expect(screen.getByRole("textbox", "Quelles lignes souhaitez-vous écarter de l’import ?", { exact: true })).toBeVisible();
  await screen.getByRole("button", "Conversation", { exact: true }).click();
  await screen.getByRole("textbox", "Votre message à l’assistant", { exact: true }).fill("Écarte les lignes dont la fiabilité est à zéro");
  await screen.getByRole("button", "Envoyer", { exact: true }).click();
  const preview = screen.getByRole("dialog", "Lignes dont la fiabilité Excel est à zéro", { exact: true });
  await expect(preview.getByText("1 ligne proposée sur 3 lignes analysées", { exact: true })).toBeVisible();
  await expect(preview.getByRole("button", "Écarter les lignes sélectionnées", { exact: true })).toBeDisabled();
  await preview.getByRole("checkbox", /^Ligne Excel 2\b/).check();
  await preview.getByRole("button", "Écarter 1 ligne de l’import", { exact: true }).click();
  await expect(screen.getByRole("button", "Importer 2 articles en brouillon", { exact: true })).toBeEnabled(DEV_SERVER_WORK);
  expect(await readFile(transportLog, "utf8")).toBe(callsBefore);
  await recordEvidence(army, "assistant-workbook-reliability", { analysed: 3, retained: 2, excludedExcelRow: 2, providerRequests: 0 });
});

if (!existsSync(liveProbePath)) test("LOCALREV01 a chosen plan revision supplies both detailed and vector reads with the pinned profile", {
  tags: ["critical", "local", "chatgpt", "premetre"], session: "army", timeout: 240_000,
}, async ({ app, screen, browser }) => {
  if (!await preparePlanFixture()) throw new Error("The revision journey requires its own temporary profile.");
  const setEffort = async (effort: "medium" | "high") => {
    const store = JSON.parse(await readFile(fixtureStore!, "utf8"));
    store.profiles.find((profile: { id: string }) => profile.id === store.selectedId).reasoningEffort = effort;
    await writeFile(fixtureStore!, JSON.stringify(store), { mode: 0o600 });
  };
  await setEffort("medium");
  // Provider calls and any other process diagnostic; a client leaving a proxied request is absorbed (TI-667), as in
  // this file's other journeys, and is not a call.
  const readTransport = async () => (await readFile(transportLog, "utf8")).trim().split("\n").filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>).filter((entry) => !isAbsorbedClientAbort(entry));
  const start = (await readTransport()).length;
  try {
    await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
    const prefix = `ARMY-revision-${Date.now()}`;
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const estimate = await createEstimateViaWizard(ui, { projectName: prefix, title: "Deux indices de plan" }, army);
    const set = await createPlanSet(ui, army, estimate, `${prefix} plans`);
    const directory = path.join(path.dirname(transportLog), "revision-plans");
    await mkdir(directory, { recursive: true });
    const a = "Réseau RDC - Indice A.pdf";
    const b = "RESEAU RDC - rev B.pdf";
    const { buildLabVectorPlanPdf } = await import("./lab-vector-plan-fixture");
    const kept = await buildLabVectorPlanPdf();
    const replaced = await PDFDocument.load(kept);
    replaced.addPage();
    await writeFile(path.join(directory, a), await replaced.save());
    await writeFile(path.join(directory, b), kept);
    await screen.getByRole("heading", set.name, { exact: true }).click();
    await browser.locator("input[type='file'][accept*='pdf']").first().setInputFiles([path.join(directory, a), path.join(directory, b)]);
    for (const name of [a, b]) await expect(screen.getByRole("button", `Supprimer ${name}`, { exact: true })).toBeVisible({ timeout: 60_000 });
    const files = await readPlanFiles(browser, set.id);
    const jobs = ownedTakeoffJobs(browser, estimate);
    await ui.app.open(`/dashboard/affaires/${estimate.projectId}?view=estimate`);
    await takeoffZone({ screen }).getByRole("button", "Options du métré", { exact: true }).click();
    const dialog = screen.getByRole("region", "Préparer le métré", { exact: true });
    const launch = dialog.getByRole("button", "Lancer le métré", { exact: true });
    // The choice is available on opening, without a tentative launch or a race with autosave.
    const revisionChoice = dialog.getByText("Quelle version retenir ?", { exact: true });
    await openPreparationStep(dialog, "Mes documents");
    await expect(revisionChoice).toBeVisible(DEV_SERVER_WORK);
    await dialog.getByRole("button", "Ce sont deux plans distincts", { exact: true }).scrollIntoView();
    const screenshot = await app.screenshot("localrev01-plan-choice");
    // Until a version is kept, nothing can be launched.
    await validateTakeoffPreparation(dialog);
    await expect(launch).toBeDisabled();
    expect(await jobs.list()).toEqual([]);
    expect((await readTransport()).slice(start)).toEqual([]);
    await openPreparationStep(dialog, "Mes documents");
    await dialog.getByRole("button", `Retenir ${b}`, { exact: true }).click();
    await validateTakeoffPreparation(dialog);
    const settings = dialog.getByRole("button", /^Réglages IA /);
    await expect(settings).toContainText("Forfait ChatGPT · army-plan-model · Effort moyen");
    await setEffort("high");
    await launch.click();
    await expect(dialog.getByText("Vérifiez les réglages IA actualisés avant de relancer. Aucun métré n’a été lancé.", { exact: true })).toBeVisible();
    await expect(settings).toContainText("Forfait ChatGPT · army-plan-model · Effort élevé");
    expect(await jobs.list()).toEqual([]);
    expect((await readTransport()).slice(start)).toEqual([]);
    await launch.click();
    const tracking = screen.getByRole("region", "Suivi du métré", { exact: true });
    await expect(tracking.getByRole("heading", "Analyse transmise au traitement", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect(tracking.getByText(/— 1 fichier de plan[.]/)).toBeVisible();
    await expect.poll(async () => (await jobs.list()).find((job) => job.level === "C")?.status, { timeout: 150_000 }).toBe("completed");
    const [job] = await jobs.list();
    const { client } = await localClient();
    const { data: row, error: rowError } = await client.from("takeoff_jobs").select("preparation_snapshot").eq("id", job.id).single();
    const { data: pages, error: pageError } = await client.from("takeoff_vector_pages").select("plan_file_id,source_page").eq("job_id", job.id);
    expect(rowError).toBeNull();
    expect(pageError).toBeNull();
    expect(row?.preparation_snapshot).toMatchObject({ execution_selection: { model: "army-plan-model", reasoningEffort: "high" } });
    const { preparation } = row!.preparation_snapshot as unknown as { preparation: TakeoffPreparation };
    const selected = preparation.sources.filter((source) => source.active);
    const selectedFile = files.find((file) => file.file_size_bytes === kept.length)!;
    expect(selected).toMatchObject([{ document_id: selectedFile.id, revision: "B", pages: [] }]);
    expect(pages).toEqual([{ plan_file_id: selectedFile.id, source_page: 1 }]);
    const { data: quantities, error: quantityError } = await client.from("takeoff_items")
      .select("designation,quantity,unit,source_page").eq("job_id", job.id);
    expect(quantityError).toBeNull();
    expect(quantities).toEqual(expect.arrayContaining([
      { designation: "Tuyauterie cuivre DN20", quantity: 12.5, unit: "m", source_page: 1 },
      { designation: "Vanne isolement DN20", quantity: 4, unit: "u", source_page: 1 },
    ]));
    const calls = (await readTransport()).slice(start);
    expect(calls.filter((entry) => entry.provider === "forbidden" || entry.provider === "decisions-fixture")).toEqual([]);
    expect(calls.filter((entry) => entry.inputKind === "pdf")).toMatchObject([{ model: "army-plan-model", reasoningEffort: "high" }]);
    expect(calls.filter((entry) => entry.task === "vector-groups")).toMatchObject([{ model: "army-plan-model", reasoningEffort: "high" }]);
    await recordEvidence(army, "pinned-plan-revision", { estimate, jobId: job.id, pages, quantities, calls, screenshot });
  } finally {
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});

// This test uses a fictional Decisions response on an owned backend. It never calls the paid API.
if (!existsSync(liveProbePath)) test("DEC01 Decisions classifications are visible for review without changing the preparation", {
  tags: ["critical", "local", "chatgpt", "premetre"], session: "army", timeout: 180_000,
}, async ({ app, screen, browser }) => {
  // Count only this scenario's Decisions calls.
  const transportBefore = (await readFile(transportLog, "utf8")).trim();
  const transportStart = transportBefore ? transportBefore.split("\n").length : 0;
  await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
  const prefix = `ARMY-decisions-${Date.now()}`;
  const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
  const ui = hydratedUi({ app, screen, browser }, localOrigin);
  const estimate = await createEstimateViaWizard(ui, { projectName: prefix, title: "Préparation Decisions" }, army);
  const planSet = await createPlanSet(ui, army, estimate, `${prefix} plans`);
  const file = await uploadSamplePlan(ui, army, planSet);
  await ui.app.open(`/dashboard/affaires/${estimate.projectId}?view=estimate`);
  await takeoffZone({ screen }).getByRole("button", "Options du métré", { exact: true }).click();
  const dialog = screen.getByRole("region", "Préparer le métré", { exact: true });
  // The page saves the preparation once the member changes it: a lot gives the journey a stored row to compare.
  await openScopeFilters(dialog);
  await dialog.getByLabel("Lots", { exact: true }).fill("Plomberie");
  await saveTakeoffPreparation({ ...ui, army });
  const { client } = await localClient();
  const read = async () => {
    const result = await client.from("takeoff_preparations").select("revision,draft,confirmed_snapshot").eq("project_id", estimate.projectId).single();
    expect(result.error).toBeNull();
    return result.data!;
  };
  const before = await read();
  await openAdvancedSettings(dialog);
  await dialog.getByText("Ouvrir l’assistant", { exact: true }).click();
  await dialog.getByRole("button", "Proposer un cadrage", { exact: true }).click();
  await expect(dialog.getByText(/Decisions : Classement proposé à confirmer/)).toBeVisible();
  const classifications = dialog.getByRole("list", "Propositions de classement des pièces", { exact: true });
  await expect(classifications).toBeVisible();
  await expect(classifications.getByText(file.file_name, { exact: true })).toBeVisible();
  await expect(classifications.getByText("Plans · À confirmer", { exact: true })).toBeVisible();
  // Folding the destination and switching steps preserve the proposal without sending it.
  const destination = openStepContent(dialog, "Vérifier et lancer").getByRole("button", /^Devis /);
  await expect(destination).toHaveAttribute("aria-expanded", "true");
  await destination.click();
  await expect(destination).toHaveAttribute("aria-expanded", "false");
  await openPreparationStep(dialog, "Mes documents");
  await expect(classifications.getByText("Plans · À confirmer", { exact: true })).toBeVisible();
  await openAdvancedSettings(dialog);
  await expect(classifications.getByText("Plans · À confirmer", { exact: true })).toBeVisible();
  expect(await read()).toEqual(before);
  expect(before.confirmed_snapshot).toBeNull();
  const observed = (await readFile(transportLog, "utf8")).trim().split("\n").map(line => JSON.parse(line));
  expect(observed.slice(transportStart).filter(entry => entry.provider === "decisions-fixture")).toHaveLength(1);
  expect(observed.filter(entry => entry.provider === "forbidden")).toEqual([]);
  // A provider timeout leaves the draft intact and gives the user a route to
  // adjust the account's effort; it does not change that setting implicitly.
  if (!await preparePlanFixture()) throw new Error("DEC01 requires its own temporary ChatGPT fixture.");
  try {
    await setDecisionsControl({ timeoutWriting: true });
    await dialog.getByRole("button", "Proposer un cadrage", { exact: true }).click();
    await expect(dialog.getByText(/L.assistance ChatGPT a dépassé son délai/)).toBeVisible(DEV_SERVER_WORK);
    await expect(dialog.getByRole("link", "Mon profil", { exact: true })).toHaveAttribute("href", "/dashboard/profile");
    await expect(classifications.getByText("Plans · À confirmer", { exact: true })).toBeVisible();
    expect(await read()).toEqual(before);
    await setDecisionsControl({ hold: true });
    try {
      await dialog.getByRole("button", "Proposer un cadrage", { exact: true }).click();
      await expect.poll(async () => (await readFile(transportLog, "utf8")).trim().split("\n").slice(transportStart)
        .map(line => JSON.parse(line)).filter(entry => entry.provider === "decisions-fixture").length).toBe(3);
      const changed = await client.from("plan_files").update({ file_hash: "b".repeat(64) }).eq("id", file.id).select("id").single();
      expect(changed.error).toBeNull();
    } finally {
      await setDecisionsControl({});
    }
    await expect(dialog.getByText(/Les sources ou la préparation ont changé pendant l.assistance/)).toBeVisible();
    await expect(classifications).toHaveCount(0);
    await expect(dialog.getByRole("button", "Voir la prochaine étape proposée", { exact: true })).toHaveCount(0);
    await recordEvidence(army, "decisions-classification", { estimate, planSetId: planSet.id, file,
      displayed: "Plans · À confirmer", resultVisibleOnReturnToScope: true, unchangedPreparation: true, timeoutRecoveryVisible: true, staleResultRemovedAfterSourceChange: true, externalApiCalled: false,
      screenshot: await app.screenshot("decisions-classification") });
  } finally {
    await setDecisionsControl({});
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});

async function openTriage(ui: Parameters<typeof createEstimateViaWizard>[0], army: Parameters<typeof createEstimateViaWizard>[2],
  estimate: Awaited<ReturnType<typeof createEstimateViaWizard>>, planSet: Awaited<ReturnType<typeof createPlanSet>>, pdf: PDFDocument) {
  const { screen, browser } = ui;
  const prefix = army.runPrefix;
  const pdfPath = path.resolve(".e2e/army/critical/artifacts", `${prefix}-facade-et-plan.pdf`);
  await mkdir(path.dirname(pdfPath), { recursive: true });
  await writeFile(pdfPath, await pdf.save());
  const name = path.basename(pdfPath);
  await screen.getByRole("heading", planSet.name, { exact: true }).click();
  const [uploaded] = await Promise.all([
    browser.waitForResponse(`**/storage/v1/object/upload/sign/plan-files/${planSet.tenant_id}/${planSet.id}/**`),
    browser.locator("input[type='file'][accept*='pdf']").first().setInputFiles(pdfPath),
  ]);
  expect(uploaded.status).toBe(200);
  await expect(screen.getByRole("button", `Supprimer ${name}`, { exact: true })).toBeVisible();
  const [planFile] = await readPlanFiles(browser, planSet.id);
  await ui.app.open(`/dashboard/affaires/${estimate.projectId}?view=estimate`);
  await takeoffZone({ screen }).getByRole("button", "Options du métré", { exact: true }).click();
  const dialog = await fillTakeoffPreparation({ ...ui, army }, { sources: [name] });
  await saveTakeoffPreparation({ ...ui, army });
  const { client } = await localClient();
  const read = async () => {
    const result = await client.from("takeoff_preparations").select("revision,draft,confirmed_snapshot").eq("project_id", estimate.projectId).single();
    expect(result.error).toBeNull();
    const draft = result.data!.draft as TakeoffPreparation;
    return { row: result.data!, source: draft.sources.find((entry) => entry.document_id === planFile.id)! };
  };
  // The page triage sits under the plans, in their step.
  await openPreparationStep(dialog, "Mes documents");
  const triage = dialog.getByRole("region", "Tri des pages", { exact: true });
  const propose = triage.getByRole("button", "Proposer le tri des pages", { exact: true });
  const planRow = dialog.getByRole("listitem", name, { exact: true });
  return { propose, triage, planRow, name, planFile, read, client };
}

// Fictional two-page sheet (facade, then plan) and fictional Decisions answers on an owned backend; never the paid API.
if (!existsSync(liveProbePath)) test("TRI01 Decisions page triage is accepted, corrected and kept after reload without a new call", {
  tags: ["critical", "local", "chatgpt", "premetre"], session: "army", timeout: 240_000,
}, async ({ app, screen, browser }) => {
  const readTransport = async () => (await readFile(transportLog, "utf8")).trim().split("\n").filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const transportStart = (await readTransport()).length;
  const triageCalls = async () => (await readTransport()).slice(transportStart).filter((entry) => entry.provider === "decisions-fixture");
  await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
  const prefix = `ARMY-triage-${Date.now()}`;
  const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
  const ui = hydratedUi({ app, screen, browser }, localOrigin);
  const estimate = await createEstimateViaWizard(ui, { projectName: prefix, title: "Tri des pages" }, army);
  const planSet = await createPlanSet(ui, army, estimate, `${prefix} plans`);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const facade = pdf.addPage([842, 595]);
  facade.drawText("FACADE NORD - ELEVATION (fictive)", { x: 60, y: 540, size: 18, font });
  for (let index = 0; index < 4; index++) facade.drawRectangle({ x: 80 + index * 180, y: 120, width: 150, height: 300, borderColor: rgb(0.2, 0.2, 0.2), borderWidth: 3 });
  const plan = pdf.addPage([842, 595]);
  plan.drawText("PLAN PLOMBERIE Zone 1 (fictif)", { x: 60, y: 540, size: 18, font });
  // The title block follows more than 12,000 characters in PDF reading order.
  for (let index = 0; index < 140; index++) {
    plan.drawText(`REPERE ${index}: CONDUITE FICTIVE AVEC ISOLANT, ROBINET DE VIDANGE ET SUPPORT DE FIXATION (EXEMPLE)`,
      { x: 60, y: 500 - 3 * index, size: 7, font });
  }
  plan.drawText("NIVEAU R+7 - ZONE 1", { x: 700, y: 40, size: 10, font });
  plan.drawLine({ start: { x: 80, y: 300 }, end: { x: 760, y: 300 }, thickness: 4, color: rgb(0, 0, 0.8) });
  plan.drawLine({ start: { x: 400, y: 120 }, end: { x: 400, y: 480 }, thickness: 4, color: rgb(0.8, 0, 0) });
  const { propose, triage, planRow, name, planFile, read } = await openTriage(ui, army, estimate, planSet, pdf);
  await expect(propose).toBeEnabled();
  const before = await read();
  await triage.getByRole("button", "Classer sans IA", { exact: true }).click();
  const local = triage.getByRole("list", "Classement local des feuilles", { exact: true });
  await expect(local.getByRole("listitem")).toHaveCount(2);
  await triage.getByLabel("Lot prioritaire").selectOption({ value: "Plomberie" });
  await expect(local.getByRole("listitem").first()).toContainText("Page 2");
  await expect(local.getByRole("listitem").first()).toContainText("Plomberie");
  await expect(local.getByRole("listitem").last()).toContainText("Façade");
  expect(await read()).toEqual(before);
  expect(await triageCalls()).toEqual([]);
  await propose.click();
  const table = planRow.getByRole("table", `Tri proposé pour ${name}`, { exact: true });
  await expect(table.getByRole("row", /^Page 1\b.*Façade.*À écarter.*Proposée/)).toBeVisible();
  await expect(table.getByRole("row", /^Page 2\b.*Plan de réseau.*R\+7.*Z1.*À garder.*Proposée/)).toBeVisible();
  // One call per page, each with its rendered thumbnail; scope R+1 / Zone 1 adds the level and zone questions.
  expect((await triageCalls()).sort((left, right) => Number(left.page) - Number(right.page))).toEqual([
    { provider: "decisions-fixture", questions: 3, task: "page-triage", page: 1, images: 1 },
    { provider: "decisions-fixture", questions: 3, task: "page-triage", page: 2, images: 1 },
  ]);
  const proposed = await read();
  expect(proposed.source).toMatchObject({ active: true, pages: [], page_triage: { accepted: false, page_count: 2 } });
  expect(proposed.source.page_triage?.pages.map((page) => [page.page, page.type, page.level, page.zone, page.proposal, page.status]))
    .toEqual([[1, "facade", "R+1", "Z1", "exclude", "proposed"], [2, "reseau", "R+7", "Z1", "keep", "proposed"]]);
  expect(proposed.row.confirmed_snapshot).toBeNull();
  await planRow.getByRole("button", `Accepter le tri de ${name}`, { exact: true }).click();
  await saveTakeoffPreparation({ ...ui, army });
  const accepted = await read();
  expect(accepted.source).toMatchObject({ active: true, pages: [2], confirmed: false, page_triage: { accepted: true } });
  expect(accepted.row.confirmed_snapshot).toBeNull();
  await planRow.getByLabel(`Retenir la page 1 de ${name}`, { exact: true }).check();
  await saveTakeoffPreparation({ ...ui, army });
  const corrected = await read();
  expect(corrected.source.active).toBe(true);
  expect(["[]", "[1,2]"].includes(JSON.stringify(corrected.source.pages))).toBe(true);
  expect(corrected.source.page_triage?.pages.map((page) => page.status)).toEqual(["corrected", "proposed"]);
  const callsBeforeReload = (await triageCalls()).length;
  await browser.reload();
  // The address keeps the page open across the reload; the accepted triage sits under the plans.
  const reopened = await openTakeoffPreparation({ ...ui, army });
  await openPreparationStep(reopened, "Mes documents");
  const reloadedTable = reopened.getByRole("listitem", name, { exact: true }).getByRole("table", `Tri proposé pour ${name}`, { exact: true });
  await expect(reloadedTable.getByRole("row", /^Page 1\b.*Corrigée/)).toBeVisible();
  await expect(reopened.getByLabel(`Retenir la page 1 de ${name}`, { exact: true })).toBeChecked();
  await reopened.getByRole("button", "Proposer le tri des pages", { exact: true }).click();
  await expect(reopened.getByText("Tri terminé. Vérifiez les pages à retenir.", { exact: true })).toBeVisible();
  const reloaded = await read();
  expect(reloaded.row.revision).toBe(corrected.row.revision);
  expect(reloaded.source.pages).toEqual(corrected.source.pages);
  expect(reloaded.source.page_triage?.pages[0].status).toBe("corrected");
  expect((await triageCalls()).length).toBe(callsBeforeReload);
  expect((await readTransport()).filter((entry) => entry.provider === "forbidden")).toEqual([]);
  await reloadedTable.scrollIntoView();
  await recordEvidence(army, "page-triage", { estimate, planSetId: planSet.id, planFileId: planFile.id,
    proposed: proposed.source.page_triage, acceptedPages: accepted.source.pages, correctedPages: corrected.source.pages,
    decisionsCalls: callsBeforeReload, externalApiCalled: false, screenshot: await app.screenshot("page-triage") });
});

// Controlled HTTP refusals, never a live connection. The only network is on page 1. Its twelve
// companion elevations must be excluded exactly once, only on acceptance by the estimator.
if (!existsSync(liveProbePath)) test("TRI02 a quota pauses the batch, then only missing pages are sent and the retained plan is read once", {
  tags: ["critical", "local", "chatgpt", "premetre"], session: "army", timeout: 240_000,
}, async ({ app, screen, browser }) => {
  if (!await preparePlanFixture()) throw new Error("The quota journey requires its own fictional profile.");
  try {
    await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
    const prefix = `ARMY-quota-${Date.now()}`;
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const estimate = await createEstimateViaWizard(ui, { projectName: prefix, title: "Reprise du tri" }, army);
    const planSet = await createPlanSet(ui, army, estimate, `${prefix} plans`);
    const { buildLabVectorPlanPdf } = await import("./lab-vector-plan-fixture");
    const pdf = await PDFDocument.load(await buildLabVectorPlanPdf());
    for (let page = 2; page <= 13; page++) {
      const facade = pdf.addPage([842, 595]);
      facade.drawText(`FACADE FICTIVE ${page}`, { x: 60, y: 540, size: 18 });
      facade.drawRectangle({ x: 80, y: 120, width: 540, height: 300, borderWidth: 3 });
    }
    const { propose, triage, planRow, name, read, client } = await openTriage(ui, army, estimate, planSet, pdf);
    const readCalls = async () => (await readFile(transportLog, "utf8")).trim().split("\n").filter(Boolean)
      .map((line) => JSON.parse(line) as { task?: string; page: number; status?: number })
      .filter((entry) => entry.task === "page-triage");
    const runs: Array<{ durationMs: number; summaryMs: number; calls: Awaited<ReturnType<typeof readCalls>>; reasons: (string | null)[] }> = [];
    const resume = triage.getByRole("button", "Reprendre le tri", { exact: true });
    const pages = planRow.getByRole("button", "Sélection actuelle · 13 sur 13 retenues", { exact: true });
    const details = triage.getByRole("button", "Détails du tri", { exact: true });
    const quota = triage.getByText("Quota épuisé. Vérifiez le plafond avant de reprendre.", { exact: true });
    const quotaDetail = triage.getByText(/quota de l’API Decisions est épuisé.*3 autres demandes/);
    const run = async (button: typeof propose, refusals: Parameters<typeof setDecisionsControl>[0]["triage"],
      row: RegExp, expectedPages: number[], summary: string) => {
      await setDecisionsControl({ triage: refusals });
      const offset = (await readCalls()).length;
      const start = performance.now();
      await button.click();
      // Time both the visible summary and the same page-level result as before, including the click to open it.
      await expect(triage.getByText(summary, { exact: true })).toBeVisible(DEV_SERVER_WORK);
      const summaryMs = Math.round(performance.now() - start);
      await expect(pages).toHaveAttribute("aria-expanded", "false");
      await pages.click();
      await expect(planRow.getByRole("row", row)).toBeVisible(DEV_SERVER_WORK);
      const durationMs = Math.round(performance.now() - start);
      const calls = (await readCalls()).slice(offset).sort((a, b) => a.page - b.page);
      const { source } = await read();
      expect(source.pages).toEqual([]);
      expect(source.page_triage?.accepted).toBe(false);
      expect(calls.map((entry) => entry.page)).toEqual(expectedPages);
      runs.push({ durationMs, summaryMs, calls, reasons: source.page_triage!.pages.map((page) => page.reason) });
    };
    await expect(triage.getByText("API Decisions facturée séparément du forfait ChatGPT.", { exact: true })).toBeVisible();
    await run(propose, { 1: { status: 402 } }, /^Page 2\b.*Façade/, [1, 2, 3, 4], "3 réponses conservées · 10 pages à reprendre");
    await expect(quota).toBeVisible();
    await expect(details).toHaveAttribute("aria-expanded", "false");
    await expect(planRow.getByText("Pages à reprendre · 1, 5, 6, 7, 8, 9, 10, 11, 12, 13", { exact: true })).toBeVisible();
    await pages.click();
    await resume.scrollIntoView();
    const stopped = await app.screenshot("triage-quota");
    const viewport = await browser.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    await browser.setViewport({ width: 390, height: 844 });
    await resume.scrollIntoView();
    await expect(resume).toBeEnabled();
    await expect.poll(() => browser.evaluate(() => {
      const area = document.querySelector<HTMLElement>('section[aria-label="Tri des pages"]')!;
      const plan = document.querySelector<HTMLElement>("li.takeoff-source");
      return area.scrollWidth <= area.clientWidth + 1 && !!plan && plan.scrollWidth <= plan.clientWidth + 1;
    })).toBe(true);
    const narrow = await app.screenshot("triage-quota-mobile");
    await browser.setViewport(viewport);
    await details.click();
    await expect(quotaDetail).toBeVisible();
    await browser.keyboard.press("Enter");
    await expect(details).toHaveAttribute("aria-expanded", "false");
    const beforeReload = (await readCalls()).length;
    await browser.reload();
    const dialog = await openTakeoffPreparation({ ...ui, army });
    await openPreparationStep(dialog, "Mes documents");
    await expect(resume).toBeEnabled();
    await expect(quota).toBeVisible();
    expect((await readCalls()).length).toBe(beforeReload);

    await run(resume, { 5: { status: 429, code: "insufficient_quota" } }, /^Page 1\b.*Plan de réseau/, [1, 5, 6, 7],
      "6 réponses conservées · 7 pages à reprendre");
    await pages.click();
    await details.click();
    await expect(quotaDetail).toHaveCount(1);
    await details.click();
    await run(resume, { 5: { status: 429 }, 8: { status: 422 } }, /^Page 9\b.*Façade/, [5, 8, 9, 10, 11, 12, 13],
      "11 réponses conservées · 2 pages à reprendre");
    await expect(quota).toBeHidden();
    await expect(planRow.getByText("Pages à reprendre · 5, 8", { exact: true })).toBeVisible();
    await pages.click();
    await run(resume, {}, /^Page 8\b.*Façade/, [5, 8], "Tri terminé. Vérifiez les pages à retenir.");
    await expect(propose).toBeEnabled();
    await planRow.getByRole("button", `Accepter le tri de ${name}`, { exact: true }).click();
    await saveTakeoffPreparation({ ...ui, army });
    const accepted = (await read()).source;
    expect(accepted.pages).toEqual([1]);
    expect(accepted.page_triage?.accepted).toBe(true);
    await validateTakeoffPreparation(dialog);
    await dialog.getByRole("button", "Lancer le métré", { exact: true }).click();
    const jobs = ownedTakeoffJobs(browser, estimate);
    await expect.poll(async () => (await jobs.list()).find((job) => job.level === "C")?.status, { timeout: 150_000 }).toBe("completed");
    const [job] = await jobs.list();
    const { data: quantities, error } = await client.from("takeoff_items")
      .select("designation,quantity,unit,source_page").eq("job_id", job.id);
    expect(error).toBeNull();
    expect(quantities?.filter((item) => item.designation === "Tuyauterie cuivre DN20")).toEqual([
      { designation: "Tuyauterie cuivre DN20", quantity: 12.5, unit: "m", source_page: 1 },
    ]);
    expect(quantities?.filter((item) => item.designation === "Vanne isolement DN20")).toEqual([
      { designation: "Vanne isolement DN20", quantity: 4, unit: "u", source_page: 1 },
    ]);
    await recordEvidence(army, "triage-quota", { runs, selectedPages: accepted.pages, quantities, stopped, narrow });
  } finally {
    await setDecisionsControl({});
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});

// TI-662 acceptance: the takeoff lab's vectors page on a fictional layered plan (lab-vector-plan-fixture.ts), its
// « classe de calque » task on the Decisions fixture (every group EU at 0.8), never the paid API.
if (!existsSync(liveProbePath)) test("VEC01 the lab's vectors page reads layers by keywords, classes the rest with Decisions and measures them", {
  tags: ["critical", "local", "chatgpt", "takeoff-lab"], session: "army", timeout: 240_000,
}, async ({ app, screen, browser }) => {
  const readTransport = async () => (await readFile(transportLog, "utf8")).trim().split("\n").filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  const transportStart = (await readTransport()).length;
  const port = Number(new URL(localOrigin).port);
  const lab = "/dashboard/admin/takeoff/lab";
  const vectorsApi = `/api/admin/takeoff/lab/vectors/${LAB_VECTOR_DOCUMENT}?page=1`;
  const { cote, keyword, decisions } = LAB_VECTOR_PLAN;
  type Reading = { scale: { status: string; denominator: number | null; cotes: number; consistent_cotes: number }; detection: number;
    groups: Array<{ id: string; name: string; class: string | null; source: string | null; confidence: number | null; keyword: { class: string | null };
      length_m: number | null; segments: number; geometry: number[] }>;
    networks: Array<{ network: string; length_m: number | null }>; run: { id: string; answers: number; applied: number } | null };
  const byName = (reading: Reading) => Object.fromEntries(reading.groups.map((group) => [group.name, group]));
  // Compile the lab's vectors page and routes before the browser asserts on them, in one batch (as takeoff-lab.e2e.ts does).
  const admin = await labSessionCookies(fixtureEmail);
  const warm = await Promise.all([`${lab}/vectors`, `${lab}/verdicts`, "/api/admin/takeoff/lab", "/api/admin/takeoff/lab/runs", vectorsApi,
    `/api/admin/takeoff/lab/documents/${LAB_VECTOR_DOCUMENT}`]
    .map((pathname) => fetch(new URL(pathname, localOrigin), { headers: { cookie: admin.header }, redirect: "manual", signal: AbortSignal.timeout(120_000) })
      .then(async (response) => { await response.arrayBuffer(); return [pathname, response.status] as const; })));
  expect(warm.filter(([, status]) => status !== 200)).toEqual([]);

  await browser.setViewport({ width: 1440, height: 900 });
  await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
  const prefix = `ARMY-lab-vectors-${Date.now()}`;
  const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };

  // Keywords alone: the cote verifies 1/50, FICTIF_EF is EF and measured, FICTIF_RESEAU_2 is left to Decisions.
  const keywordReading = await apiRequest<{ data: Reading }>(browser, "GET", vectorsApi);
  expect(keywordReading.status).toBe(200);
  expect(keywordReading.body.data.scale).toMatchObject({ status: "verified", denominator: LAB_VECTOR_PLAN.denominator, cotes: 1, consistent_cotes: 1 });
  const keywordGroups = byName(keywordReading.body.data);
  expect(Object.keys(keywordGroups).sort()).toEqual([cote.layer, keyword.layer, decisions.layer].sort());
  expect(keywordGroups[keyword.layer]).toMatchObject({ class: "EF", source: "keyword", keyword: { class: "EF" }, length_m: 5, segments: 1 });
  expect(keywordGroups[cote.layer]).toMatchObject({ class: "cotation", source: "keyword" });
  expect(keywordGroups[decisions.layer]).toMatchObject({ class: null, source: null, keyword: { class: null }, length_m: 3, segments: 1 });
  expect(keywordGroups[decisions.layer].geometry).toHaveLength(4);
  expect(keywordReading.body.data.networks.map((entry) => [entry.network, entry.length_m])).toEqual([["EF", 5]]);
  expect(keywordReading.body.data.run).toBeNull();

  await app.open(`${localOrigin}${lab}/vectors`);
  await expect(screen.getByRole("link", "Vecteurs", { exact: true })).toHaveAttribute("aria-current", "page");
  const documentChoice = screen.getByRole("region", "Calques et couleurs", { exact: true })
    .getByRole("combobox", "Document", { exact: true });
  await documentChoice.selectOption({ value: LAB_VECTOR_DOCUMENT });
  const rows = screen.getByRole("list", "Groupes de tracés", { exact: true }).getByRole("listitem");
  const row = (layer: string) => rows.filter({ hasText: layer });
  const shown = screen.getByText(/éléments affichés$/);
  const lengths = screen.getByRole("list", "Longueurs mesurées", { exact: true });
  const drawn = browser.locator("svg[aria-label='Groupes de tracés affichés'] path");
  await expect(screen.getByText("Échelle 1/50 vérifiée par une cote", { exact: true })).toBeVisible();
  await expect(screen.getByText("Détection 78 %", { exact: true })).toBeVisible();
  await expect(rows).toHaveCount(3);
  await expect(row(keyword.layer)).toContainText("EF · mots-clés");
  await expect(row(cote.layer)).toContainText("cotation · mots-clés");
  await expect(row(decisions.layer)).toContainText("à revoir");
  await expect(lengths.getByRole("listitem")).toHaveCount(1);
  await expect(lengths).toContainText("EF 5,00 m");
  if (process.env.E2E_ARMY_NATIVE_WEBMCP === "1") {
    await expect.poll(async () => (await browser.webmcp.tools()).some(t => t.name === "lire_axes_feuille")).toBe(true);
    expect(await browser.webmcp.callTool("lire_axes_feuille", {})).toMatchObject({
      page: 1, echelle: "verified", denominateur: 50, axes: [{ reseau: "EF", longueurEnPlanM: 5 }],
    });
    expect(await browser.webmcp.callTool("lire_verticales_feuille", {})).toMatchObject({
      page: 1, statut: "no_legend", totalIndices: null, points: [], suivant: null,
    });
  }
  await expect(shown).toHaveText("3 / 3 éléments affichés");
  await expect(drawn).toHaveCount(3);
  await expect.poll(() => browser.evaluate(() => [document.scrollingElement!.scrollHeight, window.innerHeight])
    .then(([scrollHeight, innerHeight]) => scrollHeight <= innerHeight)).toBe(true);

  // « Classer avec Decisions »: one call for the one group the keywords leave, its image drawn by the server.
  const launch = screen.getByRole("button", "Classer avec Decisions", { exact: true });
  await expect(launch).toBeEnabled();
  const launched = await launchLabRun(browser, () => launch.click());
  expect(launched.status).toBe(201);
  await expect(row(decisions.layer)).toContainText(/EU\s80\s%\s·\sDecisions/);
  await expect(row(keyword.layer)).toContainText("EF · mots-clés");
  await expect(lengths.getByRole("listitem")).toHaveCount(2);
  await expect(lengths).toContainText("EF 5,00 m");
  await expect(lengths).toContainText("EU 3,00 m");
  await expect(screen.getByText("Détection 100 %", { exact: true })).toBeVisible();
  const panel = screen.getByRole("region", "Classement Decisions", { exact: true });
  await expect(panel).toContainText("Terminé");
  const bars = panel.getByRole("list", `Probabilités · ${decisions.layer}`, { exact: true });
  // The bars show Decisions' probabilities (EU 0.9); the class, its margin over the next one (0.8).
  await expect(bars.getByRole("listitem").first()).toContainText(/EU.*90\s%/);
  const sent = (await readTransport()).slice(transportStart);
  expect(sent.filter((entry) => entry.provider === "decisions-fixture")).toEqual([
    { provider: "decisions-fixture", questions: 1, task: "vector-groups", images: 1 },
  ]);
  expect((await readTransport()).filter((entry) => entry.provider === "forbidden")).toEqual([]);

  // The stored run: one Decisions configuration, its usage the call's, one question element for the group asked.
  const runFiles = (await readdir(path.join(labOutputDir, "runs"))).filter((name) => name.endsWith(".json"));
  expect(runFiles).toHaveLength(1);
  const run = JSON.parse(await readFile(path.join(labOutputDir, "runs", runFiles[0]), "utf8"));
  const reseau = keywordGroups[decisions.layer];
  expect(run).toMatchObject({ status: "complete", stop: null, crop: null, task: { id: "classe-de-calque", kind: "choice" },
    document: { id: LAB_VECTOR_DOCUMENT, source: "dataset", pages: 1 }, prompt: { base: "takeoff-vector-groups-v2" } });
  expect(run.prompt.version).toMatch(/^takeoff-vector-groups-v2\+[0-9a-f]{64}$/);
  expect(run.configs).toHaveLength(1);
  expect(run.configs[0]).toMatchObject({ provider: "decisions", model: "gpt-6-luna", status: "ok", usage: { total: 1 } });
  expect(run.configs[0].elements.map((element: { kind: string; key: string; label: string; detail: string; json: { answer: unknown } }) =>
    [element.kind, element.key, element.label, element.detail, element.json.answer])).toEqual([
    ["question", reseau.id, decisions.layer, "EU", { class: "EU", confidence: 0.8, status: "answered", via: "batch" }],
  ]);
  expect(JSON.parse(run.configs[0].raw).results).toHaveLength(1);
  const applied = await apiRequest<{ data: Reading }>(browser, "GET", `${vectorsApi}&run=${run.id}`);
  expect(applied.status).toBe(200);
  expect(byName(applied.body.data)[decisions.layer]).toMatchObject({ class: "EU", source: "decisions", confidence: 0.8, keyword: { class: null } });
  expect(applied.body.data.networks.map((entry) => [entry.network, entry.length_m])).toEqual([["EF", 5], ["EU", 3]]);
  expect(applied.body.data.run).toMatchObject({ id: run.id, answers: 1, applied: 1 });

  // Alt-click on a layer's box shows that layer alone.
  await screen.getByRole("checkbox", `Afficher ${keyword.layer}`, { exact: true }).click({ modifiers: ["Alt"] });
  await expect(shown).toHaveText("1 / 3 éléments affichés");
  await expect(drawn).toHaveCount(1);
  await expect(screen.getByRole("checkbox", `Afficher ${decisions.layer}`, { exact: true })).not.toBeChecked();
  await screen.getByRole("button", "Tout afficher", { exact: true }).click();
  await expect(shown).toHaveText("3 / 3 éléments affichés");
  await expect(screen.getByRole("status", "Chargement du plan")).toBeHidden();
  const screenshot1440 = await app.screenshot("lab-vectors-1440");
  await browser.setViewport({ width: 1920, height: 1080 });
  await expect.poll(() => browser.evaluate(() => [document.scrollingElement!.scrollHeight, window.innerHeight])
    .then(([scrollHeight, innerHeight]) => scrollHeight <= innerHeight)).toBe(true);
  await expect(screen.getByRole("status", "Chargement du plan")).toBeHidden();
  const screenshot1920 = await app.screenshot("lab-vectors-1920");

  // The run's element is judged like any lab answer.
  await screen.getByRole("link", "Verdicts", { exact: true }).click();
  await expect(browser).toHaveURL(/\/dashboard\/admin\/takeoff\/lab\/verdicts$/);
  await screen.getByLabel("Campagne", { exact: true }).selectOption({ value: run.campaign });
  await expect(screen.getByLabel("Tâche", { exact: true })).toContainText("Classe de calque (groupes de tracés)");
  await expect(screen.getByRole("article", "Élément à juger")).toContainText(decisions.layer);

  // Development aliases work; non-admin members and anonymous requests remain refused.
  const otherHost = await rawLabRequest(port, { method: "GET", path: vectorsApi, host: `localhost:${port}`, cookie: admin.header });
  expect(otherHost.status).toBe(200);
  const otherHostPage = await rawLabRequest(port, { method: "GET", path: `${lab}/vectors`, host: `localhost:${port}`, cookie: admin.header });
  expect(otherHostPage.body).not.toContain("Labo métré indisponible");
  expect(otherHostPage.body).toContain("Classer avec Decisions");
  const member = await createLocalChatGptOwner();
  await querySql(`update public.tenant_memberships set role='engineer' where user_id='${member.userId}';`);
  const engineer = await labSessionCookies(member.email);
  const memberApi = await rawLabRequest(port, { method: "GET", path: vectorsApi, host: `127.0.0.1:${port}`, cookie: engineer.header });
  expect([memberApi.status, JSON.parse(memberApi.body).error?.code]).toEqual([403, "TAKEOFF_LAB_ADMIN_ONLY"]);
  const memberPage = await rawLabRequest(port, { method: "GET", path: `${lab}/vectors`, host: `127.0.0.1:${port}`, cookie: engineer.header });
  expect(memberPage.body).toContain("réservé aux administrateurs");
  expect(memberPage.body).not.toContain("Classer avec Decisions");
  const anonymous = await rawLabRequest(port, { method: "GET", path: vectorsApi, host: `127.0.0.1:${port}` });
  expect(anonymous.status).toBe(403);
  expect((await readdir(path.join(labOutputDir, "runs"))).filter((name) => name.endsWith(".json"))).toHaveLength(1);

  // An essai answered after the document changed stays with its own page: the new selection is never read with it.
  const otherDocument = "fixture-army-chatgpt-plan";
  await app.open(`${localOrigin}${lab}/vectors`);
  await documentChoice.selectOption({ value: LAB_VECTOR_DOCUMENT });
  await expect(rows).toHaveCount(3);
  const heldStart = (await readTransport()).length;
  await setDecisionsControl({ hold: true });
  let relaunched: Awaited<ReturnType<typeof launchLabRun>>;
  try {
    relaunched = await launchLabRun(browser, async () => {
      await launch.click();
      await expect.poll(async () => (await readTransport()).slice(heldStart).filter((entry) => entry.provider === "decisions-fixture").length).toBe(1);
      await documentChoice.selectOption({ value: otherDocument });
      await setDecisionsControl({});
    });
  } finally {
    await setDecisionsControl({});
  }
  expect(relaunched.status).toBe(201);
  const staleRunId = (relaunched.body as { data: { id: string } }).data.id;
  await expect(screen.getByText(/Ce classement porte sur une autre sélection/)).toBeVisible();
  await expect(documentChoice).toHaveValue(otherDocument);
  await expect(panel).toContainText("« Classer avec Decisions » demande une classe");
  await expect(screen.getByText("Cet essai porte sur une autre page ou un autre document.", { exact: true })).toHaveCount(0);
  const staleRun = JSON.parse(await readFile(path.join(labOutputDir, "runs", `lab-${staleRunId}.json`), "utf8"));
  expect(staleRun).toMatchObject({ status: "complete", document: { id: LAB_VECTOR_DOCUMENT }, configs: [{ status: "ok" }] });
  expect((await readdir(path.join(labOutputDir, "runs"))).filter((name) => name.endsWith(".json"))).toHaveLength(2);
  await recordEvidence(army, "lab-vectors-classification", { document: LAB_VECTOR_DOCUMENT, runId: run.id, promptVersion: run.prompt.version,
    keywordReading: { scale: keywordReading.body.data.scale, networks: keywordReading.body.data.networks },
    classified: { group: reseau.id, class: "EU", confidence: 0.8, networks: applied.body.data.networks },
    decisionsCalls: sent.filter((entry) => entry.provider === "decisions-fixture"), externalApiCalled: false,
    refusals: { otherHost: otherHost.status, member: memberApi.status, anonymous: anonymous.status },
    staleRun: { id: staleRunId, document: staleRun.document.id, shownOn: otherDocument, appliedToNewSelection: false },
    screenshots: { screenshot1440, screenshot1920 } });
});

// Reprise des prix (docs/metier/reprise-des-prix.md) : Decisions et le forfait ChatGPT ne reçoivent que les lignes
// à vérifier, leurs réponses restent des propositions jusqu'à ce que l'utilisateur les retienne.
if (!existsSync(liveProbePath)) test("PRX02 Decisions and the ChatGPT plan arbitrate only the price reuse lines to review, as proposals", {
  tags: ["critical", "local", "chatgpt", "engine-v3"], session: "army", timeout: 600_000,
}, async ({ app, screen, browser }) => {
  if (!await preparePlanFixture()) throw new Error("PRX02 requires its own temporary ChatGPT fixture.");
  try {
    await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
    const { client, userId } = await localClient();
    const member = await client.from("tenant_memberships").select("tenant_id").eq("user_id", userId).single();
    expect(member.error).toBeNull();
    const prefix = `ARMY-local-prx-${Date.now()}`;
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    await restrictCriticalBrowser(browser, ui.app, army);
    const readTransport = async () => (await readFile(transportLog, "utf8")).trim().split("\n").filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>).filter((entry) => !isAbsorbedClientAbort(entry));
    await verifyPriceReuseArbitration(ui, army, { userId, tenantId: member.data!.tenant_id }, readTransport);
    expect((await readTransport()).filter((entry) => entry.provider === "forbidden")).toEqual([]);
  } finally {
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});
