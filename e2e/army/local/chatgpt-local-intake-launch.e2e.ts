import { reviewBriefSections, reviewedSections } from "../critical/brief-review-support";
import { activateOwnedPlanDispatch, deactivateOwnedPlanDispatch, FICTIONAL_CCTP_PRESCRIPTION, fictionalCctpPdf } from "../takeoff/plan-dispatch-support";
import { activateOwnedItemListOrder, deactivateOwnedItemListOrder } from "../takeoff/poste-reading-support";
import { rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { PDFDocument, PDFName, StandardFonts } from "pdf-lib";
import { afterAll, beforeAll } from "@e2e-dev/web";
import { hydratingTest as test } from "../critical/hydrated-navigation";
import { expect } from "e2e";

import { buildAffaireIntakeStoragePath, createEmptyAffaireIntakeExtractedMetadata } from "@/lib/affaires/intake";

import {
  createEstimateViaWizard, recordEvidence,
} from "../critical/fixtures";
import { hydratedUi, waitForHydration } from "../critical/hydration-support";
import { openPreparationStep, openScopeFilters, openStepContent, takeoffPreparationPage, takeoffZone, validateTakeoffPreparation } from "../critical/preparation-support";
import { readPlanSets } from "../critical/plans-support";
import {
  chatGptLocalServer, liveProbePath, writeDecisionsControl, writePlanFixture, type ChatGptLocalServer,
} from "./chatgpt-local-journey-support";
import { createLocalChatGptOwner, TAKEOFF_JOURNEY_WAVES } from "./chatgpt-server-support";
import { querySql } from "./calculation-gate-support";
import { callServerAction, serverActionId } from "./engine-v3-creators-support";
import {
  ownedPlanChoices, makeOwnedDirector, readOwnedAffaireJobs,
  readOwnedBrief, readOwnedLaunchRequests, readOwnedPayerNoticeBasis, readOwnedVersionCount,
} from "./automatic-start-support";
import { createIntakePlanActions, DEV_SERVER_WORK, PAYER_NOTICE, saveDossierTakeoffFraming, validateIntakeDocument } from "./chatgpt-local-intake-support";

/** The preparation page may stay open across a reload or in a new tab; otherwise the Métrés zone opens it. */
async function showTakeoffPreparation(ui: Parameters<typeof takeoffZone>[0]) {
  const page = takeoffPreparationPage(ui);
  const options = takeoffZone(ui).getByRole("button", "Options du métré", { exact: true });
  await expect.poll(async () => await page.isVisible() || await options.isVisible(), DEV_SERVER_WORK).toBe(true);
  if (!(await page.isVisible())) await options.click();
  return page;
}

// The automatic start of the takeoff (lot 2, migration 20261121170448_takeoff_launch_requests.sql). Each journey has
// owners of its own (createLocalChatGptOwner): their analyses count against no other journey's admission budget, and the
// file's owner keeps no profile for them. The automatic start is activated for the journey only.
const server = chatGptLocalServer();
let serverState: ChatGptLocalServer;
const { signInAs, uploadDossierPlan, waitForDossierAnalysis, openBriefConfirmation, planReads, forbiddenRequests } = createIntakePlanActions(() => serverState);
let localOrigin: string;
let decisionsControl: string;
let serverWorkspace: { id: string } | undefined;
const actionManifest = () => `.build/tester-army/next-${serverWorkspace!.id}/dev/server/server-reference-manifest.json`;
const setDecisionsControl = (input: Parameters<typeof writeDecisionsControl>[1]) => writeDecisionsControl(decisionsControl, input);
beforeAll(async () => {
  serverState = await server.start();
  ({ origin: localOrigin, decisionsControl, workspace: serverWorkspace } = serverState);
});
// The dossier opens the affaire and its takeoff options. Keep the route warmups in separate hooks.
for (const wave of TAKEOFF_JOURNEY_WAVES) beforeAll(() => server.compileTakeoffRoutes(wave));
// The intake tests' own routes: in the body of the first of them, their compiles held its reclassification (INTRETRY01).
beforeAll(() => server.compileIntakeRoutes());

afterAll(() => server.stop());

if (!existsSync(liveProbePath)) test("AUTO05 a running dossier analysis refuses confirmation and requires a new gesture after reconnection", {
  tags: ["critical", "local", "chatgpt", "intake", "premetre"], session: "army", trace: "off", timeout: 300_000,
}, async ({ app, screen, browser }) => {
  const owner = await createLocalChatGptOwner();
  const profileId = randomUUID();
  let store = await writePlanFixture(owner.email, null, false, { profileId, authorizationId: randomUUID() });
  await activateOwnedPlanDispatch();
  try {
    await signInAs({ app, screen, browser }, owner.email);
    const prefix = `ARMY-auto-reconnected-${Date.now()}`;
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const ids = await createEstimateViaWizard(ui, { projectName: prefix, title: "Classement après la confirmation" }, army);
    await uploadDossierPlan(ui, ids.projectId, `${prefix}-plan-rdc.pdf`, owner.email);
    await expect.poll(async () => (await readOwnedBrief(ids.projectId))?.status ?? null, DEV_SERVER_WORK).toBe("a_confirmer");
    await waitForDossierAnalysis(ui, ids.projectId);
    // Review the current brief and retain the revision that a tab opened before the next upload could submit.
    const confirm = await openBriefConfirmation(ui, ids.projectId, owner.userId, true, "closed", false);
    const expectedUpdatedAt = (await readOwnedBrief(ids.projectId))!.updated_at;
    await confirm.click();
    const dialog = screen.getByRole("region", "Préparer le métré", { exact: true });
    await openPreparationStep(dialog, "Vérifier et lancer");
    await expect(dialog.getByRole("button", "Lancer le métré", { exact: true })).toBeVisible();
    await expect(dialog).toContainText(PAYER_NOTICE);
    await expect(dialog.getByRole("button", "Confirmer le brief sans lancer", { exact: true })).toBeEnabled();
    await dialog.getByRole("button", "Retour au brief", { exact: true }).click();
    const brief = screen.getByRole("region", "Brief affaire", { exact: true });
    await expect(brief).toBeVisible(DEV_SERVER_WORK);

    // The in-flight classification makes the brief obsolete. A freshly opened page must withhold both actions.
    await setDecisionsControl({ holdClassification: true });
    await uploadDossierPlan(ui, ids.projectId, `${prefix}-plan-etage.pdf`, owner.email, "opened", "classifying");
    const readsBefore = await planReads();
    await waitForDossierAnalysis(ui, ids.projectId, { launchRunning: true });
    await expect.poll(() => readOwnedPayerNoticeBasis(ids.projectId, owner.userId), DEV_SERVER_WORK)
      .toEqual({ brief: "a_confirmer", active: true, payer: true });
    await ui.app.open(`/dashboard/affaires/${ids.projectId}#brief`);
    await browser.reload();
    await waitForHydration(browser);
    await expect(brief.getByText("À actualiser", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect(brief.getByRole("button", /^(?:Confirmer le brief|Confirmer sans métré|Préparer le métré)$/)).toHaveCount(0);
    await expect(dialog).not.toBeVisible();
    // The server must independently reject even a request from the earlier screen. No plan or payer is submitted.
    const refused = await callServerAction(browser, await serverActionId("confirmAffaireBrief", actionManifest()),
      { reviewedSections, projectId: ids.projectId, expectedUpdatedAt, plans: [], payerNotice: null });
    expect(refused).toMatchObject({ ok: false, errorMessage: "Attendez la fin de l’analyse du dossier avant de confirmer." });
    expect(await readOwnedBrief(ids.projectId)).toMatchObject({ status: "a_confirmer", confirmed_by: null });
    expect(await readOwnedLaunchRequests(ids.projectId)).toEqual([]);
    await rm(store, { force: true });
    // Reconnect the same paying account with a newly issued authorization.
    store = await writePlanFixture(owner.email, null, false, { profileId, authorizationId: randomUUID() });
    await setDecisionsControl({});
    await expect.poll(async () => (await owner.client.from("affaire_intake_uploads").select("id")
      .eq("project_id", ids.projectId).in("status", ["launch_queued", "launch_processing"])).data, DEV_SERVER_WORK).toEqual([]);
    expect(await readOwnedBrief(ids.projectId)).toMatchObject({ status: "a_confirmer", confirmed_by: null });
    expect(await readOwnedLaunchRequests(ids.projectId)).toEqual([]);
    expect(await readOwnedAffaireJobs(ids.projectId)).toEqual([]);
    expect(await planReads()).toBe(readsBefore);
    expect(await forbiddenRequests()).toBe(0);
    await recordEvidence(army, "AUTO05-reconnected-before-ready", { ids, requests: await readOwnedLaunchRequests(ids.projectId),
      jobs: 0, planReads: 0, boundary: "Fictional dossier and ChatGPT transport fixture on an owned local backend; no API key or other provider." });
  } finally {
    await setDecisionsControl({});
    await browser.clearCookies({ domain: new URL(localOrigin).hostname });
    await deactivateOwnedPlanDispatch();
    await rm(store, { force: true });
  }
});

if (!existsSync(liveProbePath)) test("AUTO06 the affaire's zone: a reader sees why, an operator takes it on, its options relaunch without any draft", {
  tags: ["critical", "local", "chatgpt", "intake", "premetre"], session: "army", trace: "off", timeout: 420_000,
}, async ({ app, screen, browser }) => {
  const owner = await createLocalChatGptOwner();
  const director = await createLocalChatGptOwner();
  await makeOwnedDirector(owner.userId, director.userId);
  const stores = [await writePlanFixture(owner.email, null, false), await writePlanFixture(director.email, null, false)];
  await activateOwnedPlanDispatch();
  try {
    await signInAs({ app, screen, browser }, owner.email);
    const prefix = `ARMY-auto-zone-${Date.now()}`;
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    // An affaire without any version, created under the owner's own session: nothing of its takeoff may create one.
    const membership = await owner.client.from("tenant_memberships").select("tenant_id").eq("user_id", owner.userId).single();
    expect(membership.error).toBeNull();
    const created = await owner.client.from("estimate_projects")
      .insert({ tenant_id: membership.data!.tenant_id, user_id: owner.userId, name: prefix }).select("id").single();
    expect(created.error).toBeNull();
    const ids = { projectId: created.data!.id as string };
    expect(await readOwnedVersionCount(ids.projectId)).toBe(0);
    await uploadDossierPlan(ui, ids.projectId, `${prefix}-plan.pdf`, owner.email);
    await expect.poll(async () => (await readOwnedBrief(ids.projectId))?.status ?? null, DEV_SERVER_WORK).toBe("a_confirmer");
    await waitForDossierAnalysis(ui, ids.projectId);
    const readsBefore = await planReads();
    // A confirmation naming the plan without a payer digest reserves only that copy.
    const plans = await ownedPlanChoices(ids.projectId);
    expect(plans).toHaveLength(1);
    const preparationRevision = await saveDossierTakeoffFraming(ui);
    const confirmed = await callServerAction(browser, await serverActionId("confirmAffaireBrief", actionManifest()),
      { reviewedSections, projectId: ids.projectId, expectedUpdatedAt: (await readOwnedBrief(ids.projectId))!.updated_at, plans, payerNotice: null,
        framing: { choice: { objective: "measure_all", useSavedPreparation: true }, preparationRevision } });
    expect(confirmed).toMatchObject({ ok: true });
    await expect.poll(async () => (await readOwnedLaunchRequests(ids.projectId)).map(request => [request.state, request.reason_code]),
      DEV_SERVER_WORK).toEqual([["blocked", "MANDATE_REQUIRED"]]);
    await signInAs({ app, screen, browser }, director.email);

    // The director reads why, with no gesture and no options, on a phone too; reading spends nothing.
    await browser.setViewport({ width: 390, height: 844 });
    await ui.app.open(`/dashboard/affaires/${ids.projectId}?view=takeoff#metre`);
    const zone = takeoffZone({ screen });
    await expect(zone.getByText(/La confirmation du dossier n’a engagé aucun forfait ChatGPT/)).toBeVisible(DEV_SERVER_WORK);
    await expect(zone.getByRole("button", "Prendre en charge avec mon forfait", { exact: true })).toHaveCount(0);
    await expect(zone.getByRole("button", "Options du métré", { exact: true })).toHaveCount(0);
    expect(await browser.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await browser.setViewport({ width: 1440, height: 900 });
    expect(await readOwnedAffaireJobs(ids.projectId)).toEqual([]);

    // An operator takes it on from the zone, on their own subscription: one analysis, its review and its notice there.
    await signInAs({ app, screen, browser }, owner.email);
    await ui.app.open(`/dashboard/affaires/${ids.projectId}?view=takeoff#metre`);
    await expect(screen.getByRole("button", "Préparer le métré", { exact: true })).toHaveCount(0);
    await zone.getByRole("button", "Prendre en charge avec mon forfait", { exact: true }).click();
    await expect.poll(async () => (await readOwnedLaunchRequests(ids.projectId)).map(request => [request.state, request.outcome, request.payer_id]),
      { timeout: 180_000 }).toEqual([["closed", "success", owner.userId]]);
    const [automatic] = await readOwnedAffaireJobs(ids.projectId);
    expect(automatic).toMatchObject({ estimate_version_id: null, created_by: owner.userId, status: "completed" });
    expect(await readOwnedVersionCount(ids.projectId)).toBe(0);
    await ui.browser.reload();
    await expect(zone.getByText("Terminé", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    // The badge says it ended, once; the zone's sentence says what to do.
    await expect(zone.getByText("Vérifiez les quantités proposées avant de les envoyer au devis.", { exact: true })).toBeVisible();
    await expect(zone.getByRole("link", "Revoir l’analyse", { exact: true }))
      .toHaveAttribute("href", `/dashboard/affaires/${ids.projectId}/takeoff/${automatic!.id}/review`);

    // Its options relaunch it as a request on the clicker's subscription, without any version: no draft before the send.
    const dialog = await showTakeoffPreparation({ screen });
    const readAgain = dialog.getByRole("combobox", new RegExp("^Lecture de .*" + prefix));
    await expect(dialog.getByRole("navigation", "Étapes de préparation du métré", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await openPreparationStep(dialog, "Mes documents");
    await expect(readAgain).toBeVisible(DEV_SERVER_WORK);
    await expect(readAgain).toHaveValue("excluded");
    await readAgain.selectOption({ value: "whole" });
    await validateTakeoffPreparation(dialog);
    const relaunch = dialog.getByRole("button", "Relancer 1 plan avec mon forfait", { exact: true });
    await expect(relaunch).toBeEnabled(DEV_SERVER_WORK);
    await expect(dialog.getByRole("combobox", "Version cible", { exact: true })).toHaveCount(0);
    await relaunch.click();
    await expect(screen.getByRole("region", "Suivi du métré", { exact: true })
      .getByRole("heading", "Analyse transmise au traitement", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect.poll(async () => (await readOwnedLaunchRequests(ids.projectId)).map(request => [request.origin, request.state, request.outcome]),
      { timeout: 180_000 }).toEqual([["automatic", "closed", "success"], ["manual", "closed", "success"]]);
    const jobs = await readOwnedAffaireJobs(ids.projectId);
    expect(jobs).toEqual([expect.objectContaining({ id: automatic!.id }),
      expect.objectContaining({ estimate_version_id: null, created_by: owner.userId, launch_unit_key: `plan:${plans[0].id}`, status: "completed" })]);
    expect(await readOwnedVersionCount(ids.projectId)).toBe(0);
    expect(await planReads() - readsBefore).toBe(2);

    // A former launch link of the takeoff page opens the zone's options and launches nothing.
    const [planSet] = await readPlanSets(browser, ids.projectId);
    await ui.app.open(`/dashboard/affaires/${ids.projectId}/takeoff?launch=1&launchPlanSet=${planSet!.id}`);
    await expect(screen.getByRole("region", "Préparer le métré", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    expect(await browser.evaluate(() => `${location.pathname}${location.search}${location.hash}`))
      .toBe(`/dashboard/affaires/${ids.projectId}?view=takeoff&metreOptions=1&launchPlanSet=${planSet!.id}#metre`);
    expect(await readOwnedLaunchRequests(ids.projectId)).toHaveLength(2);
    expect(await readOwnedAffaireJobs(ids.projectId)).toHaveLength(2);
    expect(await readOwnedVersionCount(ids.projectId)).toBe(0);
    expect(await forbiddenRequests()).toBe(0);
    await recordEvidence(army, "AUTO06-affaire-zone", { ids, requests: await readOwnedLaunchRequests(ids.projectId), jobs,
      versions: 0, planReads: 2,
      boundary: "Fictional dossier, two owned members, ChatGPT transport fixture on an owned local backend." });
  } finally {
    await browser.setViewport({ width: 1440, height: 900 });
    await browser.clearCookies({ domain: new URL(localOrigin).hostname });
    await deactivateOwnedPlanDispatch();
    for (const store of stores) await rm(store, { force: true });
  }
});

// TI-779: a member's confirmation reads every CCTP as an automatic start does; the zone Métré of the command that follows
// tells what the plan reader received of them, as it does for an automatic start: a scanned CCTP named with its reason, and
// how many passages of a CCTP with figures were withheld, never their text.
if (!existsSync(liveProbePath)) test("CCTP01 after a member's confirmation and launch, the zone names the scanned CCTP and counts the other's withheld passages, never their text", {
  tags: ["critical", "local", "chatgpt", "intake", "premetre"], session: "army", trace: "off", timeout: 360_000,
}, async ({ app, screen, browser }) => {
  const owner = await createLocalChatGptOwner();
  const store = await writePlanFixture(owner.email, null, false);
  await activateOwnedPlanDispatch();
  try {
    await signInAs({ app, screen, browser }, owner.email);
    const prefix = `ARMY-cctp-zone-${Date.now()}`;
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    // An affaire without a version, its dossier's plan classified and its brief confirmed without any analysis: the zone's
    // options then launch the member's own first analysis.
    const membership = await owner.client.from("tenant_memberships").select("tenant_id").eq("user_id", owner.userId).single();
    expect(membership.error).toBeNull();
    const tenantId = membership.data!.tenant_id as string;
    const created = await owner.client.from("estimate_projects")
      .insert({ tenant_id: tenantId, user_id: owner.userId, name: prefix }).select("id").single();
    expect(created.error).toBeNull();
    const projectId = created.data!.id as string;
    await uploadDossierPlan(ui, projectId, `${prefix}-plan.pdf`, owner.email);
    await waitForDossierAnalysis(ui, projectId);
    async function confirmWithoutTakeoff(expectedUpdatedAt: string) {
      const confirmed = await callServerAction(browser, await serverActionId("confirmAffaireBrief", actionManifest()),
        { reviewedSections, projectId, expectedUpdatedAt, payerNotice: null, plans: [] });
      expect(confirmed).toMatchObject({ status: 200, ok: true });
      expect(await readOwnedLaunchRequests(projectId)).toEqual([]);
    }
    await confirmWithoutTakeoff((await readOwnedBrief(projectId))!.updated_at);

    // Two fictional CCTP of the dossier, classified: a scan (a page without any text) and a CCTP whose prescription is
    // followed by a planned quantity.
    const scan = await PDFDocument.create();
    scan.addPage([595, 842]).drawRectangle({ x: 60, y: 600, width: 400, height: 160, borderWidth: 1 });
    const pieces = [{ name: "CCTP numérisé.pdf", bytes: await scan.save() },
      { name: "CCTP chiffré.pdf", bytes: await fictionalCctpPdf(`${prefix} CCTP chiffré`) }];
    const uploadId = randomUUID();
    const scope = { project_id: projectId, tenant_id: tenantId, created_by: owner.userId };
    const upload = await owner.client.from("affaire_intake_uploads").insert({ ...scope, id: uploadId, status: "ready",
      completed_at: new Date().toISOString() });
    expect(upload.error).toBeNull();
    for (const piece of pieces) {
      const documentId = randomUUID();
      const storagePath = buildAffaireIntakeStoragePath({ tenantId, projectId, uploadId, documentId, fileName: piece.name });
      // The bucket admits an object only for its document's row.
      const document = await owner.client.from("affaire_intake_documents").insert({ ...scope, id: documentId, upload_id: uploadId,
        storage_path: storagePath, file_name: piece.name, mime_type: "application/pdf", size_bytes: piece.bytes.length,
        upload_status: "uploaded", classification_status: "classified", document_kind: "cctp", classification_source: "heuristic",
        classified_at: new Date().toISOString(), confidence: 1, issues: [], extracted_metadata: createEmptyAffaireIntakeExtractedMetadata() });
      expect(document.error).toBeNull();
      const stored = await owner.client.storage.from("affaire-intake").upload(storagePath, piece.bytes, { contentType: "application/pdf" });
      expect(stored.error).toBeNull();
    }

    // Adding the two CCTP invalidates the confirmed brief. Review their classifications and confirm the new inventory.
    await ui.app.open(`/dashboard/affaires/${projectId}?view=dossier`);
    for (const piece of pieces) await validateIntakeDocument(screen, piece.name);
    await screen.getByRole("button", "Actualiser le brief", { exact: true }).click(DEV_SERVER_WORK);
    await waitForDossierAnalysis(ui, projectId);
    const refreshed = await owner.client.from("affaire_briefs").select("updated_at,received_pieces").eq("project_id", projectId).single();
    expect(refreshed.error).toBeNull();
    for (const piece of pieces) expect(refreshed.data!.received_pieces).toContain(`CCTP · ${piece.name}`);
    await confirmWithoutTakeoff(refreshed.data!.updated_at);

    // The member confirms the preparation with both CCTP retained before launching it.
    await ui.app.open(`/dashboard/affaires/${projectId}?view=takeoff#metre`);
    const page = await showTakeoffPreparation({ screen });
    await expect(page.getByRole("navigation", "Étapes de préparation du métré", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await openPreparationStep(page, "Mes documents");
    const plan = page.getByRole("combobox", new RegExp(`^Lecture de .*${prefix}-plan`));
    await expect(plan).toBeVisible(DEV_SERVER_WORK);
    await plan.selectOption({ value: "whole" });
    await validateTakeoffPreparation(page);
    const launch = page.getByRole("button", "Lancer le métré", { exact: true });
    await expect(launch).toBeEnabled(DEV_SERVER_WORK);
    await launch.click();
    await expect(screen.getByRole("region", "Suivi du métré", { exact: true })
      .getByRole("heading", "Analyse transmise au traitement", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect.poll(async () => (await readOwnedLaunchRequests(projectId)).map(request => [request.origin, request.state, request.outcome]),
      { timeout: 180_000 }).toEqual([["manual", "closed", "success"]]);
    const [coverage] = await querySql(`select r.manifest -> 'coverage' from public.takeoff_launch_requests r where r.project_id = '${projectId}'`);
    const sealed = JSON.parse(coverage!) as { references_omitted: Array<{ name: string; reason: string }>;
      references_withheld?: Array<{ name: string; passages: number }> };
    expect(sealed.references_omitted.map(({ name, reason }) => [name, reason])).toEqual([["CCTP numérisé.pdf", "no_text"]]);
    expect(sealed.references_withheld?.map(({ name, passages }) => [name, passages])).toEqual([["CCTP chiffré.pdf", 1]]);

    // The zone Métré tells it where it tells an automatic start's: by name and reason, by count, never the passage itself.
    await ui.app.open(`/dashboard/affaires/${projectId}?view=takeoff#metre`);
    const zone = takeoffZone({ screen });
    const unread = zone.getByRole("list", "Pièces non lues", { exact: true });
    await expect(unread).toContainText("CCTP numérisé.pdf (sans texte lisible, non transmis au lecteur de plans)", DEV_SERVER_WORK);
    await expect(zone.getByText("Passages chiffrés du CCTP non transmis au lecteur de plans, gardés pour la comparaison : CCTP chiffré.pdf (1).",
      { exact: true })).toBeVisible();
    const pageText = await browser.evaluate(() => document.body.innerText);
    expect(pageText).not.toContain("120 m");
    expect(pageText).not.toContain(FICTIONAL_CCTP_PRESCRIPTION);
    const screenshot = await app.screenshot("CCTP01-zone-metre");
    expect(await forbiddenRequests()).toBe(0);
    await recordEvidence(army, "CCTP01-member-launch-coverage", { projectId, requests: await readOwnedLaunchRequests(projectId),
      coverage: sealed, screenshots: [screenshot],
      boundary: "Fictional dossier and CCTP, ChatGPT transport fixture on an owned local backend." });
  } finally {
    await browser.clearCookies({ domain: new URL(localOrigin).hostname });
    await deactivateOwnedPlanDispatch();
    await rm(store, { force: true });
  }
});

if (!existsSync(liveProbePath)) test("AUTO07 a member who stays on the affaire while its brief arrives confirms it there and starts one analysis on their subscription", {
  tags: ["critical", "local", "chatgpt", "intake", "premetre"], session: "army", trace: "off", timeout: 300_000,
}, async ({ app, screen, browser }) => {
  const owner = await createLocalChatGptOwner();
  const store = await writePlanFixture(owner.email, null, false);
  await activateOwnedPlanDispatch();
  try {
    await signInAs({ app, screen, browser }, owner.email);
    const prefix = `ARMY-auto-stay-${Date.now()}`;
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const ids = await createEstimateViaWizard(ui, { projectName: prefix, title: "Confirmation sur la page ouverte" }, army);
    // The member adds the plan on the affaire's page and stays there: the page is the one rendered before the brief
    // existed, marked before the plan is added, and nothing reloads it until the confirmation (the mark would be gone).
    await uploadDossierPlan(ui, ids.projectId, `${prefix}-plan-rdc.pdf`, owner.email, "empty", "classified", async () => {
      await browser.evaluate(() => { (window as unknown as { __auto07Page?: true }).__auto07Page = true; return true; });
    });
    await waitForDossierAnalysis(ui, ids.projectId);
    await expect.poll(() => readOwnedPayerNoticeBasis(ids.projectId, owner.userId), DEV_SERVER_WORK)
      .toEqual({ brief: "a_confirmer", active: true, payer: true });
    expect(await readOwnedLaunchRequests(ids.projectId)).toEqual([]);
    const readsBefore = await planReads();

    await saveDossierTakeoffFraming(ui);
    // The brief reaches the page by the hub's own reads of the dossier; the member reviews it and confirms.
    const briefToggle = screen.getByRole("button", /^Brief de l’affaire.*À confirmer/);
    await expect(briefToggle).toBeVisible(DEV_SERVER_WORK);
    await expect(screen.getByRole("heading", "Pièces du dossier", { exact: true })).toContainText(/^Pièces du dossier\s*1$/);
    await briefToggle.click();
    await screen.getByRole("button", "Vérifier le brief", { exact: true }).click();
    await reviewBriefSections(screen);
    await screen.getByRole("region", "Brief affaire", { exact: true }).getByRole("button", "Préparer le métré", { exact: true }).click();
    const dialog = screen.getByRole("region", "Préparer le métré", { exact: true });
    // Who pays is read when the dialog opens, for the brief as it is now.
    await openPreparationStep(dialog, "Mes documents");
    await dialog.getByRole("combobox", /^Lecture de .*plan-rdc\.pdf/).selectOption({ value: "whole" });
    await openPreparationStep(dialog, "Vérifier et lancer");
    await expect(dialog).toContainText(PAYER_NOTICE, DEV_SERVER_WORK);
    await validateTakeoffPreparation(dialog);
    await dialog.getByRole("button", "Lancer le métré", { exact: true }).click();
    expect(await browser.evaluate(() => (window as unknown as { __auto07Page?: true }).__auto07Page === true)).toBe(true);

    // One automatic request, one detailed analysis of the dossier's plan on the confirmer's subscription.
    await expect.poll(async () => (await readOwnedLaunchRequests(ids.projectId)).map(request => [request.origin, request.state, request.outcome]),
      { timeout: 180_000 }).toEqual([["automatic", "closed", "success"]]);
    const [request] = await readOwnedLaunchRequests(ids.projectId);
    expect(request).toMatchObject({ confirmed_by: owner.userId, payer_id: owner.userId, mandate_kind: "confirmation", units_expected: 1 });
    const jobs = await readOwnedAffaireJobs(ids.projectId);
    expect(jobs).toEqual([expect.objectContaining({ launch_request_id: request.id, estimate_version_id: null, created_by: owner.userId,
      status: "completed", analysis_outcome: "success" })]);
    expect(await planReads() - readsBefore).toBe(1);
    expect(await forbiddenRequests()).toBe(0);
    await recordEvidence(army, "AUTO07-confirmed-on-open-page", { ids, request, jobs, planReads: 1,
      boundary: "Fictional dossier and ChatGPT transport fixture on an owned local backend; no API key or other provider." });
  } finally {
    await browser.clearCookies({ domain: new URL(localOrigin).hostname });
    await deactivateOwnedPlanDispatch();
    await rm(store, { force: true });
  }
});

if (!existsSync(liveProbePath)) test("TI734 waits for approval of plan-derived posts before detailed measurement", {
  tags: ["critical", "local", "chatgpt", "intake", "premetre"], session: "army", trace: "off", timeout: 300_000,
}, async ({ app, screen, browser }) => {
  const owner = await createLocalChatGptOwner();
  const store = await writePlanFixture(owner.email, null, false);
  await activateOwnedPlanDispatch();
  await activateOwnedItemListOrder();
  try {
    await signInAs({ app, screen, browser }, owner.email);
    const prefix = "ARMY-TI734-" + Date.now();
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const { projectId } = await createEstimateViaWizard(ui, { projectName: prefix, title: "Métré CVC" }, army);
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage();
    page.node.set(PDFName.of("ArmyPlanChoice"), PDFName.of("TI734-CVC"));
    page.drawText("LEGENDE CVC : CTA-01 centrale, CV-1 colonne, CE-1 comptage,\n"
      + "SD-1 distribution soufflage, UI-1 cassette interieure\n\n"
      + "Local technique : CTA-01. Gaine G1 : CV-1.\nR+1 : CE-1, SD-1, UI-1.", { x: 45, y: 760, font, lineHeight: 20 });
    const name = prefix + "-plan-CVC-indice-A.pdf";
    await uploadDossierPlan(ui, projectId, name, owner.email, "empty", "classified", undefined, await pdf.save());
    await waitForDossierAnalysis(ui, projectId);
    page.node.set(PDFName.of("ArmyPlanChoice"), PDFName.of("TI734-version-ecartee"));
    await uploadDossierPlan(ui, projectId, prefix + "-plan-CVC-indice-B.pdf", owner.email, "opened", "classified", undefined, await pdf.save());
    await (await openBriefConfirmation(ui, projectId, owner.userId, true, "closed", false)).click();
    const reviewedBrief = (await readOwnedBrief(projectId))?.updated_at;
    const incomplete = screen.getByRole("region", "Préparer le métré", { exact: true });
    // The page, not a dialog: its three steps, the plans' step first.
    await expect(incomplete.getByRole("navigation", "Étapes de préparation du métré", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect(screen.getByRole("dialog", "Préparer le métré", { exact: true })).toHaveCount(0);
    await openPreparationStep(incomplete, "Mes documents");
    await expect(incomplete.getByRole("heading", "Plans à lire", { exact: true })).toBeVisible();
    const retainA = incomplete.getByRole("button", /^Retenir .*plan-CVC-indice-A\.pdf$/);
    if (await retainA.isVisible()) await retainA.click();
    else await incomplete.getByRole("combobox", /^Lecture de .*plan-CVC-indice-B\.pdf/).selectOption({ value: "excluded" });
    // Resolving the index may switch the automatic method to the short route.
    await expect(incomplete.getByRole("combobox", `Lecture de ${name}`, { exact: true })).toHaveValue("whole");
    await expect(browser.locator("[data-save-state]")).toHaveAttribute("data-save-state", "saved", DEV_SERVER_WORK);
    await openPreparationStep(incomplete, "Ce que je veux mesurer");
    await expect(incomplete.getByRole("heading", "Quantités à relever", { exact: true })).toBeVisible();
    await openScopeFilters(incomplete);
    await incomplete.getByLabel("Zones", { exact: true }).fill("R+1, local technique");
    expect(await readOwnedLaunchRequests(projectId)).toEqual([]);

    const previousViewport = await browser.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    await browser.setViewport({ width: 1440, height: 900 });
    await openPreparationStep(incomplete, "Ce que je veux mesurer");
    await incomplete.getByRole("button", /^Vérifier · .* · page 1$/).click();
    const calibration = screen.getByRole("dialog", "Vérifier l’échelle du plan", { exact: true });
    await calibration.getByRole("button", "Cote connue", { exact: true }).click();
    await expect(calibration.getByRole("button", "Plan de calibration, page 1", { exact: true })).toBeEnabled(DEV_SERVER_WORK);
    await expect.poll(() => browser.evaluate(() => {
      const plan = document.querySelector('[aria-label="Vue du plan de calibration"]');
      const dialog = plan?.closest('dialog, [role="dialog"]');
      const footer = dialog?.querySelector('[data-slot="dialog-footer"]')?.getBoundingClientRect();
      return {
        fullHeight: (dialog?.getBoundingClientRect().height ?? 0) >= window.innerHeight * 0.98,
        tallPlan: (plan?.getBoundingClientRect().height ?? 0) >= window.innerHeight * 0.55,
        footerInView: Boolean(footer && footer.top >= 0 && footer.bottom <= window.innerHeight + 1),
      };
    }), DEV_SERVER_WORK).toEqual({ fullHeight: true, tallPlan: true, footerInView: true });
    await calibration.getByRole("button", "Retour à la préparation", { exact: true }).click();
    await browser.setViewport(previousViewport);

    // The page saves by itself, and its saved state is read from the page: no save button any more.
    await expect(browser.locator("[data-save-state]")).toHaveAttribute("data-save-state", "saved", DEV_SERVER_WORK);
    await incomplete.getByRole("button", "Retour aux métrés", { exact: true }).click();
    await screen.getByRole("link", "Paramètres du métré", { exact: true }).click();
    const preparation = screen.getByRole("region", "Préparer le métré", { exact: true });
    await openScopeFilters(preparation);
    await expect(preparation.getByLabel("Zones", { exact: true })).toHaveValue("R+1, local technique");
    // The brief reviewed above stays the one launched: its review is not lost on the way.
    expect((await readOwnedBrief(projectId))?.updated_at).toBe(reviewedBrief);
    await expect(preparation.getByText("Le brief sera confirmé au lancement.", { exact: true })).toBeVisible();

    // Without a DPGF the automatic method is ready. This journey explicitly chooses a prior proposal.
    await openPreparationStep(preparation, "Postes à mesurer");
    const methods = openStepContent(preparation, "Postes à mesurer");
    await expect(methods.getByRole("radio", /^Métré automatique/)).toBeChecked(DEV_SERVER_WORK);
    await methods.getByRole("radio", /^Utiliser une liste de postes/).click();
    await openPreparationStep(preparation, "Vérifier et lancer");
    await validateTakeoffPreparation(preparation);
    const launch = preparation.getByRole("button", "Lancer le métré", { exact: true });
    await expect(preparation.getByRole("button", "Choisissez les postes à mesurer.", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect(launch).toBeDisabled();
    const revisions = () => owner.client.from("takeoff_list_revisions").select("id, revision, item_count, sources").eq("project_id", projectId);
    expect((await revisions()).data).toEqual([]);
    expect(await readOwnedLaunchRequests(projectId)).toEqual([]);

    await openPreparationStep(preparation, "Postes à mesurer");
    const postes = openStepContent(preparation, "Postes à mesurer");
    await postes.getByRole("button", "Proposer depuis les plans", { exact: true }).click();
    await postes.getByRole("button", "Proposer les postes depuis les plans", { exact: true }).click();
    await expect(postes.getByRole("heading", "Proposition de métré · 5 postes", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect(postes.getByRole("group", "Distribution verticale et gaines techniques", { exact: true })).toContainText("Colonne de ventilation");
    await expect(postes.getByText(name + " · page 1 · CTA-01 dans le local technique", { exact: true })).toBeVisible();
    expect((await revisions()).data).toEqual([]);
    expect(await readOwnedLaunchRequests(projectId)).toEqual([]);

    await postes.getByRole("checkbox", /Panoplie de comptage thermique/).uncheck();
    await postes.getByRole("button", "Valider les postes retenus", { exact: true }).click();
    await expect.poll(async () => (await revisions()).data?.map(({ revision, item_count }) => [revision, item_count]), DEV_SERVER_WORK)
      .toEqual([[1, 4]]);
    const [recorded] = (await revisions()).data!;
    expect(recorded.sources).toMatchObject({ kind: "dossier", cctp: [], plans: [{ name, pages: [1] }] });
    expect(await readOwnedAffaireJobs(projectId)).toEqual([]);

    // The list validated for the plans the launch reads lets it go: the recap names it, and the detailed measurement
    // reads only the posts retained.
    await openPreparationStep(preparation, "Vérifier et lancer");
    await expect(preparation.getByRole("region", "Ce que vous lancez", { exact: true }))
      .toContainText("Proposée depuis les plans · 4 postes", DEV_SERVER_WORK);
    await validateTakeoffPreparation(preparation);
    await expect(launch).toBeEnabled(DEV_SERVER_WORK);
    await launch.click();
    await expect.poll(async () => (await readOwnedLaunchRequests(projectId)).map(({ state, outcome }) => [state, outcome]),
      { timeout: 220_000 }).toEqual([["closed", "success"]]);
    expect((await readOwnedLaunchRequests(projectId)).map(({ reason_code }) => reason_code)).not.toContain("ITEM_LIST_TO_PREPARE");
    const [job] = await readOwnedAffaireJobs(projectId);
    const measurement = await owner.client.from("takeoff_items").select("designation, quantity").eq("job_id", job.id);
    expect(measurement.data?.find(({ designation }) => designation === "Cassette intérieure quatre voies")?.quantity).toBe(1);
    expect(measurement.data?.some(({ designation }) => designation === "Panoplie de comptage thermique")).toBe(false);

    await ui.app.open("/dashboard/affaires/" + projectId + "/takeoff?postes=liste");
    await browser.reload();
    await expect(screen.getByRole("table", "Postes à mesurer")).toContainText("Cassette intérieure quatre voies", DEV_SERVER_WORK);
    await expect(screen.getByRole("table", "Postes à mesurer")).not.toContainText("Panoplie de comptage thermique");
    await recordEvidence(army, "TI734-validation-proposition", { projectId, jobId: job.id, revision: recorded.revision,
      itemCount: recorded.item_count, cctp: 0, transport: "fixture ChatGPT locale" });
  } finally {
    await deactivateOwnedItemListOrder();
    await deactivateOwnedPlanDispatch();
    await rm(store, { force: true });
  }
});
