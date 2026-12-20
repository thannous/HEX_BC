import { openPlanSend } from "../takeoff/plan-sheet-actions";
import { createHash, randomUUID } from "node:crypto";
import { readOwnedEntries } from "../takeoff/item-table-support";
import { launchPreparedPlanSet } from "../takeoff/prepared-takeoff";
import {
  closePosteDetails, fictionalSendPlanPdf, posteFigure, readOwnedLines, seedItemSendAffaire, seedRetainDestination,
} from "../takeoff/poste-send-support";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { PDFDocument, rgb } from "pdf-lib";
import { afterAll, beforeAll } from "@e2e-dev/web";
import { hydratingTest as test } from "../critical/hydrated-navigation";
import { expect, secrets } from "e2e";

import { buildAffaireIntakeStoragePath, createEmptyAffaireIntakeExtractedMetadata } from "@/lib/affaires/intake";
import type { CoverageWorkspace } from "@/lib/estimates/source-coverage-contracts";
import { PRICING_ROUND_FREE_PRICE_REFUSAL } from "@/lib/assistant/pricing-round-contract";


import {
  apiRequest, createEstimateViaWizard, createLineViaApi, expectEditorSavedByShortcut, readEstimate, recordEvidence, restrictCriticalBrowser,
} from "../critical/fixtures";
import { hydratedUi, signIn } from "../critical/hydration-support";
import {
  chatGptLocalServer,
  isAbsorbedClientAbort,
  liveProbePath,
  localChatGptClient,
  openProjectAssistant,
  writeDecisionsControl,
  writePlanFixture,
  type ChatGptLiveProbe,
} from "./chatgpt-local-journey-support";
import { compileChatGptRoutes, TAKEOFF_JOURNEY_WAVES } from "./chatgpt-server-support";
import { waitForAutoSave } from "../critical/wait-for-auto-save";
import { querySql } from "./engine-v3-support";
import { showLeftColumns } from "../shell-columns-support";

// Decisions proposals, the vectors lab, price reuse, material requests and the estimate assistant.
// Each chatgpt-local-intake-* journey file starts its own server.
const server = chatGptLocalServer({ apiKeyFixture: !existsSync(liveProbePath) });
let localOrigin: string;
let fixtureStore: string | undefined;
let liveProbe: ChatGptLiveProbe | null = null;
let transportLog: string;
let decisionsControl: string;
let fixtureEmail: string;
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
  ({ origin: localOrigin, email: fixtureEmail, liveProbe, transportLog, decisionsControl } = await server.start());
});
// ASSIST02 launches a job and reads its review. Warm the takeoff routes in bounded waves.
for (const wave of TAKEOFF_JOURNEY_WAVES) beforeAll(() => server.compileTakeoffRoutes(wave));
beforeAll(() => compileChatGptRoutes(localOrigin, fixtureEmail, "takeoff-activity"));
// LOCALREV01 opens the same preparation panel as LOCAL01, including the deferred dashboard poll.
beforeAll(() => compileChatGptRoutes(localOrigin, fixtureEmail, "takeoff-launch-panel"));

afterAll(() => server.stop(fixtureStore));

type Envelope<T> = { ok: boolean; data: T };
type LocalClient = Awaited<ReturnType<typeof localChatGptClient>>["client"];

/**
 * A classified fictional CCTP of two pages for the owned affaire, kept as the estimate's verified reference copy, and
 * a writer of its requirements, each cited on page 2. A requirement is created « Non arbitré ».
 */
async function provisionCctpReference(browser: Parameters<typeof apiRequest>[0], client: LocalClient, userId: string,
  projectId: string, versionId: string, prefix: string) {
  const project = await client.from("estimate_projects").select("tenant_id")
    .eq("id", projectId).eq("name", prefix).eq("user_id", userId).single();
  expect(project.error).toBeNull();
  const tenantId = project.data!.tenant_id;
  const fileName = "CCTP-assistant.pdf";
  const uploadId = randomUUID(), documentId = randomUUID();
  const storagePath = buildAffaireIntakeStoragePath({ tenantId, projectId, uploadId, documentId, fileName });
  const pdf = await PDFDocument.create();
  pdf.addPage().drawText("ARMY - CCTP fictif");
  pdf.addPage().drawText("ARMY - Calfeutrer les reservations");
  const bytes = await pdf.save();
  const scope = { project_id: projectId, tenant_id: tenantId, created_by: userId };
  const upload = await client.from("affaire_intake_uploads").insert({
    ...scope, id: uploadId, status: "ready", completed_at: new Date().toISOString(),
  });
  expect(upload.error).toBeNull();
  const document = await client.from("affaire_intake_documents").insert({
    ...scope, id: documentId, upload_id: uploadId, storage_path: storagePath, file_name: fileName,
    mime_type: "application/pdf", size_bytes: bytes.length, upload_status: "uploaded",
    classification_status: "classified", document_kind: "cctp", classification_source: "heuristic",
    classified_at: new Date().toISOString(), confidence: 1, issues: [], extracted_metadata: createEmptyAffaireIntakeExtractedMetadata(),
  });
  expect(document.error).toBeNull();
  const stored = await client.storage.from("affaire-intake").upload(storagePath, bytes, { contentType: "application/pdf" });
  expect(stored.error).toBeNull();

  const sourcePath = `/api/estimates/${versionId}/source-review`;
  const prepared = await apiRequest<Envelope<{ copy: { copyId: string; sha256: string } }>>(browser, "POST", sourcePath + "/copies", {
    documentId, expectedRevision: 0, preparationKey: randomUUID(),
  });
  expect(prepared.status, JSON.stringify(prepared.body)).toBe(201);
  const copy = prepared.body.data.copy;
  const confirmed = await apiRequest(browser, "POST", sourcePath + "/reference", {
    copyId: copy.copyId, expectedRevision: 0, idempotencyKey: randomUUID(), reviewedSha256: copy.sha256,
    reason: "Copie du CCTP fictif de recette.",
  });
  expect(confirmed.status, JSON.stringify(confirmed.body)).toBe(201);

  const requirement = async (prescription: string, options: { id?: string; line?: string; wholeProject?: boolean } = {}) => {
    const requirementId = options.id ?? randomUUID();
    const saved = await apiRequest(browser, "POST", sourcePath + "/requirements", {
      operation: "create", requirementId, operationKey: randomUUID(), expectedRevision: 0, expectedReferenceRevision: 1,
      payload: {
        prescription, expectedService: prescription,
        scope: { mode: options.wholeProject ? "whole_project" : "unspecified", zoneId: null, networkId: null, dpgfLotId: null },
        completeness: "partial", completenessReason: null,
        citations: [{ id: randomUUID(), copyId: copy.copyId, page: 2, folio: "CVC-01", excerpt: "Calfeutrer les réservations." }],
        links: options.line ? [{ id: randomUUID(), kind: "line", itemId: options.line, justification: "Repris dans la ligne du devis." }] : [],
      },
    });
    expect(saved.status, JSON.stringify(saved.body)).toBe(201);
    return requirementId;
  };
  return { copy, fileName, requirement, tenantId };
}

// The AI reading of a material request's photo: the office asks, the photo it sees (turned or not) reaches the member's
// plan as stored, and what the model read becomes draft lines through the routes of the lines, added or, on the
// office's choice, in place of the drafts. The provider is the fixture: it proves the chain, the shape of the request
// and what becomes of a loose answer, not what a real model reads on a sheet.
if (!existsSync(liveProbePath)) test("MRIA01 the photo of a material request is read on the ChatGPT plan into draft lines, added then replaced on the office's choice", {
  tags: ["critical", "local", "chatgpt", "material-requests"], session: "army", timeout: 420_000,
}, async ({ app, screen, browser }) => {
  if (!await preparePlanFixture()) throw new Error("MRIA01 requires its own temporary ChatGPT fixture.");
  try {
    await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
    const prefix = `ARMY-local-mria-${Date.now()}`;
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    await restrictCriticalBrowser(browser, ui.app, army);
    const ids = await createEstimateViaWizard(ui, { projectName: prefix, title: "Demande photo" }, army);
    const readTransport = async () => (await readFile(transportLog, "utf8")).trim().split("\n").filter(Boolean)
      .map((entry) => JSON.parse(entry) as Record<string, unknown>).filter((entry) => !isAbsorbedClientAbort(entry));
    const readings = async () => (await readTransport()).filter((entry) => entry.task === "material-request-photo");
    await setDecisionsControl({ materialPhotoModels: true });
    const choosePhotoModel = async (modelId: string, reasoningEffort: string) => {
      const original = screen.getByRole("dialog", "Original de la demande", { exact: true });
      const settings = original.getByRole("button", "Réglages IA", { exact: true });
      await settings.click(DEV_SERVER_WORK);
      const options = screen.getByRole("dialog", "Réglages IA", { exact: true });
      const model = options.getByRole("combobox", "Modèle d’analyse", { exact: true });
      const effort = options.getByRole("combobox", "Effort de raisonnement", { exact: true });
      await model.selectOption({ value: modelId });
      await expect(model).toHaveValue(modelId);
      await expect(effort.getByRole("option", "Sans raisonnement", { exact: true })).toHaveCount(0);
      await effort.selectOption({ value: reasoningEffort });
      await expect(effort).toHaveValue(reasoningEffort);
      await settings.click();
    };

    type RequestLine = { id: string; position: number; original_text: string | null; quantity: number | null; quantity_doubtful: boolean;
      unit: string | null; dimension: string | null; product_type: string | null; material: string | null; material_precision: string | null;
      zone: string | null; status: string };
    type RequestDetail = { request: { id: string }; files: { id: string; rotation: number }[]; lines: RequestLine[];
      photoAnalysis: { status: string } | null };
    type Envelope<T> = { ok: boolean; data: T };
    const base = `/api/affaires/${ids.projectId}/material-requests`;
    const created = await apiRequest<Envelope<RequestDetail>>(browser, "POST", base, {});
    expect(created.status).toBe(201);
    const requestId = created.body.data.request.id;
    const read = async () => {
      const response = await apiRequest<Envelope<RequestDetail>>(browser, "GET", `${base}/${requestId}`);
      expect(response.status).toBe(200);
      return response.body.data;
    };
    // The request says that its screen may offer the reading: the member's plan is connected on this instance.
    expect((await read()).photoAnalysis).toMatchObject({ status: "available" });

    // On first open the editor starts its background reads while the photo upload needs its own routes.
    // Compile them together on this server before measuring the upload and reading back its persisted file.
    await compileChatGptRoutes(localOrigin, fixtureEmail, "material-request-original");

    const openOriginal = async () => {
      await ui.app.open(`/dashboard/affaires/${ids.projectId}/demandes-materiel/${requestId}`);
      await screen.getByRole("button", "Voir l’original", { exact: true }).click(DEV_SERVER_WORK);
    };
    await openOriginal();
    const original = screen.getByRole("dialog", "Original de la demande", { exact: true });
    // No photo, no reading to offer.
    await expect(original.getByText("Aucune pièce jointe.", { exact: true })).toBeVisible();
    await expect(original.getByRole("button", "Analyser la photo avec l’IA", { exact: true })).toHaveCount(0);

    // A 1x1 PNG, generated here: no real photograph in a public repository.
    const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", prefix);
    await mkdir(directory, { recursive: true });
    const photo = path.join(directory, "demande-papier.png");
    await writeFile(photo, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64"));
    await browser.locator('input[type="file"][aria-label="Fichiers à ajouter"]').first().setInputFiles([photo]);
    await expect.poll(async () => (await read()).files.length, DEV_SERVER_WORK).toBe(1);
    // The office turns the photo: the bytes stay as stored, and the model is told how to read them upright.
    await original.getByRole("button", "Tourner à droite", { exact: true }).click();
    await expect.poll(async () => (await read()).files[0].rotation, DEV_SERVER_WORK).toBe(90);
    expect(await readings()).toEqual([]);

    const analyze = original.getByRole("button", "Analyser la photo avec l’IA", { exact: true });
    await choosePhotoModel("gpt-6.2-astra", "xhigh");
    await analyze.click();
    await expect.poll(async () => (await read()).lines.length, { timeout: 120_000 }).toBe(2);
    const columns = (line: RequestLine) => [line.position, line.original_text, line.quantity, line.quantity_doubtful, line.unit,
      line.dimension, line.product_type, line.material, line.material_precision, line.zone, line.status];
    const READ = [
      [1, "12 coudes cuivre Ø22 à sertir", 12, false, "u", "Ø 22", "coude", "cuivre", "à sertir", "R+3", "draft"],
      // A quantity given as text and flagged, a size given as a number, a material the model could not read.
      [2, "7 vannes [illisible] 20", 7, true, null, "20", "vanne", null, null, null, "draft"],
    ];
    const first = await read();
    expect(first.lines.map(columns)).toEqual(READ);
    const reading = { provider: "chatgpt-fixture", task: "material-request-photo", detail: "high", turned: true };
    const astra = { ...reading, model: "gpt-6.2-astra", reasoningEffort: "xhigh" };
    expect(await readings()).toEqual([astra]);
    await expect(original.getByRole("status").filter({ hasText: "2 lignes créées en brouillon" })).toBeVisible();
    const screenshot = await app.screenshot("material-request-photo-analysis");

    // Drafts exist: nothing is read again before the office has chosen, and its choice replaces exactly those drafts.
    await choosePhotoModel("gpt-6.2-sol", "high");
    await analyze.click();
    const replace = original.getByRole("button", "Remplacer les 2 lignes", { exact: true });
    await expect(replace).toBeVisible();
    await expect(original.getByRole("button", "Ajouter à la suite", { exact: true })).toBeVisible();
    expect(await readings()).toHaveLength(1);
    await replace.click();
    const firstIds = first.lines.map((line) => line.id);
    await expect.poll(async () => {
      const lines = (await read()).lines;
      return lines.length === 2 && lines.every((line) => !firstIds.includes(line.id));
    }, { timeout: 120_000 }).toBe(true);
    expect((await read()).lines.map(columns)).toEqual(READ);
    expect(await readings()).toEqual([astra, { ...reading, model: "gpt-6.2-sol", reasoningEffort: "high" }]);

    // Adding a PDF original beside the photo: rendered without rotation buttons and read alongside the photo.
    const pdfOriginal = path.join(directory, "liste-materiel.pdf");
    const pdfDoc = await PDFDocument.create();
    pdfDoc.addPage().drawText("4 brides inox DN 50 - Local technique");
    await writeFile(pdfOriginal, await pdfDoc.save());
    await browser.locator('input[type="file"][aria-label="Fichiers à ajouter"]').first().setInputFiles([pdfOriginal]);
    await expect.poll(async () => (await read()).files.length, DEV_SERVER_WORK).toBe(2);
    await expect(original.getByText("Original 2 sur 2", { exact: true })).toBeVisible();
    await expect(original.getByRole("button", "Tourner à droite", { exact: true })).toHaveCount(0);
    await expect(original.getByRole("link", "Télécharger", { exact: true })).toBeVisible();
    await original.getByRole("button", "Analyser les originaux avec l’IA", { exact: true }).click();
    await original.getByRole("button", "Remplacer les 2 lignes", { exact: true }).click();
    await expect.poll(async () => (await read()).lines.length, { timeout: 120_000 }).toBe(3);
    const WITH_PDF = [
      ...READ,
      [3, "4 brides inox DN 50", 4, false, "u", "DN 50", "bride", "inox", null, "Local technique", "draft"],
    ];
    expect((await read()).lines.map(columns)).toEqual(WITH_PDF);
    expect((await readTransport()).filter((entry) => entry.provider === "forbidden")).toEqual([]);

    await recordEvidence(army, "material-request-photo-analysis", {
      projectId: ids.projectId, requestId, lines: WITH_PDF, readings: await readings(), screenshot, provider: "fixture",
    });
  } finally {
    await setDecisionsControl({});
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});

if (!existsSync(liveProbePath)) test("MRIA02 a supplier quote PDF is compared with the sent request without changing the lines or quote", {
  tags: ["critical", "local", "chatgpt", "material-requests"], session: "army", timeout: 420_000,
}, async ({ app, screen, browser }) => {
  if (!await preparePlanFixture()) throw new Error("MRIA02 requires its own temporary ChatGPT fixture.");
  const prefix = `ARMY-local-quote-${Date.now()}`;
  const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", prefix);
  try {
    await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    await restrictCriticalBrowser(browser, ui.app, army);
    const ids = await createEstimateViaWizard(ui, { projectName: prefix, title: "Comparaison de devis" }, army);
    type Envelope<T> = { ok: boolean; data: T };
    type Line = { id: string; quantity: number };
    type Quote = { id: string; status: string; files: unknown[]; lines: { unit_price_ht_cents: number | null }[] };
    const base = `/api/affaires/${ids.projectId}/material-requests`;
    const created = await apiRequest<Envelope<{ request: { id: string } }>>(browser, "POST", base, {});
    expect(created.status).toBe(201);
    const requestId = created.body.data.request.id;
    const requestPath = `${base}/${requestId}`;
    const lines = await apiRequest<Envelope<{ lines: Line[] }>>(browser, "POST", `${requestPath}/lines`, {
      lines: [
        { product_type: "Rondelle M8", quantity: 100, unit: "u" },
        { product_type: "Tube DN 75", quantity: 2, unit: "ml" },
      ],
    });
    expect(lines.status).toBe(201);
    const [first, second] = lines.body.data.lines;
    const supplierName = `${prefix} Comptoir fictif`;
    const supplier = await apiRequest<Envelope<{ item: { id: string } }>>(browser, "POST", "/api/suppliers", {
      action: "create", item: { name: supplierName, is_active: true },
    });
    expect(supplier.status).toBe(201);
    const message = "Bonjour, pouvez-vous me faire un prix :\n- 100 u Rondelle M8\n- 2 ml Tube DN 75\nRetrait au comptoir\nMerci !";
    const quote = await apiRequest<Envelope<{ item: Quote }>>(browser, "POST", `${requestPath}/quotes`, {
      supplier_id: supplier.body.data.item.id, line_ids: [first.id, second.id], message, with_references: false,
    });
    expect(quote.status).toBe(201);
    expect((await apiRequest(browser, "PATCH", `${requestPath}/lines/${first.id}`, { quantity: 70 })).status).toBe(200);

    await ui.app.open(`/dashboard/affaires/${ids.projectId}/demandes-materiel/${requestId}?etape=devis`);
    const comparisonCard = screen.getByRole("article", `Devis ${supplierName}`, { exact: true });
    await expect(comparisonCard).toBeVisible(DEV_SERVER_WORK);
    await mkdir(directory, { recursive: true });
    const pdfPath = path.join(directory, "devis-fictif.pdf");
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText("ARMY-Q2 - Rondelles M8 - 1 boite de 50 - 4,20 EUR HT");
    await writeFile(pdfPath, await pdf.save());
    const picker = browser.locator(`input[type="file"][aria-label="Pièces à joindre au devis ${supplierName}"]`).first();
    await picker.setInputFiles([pdfPath]);

    const compare = comparisonCard.getByRole("button", "Comparer le devis à la demande", { exact: true });
    await expect(compare).toBeEnabled(DEV_SERVER_WORK);
    await compare.click();

    const table = comparisonCard.getByRole("table").filter({ hasText: "Proposé dans la pièce" });
    await expect(table.getByText("Quantité insuffisante", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect(table.getByText("50 u / 100 u (-50)", { exact: true })).toBeVisible();
    await expect(table.getByText("Absent du devis", { exact: true })).toBeVisible();
    await expect(table.getByText("· p. 1", { exact: true })).toBeVisible();
    const after = await apiRequest<Envelope<{ lines: Line[] }>>(browser, "GET", requestPath);
    expect(after.body.data.lines.map((line) => line.quantity)).toEqual([70, 2]);
    const saved = await apiRequest<Envelope<{ items: Quote[] }>>(browser, "GET", `${requestPath}/quotes`);
    expect(saved.body.data.items[0]).toMatchObject({
      status: "requested", lines: [{ unit_price_ht_cents: null }, { unit_price_ht_cents: null }],
    });
    const screenshot = await app.screenshot("material-request-quote-comparison");
    await recordEvidence(army, "material-request-quote-comparison", {
      projectId: ids.projectId, requestId, provider: "fixture", requested: 100, offered: 50, difference: -50, screenshot,
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});

// Assistant (lot 1): a question asked in the estimate editor is answered from what the application's engine computed,
// streamed with the reads it took, cited by line, and kept in a conversation private to its author. The provider is
// the fixture: it proves the loop, the rights and the persistence, not the quality of a real model's answer.
if (!existsSync(liveProbePath)) test("ASSIST01 the assistant answers in the estimate editor from the engine's amounts and keeps the conversation", {
  tags: ["critical", "local", "chatgpt"], session: "army", timeout: 420_000,
}, async ({ app, screen, browser }) => {
  if (!await preparePlanFixture()) throw new Error("ASSIST01 requires its own temporary ChatGPT fixture.");
  try {
    await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
    const { client, userId } = await localClient();
    const tenant = await client.rpc("current_tenant_id");
    expect(tenant.error).toBeNull();
    const prefix = `ARMY-local-assistant-${Date.now()}`;
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    await restrictCriticalBrowser(browser, ui.app, army);
    const ids = await createEstimateViaWizard(ui, { projectName: prefix, title: "Assistant" }, army);
    const line = await createLineViaApi(browser, ids.versionId, "ARMY tube cuivre assistant", { quantity: 3, unit_price_ht_cents: 1250 });
    // Independent truth: the totals the estimate API stores for this draft, not what the assistant says.
    const estimate = await readEstimate(browser, ids.versionId);
    expect(estimate.version.total_ht_cents).toBeGreaterThan(0);
    const euros = (cents: number) => `${Math.trunc(cents / 100)},${String(cents % 100).padStart(2, "0")} €`;
    const total = euros(estimate.version.total_ht_cents);
    const readTransport = async () => (await readFile(transportLog, "utf8")).trim().split("\n").filter(Boolean)
      .map((entry) => JSON.parse(entry) as Record<string, unknown>).filter((entry) => !isAbsorbedClientAbort(entry));

    // A conversation cannot be written into by its identifier alone: the server reads it as its author's, or refuses it.
    const unknownThread = await apiRequest(browser, "POST", "/api/assistant/session/messages", {
      content: "Question sans conversation", context: { kind: "project", projectId: ids.projectId, screen: { screen: "affaire" } },
      history: [], conversation: { projectId: ids.projectId, threadId: "00000000-0000-4000-8000-0000000000a5" },
      userId, tenantId: String(tenant.data), aiSettings: { source: "chatgpt_plan", model: "army-plan-model", effort: null },
    });
    expect(unknownThread.status).toBe(404);

    await ui.app.open(`/dashboard/estimates/${ids.versionId}/edit`);
    const question = "Quel est le total de ce devis ?";
    const panel = await openProjectAssistant(screen);
    // The status line under the field: the source as a quiet button, named after it, that opens « Réglages IA ».
    const settings = screen.getByRole("region", "Assistant MergeOne", { exact: true })
      .getByRole("button", /^(?:.+ · )?Réglages IA$/);
    // Source, model and effort share the assistant's one settings menu.
    await settings.click();
    const settingsMenu = screen.getByRole("dialog", "Réglages IA", { exact: true });
    await expect(settingsMenu.getByLabel("Source d’IA", { exact: true })).toHaveValue("chatgpt_plan", DEV_SERVER_WORK);
    await expect(settingsMenu.getByLabel("Modèle", { exact: true })).toHaveValue("army-plan-model");
    await settingsMenu.getByLabel("Effort de raisonnement", { exact: true }).selectOption({ value: "high" });
    await settings.click();
    await panel.getByTestId("assistant-input").fill(question);
    await panel.getByTestId("assistant-send").click();
    const answer = panel.getByTestId("assistant-message-assistant");
    await expect(answer).toContainText(`Le total HT du devis est de ${total}.`, DEV_SERVER_WORK);
    await expect(answer).toHaveAttribute("data-status", "complete");
    // Once answered, the readings that worked leave no trace (what they were is saved, read below).
    await expect(answer.getByTestId("assistant-activity")).toHaveCount(0);
    // The panel opened on one question: the whole conversation shows the question above its answer.
    await panel.getByRole("button", "Toute la conversation", { exact: true }).click();
    await expect(panel.getByTestId("assistant-message-user")).toHaveText(question);
    // The page behind the assistant’s panel stays usable: the editor’s own toolbar still answers.
    await expect(screen.getByTestId("estimate-page-toolbar-more-actions-button")).toBeEnabled();
    const screenshot = await app.screenshot("assistant-estimate-answer");

    // Three requests reached the plan: two reads asked by the model, then its answer; nothing else.
    const sent = (await readTransport()).filter((entry) => entry.task === "assistant");
    expect(sent.map((entry) => entry.step)).toEqual([0, 1, 2]);
    expect(sent.every((entry) => entry.question === question && entry.toolChoice === "auto" && entry.model === "army-plan-model")).toBe(true);
    expect(sent.map((entry) => entry.reasoningEffort)).toEqual(["high", "high", "high"]);
    expect((await readTransport()).filter((entry) => entry.provider === "forbidden")).toEqual([]);

    // Persistence, as its author: the question, then the complete answer with what it read.
    const saved = await client.from("assistant_messages").select("role, status, content, activity, model, token_usage").order("created_at");
    expect(saved.error).toBeNull();
    expect(saved.data).toEqual([
      { role: "user", status: "complete", content: question, activity: [], model: null, token_usage: null },
      { role: "assistant", status: "complete", model: "army-plan-model",
        token_usage: expect.objectContaining({ reasoningEffort: "high" }),
        content: `Le total HT du devis est de ${total}. La ligne [[ligne:${ids.versionId}/${line.id}|${line.title}]] vaut ${total}.`,
        activity: [{ name: "lire_devis", activity: "Lecture du devis", ok: true },
          { name: "lire_lignes_devis", activity: "Lecture des lignes du devis", ok: true }] },
    ]);

    // The cited line opens in the editor, and the conversation is open again after a real reload, named after its question.
    const citation = answer.getByTestId("assistant-line-link");
    await expect(citation).toHaveText(line.title);
    await citation.click();
    await expect(ui.browser).toHaveURL(new RegExp(`focusItemId=${line.id}`));
    await ui.browser.reload();
    await openProjectAssistant(screen);
    // The panel's heading is the conversation's name.
    const title = (name: string) => panel.getByRole("heading", name, { exact: true });
    await expect(panel.getByTestId("assistant-message-assistant")).toContainText(`Le total HT du devis est de ${total}.`, DEV_SERVER_WORK);
    await expect(title(question)).toBeVisible();
    // A new conversation, then the affaire's conversations: the first one is found again by its question.
    await panel.getByTestId("assistant-new-thread").click();
    await expect(panel.getByTestId("assistant-message-assistant")).toHaveCount(0);
    await expect(title("Nouvelle conversation")).toBeVisible();
    await panel.getByTestId("assistant-conversations").click();
    await screen.getByRole("menuitem", question, { exact: true }).click();
    await expect(panel.getByTestId("assistant-message-assistant")).toContainText(`Le total HT du devis est de ${total}.`, DEV_SERVER_WORK);

    // Its author deletes it, messages included, once confirmed.
    await panel.getByTestId("assistant-conversations").click();
    await screen.getByRole("menuitem", "Supprimer la conversation", { exact: true }).click();
    await screen.getByRole("menuitem", "Confirmer la suppression de la conversation", { exact: true }).click();
    await expect(panel.getByTestId("assistant-message-assistant")).toHaveCount(0, DEV_SERVER_WORK);
    await expect.poll(async () => (await client.from("assistant_messages").select("id")).data?.length, DEV_SERVER_WORK).toBe(0);
    expect((await client.from("assistant_threads").select("id")).data).toEqual([]);

    await recordEvidence(army, "assistant-estimate-answer", { ids, lineId: line.id, totalHtCents: estimate.version.total_ht_cents,
      providerRequests: sent.length, provider: "fixture", liveModel: false, screenshot });

    // The chatbox on the editor: Ctrl+J opens it into its composer and folds it back to its button; the selected line's
    // saved calculation is drawn from the engine reading, with the amounts the grid shows; the lines without a price
    // filter the grid. None of it asks the model.
    const unpriced = await createLineViaApi(browser, ids.versionId, "ARMY ligne sans prix assistant", { quantity: 2, unit_price_ht_cents: 0 });
    const providerRequests = (await readTransport()).length;
    await ui.browser.setViewport({ width: 1280, height: 800 });
    await ui.browser.reload();
    const assistant = screen.getByRole("region", "Assistant MergeOne", { exact: true });
    // From 64rem the assistant's entry is at the rail's foot; the editor starts with the rail folded.
    await showLeftColumns(screen);
    const toggle = screen.getByRole("banner", "MergeOne", { exact: true }).getByTestId("assistant-toggle");
    await expect(toggle).toBeVisible(DEV_SERVER_WORK);
    await expect(assistant).toBeHidden();
    await ui.browser.keyboard.press("Control+j");
    // The linked line can arrive after Ctrl+J. It must leave the keyboard in the composer.
    await expect(screen.getByLabel(`Quantité pour ${line.title}`, { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect(browser.locator("#mergeone-assistant textarea:focus")).toHaveCount(1, DEV_SERVER_WORK);
    await ui.browser.keyboard.press("Control+j");
    await expect(assistant).toBeHidden();
    await expect(toggle).toBeFocused();
    await ui.browser.keyboard.press("Control+j");
    await browser.locator(`[role="gridcell"]:has(input[aria-label="Quantité pour ${line.title}"])`).click(DEV_SERVER_WORK);
    // The label of the next message names the selected line.
    await expect(assistant.getByTestId("assistant-context-chip", { visible: true })).toHaveText(`Ligne · ${line.title}`, DEV_SERVER_WORK);
    const actions = assistant.getByRole("group", "Actions de la page", { exact: true });
    await actions.getByRole("button", "Expliquer ce calcul", { exact: true }).click();
    const card = assistant.getByRole("article", `Calcul de la ligne ${line.title}`, { exact: true });
    await expect(card).toBeVisible(DEV_SERVER_WORK);
    await expect(browser.locator('#mergeone-assistant [role="log"][aria-label="Conversation"]')).toContainText("Explique le calcul de cette ligne");
    // The meta line is set in capitals (typo-meta): its rendered text is read without regard to case.
    await expect(card).toContainText(/Calcul enregistré · brouillon/i);
    const cents = (text: string | null) => Math.round(Number((text ?? "").replace(/[^\d,.-]/g, "").replace(",", ".")) * 100);
    const cardValue = async (label: string) => cents(await card.getByRole("row").filter({ hasText: label }).getByRole("cell").last().textContent());
    const gridUnitPrice = cents(await screen.getByLabel(`Prix de vente unitaire HT pour ${line.title}`, { exact: true }).inputValue());
    const gridTotal = cents(await browser.locator(`[data-estimate-item-id="${line.id}"] [data-estimate-column="total_price"]`).textContent());
    expect(gridTotal).toBeGreaterThan(0);
    expect({ unitPrice: await cardValue("Prix unitaire"), total: await cardValue("Total de la ligne") })
      .toEqual({ unitPrice: gridUnitPrice, total: gridTotal });
    await expect(actions.getByRole("button", "1 ligne sans prix", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    const lineCardScreenshot = await app.screenshot("assistant-chatbox-line-card-1280");
    await ui.browser.setViewport({ width: 390, height: 844 });
    await expect(card).toBeVisible();
    await expect.poll(() => browser.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    const mobileScreenshot = await app.screenshot("assistant-chatbox-line-card-390");
    await ui.browser.setViewport({ width: 1280, height: 800 });

    // The card's comparison is the editor's own panel for this line; the shortcut leaves that modal alone.
    await card.getByRole("button", "Comparer les fournisseurs", { exact: true }).click();
    const comparison = screen.getByRole("dialog", "Comparer fournisseurs", { exact: true });
    await expect(comparison).toContainText(line.title, DEV_SERVER_WORK);
    await ui.browser.keyboard.press("Control+j");
    // The modal hides the page from the accessibility tree: the chatbox is found by its element.
    await expect(browser.locator("#mergeone-assistant")).toBeVisible();
    await ui.browser.keyboard.press("Escape");
    await expect(comparison).toBeHidden();

    // The line without a price sits in a collapsed section: the chip opens it to show the line.
    const unpricedSection = browser.locator(`[data-estimate-item-id="${unpriced.parent_id}"]`);
    await unpricedSection.getByRole("button", "Replier la section", { exact: true }).click();
    await expect(screen.getByLabel(`Quantité pour ${unpriced.title}`, { exact: true })).toHaveCount(0);
    await actions.getByRole("button", "1 ligne sans prix", { exact: true }).click();
    await expect(screen.getByLabel(`Quantité pour ${line.title}`, { exact: true })).toHaveCount(0, DEV_SERVER_WORK);
    await expect(screen.getByLabel(`Quantité pour ${unpriced.title}`, { exact: true })).toBeVisible();
    await expect(browser.locator(`[data-estimate-item-id="${unpriced.id}"]:focus-within`)).toHaveCount(1);
    expect((await readTransport()).length).toBe(providerRequests);

    // What blocks the send (TI-742). Independent truth: the gating API. The chip counts the blockers the editor already
    // read; the card reads the check again at the click, once, without the model; the line without a price is named under
    // its flag, and its title shows that line in the grid, out of its collapsed section, with the focus on it.
    const gating = await apiRequest<{ data: { gating: { blockingFlags: { key: string; label: string }[] } } }>(
      browser, "GET", `/api/estimates/${ids.versionId}/gating`);
    expect(gating.status).toBe(200);
    const blockingFlags = gating.body.data.gating.blockingFlags;
    const missingPrice = blockingFlags.find((flag) => flag.key === "missing_price");
    if (!missingPrice) throw new Error("The draft must be blocked by its line without a price.");
    const pageActions: string[] = [];
    const editorPath = `/dashboard/estimates/${ids.versionId}/edit`;
    await browser.route(`**${editorPath}*`, async (route) => {
      if (route.request.method === "POST") pageActions.push(new URL(route.request.url).pathname);
      await route.fallback();
    });
    const sendChip = actions.getByRole("button", `Ce qui bloque l’envoi ${blockingFlags.length}`, { exact: true });
    await sendChip.click();
    const sendCard = assistant.getByRole("article", "Contrôle d’envoi", { exact: true });
    await expect(sendCard).toBeVisible(DEV_SERVER_WORK);
    await expect(browser.locator('#mergeone-assistant [role="log"][aria-label="Conversation"]')).toContainText("Qu’est-ce qui bloque l’envoi ?");
    const blockers = sendCard.getByRole("region", `Bloquants (${blockingFlags.length})`, { exact: true });
    for (const flag of blockingFlags) await expect(blockers).toContainText(flag.label);
    expect(pageActions).toEqual([editorPath]);
    await browser.unroute(`**${editorPath}*`);
    const sendCardScreenshot = await app.screenshot("assistant-chatbox-send-card-1280");
    await unpricedSection.getByRole("button", "Replier la section", { exact: true }).click();
    await expect(screen.getByLabel(`Quantité pour ${unpriced.title}`, { exact: true })).toHaveCount(0);
    await blockers.getByRole("link", unpriced.title, { exact: true }).click();
    await expect(screen.getByLabel(`Quantité pour ${unpriced.title}`, { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect(browser.locator(`[data-estimate-item-id="${unpriced.id}"]:focus-within`)).toHaveCount(1);
    expect((await readTransport()).length).toBe(providerRequests);
    await recordEvidence(army, "assistant-chatbox-line-card", { ids, lineId: line.id, unpricedLineId: unpriced.id,
      unitPriceCents: gridUnitPrice, totalCents: gridTotal, blockingFlags: blockingFlags.map(({ key, label }) => ({ key, label })),
      sendCardPageActions: pageActions.length, screenshots: [lineCardScreenshot, mobileScreenshot, sendCardScreenshot] });
  } finally {
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});


// A finished fictional plan job is read from the review screen, then refused from another affaire.
if (!existsSync(liveProbePath)) test("ASSIST02 takeoff review reads its job and rejects another affaire", {
  tags: ["critical", "local", "chatgpt"], session: "army", timeout: 420_000,
}, async ({ app, screen, browser }) => {
  if (!await preparePlanFixture()) throw new Error("ASSIST02 requires its temporary fixture.");
  try {
    await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
    const prefix = `ARMY-assistant-takeoff-${Date.now()}`;
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const ids = await createEstimateViaWizard(ui, { projectName: prefix, title: "Métré assistant" }, army);
    const { jobId } = await launchPreparedPlanSet(ui, army, ids);
    const read = () => apiRequest<{ data: { job: { status: string }; items: { data: Array<{ designation: string; quantity: number; unit: string }> } } }>(browser, "GET", `/api/takeoff/jobs/${jobId}`);
    await expect.poll(async () => (await read()).body.data.job.status, { timeout: 120_000 }).toBe("completed");
    const detail = (await read()).body.data;
    expect(detail.items.data).toEqual(expect.arrayContaining([expect.objectContaining({ designation: "Tuyauterie cuivre DN20", quantity: 12.5, unit: "m" })]));
    const other = await createEstimateViaWizard(ui, { projectName: `${prefix}-other`, title: "Autre affaire" }, army);
    await ui.app.open(`/dashboard/affaires/${ids.projectId}/takeoff/${jobId}/review?versionId=${ids.versionId}`);
    const panel = await openProjectAssistant(screen);
    await panel.getByTestId("assistant-input").fill(`ASSIST02 ${jobId}`);
    await panel.getByTestId("assistant-send").click();
    const answer = panel.getByTestId("assistant-message-assistant");
    await expect(answer).toContainText("Tuyauterie cuivre DN20 : 12.5 m", DEV_SERVER_WORK);
    await expect(answer).toHaveAttribute("data-status", "complete");
    await expect(answer.getByTestId("assistant-activity")).toHaveCount(0);
    const screenshot = await app.screenshot("assistant-takeoff-answer");
    await ui.app.open(`/dashboard/estimates/${other.versionId}/edit`);
    await openProjectAssistant(screen);
    await panel.getByTestId("assistant-input").fill(`ASSIST02 ${jobId}`);
    await panel.getByTestId("assistant-send").click();
    await expect(answer).toContainText("Ce métré n’appartient pas à l’affaire de cette conversation.", DEV_SERVER_WORK);
    await expect(answer).toHaveAttribute("data-status", "complete");
    await expect(answer).not.toContainText("Tuyauterie cuivre DN20");
    await recordEvidence(army, "assistant-takeoff-answer", { ids, other, jobId, quantity: 12.5, provider: "fixture", screenshot });
  } finally {
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});


if (!existsSync(liveProbePath)) test("ASSIST03 timeout is explained and retry keeps one question", {
  tags: ["critical", "local", "chatgpt"], session: "army", timeout: 300_000,
}, async ({ app, screen, browser }) => {
  if (!await preparePlanFixture()) throw new Error("ASSIST03 requires its temporary fixture.");
  try {
    await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
    const { client } = await localClient();
    const prefix = `ARMY-assistant-timeout-${Date.now()}`;
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const ids = await createEstimateViaWizard(ui, { projectName: prefix, title: "Assistant délai" }, army);
    await createLineViaApi(browser, ids.versionId, "ARMY tube délai", { quantity: 3, unit_price_ht_cents: 1250 });
    const total = (await readEstimate(browser, ids.versionId)).version.total_ht_cents;
    const euros = `${Math.trunc(total / 100)},${String(total % 100).padStart(2, "0")} €`;
    await ui.app.open(`/dashboard/estimates/${ids.versionId}/edit`);
    const panel = await openProjectAssistant(screen);
    const question = "Quel est le total après délai ?";
    await setDecisionsControl({ timeoutWriting: true });
    await panel.getByTestId("assistant-input").fill(question);
    await panel.getByTestId("assistant-send").click();
    await expect(panel.getByTestId("assistant-error")).toHaveText("La réponse a dépassé le délai autorisé. Réessayez avec une question plus ciblée.", DEV_SERVER_WORK);
    await expect(panel.getByTestId("assistant-message-user")).toHaveText(question);
    await setDecisionsControl({});
    await panel.getByTestId("assistant-retry").click();
    await expect(panel.getByTestId("assistant-message-assistant").last()).toContainText(`Le total HT du devis est de ${euros}.`, DEV_SERVER_WORK);
    const thread = await client.from("assistant_threads").select("id").eq("project_id", ids.projectId).single();
    expect(thread.error).toBeNull();
    await expect.poll(async () => (await client.from("assistant_messages").select("role, status, content").eq("thread_id", thread.data!.id).order("created_at")).data, DEV_SERVER_WORK)
      .toEqual(expect.arrayContaining([expect.objectContaining({ role: "assistant", status: "complete" })]));
    const saved = await client.from("assistant_messages").select("role, status, content, error_code").eq("thread_id", thread.data!.id).order("created_at");
    expect(saved.error).toBeNull();
    expect(saved.data?.filter(message => message.role === "user")).toEqual([
      { role: "user", status: "complete", content: question, error_code: null },
    ]);
    expect(saved.data?.filter(message => message.status === "failed")).toEqual([
      expect.objectContaining({ role: "assistant", error_code: "AI_TIMEOUT" }),
    ]);
    await recordEvidence(army, "assistant-timeout-retry", { ids, questionCount: 1, provider: "fixture", screenshot: await app.screenshot("assistant-timeout-retry") });
  } finally {
    await setDecisionsControl({});
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});


// Assistant (lot 2): a question on the dossier lists the affaire's documents, reads a page range of its fictional PDF and
// answers with a page citation that opens the dossier's preview; a citation of a page it never read stays plain text;
// the same document asked from another affaire is refused. The provider is the fixture: it proves the reads, the rights,
// the framing of the document as data and the citation check, not what a real model understands of a CCTP.

if (!existsSync(liveProbePath)) test("ASSIST06 voice uses the current WebMCP page with a simulated peer", {
  tags: ["critical", "local", "chatgpt"], session: "army", timeout: 120_000,
}, async ({ app, screen, browser }) => {
  if (!await preparePlanFixture()) throw new Error("ASSIST06 requires its own temporary ChatGPT fixture.");
  await browser.addInitScript(() => {
    type Tool = { name: string; execute: (input: object, context: { signal: AbortSignal }) => Promise<{ page?: string }> };
    const tools = new Map<string, Tool>();
    Object.defineProperty(document, "modelContext", { configurable: true, value: {
      async registerTool(tool: Tool, { signal }: { signal: AbortSignal }) {
        tools.set(tool.name, tool);
        signal.addEventListener("abort", () => tools.delete(tool.name), { once: true });
      },
    } });
    Object.defineProperty(window, "__readAssistantPage", { value: async () => {
      const tool = tools.get("lire_page_assistant");
      const result = await tool?.execute({}, { signal: new AbortController().signal });
      return result?.page ?? null;
    } });

    class FakeChannel extends EventTarget {
      send() { throw new Error("The voice data channel is receive-only"); }
    }
    class FakePeer extends EventTarget {
      channel = new FakeChannel();
      iceGatheringState = "new";
      localDescription: { type: string; sdp: string } | null = null;
      addTrack(track: { enabled: boolean }) {
        (window as Window & { __assistantOutgoingTrack?: { enabled: boolean } }).__assistantOutgoingTrack = track;
      }
      createDataChannel(label: string) {
        if (label !== "oai-events") throw new Error("Unexpected channel");
        return this.channel;
      }
      createOffer() { return Promise.resolve({ type: "offer", sdp: "v=0 without candidates" }); }
      setLocalDescription() {
        queueMicrotask(() => {
          this.iceGatheringState = "complete";
          this.localDescription = { type: "offer", sdp: "v=0 fake offer with candidates" };
          this.dispatchEvent(new Event("icegatheringstatechange"));
        });
        return Promise.resolve();
      }
      setRemoteDescription() {
        for (const event of [{ type: "session.started" }, { type: "session.output_transcript.delta", delta: "L’écart est de 2 140 euros HT." }]) {
          this.channel.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(event) }));
        }
        return Promise.resolve();
      }
      close() {
        const page = window as Window & { __voicePeersClosed?: number };
        page.__voicePeersClosed = (page.__voicePeersClosed ?? 0) + 1;
      }
    }
    Object.defineProperty(window, "RTCPeerConnection", { value: FakePeer });
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { value: async () => {
      const track = { enabled: true, stop() {} };
      return { getAudioTracks: () => [track], getTracks: () => [track] };
    } });
  });
  const endpoint = "**/api/assistant/voice/session";
  const events = "**/api/assistant/voice/session?id=*";
  await browser.route(events, (route) => route.fulfill({
    contentType: "text/event-stream",
    body: [
      { type: "activity", label: "Comparaison de deux devis" },
      { type: "answer", id: "answer-fixture", text: "L’écart est de 2 140,50 € HT." },
    ].map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
  }));
  let stops = 0;
  let verifyProfileKey = true;
  const sources: string[] = [];
  await browser.route(endpoint, async (route) => {
    if (route.request.method === "DELETE") {
      stops += 1;
      await route.fulfill({ json: { ok: true, data: { status: "closed" } } });
      return;
    }
    const request = JSON.parse(route.request.postData ?? "{}");
    expect(request.sdp).toBe("v=0 fake offer with candidates");
    expect(request.page).toBe("home");
    expect(request.scope).toEqual({ context: { kind: "home" } });
    expect(request.aiSettings?.connectionId).toMatch(/^[a-f0-9-]{36}$/i);
    if (verifyProfileKey) {
      expect(request.aiSettings?.source).toBe("personal_api_key");
      await route.fallback();
      return;
    }
    sources.push(request.aiSettings?.source);
    await route.fulfill({ status: 201, json: { ok: true, data: {
      id: "68608032-1822-4d7d-b561-c5f01bec7ae1", source: "personal_api_key", sdp: "v=0 fake answer",
    } } });
  });
  try {
    await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const assistant = screen.getByRole("region", "Assistant MergeOne", { exact: true });
    const start = assistant.getByRole("button", "Démarrer la voix", { exact: true });
    await ui.app.open("/dashboard/affaires");
    await screen.getByTestId("assistant-toggle").click();
    await expect(assistant.getByText("Forfait ChatGPT", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    // Without an API key the source does not allow the voice: no microphone.
    await expect(start).toHaveCount(0);
    expect(sources).toEqual([]);

    const readPage = () => browser.evaluate(async () => await (window as Window & {
      __readAssistantPage?: () => Promise<string | null>;
    }).__readAssistantPage?.() ?? null);
    await ui.app.open("/dashboard/profile");
    await expect.poll(readPage, DEV_SERVER_WORK).toBe("Mon profil");
    const keyEntry = screen.getByRole("region", "Accès IA").getByRole("region", "Clé API");
    await keyEntry.getByLabel("Clé API OpenAI", { exact: true }).fill(secrets.get("lab-api-key"));
    await keyEntry.getByRole("button", "Vérifier et enregistrer", { exact: true }).click();
    await expect(keyEntry.getByText("Clé reconnue", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await ui.app.open("/dashboard");
    await expect.poll(readPage, DEV_SERVER_WORK).toBe("Accueil");
    await screen.getByTestId("assistant-toggle").click();
    await expect(assistant.getByText("Forfait ChatGPT", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    const selectVoice = async () => {
      await expect(start).toHaveCount(0);
      const settings = assistant.getByRole("button", /Réglages IA$/);
      await settings.click();
      const menu = screen.getByRole("dialog", "Réglages IA", { exact: true });
      await menu.getByLabel("Source d’IA", { exact: true }).selectOption({ value: "personal_api_key" });
      await settings.click();
      await expect(start).toBeEnabled(DEV_SERVER_WORK);
    };
    await selectVoice();
    // First click reaches the application server. The provider fixture compares the bearer with the registered
    // fictional key's digest and rejects the session before a sideband connection. Then use the simulated peer.
    const verifiedStarts = async () => (await readFile(transportLog, "utf8")).split("\n").filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>)
      .filter((entry) => entry.provider === "api-key-fixture" && entry.operation === "voice" && entry.keyMatched === true && entry.status === 401).length;
    const before = await verifiedStarts();
    await start.click();
    await expect(assistant.getByRole("alert")).toContainText("OpenAI a refusé cette clé.", DEV_SERVER_WORK);
    expect(await verifiedStarts()).toBe(before + 1);
    await selectVoice();
    verifyProfileKey = false;
    await start.click();
    await expect(assistant.getByRole("region", "Transcription de la réponse vocale", { exact: true }))
      .toHaveText("L’écart est de 2 140 euros HT.");
    await expect(assistant.getByText("À l’écoute", { exact: true })).toBeVisible();
    await expect(assistant.getByText("Comparaison de deux devis", { exact: true })).toBeVisible();
    // One conversation: the voice's written answer is an answer of the conversation. While the voice runs, the chatbox
    // folds into its voice bar: no header, no composer, the latest answer, the time since the start and its maximum.
    const conversation = browser.locator('#mergeone-assistant [role="log"][aria-label="Conversation"]');
    await expect(conversation.getByText("L’écart est de 2 140,50 € HT.", { exact: true })).toBeVisible();
    await expect(assistant.getByRole("button", "Réduire l’assistant", { exact: true })).toBeHidden();
    await expect(assistant.getByRole("textbox", "Votre message à l’assistant", { exact: true })).toBeHidden();
    await expect(assistant.getByText(/^\d\d:\d\d \/ 10:00$/)).toBeVisible();
    await expect(assistant.getByText(/^≈ \d+,\d\d \$$/)).toBeVisible();
    await browser.setViewport({ width: 1280, height: 800 });
    await app.screenshot("assistant-chatbox-voice-1280");
    await browser.setViewport({ width: 390, height: 844 });
    const microphoneEnabled = () => browser.evaluate(() =>
      (window as Window & { __assistantOutgoingTrack?: { enabled: boolean } }).__assistantOutgoingTrack?.enabled ?? null);
    await expect.poll(microphoneEnabled).toBe(true);
    await assistant.getByRole("button", "Couper le micro", { exact: true }).click();
    await expect(assistant.getByText("Micro coupé", { exact: true })).toBeVisible();
    await expect.poll(microphoneEnabled).toBe(false);
    await expect(assistant.getByRole("button", "Arrêter la voix", { exact: true })).toBeVisible();
    await expect(conversation.getByText("L’écart est de 2 140,50 € HT.", { exact: true })).toBeVisible();
    expect(stops).toBe(0);
    expect(sources).toEqual(["personal_api_key"]);
    await expect.poll(() => browser.evaluate(() => {
      const controls = document.querySelectorAll('#mergeone-assistant button[aria-label="Réactiver le micro"], #mergeone-assistant button[aria-label="Arrêter la voix"]');
      return controls.length === 2 && Array.from(controls).every((control) => {
        const { left, right, width } = control.getBoundingClientRect();
        return width > 0 && left >= 0 && right <= window.innerWidth;
      });
    })).toBe(true);
    await app.screenshot("assistant-chatbox-microphone-muted-390");
    await assistant.getByRole("button", "Réactiver le micro", { exact: true }).click();
    await expect(assistant.getByText("À l’écoute", { exact: true })).toBeVisible();
    await expect.poll(microphoneEnabled).toBe(true);
    await expect.poll(() => browser.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await app.screenshot("assistant-chatbox-voice-390");
    await browser.setViewport({ width: 1280, height: 800 });
    await assistant.getByRole("button", "Arrêter la voix", { exact: true }).click();
    await expect(assistant.getByText("Session vocale terminée", { exact: true })).toBeVisible();
    await expect(conversation.getByText("L’écart est de 2 140,50 € HT.", { exact: true })).toBeVisible();
    await expect(assistant.getByRole("textbox", "Votre message à l’assistant", { exact: true })).toBeVisible();
    await expect(assistant.getByRole("button", "Réduire l’assistant", { exact: true })).toBeVisible();
    expect(sources).toEqual(["personal_api_key"]);
    expect(stops).toBe(1);

    // Folded during a session, the chatbox stops it and comes back whole: no voice bar, the composer and the header.
    const peersClosed = () => browser.evaluate(() => (window as Window & { __voicePeersClosed?: number }).__voicePeersClosed ?? 0);
    const closedBefore = await peersClosed();
    await selectVoice();
    await start.click();
    await expect(assistant.getByRole("button", "Arrêter la voix", { exact: true })).toBeFocused(DEV_SERVER_WORK);
    await ui.browser.keyboard.press("Escape");
    await expect(assistant).toBeHidden();
    await expect.poll(() => stops, DEV_SERVER_WORK).toBe(2);
    await expect.poll(peersClosed).toBeGreaterThan(closedBefore);
    await screen.getByTestId("assistant-toggle").click();
    await expect(assistant.getByRole("textbox", "Votre message à l’assistant", { exact: true })).toBeVisible();
    await expect(assistant.getByRole("button", "Réduire l’assistant", { exact: true })).toBeVisible();
    await expect(assistant.getByRole("button", "Arrêter la voix", { exact: true })).toHaveCount(0);
    await expect(start).toHaveCount(0);
    expect(sources).toEqual(["personal_api_key", "personal_api_key"]);
  } finally {
    await browser.unroute(events);
    await browser.unroute(endpoint);
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});

if (!existsSync(liveProbePath)) test("ASSIST07 WebMCP and written questions follow estimate selection, open the CCTP review and stage material before a real save", {
  tags: ["critical", "local", "chatgpt"], session: "army", timeout: 420_000,
}, async ({ app, screen, browser }) => {
  await browser.addInitScript(() => {
    type Tool = { name: string; execute(input: object, context: { signal: AbortSignal }): Promise<object> };
    const tools = new Map<string, Tool>();
    Object.defineProperty(document, "modelContext", { configurable: true, value: {
      async registerTool(tool: Tool, { signal }: { signal: AbortSignal }) {
        tools.set(tool.name, tool);
        signal.addEventListener("abort", () => { if (tools.get(tool.name) === tool) tools.delete(tool.name); }, { once: true });
      },
    } });
    Object.defineProperty(window, "__assistantWorkflowTool", {
      value: (name: string, input: object) => tools.get(name)?.execute(input, { signal: new AbortController().signal }),
    });
    Object.defineProperty(window, "__assistantWorkflowToolNames", { value: () => [...tools.keys()] });
  });
  const call = async (name: string, input: object = {}) => JSON.parse(await browser.evaluate(async (serialized) => {
    const args = JSON.parse(String(serialized)) as { name: string; input: object };
    const run = (window as Window & { __assistantWorkflowTool?: (name: string, input: object) => Promise<object> }).__assistantWorkflowTool;
    return JSON.stringify(await run?.(args.name, args.input) ?? null);
  }, JSON.stringify({ name, input })));
  const prefix = `ARMY-assistant-parcours-${Date.now()}`;
  const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
  await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
  const ui = hydratedUi({ app, screen, browser }, localOrigin);
  const { client, userId } = await localClient();
  const { projectId, versionId } = await createEstimateViaWizard(ui, { projectName: prefix, title: "Parcours assistant" }, army);
  const first = await createLineViaApi(browser, versionId, "Support ARMY", { description: "u", quantity: 3, unit_price_ht_cents: 1250 });
  const second = await createLineViaApi(browser, versionId, "Repère ARMY", { description: "u", quantity: 2, unit_price_ht_cents: 2000 });

  // Give the owned affaire a classified fictional CCTP. The assistant journey starts once the dossier exists.
  const { copy, requirement } = await provisionCctpReference(browser, client, userId, projectId, versionId, prefix);
  const unlinked = await requirement("Calfeutrement ARMY");
  // Linked to a line but never arbitrated: still to arbitrate (TI-743).
  const linkedOnly = await requirement("Support déjà lié ARMY", { line: first.id });

  await ui.app.open(`/dashboard/estimates/${versionId}/edit`);
  const lineTool = () => call("lire_ligne_selectionnee");
  // Wait for this estimate's tools to be registered before checking that the line tool is absent.
  await expect.poll(() => browser.evaluate(() => {
    const names = (window as Window & { __assistantWorkflowToolNames?: () => string[] }).__assistantWorkflowToolNames;
    return (names?.() ?? []).filter((name) => name === "lire_ligne_selectionnee" || name === "revoir_exigences_cctp");
  }), DEV_SERVER_WORK).toEqual(["revoir_exigences_cctp"]);
  for (const [line, amount] of [[first, "37,50"], [second, "40,00"]] as const) {
    // The grid renders before its draft lease enables cell selection.
    await browser.locator(`[role="gridcell"]:has(input:enabled[aria-label="Quantité pour ${line.title}"])`).click(DEV_SERVER_WORK);
    await expect.poll(lineTool, DEV_SERVER_WORK).toMatchObject({
      id: line.id, designation: line.title, quantite: line.quantity, calcul: { total_ht: expect.stringContaining(amount) },
    });
  }
  // The page's send check, read only (TI-742): the labels of the gating API, the lines priced, the version without a PDF.
  const gating = await apiRequest<{ data: { gating: { blockingFlags: { label: string }[]; warningFlags: { label: string }[] } } }>(
    browser, "GET", `/api/estimates/${versionId}/gating`);
  expect(gating.status).toBe(200);
  const blockers = await call("lire_blocages_envoi") as { brouillon: boolean; bloquants: { libelle: string; nombre: number }[];
    avertissements: { libelle: string }[] };
  expect(blockers.brouillon).toBe(true);
  expect(blockers.bloquants.map(({ libelle }) => libelle)).toEqual(gating.body.data.gating.blockingFlags.map(({ label }) => label));
  expect(blockers.avertissements.map(({ libelle }) => libelle)).toEqual(gating.body.data.gating.warningFlags.map(({ label }) => label));
  expect(blockers.bloquants.find(({ libelle }) => libelle === "PDF absent")?.nombre).toBeGreaterThan(0);
  const beforeReview = await readEstimate(browser, versionId);
  const report = await call("revoir_exigences_cctp", { ouvrirPremiere: true });
  const cited = { copyId: copy.copyId, page: 2, excerpt: "Calfeutrer les réservations.", fileName: "CCTP-assistant.pdf" };
  expect(report).toEqual({
    items: [{ id: unlinked, prescription: "Calfeutrement ARMY", citation: cited },
      { id: linkedOnly, prescription: "Support déjà lié ARMY", citation: cited }].sort((a, b) => a.id < b.id ? -1 : 1),
    nextAfterId: null, canDecide: true, aperçu_affiché: true,
  });
  const sheet = screen.getByRole("dialog", "Revue du CCTP", { exact: true });
  await expect(sheet.getByText("Calfeutrement ARMY", { exact: true })).toBeVisible(DEV_SERVER_WORK);
  await expect(sheet.getByText("Support déjà lié ARMY", { exact: true })).toBeVisible();
  const pdfFrame = browser.locator('iframe[title="CCTP-assistant.pdf · page PDF 2"]');
  await expect(pdfFrame).toHaveAttribute("src", /^blob:.*#page=2$/, DEV_SERVER_WORK);
  const unchanged = await readEstimate(browser, versionId);
  expect(unchanged.version.total_ht_cents).toBe(beforeReview.version.total_ht_cents);
  expect(unchanged.items.map(({ id, line_total_ht_cents }) => [id, line_total_ht_cents]))
    .toEqual(beforeReview.items.map(({ id, line_total_ht_cents }) => [id, line_total_ht_cents]));
  await sheet.getByRole("button", "Fermer", { exact: true }).click();

  const technician = await apiRequest<Envelope<{ item: { id: string } }>>(browser, "POST", "/api/material-request-technicians", { name: prefix + " Alex" });
  expect(technician.status, JSON.stringify(technician.body)).toBe(201);
  const base = `/api/affaires/${projectId}/material-requests`;
  const requests = async () => {
    const result = await apiRequest<Envelope<{ items: { id: string }[] }>>(browser, "GET", base);
    expect(result.status).toBe(200);
    return result.body.data.items;
  };
  await ui.app.open(`/dashboard/affaires/${projectId}/demandes-materiel`);
  const name = "preparer_demande_materiel";
  await expect.poll(() => call(name, { intention: "correction" }), DEV_SERVER_WORK).toMatchObject({ clarification: expect.any(String) });
  // TI-744: the draft is a card of the chatbox, which it opens.
  const card = screen.getByRole("form", "Brouillon de demande de matériel", { exact: true });
  await expect(card).toHaveCount(0);
  expect(await requests()).toEqual([]);
  const line = (number: number) => card.getByRole("button", new RegExp(`^Ligne ${number} :`));
  // With the card open, the chatbox keeps its header and its whole composer on screen and clickable, the send button of
  // its row included: what sits at their centre is them, not the application bar above nor the edge of the screen.
  // Names what is not reachable; empty when all are. A disabled button takes no pointer: what sits at its centre is then
  // the chatbox element holding it, which still proves nothing else covers it.
  const reachable = () => browser.evaluate(() => ["Réduire l’assistant", "Votre message à l’assistant", "Envoyer"].filter((label) => {
    const shown = Array.from(window.document.querySelectorAll(`#mergeone-assistant [aria-label="${label}"]`))
      .filter((element) => element.getBoundingClientRect().width > 0);
    return !shown.some((target) => {
      const box = target.getBoundingClientRect();
      const hit = window.document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
      if (!hit) return false;
      if (hit === target || target.contains(hit)) return true;
      return getComputedStyle(target).pointerEvents === "none" && hit.contains(target) && Boolean(hit.closest("#mergeone-assistant"));
    });
  }));
  const listScrollsInCard = () => browser.evaluate(() => {
    const list = window.document.querySelector('#mergeone-assistant [role="log"] ol[aria-label="Lignes de la demande"]');
    return list ? list.scrollHeight > list.clientHeight : false;
  });
  const dictation = {
    intention: "nouvelle_demande", neededOn: "2026-12-03",
    lines: [{ productType: "Coude", quantity: 12, unit: "pièce", dimension: "DN 50" }],
  };
  expect(await call(name, { ...dictation, lines: Array.from({ length: 51 }, () => dictation.lines[0]) }))
    .toEqual({ erreur: "Les informations de la demande de matériel sont invalides." });
  await expect(card).toHaveCount(0);
  expect(await call(name, dictation)).toMatchObject({ message: expect.stringContaining("brouillon") });
  // WebMCP brings no words the server can check: its figures stay to check.
  await expect(line(1)).toHaveAttribute("aria-label", "Ligne 1 : Coude, à vérifier", DEV_SERVER_WORK);
  await card.getByRole("button", "Abandonner", { exact: true }).click();
  await expect(card).toHaveCount(0);
  expect(await requests()).toEqual([]);

  await call(name, dictation);
  await card.getByLabel("Technicien", { exact: true }).selectOption({ value: technician.body.data.item.id });
  await line(1).click();
  // The quantity the member types is theirs; the size proposed still waits for their check.
  await card.getByLabel("Quantité", { exact: true }).fill("14");
  await expect(card.getByRole("button", "Marquer la quantité vérifiée", { exact: true })).toHaveCount(0);
  const save = card.getByRole("button", "Enregistrer le brouillon", { exact: true });
  await expect(save).toBeDisabled();
  await card.getByRole("button", "Marquer la dimension vérifiée", { exact: true }).click();
  expect(await requests()).toEqual([]);
  await save.click();
  const saved = screen.getByRole("link", "Ouvrir la demande", { exact: true });
  await expect(saved).toBeVisible(DEV_SERVER_WORK);
  await expect.poll(async () => (await requests()).length, DEV_SERVER_WORK).toBe(1);
  const [{ id: requestId }] = await requests();
  await expect(saved).toHaveAttribute("href", `/dashboard/affaires/${projectId}/demandes-materiel/${requestId}`);
  const persisted = await apiRequest<Envelope<{ request: object; lines: object[] }>>(browser, "GET", `${base}/${requestId}`);
  expect(persisted.status).toBe(200);
  expect(persisted.body.data).toMatchObject({
    request: {
      project_id: projectId, technician_id: technician.body.data.item.id, needed_on: dictation.neededOn, is_urgent: false, source_text: null,
    },
    lines: [{ position: 1, quantity: 14, unit: "pièce", dimension: "DN 50", product_type: "Coude", status: "draft", original_text: null }],
  });
  // The request's page keeps its original's dialog mounted while closed: Ctrl+J still opens the chatbox there.
  await ui.app.open(`/dashboard/affaires/${projectId}/demandes-materiel/${requestId}`);
  await expect(screen.getByRole("button", "Voir l’original", { exact: true })).toBeVisible(DEV_SERVER_WORK);
  expect(await browser.evaluate(() => window.document.querySelectorAll("[data-slot='dialog-content'][hidden]").length > 0)).toBe(true);
  await ui.browser.keyboard.press("Control+j");
  await expect(screen.getByRole("region", "Assistant MergeOne", { exact: true })).toBeVisible(DEV_SERVER_WORK);

  // The same three usages answer a written question in the chatbox: the line its chip
  // names, the CCTP review of the open estimate, and a material draft whose source is the member's question.
  if (!await preparePlanFixture()) throw new Error("ASSIST07 requires its own temporary ChatGPT fixture for its written questions.");
  try {
    const assistant = screen.getByRole("region", "Assistant MergeOne", { exact: true });
    const conversation = browser.locator('#mergeone-assistant [role="log"][aria-label="Conversation"]');
    const chip = assistant.getByTestId("assistant-context-chip", { visible: true });
    const write = async (question: string) => {
      const field = assistant.getByRole("textbox", "Votre message à l’assistant", { exact: true });
      await field.fill(question);
      // Entrée waits for the affaire's conversation, as « Envoyer » does: send once it can take the question.
      await expect(assistant.getByRole("button", "Envoyer", { exact: true })).toBeEnabled(DEV_SERVER_WORK);
      await field.press("Enter");
    };
    await ui.app.open(`/dashboard/estimates/${versionId}/edit`);
    await showLeftColumns(screen);
    await screen.getByTestId("assistant-toggle").click(DEV_SERVER_WORK);
    await expect(assistant.getByText("Forfait ChatGPT", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect(chip).toHaveText("Ce devis");
    const lineQuestion = "ASSIST07-LIGNE Pourquoi ce prix pour cette ligne ?";
    await write(lineQuestion);
    await expect(conversation).toContainText("Refus : Sélectionnez une seule ligne dans le devis.", DEV_SERVER_WORK);
    await browser.locator(`[role="gridcell"]:has(input:enabled[aria-label="Quantité pour ${second.title}"])`).click(DEV_SERVER_WORK);
    await expect(chip).toHaveText(`Ligne · ${second.title}`, DEV_SERVER_WORK);
    await write(lineQuestion);
    await expect(conversation).toContainText(new RegExp(`La ligne ${second.title} vaut [^.]*40,00`), DEV_SERVER_WORK);

    await write("ASSIST07-CCTP Que reste-t-il à arbitrer dans le CCTP ?");
    await expect(sheet.getByText("Calfeutrement ARMY", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect(sheet.getByText("Support déjà lié ARMY", { exact: true })).toBeVisible();
    await expect(conversation).toContainText("2 exigences à arbitrer : ", DEV_SERVER_WORK);
    const writtenReview = await app.screenshot("assistant-written-cctp-review");
    await sheet.getByRole("button", "Fermer", { exact: true }).click();

    await ui.app.open(`/dashboard/affaires/${projectId}/demandes-materiel`);
    await screen.getByTestId("assistant-toggle").click(DEV_SERVER_WORK);
    await expect(assistant.getByText("Forfait ChatGPT", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    // TI-744: a request of three articles, read by the model into three lines. « six » is written in words, so the
    // second line waits for the member's check; the technician named is the one prefilled.
    const technicianName = prefix + " Alex";
    const materialQuestion = `ASSIST07-MATERIEL Prépare une nouvelle demande : 12 coudes cuivre 42, six vannes DN 50 et 30 m de tube 42×1,5 pour le 3 décembre, urgent, pour ${technicianName}.`;
    await write(materialQuestion);
    await expect(line(2)).toHaveAttribute("aria-label", "Ligne 2 : Vanne à sphère, à vérifier", DEV_SERVER_WORK);
    await expect(line(1)).toHaveAttribute("aria-label", "Ligne 1 : Coude cuivre");
    await expect(line(3)).toHaveAttribute("aria-label", "Ligne 3 : Tube cuivre");
    await expect(card.getByLabel("Technicien", { exact: true })).toHaveValue(technician.body.data.item.id, DEV_SERVER_WORK);
    await expect(card.getByLabel("Nécessaire le", { exact: true })).toHaveValue("2026-12-03");
    await expect(card.getByLabel("Urgent", { exact: true })).toHaveValue("oui");
    await expect(card.getByRole("button", "Enregistrer le brouillon", { exact: true })).toBeDisabled();
    // The card is drawn in the conversation, after four questions and their answers.
    await expect(browser.locator('#mergeone-assistant [role="log"] form[aria-label="Brouillon de demande de matériel"]')).toHaveCount(1);
    await expect.poll(reachable).toEqual([]);
    await app.screenshot("assistant-material-draft-three-lines-1280");
    await browser.setViewport({ width: 390, height: 844 });
    await expect.poll(reachable).toEqual([]);
    await expect.poll(() => browser.evaluate(() => window.document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await app.screenshot("assistant-material-draft-three-lines-390");
    await browser.setViewport({ width: 1280, height: 800 });
    expect(await requests()).toHaveLength(1);
    await line(2).click();
    await card.getByRole("button", "Marquer la quantité vérifiée", { exact: true }).click();
    await expect(line(2)).toBeFocused();
    await card.getByLabel("Quantité", { exact: true }).fill("8");
    await card.getByRole("button", "Enregistrer le brouillon", { exact: true }).click();
    await expect(screen.getByText("La demande et ses 3 lignes sont enregistrées en brouillon.", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect.poll(async () => (await requests()).length, DEV_SERVER_WORK).toBe(2);
    const writtenId = (await requests()).find(({ id }) => id !== requestId)!.id;
    const written = await apiRequest<Envelope<{ request: object; lines: object[] }>>(browser, "GET", `${base}/${writtenId}`);
    expect(written.status).toBe(200);
    expect(written.body.data).toMatchObject({
      request: { project_id: projectId, technician_id: technician.body.data.item.id, needed_on: "2026-12-03", is_urgent: true, source_text: null },
      lines: [
        { position: 1, quantity: 12, unit: "u", dimension: "42", product_type: "Coude cuivre", status: "draft" },
        { position: 2, quantity: 8, unit: "u", dimension: "DN 50", product_type: "Vanne à sphère", status: "draft" },
        { position: 3, quantity: 30, unit: "m", dimension: "42×1,5", product_type: "Tube cuivre", status: "draft" },
      ],
    });
    const opened = screen.getByRole("link", "Ouvrir la demande", { exact: true });
    await expect(opened).toHaveAttribute("href", `/dashboard/affaires/${projectId}/demandes-materiel/${writtenId}`);

    // A saved request leaves room for the next one. Fifty lines, after the whole conversation: the list scrolls in the
    // card, the chatbox keeps its header and composer, the page never scrolls sideways.
    expect(await call(name, { ...dictation, lines: Array.from({ length: 50 }, (_, index) => ({ ...dictation.lines[0], quantity: index + 1 })) }))
      .toMatchObject({ message: expect.stringContaining("brouillon") });
    await expect(line(50)).toHaveCount(1, DEV_SERVER_WORK);
    await expect.poll(reachable).toEqual([]);
    expect(await listScrollsInCard()).toBe(true);
    await app.screenshot("assistant-material-draft-50-lines-1280");
    await browser.setViewport({ width: 390, height: 844 });
    await expect.poll(reachable).toEqual([]);
    expect(await listScrollsInCard()).toBe(true);
    await expect.poll(() => browser.evaluate(() => window.document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await app.screenshot("assistant-material-draft-50-lines-390");
    await card.getByRole("button", "Abandonner", { exact: true }).click();
    await expect(card).toHaveCount(0);
    await browser.setViewport({ width: 1280, height: 800 });

    // A save whose answer was lost, then a reload: the tab still holds its confirmation, and its card of recovery is
    // there on its own, with its gestures and no way to leave it unresolved. Nothing is sent without a gesture.
    const savedBefore = (await requests()).length;
    const affaire = await client.from("estimate_projects").select("tenant_id").eq("id", projectId).single();
    expect(affaire.error).toBeNull();
    await browser.evaluate((value) => {
      const { key, attempt } = JSON.parse(String(value)) as { key: string; attempt: object };
      window.sessionStorage.setItem(key, JSON.stringify(attempt));
      return null;
    }, JSON.stringify({ key: `assistant-material-draft:${affaire.data!.tenant_id}:${userId}:${projectId}`, attempt: {
      id: randomUUID(), projectId, technicianId: null, neededOn: null, urgent: false,
      lines: [{ productType: "Manchon ARMY", quantity: 4, unit: "u", dimension: null }],
    } }));
    await ui.app.open(`/dashboard/affaires/${projectId}/demandes-materiel`);
    await screen.getByTestId("assistant-toggle").click(DEV_SERVER_WORK);
    for (const gesture of ["Retrouver la demande", "Réessayer l’enregistrement", "Abandonner l’enregistrement"]) {
      await expect(card.getByRole("button", gesture, { exact: true })).toBeVisible(DEV_SERVER_WORK);
    }
    await expect(card.getByRole("button", "Fermer", { exact: true })).toHaveCount(0);
    await card.getByRole("button", "Abandonner l’enregistrement", { exact: true }).click();
    await expect(card).toHaveCount(0);
    expect((await requests()).length).toBe(savedBefore);

    // The request it opened shows its three lines, its technician, its date and its urgency.
    await ui.app.open(`/dashboard/affaires/${projectId}/demandes-materiel/${writtenId}`);
    // The request's summary list; its fields section bears the same name.
    const details = browser.locator('dl[aria-label="Informations de la demande"]');
    await expect(screen.getByLabel("Type, ligne 3", { exact: true })).toHaveValue("Tube cuivre", DEV_SERVER_WORK);
    await expect(screen.getByLabel("Type, ligne 2", { exact: true })).toHaveValue("Vanne à sphère");
    await expect(screen.getByLabel("Type, ligne 1", { exact: true })).toHaveValue("Coude cuivre");
    await expect(screen.getByLabel("Quantité, ligne 2", { exact: true })).toHaveValue("8");
    await expect(details).toContainText(technicianName);
    await expect(details).toContainText("03/12/2026 · Urgent");

    // What reached the provider: each page's own page tools, nothing that writes.
    const sent = (await readFile(transportLog, "utf8")).trim().split("\n").map((entry) => JSON.parse(entry) as Record<string, unknown>)
      .filter((entry) => entry.task === "assistant-page" && entry.step === 0);
    const pageTools = ["lire_ligne_selectionnee", "revoir_exigences_cctp", "preparer_demande_materiel"];
    expect(sent.map(({ question, tools }) => [String(question).split(" ")[0], pageTools.filter((name) => (tools as string[]).includes(name))]))
      .toEqual([
        ["ASSIST07-LIGNE", ["lire_ligne_selectionnee", "revoir_exigences_cctp"]],
        ["ASSIST07-LIGNE", ["lire_ligne_selectionnee", "revoir_exigences_cctp"]],
        ["ASSIST07-CCTP", ["lire_ligne_selectionnee", "revoir_exigences_cctp"]],
        ["ASSIST07-MATERIEL", ["preparer_demande_materiel"]],
      ]);
    await recordEvidence(army, "assistant-written-workflows", {
      projectId, versionId, lineId: second.id, writtenRequest: written.body.data.request, writtenLines: written.body.data.lines,
      providerRequests: sent.length, provider: "fixture", liveModel: false, screenshot: writtenReview,
    });
  } finally {
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }

  await recordEvidence(army, "assistant-webmcp-workflows", {
    projectId, versionId, selected: [first.id, second.id], report, request: persisted.body.data.request, lines: persisted.body.data.lines,
  });
});

// TI-743: from the estimate's chatbox, the chip counts the CCTP requirements still to arbitrate and draws them as a
// card with the suggestion of the fictional Decisions provider. Its button opens the coverage review on that
// requirement with the treatment and line preselected; the member links, verifies, prepares and confirms there with
// the review's own controls. Back on the estimate, one requirement is left. No amount of the estimate changes.
if (!existsSync(liveProbePath)) test("ASSIST08 the chatbox card suggests a CCTP treatment and the review arbitrates it with the existing gestures", {
  tags: ["critical", "local", "chatgpt"], session: "army", timeout: 420_000,
}, async ({ app, screen, browser }) => {
  const prefix = `ARMY-assistant-cctp-${Date.now()}`;
  const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
  await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
  const ui = hydratedUi({ app, screen, browser }, localOrigin);
  const { client, userId } = await localClient();
  const { projectId, versionId } = await createEstimateViaWizard(ui, { projectName: prefix, title: "Arbitrage CCTP" }, army);
  const calorifuge = await createLineViaApi(browser, versionId, "Calorifuge ECS DN 50 ARMY", { description: "m", quantity: 40, unit_price_ht_cents: 3250 });
  await createLineViaApi(browser, versionId, "Tube cuivre ARMY", { description: "m", quantity: 25, unit_price_ht_cents: 1875 });
  const { requirement, tenantId } = await provisionCctpReference(browser, client, userId, projectId, versionId, prefix);
  // The card goes through the requirements in the order of their identity: the calorifuge first.
  const [firstId, secondId] = [randomUUID(), randomUUID()].sort();
  await requirement("Calorifuge des réseaux ECS ARMY : épaisseur 30 mm, classe 3.", { id: firstId, wholeProject: true });
  await requirement("Repérage des réseaux ARMY.", { id: secondId });
  const before = await readEstimate(browser, versionId);

  const assistant = screen.getByRole("region", "Assistant MergeOne", { exact: true });
  const conversation = browser.locator('#mergeone-assistant [role="log"][aria-label="Conversation"]');
  const openChatbox = async () => {
    await ui.app.open(`/dashboard/estimates/${versionId}/edit`);
    await showLeftColumns(screen);
    await screen.getByTestId("assistant-toggle").click(DEV_SERVER_WORK);
  };
  await openChatbox();
  await assistant.getByRole("button", "2 exigences CCTP à arbitrer", { exact: true }).click(DEV_SERVER_WORK);
  const card = conversation.getByRole("article", { name: "Exigence à arbitrer 1 / 2" });
  await expect(card.getByText("« Calorifuge des réseaux ECS ARMY : épaisseur 30 mm, classe 3. »", { exact: true })).toBeVisible(DEV_SERVER_WORK);
  await expect(card.getByRole("button", "CCTP-assistant.pdf, p. 2", { exact: true })).toBeVisible();
  const meter = card.getByRole("status", { name: "Traitement suggéré" });
  // French percentages carry a no-break space.
  await expect(meter.getByText(/^Chiffré · ligne « Calorifuge ECS DN 50 ARMY »/)).toBeVisible(DEV_SERVER_WORK);
  await expect(meter.getByText(/^86\s%$/)).toBeVisible();
  const cardShot = await app.screenshot("assistant-cctp-card");

  // One Decisions call for the requirement shown: its prescription, its excerpt and the line titles, no price.
  const sent = (await readFile(transportLog, "utf8")).trim().split("\n").map((entry) => JSON.parse(entry) as Record<string, unknown>)
    .filter((entry) => entry.task === "cctp-arbitrage");
  expect(sent).toHaveLength(1);
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  if (![tenantId, userId, versionId].every((id) => uuid.test(id))) throw new Error("Invalid owned CCTP fixture identity.");
  const [reservationJson] = await querySql(`SELECT coalesce(json_agg(json_build_object(
    'reserved', reserved_tokens, 'consumed', consumed_tokens, 'settled', settled_at IS NOT NULL)), '[]'::json)
    FROM private.decisions_budget_reservations
    WHERE tenant_id = '${tenantId}' AND user_id = '${userId}' AND scope_id = '${versionId}' AND usage_key = 'assistant_cctp';`);
  const reservations: unknown = JSON.parse(reservationJson);
  expect(reservations).toEqual([{ reserved: 6_000, consumed: 1, settled: true }]);
  expect(sent[0].questionNames).toEqual(["traitement", "ligne"]);
  const evidence = sent[0].evidence as { exigence: unknown; lignes: { designation: string }[] };
  expect(evidence.exigence).toEqual({ prescription: "Calorifuge des réseaux ECS ARMY : épaisseur 30 mm, classe 3.", extrait: "Calfeutrer les réservations." });
  expect(evidence.lignes.map(({ designation }) => designation).sort()).toEqual(["Calorifuge ECS DN 50 ARMY", "Tube cuivre ARMY"]);
  const keys = JSON.stringify(evidence).match(/"[^"]+":/g) ?? [];
  expect(keys.filter((key) => /prix|price|montant|amount|total|quantit|heure|hour/i.test(key))).toEqual([]);
  expect(JSON.stringify(evidence)).not.toMatch(/3250|1875|32,50|18,75/);

  // « Autre traitement » opens the review without a preselection; there, the chip draws the page's own card, whose
  // « Arbitrer dans la revue » preselects on the page already mounted.
  await card.getByRole("link", "Autre traitement", { exact: true }).click();
  await expect.poll(() => browser.evaluate(() => location.pathname + location.search), DEV_SERVER_WORK)
    .toBe(`/dashboard/estimates/${versionId}/source-review/requirements?requirementId=${firstId}`);
  await expect(screen.getByLabel("Traitement", { exact: true })).toHaveValue("unresolved", DEV_SERVER_WORK);
  await assistant.getByRole("button", "2 exigences CCTP à arbitrer", { exact: true }).click(DEV_SERVER_WORK);
  const reviewCard = conversation.getByRole("article", { name: "Exigence à arbitrer 1 / 2" });
  await expect(reviewCard.getByRole("status", { name: "Traitement suggéré" }).getByText(/^Chiffré · ligne/)).toBeVisible(DEV_SERVER_WORK);
  await reviewCard.getByRole("link", "Arbitrer dans la revue", { exact: true }).click();
  await expect.poll(() => browser.evaluate(() => location.pathname + location.search), DEV_SERVER_WORK)
    .toBe(`/dashboard/estimates/${versionId}/source-review/requirements?requirementId=${firstId}&treatment=priced&targetKind=line&targetId=${calorifuge.id}`);
  await expect(screen.getByLabel("Traitement", { exact: true })).toHaveValue("priced", DEV_SERVER_WORK);
  const proposal = screen.getByRole("region", "Cible proposée", { exact: true });
  await expect(proposal.getByText("Calorifuge ECS DN 50 ARMY", { exact: true })).toBeVisible();
  const sourcePath = `/api/estimates/${versionId}/source-review/requirements`;
  const selected = async () => {
    const read = await apiRequest<Envelope<CoverageWorkspace>>(browser, "GET", `${sourcePath}?requirementId=${firstId}`);
    expect(read.status).toBe(200);
    return read.body.data.selectedRequirement!;
  };
  expect((await selected()).links).toEqual([]);

  // The review's own gestures: the link and its justification, the completeness, the citation, the preview, the confirmation.
  await screen.getByLabel("Justification du lien", { exact: true }).fill("La ligne de calorifuge porte l’épaisseur demandée.");
  await proposal.getByRole("button", "Lier cette cible", { exact: true }).click();
  await screen.getByLabel("Prestation entièrement traitée", { exact: true }).check();
  await screen.getByLabel("Motif de complétude", { exact: true }).fill("Le calorifuge des réseaux ECS est entièrement chiffré.");
  await screen.getByRole("button", "Enregistrer les modifications", { exact: true }).click();
  await expect.poll(async () => (await selected()).links.map((link) => link.kind === "line" ? link.itemId : null), DEV_SERVER_WORK).toEqual([calorifuge.id]);
  const [citation] = (await selected()).citations;
  await screen.getByTestId(`coverage-citation-${citation.id}`).getByRole("button", "Consulter le passage", { exact: true }).click(DEV_SERVER_WORK);
  const consultation = screen.getByRole("region", "Consultation du passage cité", { exact: true });
  await consultation.getByLabel("J’ai vérifié ce passage dans cette copie", { exact: true }).check(DEV_SERVER_WORK);
  await consultation.getByRole("button", "Vérifier la citation", { exact: true }).click();
  await expect.poll(async () => Boolean((await selected()).citations[0].verification), DEV_SERVER_WORK).toBe(true);
  await expect(screen.getByLabel("Traitement", { exact: true })).toHaveValue("priced", DEV_SERVER_WORK);
  await screen.getByRole("button", "Préparer la décision", { exact: true }).click(DEV_SERVER_WORK);
  await screen.getByLabel("Motif de décision", { exact: true }).fill("Chiffré par la ligne de calorifuge du devis.");
  await screen.getByLabel("J’ai examiné les faits et le traitement proposé", { exact: true }).check(DEV_SERVER_WORK);
  await screen.getByRole("button", "Confirmer le traitement", { exact: true }).click();
  await expect.poll(async () => (await selected()).treatment, DEV_SERVER_WORK).toBe("priced");

  // Back on the estimate, the list is read again: one requirement is left, and the card shows it.
  await openChatbox();
  await assistant.getByRole("button", "1 exigence CCTP à arbitrer", { exact: true }).click(DEV_SERVER_WORK);
  const next = conversation.getByRole("article", { name: "Exigence à arbitrer 1 / 1" });
  await expect(next.getByText("« Repérage des réseaux ARMY. »", { exact: true })).toBeVisible(DEV_SERVER_WORK);
  await expect(next.getByText("Aucune autre exigence à arbitrer.", { exact: true })).toBeVisible();
  const after = await readEstimate(browser, versionId);
  expect(after.version.total_ht_cents).toBe(before.version.total_ht_cents);
  expect(after.items.map(({ id, line_total_ht_cents }) => [id, line_total_ht_cents]))
    .toEqual(before.items.map(({ id, line_total_ht_cents }) => [id, line_total_ht_cents]));
  await recordEvidence(army, "assistant-cctp-arbitration", {
    projectId, versionId, requirements: [firstId, secondId], decided: await selected(), decisionsCalls: sent.length, reservations,
    provider: "fixture", liveModel: false, screenshot: cardShot,
  });
});

// TI-745: on the affaire's takeoff page, the chip starts the guided review of the gaps (no model call): the page filters
// the gaps to verify and opens the first item's detail, the card shows it « 1 / 2 ». The card's « Écarter… » opens the
// detail's own dialog; a written request opens it with the reason it said, and the member confirms there. The chip's
// count goes down, « Poste suivant » moves the detail, and the page's WebMCP tools act on the same detail without writing.
// Fictional affaire, plan and quantities; the provider is the fixture.
if (!existsSync(liveProbePath)) test("ASSIST09 la revue guidée des écarts du métré part de la chatbox et laisse le métreur confirmer dans la fiche", {
  tags: ["critical", "local", "chatgpt"], session: "army", timeout: 420_000,
}, async ({ app, screen, browser }) => {
  await browser.addInitScript(() => {
    type Tool = { name: string; execute(input: object, context: { signal: AbortSignal }): Promise<object> };
    const tools = new Map<string, Tool>();
    Object.defineProperty(document, "modelContext", { configurable: true, value: {
      async registerTool(tool: Tool, { signal }: { signal: AbortSignal }) {
        tools.set(tool.name, tool);
        signal.addEventListener("abort", () => { if (tools.get(tool.name) === tool) tools.delete(tool.name); }, { once: true });
      },
    } });
    Object.defineProperty(window, "__takeoffReviewTool", {
      value: (name: string, input: object) => tools.get(name)?.execute(input, { signal: new AbortController().signal }),
    });
  });
  const call = async (name: string, input: object = {}) => JSON.parse(await browser.evaluate(async (serialized) => {
    const args = JSON.parse(String(serialized)) as { name: string; input: object };
    const run = (window as Window & { __takeoffReviewTool?: (name: string, input: object) => Promise<object> }).__takeoffReviewTool;
    return JSON.stringify(await run?.(args.name, args.input) ?? null);
  }, JSON.stringify({ name, input })));
  const prefix = `ARMY-assistant-ecarts-${Date.now()}`;
  const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
  await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
  const ui = hydratedUi({ app, screen, browser }, localOrigin);
  const { client, userId } = await localClient();
  const tenant = await client.rpc("current_tenant_id");
  expect(tenant.error).toBeNull();
  const [lavabo, douche, dalle] = ["Lavabo ARMY", "Douche ARMY", "Dalle ARMY"];
  // Two gaps above 1 % (Lavabo 1 → 3, Dalle 1 → 3), one within it (Douche 100 → 100,5).
  const seeded = await seedItemSendAffaire({ tenantId: String(tenant.data), userId, email: fixtureEmail, uiMode: "simplified" }, {
    name: prefix, labels: [lavabo, douche, dalle], dpgfLabels: [lavabo, douche, dalle],
    referenceQuantities: { [lavabo]: 1, [douche]: 100, [dalle]: 1 },
    sectionPaths: { [lavabo]: ["Plomberie"], [douche]: ["Plomberie"], [dalle]: ["Gros œuvre"] },
    plans: [{ name: "sanitaires.pdf", pdf: await fictionalSendPlanPdf("Plan sanitaire"),
      measures: { [lavabo]: { quantity: 3, page: 2 }, [douche]: { quantity: 100.5, page: 2 }, [dalle]: { quantity: 3, page: 7 } } }],
  });
  const decision = async (label: string) => {
    const read = await apiRequest<Envelope<{ line: { decision: string } }>>(browser, "GET",
      `/api/affaires/${seeded.projectId}/takeoff/items/${seeded.items[label]}`);
    expect(read.status).toBe(200);
    return read.body.data.line.decision;
  };

  // An item measured and not decided yet: what no gesture of the review may change without the member.
  const undecided = await decision(lavabo);
  expect(await decision(dalle)).toBe(undecided);
  // The plan is linked before the chatbox opens: its AI options are read then.
  if (!await preparePlanFixture()) throw new Error("ASSIST09 requires its own temporary ChatGPT fixture for its written request.");
  try {
    // The detail gives up on its plan after 10 s: none of its reads may wait for a compile (chatgpt-server-support.ts).
    await compileChatGptRoutes(localOrigin, fixtureEmail, "takeoff-item-detail");
    await ui.app.open(`/dashboard/affaires/${seeded.projectId}/takeoff`);
    await showLeftColumns(screen);
    await screen.getByTestId("assistant-toggle").click(DEV_SERVER_WORK);
    const assistant = screen.getByRole("region", "Assistant MergeOne", { exact: true });
    // One conversation, its label on the page: the review's card is drawn in it.
    await expect(assistant.getByTestId("assistant-context-chip")).toHaveText("Métrés", DEV_SERVER_WORK);
    const actions = assistant.getByRole("group", "Actions de la page", { exact: true });
    // Nothing is read for the chip: no count until the page shows the gaps.
    await actions.getByRole("button", "Écarts du métré à vérifier", { exact: true }).click(DEV_SERVER_WORK);
    const first = assistant.getByRole("article", "Poste à vérifier 1 / 2", { exact: true });
    await expect(first.getByRole("heading", lavabo, { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect(actions.getByRole("button", "2 écarts du métré à vérifier", { exact: true })).toBeVisible();
    await expect(screen.getByTestId("poste-detail")).toBeVisible(DEV_SERVER_WORK);
    const address = new URL(await browser.url()).searchParams;
    expect([address.get("poste"), address.get("posteGap")]).toEqual([seeded.items[lavabo], "review"]);
    const opened = await app.screenshot("assistant-takeoff-review-card");
    // At 390 px the card stays inside the chatbox: its thread never scrolls sideways, and the open chatbox does not widen
    // the page (the item's detail underneath is measured folded too).
    const measure = () => browser.evaluate(() => {
      const thread = document.querySelector<HTMLElement>('#mergeone-assistant [role="log"][aria-label="Conversation"]');
      const wide = [...document.querySelectorAll<HTMLElement>("body *")]
        .filter((element) => element.getBoundingClientRect().right > window.innerWidth + 1 && !element.closest("#mergeone-assistant"))
        .slice(0, 6).map((element) => `${element.tagName.toLowerCase()}${element.dataset.testid ? `[${element.dataset.testid}]` : ""}`
          + ` ${Math.round(element.getBoundingClientRect().right)}`);
      return { document: document.documentElement.scrollWidth, viewport: window.innerWidth,
        thread: thread && !thread.closest("[hidden]") ? { scroll: thread.scrollWidth, visible: thread.clientWidth } : null, wide };
    });
    await ui.browser.setViewport({ width: 390, height: 844 });
    // The detail's plan drawn, as the member sees it (its sheet sets the page's width, with or without the chatbox).
    await expect(screen.getByRole("img", "sanitaires.pdf, page 2", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => { const { thread } = await measure(); return thread && thread.scroll <= thread.visible; }).toBe(true);
    const open = await measure();
    await assistant.getByRole("button", "Réduire l’assistant", { exact: true }).click();
    const folded = await measure();
    await recordEvidence(army, "assistant-takeoff-review-390", { open, folded, screenshot: await app.screenshot("assistant-takeoff-review-card-390") });
    expect(open.document).toBe(folded.document);
    await ui.browser.setViewport({ width: 1280, height: 800 });
    await showLeftColumns(screen);
    await screen.getByTestId("assistant-toggle").click();
    await expect(first.getByRole("heading", lavabo, { exact: true })).toBeVisible(DEV_SERVER_WORK);

    // The card's « Écarter… » opens the detail's dialog with no reason chosen: nothing is decided for the member.
    const setAside = screen.getByRole("dialog", "Écarter la sélection", { exact: true });
    await first.getByRole("button", "Écarter…", { exact: true }).click();
    await expect(setAside.getByRole("radio", "Doublon", { exact: true })).not.toBeChecked(DEV_SERVER_WORK);
    await setAside.getByRole("button", "Annuler", { exact: true }).click();
    await expect(setAside).toBeHidden();

    // A written request opens it with the reason the member said; the member confirms in the dialog.
    const field = assistant.getByRole("textbox", "Votre message à l’assistant", { exact: true });
    await field.fill("ASSIST09-ECARTER Écarte ce poste, c’est un doublon.");
    // The page's conversation is ready to send once its AI options are read.
    await expect(assistant.getByRole("button", "Envoyer", { exact: true })).toBeEnabled(DEV_SERVER_WORK);
    await field.press("Enter");
    await expect(setAside.getByRole("radio", "Doublon", { exact: true })).toBeChecked(DEV_SERVER_WORK);
    // Opened by the assistant, the dialog gives the keyboard to its title: an Enter meant for the chatbox decides nothing.
    await expect(setAside.getByRole("heading", "Écarter la sélection", { exact: true })).toBeFocused();
    await ui.browser.keyboard.press("Enter");
    await expect(setAside.getByRole("radio", "Doublon", { exact: true })).toBeChecked();
    expect(await decision(lavabo)).toBe(undecided);
    // While it is open, no other preparation replaces it and nothing moves the detail.
    const confirming = { erreur: "Une confirmation est ouverte sur la fiche : confirmez-la ou fermez-la d’abord." };
    expect(await call("preparer_decision_poste", { geste: "ecarter", motif: "erreur_lecture" })).toEqual(confirming);
    expect(await call("poste_suivant")).toEqual(confirming);
    await expect(setAside.getByRole("radio", "Doublon", { exact: true })).toBeChecked();
    await setAside.getByRole("button", "Écarter 1 poste", { exact: true }).click();
    await expect(screen.getByTestId("poste-detail-decision")).toHaveText("Poste écarté.", DEV_SERVER_WORK);
    expect(await decision(lavabo)).toBe("set_aside");
    await expect(actions.getByRole("button", "1 écart du métré à vérifier", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    const sent = (await readFile(transportLog, "utf8")).trim().split("\n").map((entry) => JSON.parse(entry) as Record<string, unknown>)
      .filter((entry) => entry.task === "assistant-takeoff-review");
    expect(sent.map(({ step }) => step)).toEqual([0, 1]);

    // « Poste suivant » is the detail's « Suivant »: the last item says none is left.
    await assistant.getByRole("button", "Poste suivant →", { exact: true }).click();
    const last = assistant.getByRole("article", "Poste à vérifier 2 / 2", { exact: true });
    await expect(last.getByRole("heading", dalle, { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect(last.getByText("Aucun autre poste à vérifier.", { exact: true })).toBeVisible();
    expect(new URL(await browser.url()).searchParams.get("poste")).toBe(seeded.items[dalle]);

    // The page's WebMCP tools act on the same detail and write nothing.
    expect(await call("poste_suivant")).toEqual({ erreur: "Aucun autre poste à vérifier dans cette liste." });
    expect(await call("preparer_decision_poste", { geste: "ecarter", motif: "erreur_lecture" })).toMatchObject({ message: expect.any(String) });
    await expect(setAside.getByRole("radio", "Erreur de lecture", { exact: true })).toBeChecked(DEV_SERVER_WORK);
    await expect(setAside.getByRole("heading", "Écarter la sélection", { exact: true })).toBeFocused();
    await ui.browser.keyboard.press("Enter");
    await expect(setAside.getByRole("radio", "Erreur de lecture", { exact: true })).toBeChecked();
    await setAside.getByRole("button", "Annuler", { exact: true }).click();
    expect(await decision(dalle)).toBe(undecided);
    expect(await decision(douche)).toBe(undecided);
    await recordEvidence(army, "assistant-takeoff-review", {
      projectId: seeded.projectId, items: seeded.items, provider: "fixture", liveModel: false, screenshot: opened,
    });
  } finally {
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});

// TI-744: written corrections of the open material draft. The model reads the draft's ranks and articles, then sends one
// correction by rank; the card changes only the lines aimed at and says what changed. An ambiguous correction changes
// nothing, a quantity written in words waits for the member's check, and the request saved keeps the corrected lines.
if (!existsSync(liveProbePath)) test("ASSIST10 written corrections change the open material draft line by line and the saved request keeps them", {
  tags: ["critical", "local", "chatgpt"], session: "army", timeout: 420_000,
}, async ({ app, screen, browser }) => {
  const prefix = `ARMY-assistant-corrections-${Date.now()}`;
  const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
  await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
  const ui = hydratedUi({ app, screen, browser }, localOrigin);
  const { projectId } = await createEstimateViaWizard(ui, { projectName: prefix, title: "Corrections assistant" }, army);
  const technicianName = prefix + " Alex";
  const technician = await apiRequest<Envelope<{ item: { id: string } }>>(browser, "POST", "/api/material-request-technicians", { name: technicianName });
  expect(technician.status, JSON.stringify(technician.body)).toBe(201);
  const base = `/api/affaires/${projectId}/material-requests`;
  const requests = async () => {
    const result = await apiRequest<Envelope<{ items: { id: string }[] }>>(browser, "GET", base);
    expect(result.status).toBe(200);
    return result.body.data.items;
  };

  if (!await preparePlanFixture()) throw new Error("ASSIST10 requires its own temporary ChatGPT fixture for its written questions.");
  try {
    await ui.app.open(`/dashboard/affaires/${projectId}/demandes-materiel`);
    await expect(screen.getByText("Aucune demande de matériel", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await screen.getByTestId("assistant-toggle").click(DEV_SERVER_WORK);
    const assistant = screen.getByRole("region", "Assistant MergeOne", { exact: true });
    await expect(assistant.getByText("Forfait ChatGPT", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    const conversation = browser.locator('#mergeone-assistant [role="log"][aria-label="Conversation"]');
    const write = async (question: string) => {
      const field = assistant.getByRole("textbox", "Votre message à l’assistant", { exact: true });
      await field.fill(question);
      // The card can show its corrected lines while the previous reply is still streaming.
      await expect(assistant.getByRole("button", "Envoyer", { exact: true })).toBeEnabled(DEV_SERVER_WORK);
      await field.press("Enter");
    };
    const card = screen.getByRole("form", "Brouillon de demande de matériel", { exact: true });
    const line = (number: number) => card.getByRole("button", new RegExp(`^Ligne ${number} :`));
    const inCard = (selector: string) => browser.locator(`form[aria-label="Brouillon de demande de matériel"] ${selector}`);
    const report = inCard("[data-correction-report]");
    /** Each line's name as a screen reader hears it, in order, and its quantity, once the card shows that many lines. */
    const shows = async (expected: Array<[string, string]>) => {
      await expect(inCard("[data-row-summary]")).toHaveCount(expected.length, DEV_SERVER_WORK);
      for (const [index, [label, quantity]] of expected.entries()) {
        await expect(line(index + 1)).toHaveAttribute("aria-label", `Ligne ${index + 1} : ${label}`, DEV_SERVER_WORK);
        await expect(line(index + 1)).toContainText(quantity);
      }
    };
    const sent = "La demande de correction est envoyée à l’écran, qui dit s’il l’a prise";
    const answers = () => conversation.getByText(sent, { exact: false });

    await write(`ASSIST10-MATERIEL Prépare une nouvelle demande : 12 coudes cuivre 42, 30 m de tube 42×1,5 et 6 vannes DN 50, pour ${technicianName}.`);
    await shows([["Coude cuivre", "12"], ["Tube cuivre", "30"], ["Vanne à sphère", "6"]]);
    await expect(card.getByLabel("Technicien", { exact: true })).toHaveValue(technician.body.data.item.id, DEV_SERVER_WORK);

    // « La deuxième, c'est 8 » changes the tube's quantity, struck beside the new one, written in figures: not to check.
    await write("ASSIST10-CORRIGER La deuxième, c’est 8.");
    await expect(report).toHaveText("Correction appliquée — ligne 2 : quantité 8.", DEV_SERVER_WORK);
    await shows([["Coude cuivre", "12"], ["Tube cuivre, modifiée", "8"], ["Vanne à sphère", "6"]]);
    // The tube is the draft's second line from the start: its identity on the card is 1.
    await expect(inCard('[data-row-summary="1"] s')).toHaveText("30");
    await expect(answers()).toHaveCount(1, DEV_SERVER_WORK);
    await app.screenshot("assistant-material-correction-modified-1280");

    await write("ASSIST10-AJOUTER Ajoute 4 tés cuivre 42.");
    await expect(report).toHaveText("Correction appliquée — ligne ajoutée : Té cuivre.", DEV_SERVER_WORK);
    await shows([["Coude cuivre", "12"], ["Tube cuivre", "8"], ["Vanne à sphère", "6"], ["Té cuivre, ajoutée", "4"]]);

    await write("ASSIST10-RETIRER Retire les vannes.");
    await expect(report).toHaveText("Correction appliquée — ligne 3 retirée : Vanne à sphère.", DEV_SERVER_WORK);
    await shows([["Coude cuivre", "12"], ["Tube cuivre", "8"], ["Té cuivre", "4"]]);
    await expect(answers()).toHaveCount(3, DEV_SERVER_WORK);

    // « C'est 12 » names no line among three: the server sends nothing to the card and the answer asks which one.
    await write("ASSIST10-AMBIGU C’est 12.");
    await expect(conversation).toContainText("Rien n’a été corrigé.", DEV_SERVER_WORK);
    await expect(conversation).toContainText("Le brouillon compte 3 lignes");
    await shows([["Coude cuivre", "12"], ["Tube cuivre", "8"], ["Té cuivre", "4"]]);
    await expect(report).toHaveText("Correction appliquée — ligne 3 retirée : Vanne à sphère.");

    // « quinze » is written in words: the elbows' quantity changes but waits for the member's check before any save.
    await write("ASSIST10-LETTRES Le premier, c’est quinze.");
    await expect(report).toContainText("Correction appliquée — ligne 1 : quantité 15.", DEV_SERVER_WORK);
    await expect(report).toContainText("à vérifier");
    await shows([["Coude cuivre, à vérifier, modifiée", "15"], ["Tube cuivre", "8"], ["Té cuivre", "4"]]);
    await expect(card.getByRole("button", "Enregistrer le brouillon", { exact: true })).toBeDisabled();
    await expect(answers()).toHaveCount(4, DEV_SERVER_WORK);
    const corrected = await app.screenshot("assistant-material-correction-to-check-1280");
    await browser.setViewport({ width: 390, height: 844 });
    await expect.poll(() => browser.evaluate(() => window.document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await app.screenshot("assistant-material-correction-to-check-390");
    await browser.setViewport({ width: 1280, height: 800 });
    expect(await requests()).toEqual([]);

    await line(1).click();
    await card.getByRole("button", "Marquer la quantité vérifiée", { exact: true }).click();
    await expect(line(1)).toHaveAttribute("aria-label", "Ligne 1 : Coude cuivre, modifiée");
    await card.getByRole("button", "Enregistrer le brouillon", { exact: true }).click();
    await expect(screen.getByText("La demande et ses 3 lignes sont enregistrées en brouillon.", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect.poll(async () => (await requests()).length, DEV_SERVER_WORK).toBe(1);
    const [{ id: requestId }] = await requests();
    // The list behind the chatbox reads its requests again: the new one is there without a reload.
    await expect(browser.locator(`ul[aria-label="Demandes de matériel"] a[href="/dashboard/affaires/${projectId}/demandes-materiel/${requestId}"]`))
      .toHaveCount(1, DEV_SERVER_WORK);
    const saved = await apiRequest<Envelope<{ request: object; lines: object[] }>>(browser, "GET", `${base}/${requestId}`);
    expect(saved.status).toBe(200);
    expect(saved.body.data).toMatchObject({
      request: { project_id: projectId, technician_id: technician.body.data.item.id, source_text: null },
      lines: [
        { position: 1, quantity: 15, unit: "u", dimension: "42", product_type: "Coude cuivre", status: "draft" },
        { position: 2, quantity: 8, unit: "m", dimension: "42×1,5", product_type: "Tube cuivre", status: "draft" },
        { position: 3, quantity: 4, unit: "u", dimension: "42", product_type: "Té cuivre", status: "draft" },
      ],
    });
    expect(saved.body.data.lines).toHaveLength(3);

    // The request it opens shows the corrected lines.
    await ui.app.open(`/dashboard/affaires/${projectId}/demandes-materiel/${requestId}`);
    await expect(screen.getByLabel("Type, ligne 3", { exact: true })).toHaveValue("Té cuivre", DEV_SERVER_WORK);
    await expect(screen.getByLabel("Quantité, ligne 3", { exact: true })).toHaveValue("4");
    await expect(screen.getByLabel("Quantité, ligne 2", { exact: true })).toHaveValue("8");
    await expect(screen.getByLabel("Quantité, ligne 1", { exact: true })).toHaveValue("15");

    // What reached the provider: the correction tools only once a draft was open, each question read the draft first.
    const entries = (await readFile(transportLog, "utf8")).trim().split("\n").map((entry) => JSON.parse(entry) as Record<string, unknown>)
      .filter((entry) => entry.task === "assistant-material-correction");
    const correctionTools = ["preparer_demande_materiel", "lire_brouillon_materiel", "corriger_demande_materiel"];
    expect(entries.filter(({ step }) => step === 0).map(({ question, tools }) => [question, correctionTools.filter((name) => (tools as string[]).includes(name))]))
      .toEqual([
        ["ASSIST10-MATERIEL", ["preparer_demande_materiel"]],
        ...["CORRIGER", "AJOUTER", "RETIRER", "AMBIGU", "LETTRES"].map((step) => [`ASSIST10-${step}`, correctionTools]),
      ]);
    await recordEvidence(army, "assistant-material-corrections", {
      projectId, requestId, lines: saved.body.data.lines, providerRequests: entries.length, provider: "fixture", liveModel: false, screenshot: corrected,
    });
  } finally {
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});

// TI-741: the item templates' tools, from the chatbox then from WebMCP, on the affaire's takeoff page. The agent lists
// the member's templates, reads one and opens the preview of its application in « Postes à mesurer »; the affaire's list
// keeps no revision until the member's « Confirmer l’application ». In the editor of the member's own template, the
// agent's items wait for the member's check: the template keeps its revision until « Enregistrer mon gabarit ».
if (!existsSync(liveProbePath)) test("ASSIST11 l’agent liste, lit et ouvre l’aperçu d’un gabarit depuis la chatbox puis WebMCP, et rien n’est écrit avant le clic du membre", {
  tags: ["critical", "local", "chatgpt"], session: "army", timeout: 420_000,
}, async ({ app, screen, browser }) => {
  await browser.addInitScript(() => {
    type Tool = { name: string; execute(input: object, context: { signal: AbortSignal }): Promise<unknown> };
    const tools = new Map<string, Tool>();
    Object.defineProperty(document, "modelContext", { configurable: true, value: {
      async registerTool(tool: Tool, { signal }: { signal: AbortSignal }) {
        tools.set(tool.name, tool);
        signal.addEventListener("abort", () => { if (tools.get(tool.name) === tool) tools.delete(tool.name); }, { once: true });
      },
    } });
    Object.defineProperty(window, "__itemTemplateTool", {
      value: (name: string, input: object) => tools.get(name)?.execute(input, { signal: new AbortController().signal }),
    });
  });
  const call = async (name: string, input: object = {}) => JSON.parse(await browser.evaluate(async (serialized) => {
    const args = JSON.parse(String(serialized)) as { name: string; input: object };
    const run = (window as Window & { __itemTemplateTool?: (name: string, input: object) => Promise<unknown> }).__itemTemplateTool;
    return JSON.stringify(await run?.(args.name, args.input) ?? null);
  }, JSON.stringify({ name, input })));
  const exact = { exact: true } as const;
  const prefix = `ARMY-assistant-gabarits-${Date.now()}`;
  const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
  await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
  const ui = hydratedUi({ app, screen, browser }, localOrigin);
  const { client } = await localClient();
  const tenant = await client.rpc("current_tenant_id");
  expect(tenant.error).toBeNull();
  // The member's own template: cold water named « EF » on the plans, a synonym and never a quantity.
  const title = `${prefix} sanitaires`;
  const created = await client.rpc("create_takeoff_personal_item_template", { p_tenant_id: String(tenant.data), p_creation_intent: randomUUID(),
    p_definition: { contract: 1, title, families: [{ id: "eau-froide", title: "Eau froide", lines: [
      { id: "tube-per-ef", label: "Tube PER 16 eau froide", expectedUnit: "m", measurementBasis: "Longueur développée",
        qualifiers: { network: "EF", diameter: "16" }, synonyms: ["EF", "Eau froide sanitaire"] },
      { id: "robinet-arret", label: "Robinet d’arrêt quart de tour", expectedUnit: "u", measurementBasis: null, qualifiers: {}, synonyms: [] },
    ] }] } });
  expect(created.error).toBeNull();
  const own = await client.from("takeoff_personal_item_templates").select("id, revision").eq("tenant_id", String(tenant.data))
    .eq("definition->>title", title).single();
  expect(own.error).toBeNull();
  const reference = `personnel:${own.data!.id}`;
  const { projectId } = await createEstimateViaWizard(ui, { projectName: prefix, title: "Gabarits assistant" }, army);
  const count = async (sql: string) => Number((await querySql(sql)).find((line) => /^\s*\d+\s*$/.test(line)));
  const revisions = () => count(`select count(*) from public.takeoff_list_revisions where project_id = '${projectId}';`);
  const templateRevision = () => count(`select revision from public.takeoff_personal_item_templates where id = '${own.data!.id}';`);
  const preview = screen.getByRole("dialog", "Aperçu de l’application", exact);
  const asked = "Aperçu ouvert à la demande de l’assistant. Rien n’est appliqué avant votre confirmation.";

  if (!await preparePlanFixture()) throw new Error("ASSIST11 requires its own temporary ChatGPT fixture for its written request.");
  try {
    // The chatbox: a written request lists, reads, then opens the preview; the page shows its whole list for it.
    await ui.app.open(`/dashboard/affaires/${projectId}/takeoff`);
    await showLeftColumns(screen);
    await screen.getByTestId("assistant-toggle").click(DEV_SERVER_WORK);
    const assistant = screen.getByRole("region", "Assistant MergeOne", exact);
    await expect(assistant.getByTestId("assistant-context-chip")).toHaveText("Métrés", DEV_SERVER_WORK);
    const field = assistant.getByRole("textbox", "Votre message à l’assistant", exact);
    await field.fill(`ASSIST11-GABARITS Ouvre l’aperçu de mon gabarit « ${title} ».`);
    await expect(assistant.getByRole("button", "Envoyer", exact)).toBeEnabled(DEV_SERVER_WORK);
    await field.press("Enter");
    await expect(preview.getByText(asked, exact)).toBeVisible(DEV_SERVER_WORK);
    await expect(preview.getByText("Tube PER 16 eau froide", exact)).toBeVisible();
    // The answer's text is also in the line read aloud once: look for it where the member reads it.
    await expect(browser.locator('#mergeone-assistant [role="log"][aria-label="Conversation"]')).toContainText(/2 postes lus\. 2 postes à ajouter\./, DEV_SERVER_WORK);
    expect(new URL(await browser.url()).searchParams.get("postes")).toBe("liste");
    const chatbox = await app.screenshot("assistant-gabarit-apercu-chatbox");
    expect(await revisions()).toBe(0);
    const sent = (await readFile(transportLog, "utf8")).trim().split("\n").map((entry) => JSON.parse(entry) as Record<string, unknown>)
      .filter((entry) => entry.task === "assistant-item-templates");
    expect(sent.map(({ step }) => step)).toEqual([0, 1, 2, 3]);
    const [listed, read, opened] = sent.at(-1)!.outputs as [{ gabarits: { gabarit: string; origine: string; postes: number }[] },
      { postes: { designation: string; synonymes?: string[] }[] }, { postes_a_ajouter: number; message: string }];
    expect(listed.gabarits.find(({ gabarit }) => gabarit === reference)).toMatchObject({ origine: "personnel", postes: 2 });
    expect(read.postes[0]).toMatchObject({ designation: "Tube PER 16 eau froide", synonymes: ["EF", "Eau froide sanitaire"] });
    expect(opened.postes_a_ajouter).toBe(2);
    // What the model read: neither a quantity nor a price nor the preview's token.
    expect(JSON.stringify(sent.at(-1)!.outputs)).not.toMatch(/quantit|prix|review_token|jeton/i);
    await preview.getByRole("button", "Annuler", exact).click();
    await expect(preview).toHaveCount(0);

    // WebMCP: the same three tools, then the screen read through UI SDK, whose confirmation stays the member's.
    expect(await call("lister_gabarits")).toMatchObject({ gabarits: expect.arrayContaining([expect.objectContaining({ gabarit: reference })]) });
    expect(await call("lire_gabarit", { gabarit: reference })).toMatchObject({ titre: title, postes: [
      expect.objectContaining({ synonymes: ["EF", "Eau froide sanitaire"] }), expect.objectContaining({ designation: "Robinet d’arrêt quart de tour" })] });
    expect(await call("ouvrir_apercu_gabarit", { gabarit: reference })).toMatchObject({ postes_a_ajouter: 2,
      message: "L’aperçu est ouvert à l’écran. Rien n’est appliqué : l’utilisateur vérifie l’aperçu et confirme lui-même." });
    await expect(preview.getByText(asked, exact)).toBeVisible(DEV_SERVER_WORK);
    expect(await call("ouvrir_apercu_gabarit", { gabarit: "entreprise:plomberie" })).toEqual({
      erreur: "Un aperçu de gabarit est déjà ouvert : confirmez-le ou fermez-le d’abord." });
    const components = await call("snapshot") as Array<{ label?: string; confirm?: string }>;
    expect(components.find(({ label }) => label === "Confirmer l’application")?.confirm).toBe("Applique le gabarit à la liste des postes de l’affaire");
    expect(await call("act", { steps: [{ ref: "Confirmer l’application", action: "press" }] })).toMatchObject({ ok: false });
    await expect(preview).toBeVisible();
    expect(await revisions()).toBe(0);
    const webMcp = await app.screenshot("assistant-gabarit-apercu-webmcp");

    // The member's click writes the list.
    await preview.getByRole("button", "Confirmer l’application", exact).click();
    await expect(screen.getByText(`Gabarit personnel appliqué · ${title} · version 1.`, exact)).toBeVisible(DEV_SERVER_WORK);
    expect(await revisions()).toBe(1);

    // The editor of the member's template: the agent's item waits there, unsaved, for the member's check.
    await ui.app.open(`/dashboard/takeoff/gabarits?gabarit=${own.data!.id}`);
    await expect.poll(() => call("preparer_postes_gabarit", { postes: [{ famille: "Eau froide", designation: "Vanne d’arrêt EF",
      unite: "u", synonymes: ["EF"] }] }), DEV_SERVER_WORK).toEqual({
      message: "Les postes sont ajoutés dans l’éditeur. Rien n’est enregistré : l’utilisateur les vérifie puis enregistre lui-même son gabarit." });
    // The designation is a wrapping textarea (a long bible designation reads whole), the other fields inputs.
    await expect.poll(() => browser.evaluate(() => [...document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea")]
      .some((field) => field.value === "Vanne d’arrêt EF"))).toBe(true);
    await expect(screen.getByText("Préparé par l’assistant · à vérifier", exact)).toBeVisible();
    const editor = await call("snapshot") as Array<{ label?: string; confirm?: string }>;
    expect(editor.find(({ label }) => label === "Enregistrer mon gabarit")?.confirm).toEqual(expect.any(String));
    expect(await templateRevision()).toBe(own.data!.revision);
    await recordEvidence(army, "assistant-item-templates", {
      projectId, template: own.data!.id, providerRequests: sent.length, listRevisionsBeforeClick: 0, listRevisionsAfterClick: 1,
      synonymsRead: read.postes[0].synonymes, provider: "fixture", liveModel: false, screenshots: [chatbox, webMcp],
    });
  } finally {
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});

// ASSIST12 (TI-746): the pricing round of the estimate editor, on three lines to price. The chatbox starts it and retains
// an offer it read; WebMCP changes a K FO, switches a « Non chiffrée » line to « Inclus » with its reason, and prepares a
// proposal the member ignores. Independent truth: the estimate API, read after each « Appliquer » and after Ctrl+Z.
if (!existsSync(liveProbePath)) test("ASSIST12 la tournée de chiffrage simule chaque proposition avec le moteur, n’écrit qu’au clic « Appliquer » du membre et Ctrl+Z la défait", {
  tags: ["critical", "local", "chatgpt"], session: "army", timeout: 420_000,
}, async ({ app, screen, browser }) => {
  await browser.addInitScript(() => {
    type Tool = { name: string; execute(input: object, context: { signal: AbortSignal }): Promise<unknown> };
    const tools = new Map<string, Tool>();
    Object.defineProperty(document, "modelContext", { configurable: true, value: {
      async registerTool(tool: Tool, { signal }: { signal: AbortSignal }) {
        tools.set(tool.name, tool);
        signal.addEventListener("abort", () => { if (tools.get(tool.name) === tool) tools.delete(tool.name); }, { once: true });
      },
    } });
    Object.defineProperty(window, "__pricingRoundTool", {
      value: (name: string, input: object) => tools.get(name)?.execute(input, { signal: new AbortController().signal }),
    });
  });
  const call = async (name: string, input: object = {}) => JSON.parse(await browser.evaluate(async (serialized) => {
    const args = JSON.parse(String(serialized)) as { name: string; input: object };
    const run = (window as Window & { __pricingRoundTool?: (name: string, input: object) => Promise<unknown> }).__pricingRoundTool;
    return JSON.stringify(await run?.(args.name, args.input) ?? null);
  }, JSON.stringify({ name, input }))) as Record<string, unknown> | null;
  const exact = { exact: true } as const;
  const prefix = `ARMY-assistant-tournee-${Date.now()}`;
  const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
  await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
  const ui = hydratedUi({ app, screen, browser }, localOrigin);
  await restrictCriticalBrowser(browser, ui.app, army);
  const ids = await createEstimateViaWizard(ui, { projectName: prefix, title: "Tournée de chiffrage" }, army);
  expect((await readEstimate(browser, ids.versionId)).version.calc_engine_version).toBe(3);
  // One priced line outside the round, then three lines to price in the grid's order.
  const tube = await createLineViaApi(browser, ids.versionId, `${prefix} tube cuivre`, { quantity: 3, unit_price_ht_cents: 1250 });
  const valve = await createLineViaApi(browser, ids.versionId, `${prefix} vanne sphère DN 50`, { quantity: 2, unit_price_ht_cents: 0 });
  const sleeve = await createLineViaApi(browser, ids.versionId, `${prefix} fourreau traversée`,
    { quantity: 4, unit_price_ht_cents: 0, pricing_status: "not_priced" });
  const clamp = await createLineViaApi(browser, ids.versionId, `${prefix} collier support`, { quantity: 6, unit_price_ht_cents: 0 });
  // The seeding API session hands the draft back: the editor opened next takes its own lease.
  expect((await apiRequest(browser, "DELETE", `/api/estimates/${ids.versionId}/lock`)).status).toBe(200);
  // The valve's catalogue: one supplier offer, in the line's unit.
  const created = async <T,>(pathname: string, body: unknown) => {
    const response = await apiRequest<Envelope<{ item: T }>>(browser, "POST", pathname, body);
    expect([response.status, response.body.ok]).toEqual([201, true]);
    return response.body.data.item;
  };
  const product = await created<{ id: string }>("/api/products", {
    action: "create", item: { designation: valve.title, reference: `${prefix}-VS50`, unit: "U", unit_price_cents: 5000 } });
  const supplierName = `${prefix} négoce`;
  const supplier = await created<{ id: string }>("/api/suppliers", { action: "create", item: { name: supplierName, is_active: true } });
  const offer = await created<{ id: string }>("/api/prices", { action: "create", item: { supplier_id: supplier.id, product_id: product.id,
    supplier_sku: `${prefix}-VS50-N`, unit: "u", min_quantity: 1, unit_price_cents: 4200, currency: "EUR",
    valid_from: new Date().toISOString().slice(0, 10) } });

  type Line = Record<string, unknown> & { id: string };
  const lineOf = (snapshot: Awaited<ReturnType<typeof readEstimate>>, id: string) => snapshot.items.find((item) => item.id === id) as unknown as Line;
  const saved = (predicate: (snapshot: Awaited<ReturnType<typeof readEstimate>>) => boolean) =>
    waitForAutoSave(ui, ids.versionId, predicate, army, { flush: true });
  const assistant = screen.getByRole("region", "Assistant MergeOne", exact);
  const conversation = browser.locator('#mergeone-assistant [role="log"][aria-label="Conversation"]');
  const chip = assistant.getByTestId("assistant-context-chip", { visible: true });
  const field = assistant.getByRole("textbox", "Votre message à l’assistant", exact);
  const write = async (question: string) => {
    await field.fill(question);
    await expect(assistant.getByRole("button", "Envoyer", exact)).toBeEnabled(DEV_SERVER_WORK);
    await field.press("Enter");
  };
  const roundCard = (title: string) => assistant.getByRole("article", `Tournée de chiffrage · ${title}`, exact);
  const proposalCard = (title: string) => assistant.getByRole("article", `Proposition · ${title}`, exact);
  const cents = (text: string | null) => Math.round(Number((text ?? "").replace(/[^\d,-]/g, "").replace(",", ".")) * 100);
  /** The engine's « after » of the proposal's estimate total, as the card shows it. */
  const simulatedTotal = async (title: string) => cents((await proposalCard(title).getByRole("row").filter({ hasText: "Total HT du devis" })
    .getByRole("cell").last().textContent())?.split("→")[1] ?? null);
  const prepareProposal = async (line: { id: string; title: string }, input: object, before: number) => {
    const receipt = await call("preparer_proposition_ligne", input);
    expect(receipt).toMatchObject({
      etat: "confirmation_attendue", ligne: line.id, libelle: line.title, revision: expect.any(String),
      carte_visible: true, enregistre: false, devise: "EUR", source: "moteur du devis",
      avant: { total_devis_ht: expect.any(String) }, apres: { total_devis_ht: expect.any(String) },
      message: expect.stringContaining("Rien n’est enregistré"),
    });
    const total = (side: unknown) => cents((side as { total_devis_ht: string }).total_devis_ht);
    const shown = await simulatedTotal(line.title);
    expect([total(receipt?.avant), total(receipt?.apres)]).toEqual([before, shown]);
    return shown;
  };
  const providerSteps = async () => (await readFile(transportLog, "utf8")).trim().split("\n").map((entry) => JSON.parse(entry) as Record<string, unknown>)
    .filter((entry) => entry.task === "assistant-pricing-round");

  if (!await preparePlanFixture()) throw new Error("ASSIST12 requires its own temporary ChatGPT fixture for its written requests.");
  try {
    await ui.app.open(`/dashboard/estimates/${ids.versionId}/edit`);
    const beforeReview = (await readEstimate(browser, ids.versionId)).version.total_ht_cents;
    await screen.getByTestId("estimate-page-toolbar-more-actions-button").click(DEV_SERVER_WORK);
    await screen.getByRole("menuitem", "Revue du chiffrage", exact).click(DEV_SERVER_WORK);
    const review = screen.getByRole("dialog", "Revue du chiffrage", exact);
    await review.getByRole("button", "Lancer le contrôle", exact).click(DEV_SERVER_WORK);
    await expect(review).toContainText("Prix manquant", DEV_SERVER_WORK);
    await review.getByRole("tab", /Dossier et achats/).click();
    await expect(review).toContainText("Rapprochez les prescriptions");
    await review.getByRole("tab", /Métré et réseaux/).click();
    await expect(review).toContainText("Suivez chaque poste");
    await review.getByRole("button", "Fermer la revue", exact).click();
    await expect.poll(async () => (await call("analyser_brouillon", { theme:"risques" }))?.version, DEV_SERVER_WORK).toBe(ids.versionId);
    expect(await call("analyser_brouillon", {theme:"detail"})).toMatchObject({erreur:expect.any(String)});
    expect((await readEstimate(browser, ids.versionId)).version.total_ht_cents).toBe(beforeReview);
    await showLeftColumns(screen);
    await screen.getByTestId("assistant-toggle").click(DEV_SERVER_WORK);
    await expect(assistant.getByText("Forfait ChatGPT", exact)).toBeVisible(DEV_SERVER_WORK);
    const before = await readEstimate(browser, ids.versionId);
    const startTotal = before.version.total_ht_cents;

    // A named dashboard tool cannot substitute an arbitrary endpoint or write to this draft.
    expect(await call("preparer_action_metier", { action: "simuler_prix", url: "/api/estimates" }))
      .toMatchObject({ erreur: expect.any(String) });
    expect((await readEstimate(browser, ids.versionId)).version.total_ht_cents).toBe(startTotal);
    // The written request starts the round: the supplier preselection comes first, then the lines in the grid's order.
    await write("ASSIST12-TOURNEE Lance la tournée de chiffrage.");
    const opening = assistant.getByRole("article", "Tournée de chiffrage", exact);
    await expect(opening.getByRole("button", "Présélection fournisseurs", exact)).toBeVisible(DEV_SERVER_WORK);
    await expect(opening).toContainText("3 lignes");
    await opening.getByRole("button", "Ligne suivante →", exact).click();
    await expect(roundCard(valve.title)).toContainText(/Ligne à chiffrer 1 \/ 3/i, DEV_SERVER_WORK);
    await expect(chip).toHaveText(`Ligne · ${valve.title}`, DEV_SERVER_WORK);
    // Review 1, finding 12: the round started by a written question filters the grid on « Lignes à chiffrer » (the
    // simplified editor has no « Lignes affichées » select): the priced line is hidden, the lines to price are shown.
    const tubeRow = screen.getByLabel(`Quantité pour ${tube.title}`, exact);
    await expect(tubeRow).toHaveCount(0, DEV_SERVER_WORK);
    await expect(screen.getByLabel(`Quantité pour ${clamp.title}`, exact)).toBeVisible();

    // The offer read, retained by its identifier: the card shows the engine's simulation and nothing is written.
    await write("ASSIST12-OFFRE Retiens l’offre la moins chère.");
    await expect(proposalCard(valve.title)).toContainText(supplierName, DEV_SERVER_WORK);
    await expect(proposalCard(valve.title)).toContainText("Rien n’est enregistré avant « Appliquer »");
    const offerTotal = await simulatedTotal(valve.title);
    expect(offerTotal).toBeGreaterThan(startTotal);
    // The composer's Entrée applies nothing, and « Appliquer » never takes the focus.
    await field.click();
    await field.press("Enter");
    await expect(proposalCard(valve.title).getByRole("button", "Appliquer", exact)).not.toBeFocused();
    const unchanged = await readEstimate(browser, ids.versionId);
    expect([unchanged.version.total_ht_cents, lineOf(unchanged, valve.id).selected_supplier_price_id ?? null]).toEqual([startTotal, null]);
    const proposalScreenshot = await app.screenshot("assistant-pricing-round-offer");
    await proposalCard(valve.title).getByRole("button", "Appliquer", exact).click();
    await expect(roundCard(valve.title).getByRole("status")).toContainText("Ctrl+Z dans la grille la défait jusqu’à son enregistrement", DEV_SERVER_WORK);
    const afterOffer = await saved((snapshot) => lineOf(snapshot, valve.id)?.selected_supplier_price_id === offer.id);
    expect([afterOffer.version.total_ht_cents, lineOf(afterOffer, valve.id).unit_price_ht_cents]).toEqual([offerTotal, 4200]);

    // WebMCP changes the K FO of the same line. The member applies it and, before its save, undoes it with Ctrl+Z in the
    // grid (a saved write leaves the editor's history); applied again, it is saved with the simulated total.
    const shownTotal = async () => cents(await screen.getByRole("button", /^Total HT : /).textContent());
    const proposeKFo = async () => {
      const total = await prepareProposal(valve, { changement: "k_fo", kFo: 1.2 }, offerTotal);
      await expect(proposalCard(valve.title)).toContainText(/K FO 1(,0+)? → 1,2/, DEV_SERVER_WORK);
      return total;
    };
    const kFoTotal = await proposeKFo();
    expect(kFoTotal).toBeGreaterThan(offerTotal);
    expect((await readEstimate(browser, ids.versionId)).version.total_ht_cents).toBe(offerTotal);
    await proposalCard(valve.title).getByRole("button", "Appliquer", exact).click();
    await expect.poll(shownTotal, DEV_SERVER_WORK).toBe(kFoTotal);
    await expect(browser.locator(`[data-estimate-item-id="${valve.id}"]:focus-within`)).toHaveCount(1);
    await browser.keyboard.press("ControlOrMeta+z");
    await expect.poll(shownTotal, DEV_SERVER_WORK).toBe(offerTotal);
    await expectEditorSavedByShortcut(ui);
    const undone = await readEstimate(browser, ids.versionId);
    expect([undone.version.total_ht_cents, Number(lineOf(undone, valve.id).k_fo), lineOf(undone, valve.id).selected_supplier_price_id])
      .toEqual([offerTotal, 1, offer.id]);
    expect(await proposeKFo()).toBe(kFoTotal);
    await proposalCard(valve.title).getByRole("button", "Appliquer", exact).click();
    const afterKFo = await saved((snapshot) => Number(lineOf(snapshot, valve.id)?.k_fo) === 1.2);
    expect(afterKFo.version.total_ht_cents).toBe(kFoTotal);

    // The next line, « Non chiffrée », switches to « Inclus » with its reason in one write; the total does not move.
    expect(await call("ligne_suivante_a_chiffrer")).toMatchObject({ etape: "ligne", ligne: sleeve.id, position: 2, total: 3 });
    expect(await prepareProposal(sleeve, { changement: "statut", statut: "inclus", motif: "compris_ailleurs" }, kFoTotal))
      .toBe(kFoTotal);
    await expect(proposalCard(sleeve.title)).toContainText("Inclus", DEV_SERVER_WORK);
    await proposalCard(sleeve.title).getByRole("button", "Appliquer", exact).click();
    const included = await saved((snapshot) => lineOf(snapshot, sleeve.id)?.pricing_status === "included");
    expect([included.version.total_ht_cents, lineOf(included, sleeve.id).status_reason]).toEqual([kFoTotal, { code: "included_elsewhere", note: null }]);

    // The last line: a price said in euros is refused by the server, and the proposal prepared next is ignored.
    expect(await call("ligne_suivante_a_chiffrer")).toMatchObject({ ligne: clamp.id, position: 3 });
    await expect(chip).toHaveText(`Ligne · ${clamp.title}`, DEV_SERVER_WORK);
    await write("ASSIST12-PRIX Mets 90 euros sur cette ligne.");
    await expect(conversation).toContainText(`Refus : ${PRICING_ROUND_FREE_PRICE_REFUSAL}`, DEV_SERVER_WORK);
    expect(await prepareProposal(clamp, { changement: "statut", statut: "hors_lot", motif: "autre_lot" }, kFoTotal))
      .toBe(kFoTotal);
    await proposalCard(clamp.title).getByRole("button", "Ignorer", exact).click(DEV_SERVER_WORK);
    await expect(roundCard(clamp.title).getByRole("status")).toHaveText("Proposition ignorée : rien n’a été écrit.");
    await expect(screen.getByTestId("estimate-page-toolbar-autosave-status")).toHaveText(/^(Sauvegardé|À jour)$/);
    const last = await readEstimate(browser, ids.versionId);
    expect([last.version.total_ht_cents, lineOf(last, clamp.id).pricing_status]).toEqual([kFoTotal, "priced"]);
    expect(await call("ligne_suivante_a_chiffrer")).toMatchObject({ etape: "terminée" });

    // Review 1, finding 12: the chip starts the round again and filters the grid once more. The first « Appliquer »
    // showed its line, priced by then, so the grid had left the filter and shows the priced line.
    await expect(tubeRow).toBeVisible(DEV_SERVER_WORK);
    await assistant.getByRole("group", "Actions de la page", exact).getByRole("button", "1 ligne sans prix", exact).click(DEV_SERVER_WORK);
    await expect(tubeRow).toHaveCount(0, DEV_SERVER_WORK);
    await expect(screen.getByLabel(`Quantité pour ${clamp.title}`, exact)).toBeVisible();
    expect(await call("ligne_suivante_a_chiffrer")).toMatchObject({ ligne: clamp.id, position: 1, total: 1 });

    // Test plan, cases 12 and 13: another tab takes the draft's lock and saves another line after the simulation. The
    // click checks the server again: an explicit refusal, nothing changed on the page or on the server.
    expect(await prepareProposal(clamp, { changement: "k_fo", kFo: 1.2 }, kFoTotal)).toBe(kFoTotal);
    await expect(proposalCard(clamp.title)).toContainText(/K FO 1(,0+)? → 1,2/, DEV_SERVER_WORK);
    const otherTab = { "x-estimate-draft-lock-session-id": randomUUID() };
    expect([200, 201]).toContain((await apiRequest(browser, "PATCH", `/api/estimates/${ids.versionId}/lock?force=true`, undefined, otherTab)).status);
    const elsewhere = await readEstimate(browser, ids.versionId);
    const otherSave = await apiRequest(browser, "POST", `/api/estimates/${ids.versionId}/batch`, { operation_key: randomUUID(),
      operations: [{ op: "update", id: tube.id, data: { quantity: 4 } }] }, { ...otherTab, "if-match": elsewhere.version.updated_at });
    expect(otherSave.status).toBe(200);
    const savedElsewhere = await readEstimate(browser, ids.versionId);
    await proposalCard(clamp.title).getByRole("button", "Appliquer", exact).click();
    // The page's lock renewal (every 40 s) may have seen the takeover first: the round is then read-only.
    await expect(roundCard(clamp.title).getByRole("alert"))
      .toHaveText(/^(Le devis a changé depuis la simulation : rien n’a été appliqué|Ce devis n’est pas modifiable par vous)/, DEV_SERVER_WORK);
    // No « Appliqué » notice: a refusal replaces the card's status.
    await expect(roundCard(clamp.title).getByRole("status")).toHaveCount(0);
    const refused = await readEstimate(browser, ids.versionId);
    expect([refused.version.updated_at, Number(lineOf(refused, tube.id).quantity), Number(lineOf(refused, clamp.id).k_fo)])
      .toEqual([savedElsewhere.version.updated_at, 4, 1]);
    // The first tab's next save: its renewal finds the lock taken, the editor turns read-only and saves nothing over it.
    await expect(screen.getByTestId("estimate-editor-alert-draft-locked")).toBeVisible({ timeout: 90_000 });
    expect((await readEstimate(browser, ids.versionId)).version.updated_at).toBe(savedElsewhere.version.updated_at);
    expect([200, 204]).toContain((await apiRequest(browser, "DELETE", `/api/estimates/${ids.versionId}/lock`, undefined, otherTab)).status);

    // What the model read and was told: no amount of the engine, and two written requests of the round only.
    const sent = await providerSteps();
    expect(sent.map(({ question, step }) => `${question}:${step}`)).toEqual([
      "ASSIST12-TOURNEE:0", "ASSIST12-TOURNEE:1", "ASSIST12-OFFRE:0", "ASSIST12-OFFRE:1", "ASSIST12-OFFRE:2", "ASSIST12-PRIX:0", "ASSIST12-PRIX:1"]);
    expect(JSON.stringify(sent.map(({ outputs }) => outputs))).not.toMatch(/total|montant/i);
    await recordEvidence(army, "assistant-pricing-round", { ids, offerId: offer.id, lines: [valve.id, sleeve.id, clamp.id],
      totalsHtCents: { start: startTotal, offer: offerTotal, kFo: kFoTotal, undone: undone.version.total_ht_cents, included: included.version.total_ht_cents },
      providerRequests: sent.length, provider: "fixture", liveModel: false, screenshots: [proposalScreenshot] });
  } finally {
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});

// The existing confirmation writes the receipt. The assistant reads it and links the exact PDF it names.
if (!existsSync(liveProbePath)) test("ASSIST13 reprend le report d’un poste depuis un nouveau fil et signale la révision du plan", {
  tags: ["critical", "local", "chatgpt"], session: "army", timeout: 420_000,
}, async ({ app, screen, browser }) => {
  if (!await preparePlanFixture()) throw new Error("ASSIST13 needs its own ChatGPT fixture.");
  const name = `ARMY-assistant-report-${Date.now()}`;
  const label = "Bouches de soufflage";
  const original = "P-101-ventilation-indice-B.pdf";
  const replacement = "P-101-ventilation-indice-C.pdf";
  const work = DEV_SERVER_WORK;
  const ui = hydratedUi({ app, screen, browser }, localOrigin);
  try {
    await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
    const { client, userId } = await localClient();
    const tenant = await client.rpc("current_tenant_id");
    expect(tenant.error).toBeNull();
    const owner = { tenantId: String(tenant.data), userId, email: fixtureEmail, uiMode: "simplified" as const };
    const seeded = await seedItemSendAffaire(owner, {
      name, labels: [label], dpgfLabels: [label], referenceQuantities: { [label]: 24 }, pages: [6],
      initiallyDistinct: [original, replacement],
      plans: [
        { name: original, revision: "B", pdf: await fictionalSendPlanPdf("Ventilation indice B"),
          measures: { [label]: { quantity: 28, page: 6 } } },
        { name: replacement, revision: "C", pdf: await fictionalSendPlanPdf("Ventilation indice C"), measures: {} },
      ],
    });
    const [plan, nextPlan] = seeded.plans;
    const item = seeded.items[label];
    const { version, line } = await seedRetainDestination(seeded.projectId, item, owner.tenantId, owner.userId, 24, { label });
    const takeoff = `/dashboard/affaires/${seeded.projectId}/takeoff`;
    await compileChatGptRoutes(localOrigin, fixtureEmail, "takeoff-item-detail");
    await ui.app.open(takeoff);
    await screen.getByRole("link", `Détail de « ${label} » sur le plan`, { exact: true }).click(work);
    await screen.getByRole("button", "Retenir cette mesure", { exact: true }).click(work);
    const retain = screen.getByRole("dialog", "Retenir cette mesure", { exact: true });
    await retain.getByRole("checkbox", /écart/).check(work);
    await retain.getByRole("button", "Retenir cette mesure", { exact: true }).click(work);
    await expect(screen.getByText("Retenu sur ce plan · 28 u", { exact: true })).toBeVisible(work);
    await ui.app.open(takeoff);
    await openPlanSend(screen, original, work);
    const send = screen.getByRole("dialog", `Envoyer le plan « ${original} » au devis`, { exact: true });
    await expect(send.getByTestId(`item-send-line-${item}-dpgf`)).toContainText("28 u", work);
    await send.getByRole("button", /^Envoyer \d+ postes? dans V1$/).click(work);
    await expect(browser).toHaveURL(new RegExp(`/dashboard/estimates/${version}/edit\\?focusItemId=${line}$`), work);
    expect((await readOwnedLines(seeded.projectId)).find(({ id }) => id === line)?.quantity).toBe(28);
    await browser.locator(`[role="gridcell"]:has(input:enabled[aria-label="Quantité pour ${label}"])`).click(work);

    const panel = await openProjectAssistant(screen);
    const message = panel.getByTestId("assistant-message-assistant");
    const citation = message.getByRole("link", `${original}, p. 6`, { exact: true });
    const proofUrl = `/api/takeoff/jobs/${plan.jobId}/vector-plans/${plan.fileId}#page=6`;
    const ask = async (step: string, state: string) => {
      await panel.getByTestId("assistant-input").fill(`ASSIST13-${step} Pourquoi 28 ?`);
      await expect(panel.getByTestId("assistant-send")).toBeEnabled(work);
      await panel.getByTestId("assistant-send").click();
      await expect(message).toHaveAttribute("data-status", "complete", work);
      await expect(message).toContainText(`DPGF 24. Mesuré 28. Retenu 28. Le report s’appuie sur la mesure confirmée. Source ${state}.`, work);
      await expect(citation).toHaveAttribute("href", proofUrl);
    };
    await ask("B", "actuelle");
    // The affaire's conversation is named after its first question: the panel's heading.
    const title = (name: string) => panel.getByRole("heading", name, { exact: true });
    await expect(title("ASSIST13-B Pourquoi 28 ?")).toBeVisible(work);

    const choosePlanRevision = (choice: "right" | "distinct") => {
      const revisions = JSON.stringify([{ left: { document_id: plan.fileId, content_hash: plan.digest },
        right: { document_id: nextPlan.fileId, content_hash: nextPlan.digest }, choice }]);
      return querySql(`update public.takeoff_preparations
        set draft = jsonb_set(draft, '{plan_revision_decisions}', '${revisions}'::jsonb), revision = revision + 1,
            confirmed_snapshot = null, confirmed_at = null, confirmed_by = null
        where project_id = '${seeded.projectId}';`);
    };
    const newThread = async () => {
      await panel.getByTestId("assistant-new-thread").click(work);
      await expect(message).toHaveCount(0);
    };
    // Save the preparation's revision choice without sending a new reading to the estimate.
    await choosePlanRevision("right");
    await newThread();
    await ask("C", "à revoir");
    await expect(message).toContainText(`Le plan ${replacement} est retenu dans la préparation.`);
    await expect(title("ASSIST13-C Pourquoi 28 ?")).toBeVisible();
    const shot = await app.screenshot("assistant-reprise-metre-indice-c");

    // Headless Chromium downloads inline PDFs instead of loading its viewer in the new tab.
    const proof = await browser.waitForDownload(() => citation.click(), work);
    const sha256 = createHash("sha256").update(await readFile(proof.absolutePath)).digest("hex");
    expect(sha256).toBe(plan.digest);

    await choosePlanRevision("distinct");
    const sent = await client.from("takeoff_item_send_parts").select("receipt_id,answer_id,decision_revision")
      .eq("project_id", seeded.projectId).eq("version_id", version).eq("item_id", item).eq("job_id", plan.jobId)
      .eq("state", "live").single();
    if (sent.error || sent.data.decision_revision === null) throw new Error("The test needs a confirmed measured report.");
    const part = sent.data;
    // The test arranges a historical report whose original answer has since been set aside.
    await querySql(`update public.takeoff_item_answer_decisions set kind = 'set_aside', reason = 'duplicate', revision = revision + 1
      where project_id = '${seeded.projectId}' and answer_id = '${part.answer_id}';`);
    await newThread();
    await ask("ECARTE", "à revoir");
    await expect(message).not.toContainText(replacement);

    // Test the sent entry separately, with the original acceptance and a real amendment through the app API.
    await querySql(`update public.takeoff_item_answer_decisions set kind = 'accepted', reason = null, revision = ${part.decision_revision}
      where project_id = '${seeded.projectId}' and answer_id = '${part.answer_id}';`);
    const update = await apiRequest(browser, "POST", `/api/takeoff/jobs/${plan.jobId}/item-send/revision`, {
      action: "entry", version_id: version, receipt_id: part.receipt_id, answer_id: part.answer_id,
      intent_id: randomUUID(), expected_revision: 0, entry: { quantity: 30, unit: "u", category: "site_survey" },
    });
    expect(update).toMatchObject({ status: 200, body: { ok: true, data: { action: "entry", replayed: false } } });
    await newThread();
    await ask("SAISIE", "à revoir");
    await expect(message).not.toContainText(replacement);
    expect((await readOwnedLines(seeded.projectId)).find(({ id }) => id === line)?.quantity).toBe(28);
    const copy = await apiRequest<{ data: { version_id: string } }>(
      browser, "POST", `/api/estimates/${version}/duplicate`,
    );
    expect(copy.status).toBe(201);
    const copiedVersion = copy.body.data.version_id;
    const copiedLine = (await readOwnedLines(seeded.projectId)).find(({ version_id, item_type, title }) =>
      version_id === copiedVersion && item_type === "line" && title === label);
    expect(copiedLine?.quantity).toBe(28);
    await ui.app.open(`/dashboard/estimates/${copiedVersion}/edit`);
    await browser.locator(`[role="gridcell"]:has(input:enabled[aria-label="Quantité pour ${label}"])`).click(work);
    const copyPanel = await openProjectAssistant(screen);
    // The copy belongs to the same affaire: the chatbox opens on the affaire's conversation last open, with its answers.
    await expect(copyPanel.getByTestId("assistant-message-assistant")).toContainText("Source à revoir.", work);
    await copyPanel.getByTestId("assistant-new-thread").click(work);
    await expect(copyPanel.getByTestId("assistant-message-assistant")).toHaveCount(0);
    await copyPanel.getByTestId("assistant-input").fill("ASSIST13-COPIE D’où vient la quantité de cette ligne copiée ?");
    await expect(copyPanel.getByTestId("assistant-send")).toBeEnabled(work);
    await copyPanel.getByTestId("assistant-send").click();
    const copiedMessage = copyPanel.getByTestId("assistant-message-assistant");
    await expect(copiedMessage).toHaveAttribute("data-status", "complete", work);
    await expect(copiedMessage).toContainText("Copie du devis. Apport du plan 28 u. Quantité actuelle 28 u.", work);
    await expect(copiedMessage.getByRole("link", `${original}, p. 6`, { exact: true })).toHaveAttribute("href", proofUrl);

    await recordEvidence({ runPrefix: name, projectName: name, ownedEstimates: [] },
      "assistant-reprise-metre", { screenshot: shot, sha256, page: 6, dpgf: 24, measured: 28, retained: 28,
        replacement: "à revoir", setAside: "à revoir", editedEntry: { quantity: 30, source: "à revoir" },
        copy: { quantity: 28, proofPage: 6 } });
  } finally {
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});

if (!existsSync(liveProbePath)) test("ASSIST14 guide des plans au métré et soumet une quantité DPGF à confirmation", {
  tags: ["critical", "local", "chatgpt"], session: "army", timeout: 420_000,
}, async ({ app, screen, browser }) => {
  // The page's WebMCP tools, called directly as a browser agent would (as in ASSIST09): no model is asked.
  await browser.addInitScript(() => {
    type Tool = { name: string; execute(input: object, context: { signal: AbortSignal }): Promise<object> };
    const tools = new Map<string, Tool>();
    Object.defineProperty(document, "modelContext", { configurable: true, value: {
      async registerTool(tool: Tool, { signal }: { signal: AbortSignal }) {
        tools.set(tool.name, tool);
        signal.addEventListener("abort", () => { if (tools.get(tool.name) === tool) tools.delete(tool.name); }, { once: true });
      },
    } });
    Object.defineProperty(window, "__takeoffReviewTool", {
      value: (name: string, input: object) => tools.get(name)?.execute(input, { signal: new AbortController().signal }),
    });
  });
  const call = async (name: string, input: object = {}) => JSON.parse(await browser.evaluate(async (serialized) => {
    const args = JSON.parse(String(serialized)) as { name: string; input: object };
    const run = (window as Window & { __takeoffReviewTool?: (name: string, input: object) => Promise<object> }).__takeoffReviewTool;
    return JSON.stringify(await run?.(args.name, args.input) ?? null);
  }, JSON.stringify({ name, input })));
  if (!await preparePlanFixture()) throw new Error("ASSIST14 needs its own ChatGPT fixture.");
  const name = `ARMY-assistant-guidage-${Date.now()}`;
  const label = "Bouches de soufflage";
  const work = DEV_SERVER_WORK;
  const ui = hydratedUi({ app, screen, browser }, localOrigin);
  try {
    await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
    const { client, userId } = await localClient();
    const tenant = await client.rpc("current_tenant_id");
    expect(tenant.error).toBeNull();
    const owner = { tenantId: String(tenant.data), userId, email: fixtureEmail, uiMode: "simplified" as const };
    const { projectId, items } = await seedItemSendAffaire(owner, {
      name, labels: [label], dpgfLabels: [label], referenceQuantities: { [label]: 24 },
      plans: [{ name: "Ventilation.pdf", pdf: await fictionalSendPlanPdf("Ventilation"), measures: {} }],
    });
    const affaire = `/dashboard/affaires/${projectId}`;
    await compileChatGptRoutes(localOrigin, fixtureEmail, "takeoff-item-detail");
    await ui.app.open(`${affaire}/plans`);
    const panel = await openProjectAssistant(screen);
    const ask = async (question: string) => {
      await panel.getByTestId("assistant-input").fill(question);
      await expect(panel.getByTestId("assistant-send")).toBeEnabled(work);
      await panel.getByTestId("assistant-send").click(work);
    };
    await ask("ASSIST14-PLANS Quelle est la prochaine étape ?");
    const next = panel.getByRole("link", "Métrés de l’affaire", { exact: true });
    await expect(next).toHaveAttribute("href", `${affaire}/takeoff`, work);
    await next.click(work);
    await expect(browser).toHaveURL(new URL(`${affaire}/takeoff`, localOrigin).href, work);
    await expect(panel).toBeVisible(work);
    await ask("ASSIST14-METRE Que puis-je faire sur cette page ?");
    await expect(panel.getByTestId("assistant-message-assistant").last()).toContainText("Préparez le périmètre", work);
    await panel.getByRole("button", "Réduire l’assistant", { exact: true }).click(work);
    await screen.getByRole("link", `Détail de « ${label} » sur le plan`, { exact: true }).click(work);
    const detail = screen.getByTestId("poste-detail");
    await expect(detail.getByRole("button", "Saisir une quantité", { exact: true })).toBeEnabled(work);

    // TI-782, WebMCP: a browser agent takes the DPGF quantity through proposer_quantite_dpgf, its source kept to the
    // category; another number it gives is announced as the agent's, with nothing chosen for what it rests on.
    const value = screen.getByRole("dialog", "Saisir une quantité", { exact: true });
    const confirm = screen.getByRole("dialog", "Enregistrer les quantités saisies", { exact: true });
    const basis = confirm.getByLabel("Source de la quantité");
    const agentMention = "Quantité proposée par l’agent : vérifiez-la, puis dites ce qui la fonde.";
    // The page registers its tools and reads the detail shown after its first render: asked again until both are there.
    let proposed: { source?: string; quantite?: number; unite?: string; message?: string; erreur?: string } | null = null;
    await expect.poll(async () => {
      proposed = await call("proposer_quantite_dpgf");
      return typeof proposed?.message === "string" && proposed.erreur === undefined;
    }, work).toBe(true);
    expect(proposed).toMatchObject({ source: "DPGF", quantite: 24, unite: "u" });
    await expect(value.getByText(/^Source DPGF/)).toBeVisible(work);
    await expect(value.getByLabel("Quantité", { exact: true })).toHaveValue("24");
    await value.getByRole("button", "Continuer", { exact: true }).click(work);
    await expect(basis).toHaveValue("dpgf_cctp", work);
    await expect(basis).toBeDisabled();
    await confirm.getByRole("button", "Annuler", { exact: true }).click(work);
    await expect(confirm).toBeHidden(work);
    expect(await call("preparer_decision_poste", { geste: "saisir_quantite", quantite: 7 })).toMatchObject({ message: expect.any(String) });
    await expect(value.getByText(agentMention, { exact: true })).toBeVisible(work);
    await expect(value.getByText(/^Source DPGF/)).toBeHidden();
    await expect(value.getByLabel("Quantité", { exact: true })).toHaveValue("7");
    await value.getByRole("button", "Continuer", { exact: true }).click(work);
    await expect(basis).toHaveValue("", work);
    await expect(basis).toBeEnabled();
    await expect(confirm.getByText(agentMention, { exact: true })).toBeVisible();
    await confirm.getByRole("button", "Annuler", { exact: true }).click(work);
    await expect(confirm).toBeHidden(work);
    expect(await readOwnedEntries(projectId)).toEqual([]);

    await openProjectAssistant(screen);
    const questionSent = browser.waitForRequest({ method: "POST", url: /\/api\/assistant\/session\/messages$/ }, work);
    await ask("ASSIST14-DPGF Propose la quantité de la DPGF pour ce poste.");
    expect(JSON.parse((await questionSent).postData ?? "{}")).toMatchObject({ takeoffItemId: items[label] });
    await expect(value.getByText(/^Source DPGF/)).toBeVisible(work);
    await expect(value.getByLabel("Quantité", { exact: true })).toHaveValue("24");
    expect(await readOwnedEntries(projectId)).toEqual([]);
    const shot = await app.screenshot("assistant-proposition-dpgf");
    // Asked in the chatbox, the DPGF proposal is no agent's number.
    await expect(value.getByText(agentMention, { exact: true })).toBeHidden();
    await value.getByRole("button", "Continuer", { exact: true }).click(work);
    await expect(confirm.getByLabel("Source de la quantité")).toHaveValue("dpgf_cctp", work);
    expect(await readOwnedEntries(projectId)).toEqual([]);
    // A second tab confirms a new list revision while this member still sees the initial DPGF proposal.
    await querySql(`with selected as materialized (
      select r.*, e.item_id, e.source_key, e.label, e.expected_unit, e.measurement_basis, e.qualifiers, e.sections, e.synonyms, e.origin
      from public.takeoff_list_revisions r
      join public.takeoff_list_revision_entries e on e.revision_id = r.id
      where r.project_id = '${projectId}' and r.revision = 1 and e.item_id = '${items[label]}'
    )
    select recorded.revision from selected r
    cross join lateral public.record_takeoff_list_revision(r.tenant_id, r.project_id, r.created_by, r.revision,
      gen_random_uuid(), repeat('a',64), 'proposal', r.sources,
      jsonb_build_array(jsonb_build_object('item_id', r.item_id, 'source_key', r.source_key, 'label', r.label,
        'expected_unit', r.expected_unit, 'measurement_basis', r.measurement_basis, 'qualifiers', r.qualifiers,
        'sections', r.sections, 'synonyms', r.synonyms, 'origin', r.origin, 'reference_quantity', 30)),
      jsonb_build_array(jsonb_build_object('source_key',r.source_key,'item_id',r.item_id))) recorded;`);
    await confirm.getByRole("button", "Enregistrer", { exact: true }).click(work);
    const notice = screen.getByTestId("poste-detail-decision");
    await expect(notice).toContainText("La référence DPGF a changé", work);
    expect(await readOwnedEntries(projectId)).toEqual([]);

    // The post's facts, in « Détails du poste » (its ⓘ): « Prévu à la DPGF » now starts with « 30 u », its DPGF reference
    // after it. Closed again before asking.
    await expect(await posteFigure(ui.browser, "Prévu à la DPGF")).toHaveText(/^30 u\b/, work);
    await closePosteDetails(ui.browser);
    await ask("ASSIST14-DPGF Propose la nouvelle quantité de la DPGF pour ce poste.");
    await expect(value.getByText(/^Source DPGF/)).toBeVisible(work);
    await expect(value.getByLabel("Quantité", { exact: true })).toHaveValue("30");
    await value.getByRole("button", "Continuer", { exact: true }).click(work);
    await expect(confirm.getByLabel("Source de la quantité")).toHaveValue("dpgf_cctp", work);
    expect(await readOwnedEntries(projectId)).toEqual([]);
    await confirm.getByRole("button", "Enregistrer", { exact: true }).click(work);
    await expect(notice).toContainText("Poste saisi", work);
    expect(await readOwnedEntries(projectId)).toEqual([{ item_id: items[label], quantity: 30, unit: "u", category: "dpgf_cctp",
      note: "Source DPGF · 1.1", included: true }]);
    await recordEvidence({ runPrefix: name, projectName: name, ownedEstimates: [] }, "assistant-guidage-dpgf",
      { screenshot: shot, page: "plans", next: "métré", refusedStaleQuantity: 24, confirmedQuantity: 30, source: "DPGF" });
  } finally {
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});

// A single request outside the estimate. The fixture extracts only the destination and the line.
// The real supplier API, editor and database decide each price and total.
if (!existsSync(liveProbePath)) test("ASSIST16 depuis l’accueil, une seule demande simule le meilleur prix applicable et attend les deux clics du membre", {
  tags: ["critical", "local", "chatgpt"], session: "army", timeout: 300_000,
}, async ({ app, screen, browser }) => {
  const name = `ARMY-assistant-action-${Date.now()}`;
  const army = { runPrefix: name, projectName: name, ownedEstimates: [] };
  const exact = { exact: true } as const;
  await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
  const ui = hydratedUi({ app, screen, browser }, localOrigin);
  await restrictCriticalBrowser(browser, ui.app, army);
  const { versionId } = await createEstimateViaWizard(ui, { projectName: name, title: "Prix des fournitures" }, army);
  const title = name + " vanne sphère DN 50";
  const line = await createLineViaApi(browser, versionId, title, { quantity: 2, unit_code: "u", unit_price_ht_cents: 0 });
  expect((await apiRequest(browser, "DELETE", `/api/estimates/${versionId}/lock`)).status).toBe(200);
  const create = async (endpoint: string, item: unknown) => {
    const response = await apiRequest<Envelope<{ item: { id: string } }>>(browser, "POST", endpoint, { action: "create", item });
    expect([response.status, response.body.ok]).toEqual([201, true]);
    return response.body.data.item.id;
  };
  const product = await create("/api/products", { designation: title, reference: name + "-DN50", unit: "U", unit_price_cents: 5000 });
  const supplierName = name + " Azur";
  const offers: string[] = [];
  for (const [supplier, unit, cents] of [[supplierName, "u", 4200], [name + " Lilas", "barre", 2100], [name + " Olive", "u", 4700]] as const) {
    const supplierId = await create("/api/suppliers", { name: supplier, is_active: true });
    offers.push(await create("/api/prices", {
      supplier_id: supplierId, product_id: product, supplier_sku: name + "-" + cents, unit, min_quantity: 1,
      unit_price_cents: cents, currency: "EUR", valid_from: new Date().toISOString().slice(0, 10),
    }));
  }
  const read = async () => {
    const snapshot = await readEstimate(browser, versionId);
    const item = snapshot.items.find(row => row.id === line.id) as unknown as Record<string, unknown>;
    return { selected: item.selected_supplier_price_id ?? null, cost: item.unit_price_ht_cents, total: snapshot.version.total_ht_cents };
  };
  if (!await preparePlanFixture()) throw new Error("ASSIST16 needs its own ChatGPT fixture.");
  try {
    await ui.app.open("/dashboard");
    const panel = screen.getByRole("region", "Assistant MergeOne", exact);
    if (!await panel.getByTestId("assistant-input").isVisible()) {
      await browser.locator('[data-testid="assistant-entry"]:visible,[data-testid="assistant-toggle"]:visible').first().click(DEV_SERVER_WORK);
    }
    const before = await read();
    expect(before.selected).toBeNull();
    await panel.getByTestId("assistant-input").fill(
      `ASSIST16 Pour le devis de l’affaire « ${name} », prépare l’offre applicable la moins chère pour les deux vannes sphère DN 50.`,
    );
    await panel.getByTestId("assistant-send").click(DEV_SERVER_WORK);
    const action = screen.getByTestId("assistant-action");
    const follow = action.getByRole("button", "Ouvrir et préparer", exact);
    await expect(follow).toBeVisible(DEV_SERVER_WORK);
    await expect(action).toContainText(name);
    expect(new URL(await browser.url()).pathname).toBe("/dashboard");
    expect(await read()).toEqual(before);
    await follow.click();
    const card = panel.getByRole("article", "Proposition · " + title, exact);
    await expect(card).toContainText(supplierName, DEV_SERVER_WORK);
    await expect(action).toContainText("Simulation affichée", DEV_SERVER_WORK);
    expect(new URL(await browser.url()).pathname).toBe("/dashboard/estimates/" + versionId + "/edit");
    const amount = await card.getByRole("row").filter({ hasText: "Total HT du devis" }).getByRole("cell").last().textContent();
    const total = Math.round(Number(amount?.split("→")[1]?.replace(/[^0-9,-]/g, "").replace(",", ".")) * 100);
    expect(total).toBeGreaterThan(0);
    expect(await read()).toEqual(before);
    const preview = await app.screenshot("assistant-action-a-confirmer");
    await card.getByRole("button", "Appliquer", exact).click();
    await waitForAutoSave(ui, versionId, snapshot => snapshot.version.total_ht_cents === total, army, { flush: true });
    expect(await read()).toEqual({ selected: offers[0], cost: 4200, total });
    await ui.app.open("/dashboard/estimates/" + versionId + "/edit");
    await expect(screen.getByLabel("Quantité pour " + title, exact)).toBeVisible(DEV_SERVER_WORK);
    expect(await read()).toEqual({ selected: offers[0], cost: 4200, total });
    const calls = (await readFile(transportLog, "utf8")).split("\n").filter(row => row.includes('"task":"assistant-action"'));
    expect(calls).toHaveLength(1);
    await recordEvidence(army, "assistant-action", { versionId, providerRequests: calls.length, provider: "fixture",
      liveModel: false, simulatedAndSavedTotal: total, writesBeforeClick: 0, screenshots: [preview] });
  } finally {
    if (fixtureStore) await rm(fixtureStore, { force: true });
    fixtureStore = undefined;
  }
});

// The assistant's body (AS2): folded, its entry in the status bar opens it and Escape folds it back to the entry; under
// 64rem the bar holds none, the header's button opens the sheet. Nothing is asked of a model.
if (!existsSync(liveProbePath)) test("ASSIST15 l’entrée de la barre d’état ouvre l’assistant et Échap le replie sur elle ; sous 64rem le bouton de l’en-tête ouvre la feuille", {
  tags: ["critical", "local", "chatgpt"], session: "army", timeout: 120_000,
}, async ({ app, screen, browser }) => {
  await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
  const ui = hydratedUi({ app, screen, browser }, localOrigin);
  await ui.browser.setViewport({ width: 1280, height: 800 });
  await ui.app.open("/dashboard/affaires");
  const assistant = screen.getByRole("region", "Assistant MergeOne", { exact: true });
  const entry = screen.getByRole("contentinfo").getByRole("button", "Message à l’assistant", { exact: true });
  await expect(entry).toBeVisible(DEV_SERVER_WORK);
  await expect(screen.getByTestId("assistant-pill")).toHaveCount(0);
  await entry.click();
  await expect(assistant.getByTestId("assistant-input")).toBeFocused(DEV_SERVER_WORK);
  await expect(entry).toHaveAttribute("aria-expanded", "true");
  await ui.browser.keyboard.press("Escape");
  await expect(assistant).toBeHidden();
  await expect(entry).toBeFocused();

  // The opener can still have the keyboard when the member immediately folds a loading conversation.
  await entry.click();
  await expect(entry).toHaveAttribute("aria-expanded", "true");
  await entry.press("Escape");
  await expect(entry).toHaveAttribute("aria-expanded", "false");
  await expect(assistant).toBeHidden();
  await expect(entry).toBeFocused();

  await ui.browser.setViewport({ width: 390, height: 844 });
  await expect(entry).toBeHidden();
  // On a phone the assistant's entry is in the bottom bar, and the open sheet stands above the bar, which stays in reach.
  const toggle = screen.getByRole("banner", "MergeOne", { exact: true }).getByTestId("assistant-toggle");
  await toggle.click();
  await expect(assistant.getByTestId("assistant-input")).toBeVisible(DEV_SERVER_WORK);
  await expect(toggle).toBeVisible();
  const sheetBottom = (await assistant.boundingBox())!;
  const bar = (await screen.getByRole("banner", "MergeOne", { exact: true }).boundingBox())!;
  expect(sheetBottom.y + sheetBottom.height, "the sheet ends where the bottom bar starts").toBeLessThanOrEqual(bar.y + 1);
  await expect.poll(() => browser.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await app.screenshot("assistant-sheet-390");
  await assistant.getByRole("button", "Réduire l’assistant", { exact: true }).click();
  await expect(assistant).toBeHidden();
  await expect(toggle).toBeFocused();
  await ui.browser.setViewport({ width: 1280, height: 800 });
});

test("TPC03 le dialogue présente le DN imprimé et ouvre le deuxième repère du tronçon actif", {
  tags: ["critical", "local", "chatgpt"], session: "army", timeout: 240_000, trace: "off",
}, async ({ app, screen, browser }) => {
  await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
  const ui = hydratedUi({ app, screen, browser }, localOrigin);
  const { client,userId } = await localClient();
  const tenant = await client.rpc("current_tenant_id");
  expect(tenant.error).toBeNull();
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([600,800]);
  const actual = "EF - Cuivre DN25";
  sheet.drawLine({ start: { x:70,y:450 }, end: { x:470,y:450 }, color:rgb(0,0.5,1), thickness:1 });
  for (const x of [165,340]) {
    sheet.drawText(actual,{x:x+15,y:490,size:8});
    sheet.drawLine({start:{x:x+18,y:487},end:{x,y:450},color:rgb(0,0,0),thickness:0.6});
  }
  const seeded = await seedItemSendAffaire({tenantId:String(tenant.data),userId,email:fixtureEmail,uiMode:"simplified"}, {
    name: `ARMY-dialogue-conduite-${Date.now()}`, pages:[1],unit:"m",labels:[actual],
    plans:[{name:"conduite-fictive.pdf",pdf:Buffer.from(await pdf.save()),
      pageCount:1, measures:{}}],
  });
  const plan=seeded.plans[0];
  if (!await preparePlanFixture()) throw new Error("Un profil du parcours précédent est encore actif.");
  try {
    await compileChatGptRoutes(localOrigin,fixtureEmail,"takeoff-item-detail");
    await ui.app.open(`/dashboard/affaires/${seeded.projectId}/takeoff?postePlan=${plan.fileId}&poste=${seeded.items[actual]}&plan=${plan.fileId}&lecture=${plan.jobId}&page=1`);
    await expect(screen.getByTestId("mesures-main-calque")).toBeVisible(DEV_SERVER_WORK);
    const panel=await openProjectAssistant(screen);
    const ask=async (text:string) => {
      await panel.getByTestId("assistant-input").fill(text);
      await panel.getByRole("button","Envoyer",{exact:true}).click(DEV_SERVER_WORK);
    };
    await ask("Trace la conduite EF DN20 sur cette feuille.");
    const result=panel.getByRole("region","Résultat du lecteur de plan");
    await expect(result).toContainText("DN25",DEV_SERVER_WORK);
    await expect(result).toContainText("DN20");
    await expect(result.getByRole("button","Repère 2",{exact:true})).toBeVisible();
    await ask("Montre-moi le deuxième repère de ce tronçon.");
    const proposal=screen.getByRole("region","Tracé de conduite proposé");
    await expect(proposal.getByRole("button","Revenir au tronçon",{exact:true})).toBeVisible(DEV_SERVER_WORK);
    expect(await readOwnedEntries(seeded.projectId)).toEqual([]);
  } finally {
    if (fixtureStore) await rm(fixtureStore,{force:true});
    fixtureStore=undefined;
  }
});
