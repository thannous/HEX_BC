import { reviewBriefSections, reviewedSections } from "../critical/brief-review-support";
import type { AnalysisProgress } from "@/lib/affaires/analysis-progress-contract";
import { activateOwnedPlanDispatch, deactivateOwnedPlanDispatch, FICTIONAL_CCTP_PRESCRIPTION, fictionalCctpPdf } from "../takeoff/plan-dispatch-support";
import { activateOwnedItemListOrder, deactivateOwnedItemListOrder } from "../takeoff/poste-reading-support";
import { readFile, rm } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { PDFDocument, PDFName, StandardFonts } from "pdf-lib";
import { afterAll, beforeAll } from "@e2e-dev/web";
import { hydratingTest as test } from "../critical/hydrated-navigation";
import { expect } from "e2e";

import { buildAffaireIntakeStoragePath, createEmptyAffaireIntakeExtractedMetadata } from "@/lib/affaires/intake";

import {
  apiRequest, createEstimateViaWizard, readEstimate, recordEvidence,
} from "../critical/fixtures";
import { hydratedUi } from "../critical/hydration-support";
import { openAdvancedSettings, openPreparationStep, takeoffPreparationPage, takeoffZone, validateTakeoffPreparation } from "../critical/preparation-support";
import { readPlanFiles, readPlanSets } from "../critical/plans-support";
import {
  chatGptLocalServer, liveProbePath, writeDecisionsControl, writePlanFixture, type ChatGptLocalServer,
} from "./chatgpt-local-journey-support";
import { createLocalChatGptOwner, TAKEOFF_JOURNEY_WAVES } from "./chatgpt-server-support";
import { openOwnedSqlSession, querySql } from "./calculation-gate-support";
import { callServerAction, serverActionId } from "./engine-v3-creators-support";
import {
  ownedPlanChoices, makeOwnedDirector, readOwnedAffaireJobs, readOwnedAffaireNotices,
  readOwnedBrief, readOwnedLaunchRequests, readOwnedPayerNoticeBasis, readOwnedVersionCount,
} from "./automatic-start-support";
import { createIntakePlanActions, DEFAULT_BRIEF_FRAMING, DEV_SERVER_WORK, PAYER_NOTICE, prepareIntakeBrief, saveDossierTakeoffFraming } from "./chatgpt-local-intake-support";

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
let transportLog: string;
let decisionsControl: string;
let serverWorkspace: { id: string } | undefined;
const actionManifest = () => `.build/tester-army/next-${serverWorkspace!.id}/dev/server/server-reference-manifest.json`;
const setDecisionsControl = (input: Parameters<typeof writeDecisionsControl>[1]) => writeDecisionsControl(decisionsControl, input);
beforeAll(async () => {
  serverState = await server.start();
  ({ origin: localOrigin, transportLog, decisionsControl, workspace: serverWorkspace } = serverState);
});
// The dossier opens the affaire and its takeoff options. Keep the route warmups in separate hooks.
for (const wave of TAKEOFF_JOURNEY_WAVES) beforeAll(() => server.compileTakeoffRoutes(wave));
// The intake tests' own routes: in the body of the first of them, their compiles held its reclassification (INTRETRY01).
beforeAll(() => server.compileIntakeRoutes());

afterAll(() => server.stop());

if (!existsSync(liveProbePath)) test("AUTO01 choosing one of two plans reads it once on the confirmer’s subscription", {
  tags: ["critical", "local", "chatgpt", "intake", "premetre"], session: "army", trace: "off", timeout: 300_000,
}, async ({ app, screen, browser }) => {
  const owner = await createLocalChatGptOwner();
  const store = await writePlanFixture(owner.email, null, false);
  await activateOwnedPlanDispatch();
  try {
    await signInAs({ app, screen, browser }, owner.email);
    const prefix = `ARMY-auto-start-${Date.now()}`;
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const ids = await createEstimateViaWizard(ui, { projectName: prefix, title: "Démarrage automatique" }, army);
    const before = await readEstimate(browser, ids.versionId);
    await uploadDossierPlan(ui, ids.projectId, `${prefix}-plan-rdc.pdf`, owner.email);
    await waitForDossierAnalysis(ui, ids.projectId);
    await uploadDossierPlan(ui, ids.projectId, `${prefix}-plan-toiture.pdf`, owner.email, "opened");
    await expect.poll(async () => (await readOwnedBrief(ids.projectId))?.status ?? null, DEV_SERVER_WORK).toBe("a_confirmer");
    // Classification of the second PDF can finish while the first brief is still visible.
    await expect.poll(async () => (await owner.client.from("affaire_intake_uploads").select("id").eq("project_id", ids.projectId)
      .in("status", ["launch_queued", "launch_processing"])).data, DEV_SERVER_WORK).toEqual([]);
    expect(await readOwnedLaunchRequests(ids.projectId)).toEqual([]);
    const readsBefore = await planReads();

    // The member who confirms is told who pays, at the gesture.
    const confirm = await openBriefConfirmation(ui, ids.projectId, owner.userId, true);
    await confirm.click();
    const dialog = screen.getByRole("region", "Préparer le métré", { exact: true });
    await openPreparationStep(dialog, "Mes documents");
    await dialog.getByRole("checkbox", /Utiliser .*plan-toiture\.pdf/).uncheck();
    await dialog.getByRole("checkbox", /Utiliser .*plan-rdc\.pdf/).check();
    await openPreparationStep(dialog, "Vérifier et lancer");
    await expect(dialog).toContainText(PAYER_NOTICE);
    const briefBefore = (await readOwnedBrief(ids.projectId))!;
    const launch = dialog.getByRole("button", "Lancer le métré", { exact: true });
    await expect(launch).toBeDisabled();
    await expect(dialog.getByText("Le brief sera confirmé au lancement.", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", "Confirmer le brief sans lancer", { exact: true })).toBeEnabled();
    await openPreparationStep(dialog, "Ce que je veux mesurer");
    await dialog.getByRole("radio", /^Choisir les mesures/).check();
    const objectives = dialog.getByRole("group", "Mesures à relever", { exact: true });
    await expect(objectives.getByText("À vérifier un par un", { exact: true })).toBeVisible();
    await expect(objectives.getByText("Derrière relecture", { exact: true })).toHaveCount(2);
    await objectives.scrollIntoView();
    const labelsScreenshot = await app.screenshot("objectifs-du-metre-avant-analyse");
    await openPreparationStep(dialog, "Vérifier et lancer");
    await expect(launch).toBeDisabled();
    await openPreparationStep(dialog, "Ce que je veux mesurer");
    await dialog.getByRole("checkbox", "Compter les équipements", { exact: true }).check();
    // The step's advanced settings may have opened by themselves: open them only when closed.
    await openAdvancedSettings(dialog, "Ce que je veux mesurer");
    await dialog.getByRole("combobox", /Si une quantité est incertaine/).selectOption({ value: "allow_estimates" });
    await validateTakeoffPreparation(dialog);
    await launch.click();

    // One request, one detailed analysis of the dossier's plan without a version, on the confirmer's subscription.
    await expect.poll(async () => (await readOwnedLaunchRequests(ids.projectId)).map(request => [request.origin, request.state, request.outcome]),
      { timeout: 180_000 }).toEqual([["automatic", "closed", "success"]]);
    const [request] = await readOwnedLaunchRequests(ids.projectId);
    const [storedFraming] = await querySql(`select brief_framing from public.takeoff_launch_requests where id='${request.id}'`);
    const { choice, preparationRevision } = JSON.parse(storedFraming);
    const framing = { choice, preparationRevision };
    expect(framing).toMatchObject({ choice: { objective: "count", useSavedPreparation: true } });
    expect(await querySql(`select preparation_snapshot #>> '{preparation,objective}' from public.takeoff_launch_requests where id='${request.id}'`)).toEqual(["count"]);
    expect(await querySql(`select preparation_snapshot #>> '{preparation,conventions,uncertainty_policy}' from public.takeoff_launch_requests where id='${request.id}'`))
      .toEqual(["allow_estimates"]);
    expect(request).toMatchObject({ confirmed_by: owner.userId, payer_id: owner.userId,
      mandate_kind: "confirmation", units_expected: 1 });
    const jobs = await readOwnedAffaireJobs(ids.projectId);
    expect(jobs).toEqual([expect.objectContaining({ launch_request_id: request.id, launch_unit_key: `plan:${request.manifest_plans![0]}`, estimate_version_id: null,
      created_by: owner.userId, status: "completed", analysis_outcome: "success", execution_host_id: request.execution_host_id })]);
    expect(await planReads() - readsBefore).toBe(1);
    expect(await readOwnedAffaireNotices(ids.projectId)).toEqual([expect.objectContaining({ subject_kind: "request", request_id: request.id,
      job_id: null, recipient_user_id: owner.userId, outcome: "success" })]);
    expect((await readEstimate(browser, ids.versionId)).items).toEqual(before.items);

    // The review of the automatic analysis reads its plan as it reads a confirmed one: its location and its original PDF,
    // at the bytes the seal attested (those the analysis read).
    const planHash = createHash("sha256").update(await readFile(path.resolve(".e2e/army/critical/artifacts/fixtures", ids.projectId,
      `${prefix}-plan-rdc.pdf`))).digest("hex");
    const [sealedPlan] = request.manifest_plans ?? [];
    const locations = await apiRequest<{ data: { without_preparation: boolean; plans: Array<{ plan_file_id: string; status: string;
      revision: { content_hash: string } | null }> } }>(browser, "GET", `/api/takeoff/jobs/${jobs[0].id}/plan-locations`);
    expect(locations.status).toBe(200);
    expect({ without: locations.body.data.without_preparation, plans: locations.body.data.plans.map((plan) => ({ id: plan.plan_file_id,
      status: plan.status, hash: plan.revision?.content_hash ?? null })) })
      .toEqual({ without: false, plans: [{ id: sealedPlan, status: "current", hash: planHash }] });
    const original = await browser.evaluate(async ({ job, file }) => {
      const response = await fetch(`/api/takeoff/jobs/${job}/vector-plans/${file}`);
      const sha256 = response.ok
        ? Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", await response.arrayBuffer())),
          (byte) => byte.toString(16).padStart(2, "0")).join("") : null;
      return { status: response.status, sha256 };
    }, { job: jobs[0].id, file: sealedPlan });
    expect(original).toEqual({ status: 200, sha256: planHash });

    await ui.app.open(`/dashboard/affaires/${ids.projectId}?view=takeoff#metre`);
    const zone = takeoffZone({ screen });
    await expect(zone).toContainText(`${prefix}-plan-toiture.pdf (non lu dans cette demande)`, DEV_SERVER_WORK);
    await expect(zone).not.toContainText("Dossier modifié depuis l’analyse");

    // The member's identical submission of the revision they confirmed (a second tab, or an answer lost on the way)
    // gets the first one's answer and starts nothing more; a form of any other revision is refused.
    const confirmAction = await serverActionId("confirmAffaireBrief", actionManifest());
    const plans = (await ownedPlanChoices(ids.projectId)).filter(({ id }) => id === sealedPlan);
    expect(plans).toHaveLength(1);
    // A later edit to the draft leaves an exact replay of the approved briefing intact. The page saved the draft before
    // the launch: the edit takes the next revision.
    const edited = await querySql(`insert into public.takeoff_preparations(tenant_id, project_id, revision, draft, updated_by)
      select tenant_id, project_id, 1, jsonb_set(preparation_snapshot->'preparation', '{scope,inclusions}', '["Étage"]'), '${owner.userId}'
      from public.takeoff_launch_requests where id='${request.id}'
      on conflict (tenant_id, project_id) do update set revision=public.takeoff_preparations.revision + 1,draft=excluded.draft
      returning revision`);
    expect(edited.some((line) => Number(line.trim()) > framing.preparationRevision)).toBe(true);
    const replay = await callServerAction(browser, confirmAction, { reviewedSections, projectId: ids.projectId, expectedUpdatedAt: briefBefore.updated_at, plans, payerNotice: null, framing });
    expect(replay).toMatchObject({ ok: true, errorCode: null });
    const stale = await callServerAction(browser, confirmAction,
      { reviewedSections, projectId: ids.projectId, plans, payerNotice: null, framing, expectedUpdatedAt: new Date(Date.parse(briefBefore.updated_at) - 1_000).toISOString() });
    expect(stale.ok).not.toBe(true);
    expect(await readOwnedLaunchRequests(ids.projectId)).toHaveLength(1);

    // A plan added after the analysis is not in its sealed manifest, and nothing is spent on it without a gesture.
    await uploadDossierPlan(ui, ids.projectId, `${prefix}-plan-etage.pdf`, owner.email, "opened");
    const [planSet] = await readPlanSets(browser, ids.projectId);
    await expect.poll(async () => (await readPlanFiles(browser, planSet.id)).length, DEV_SERVER_WORK).toBe(3);
    const added = (await readPlanFiles(browser, planSet.id)).filter(file => !(request.manifest_plans ?? []).includes(file.id));
    expect(added.map(file => file.file_name).sort()).toEqual([`${prefix}-plan-etage.pdf`, `${prefix}-plan-toiture.pdf`]);
    // The request is consumed: the database never hands it to the Mac's loop again (takeoff-launch-requests.test.sql).
    expect(await readOwnedAffaireJobs(ids.projectId)).toHaveLength(1);
    expect(await readOwnedLaunchRequests(ids.projectId)).toEqual([expect.objectContaining({ id: request.id, state: "closed" })]);
    expect(await planReads() - readsBefore).toBe(1);
    expect(await forbiddenRequests()).toBe(0);
    await recordEvidence(army, "AUTO01-automatic-start", { ids, request, jobs, planReads: 1, review: { locations: locations.body.data.plans, original },
      replayedConfirmation: replay, staleConfirmation: stale, labelsScreenshot,
      addedAfterAnalysis: added.map(file => file.id), boundary: "Fictional dossier and ChatGPT transport fixture on an owned local backend." });
  } finally {
    // The next journey signs its own account in: leave no session of these owners.
    await browser.clearCookies({ domain: new URL(localOrigin).hostname });
    await deactivateOwnedPlanDispatch();
    await rm(store, { force: true });
  }
});

if (!existsSync(liveProbePath)) test("AUTO02 a director can confirm without analysing and cannot select another member’s hidden copy", {
  tags: ["critical", "local", "chatgpt", "intake", "premetre"], session: "army", trace: "off", timeout: 240_000,
}, async ({ app, screen, browser }) => {
  const owner = await createLocalChatGptOwner();
  const director = await createLocalChatGptOwner();
  await makeOwnedDirector(owner.userId, director.userId);
  // Both have a connected subscription on this Mac: the director's is never used.
  const stores = [await writePlanFixture(owner.email, null, false), await writePlanFixture(director.email, null, false)];
  await activateOwnedPlanDispatch();
  try {
    await signInAs({ app, screen, browser }, owner.email);
    const prefix = `ARMY-auto-director-${Date.now()}`;
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const ids = await createEstimateViaWizard(ui, { projectName: prefix, title: "Confirmation par un directeur" }, army);
    await uploadDossierPlan(ui, ids.projectId, `${prefix}-plan.pdf`, owner.email);
    await expect.poll(async () => (await readOwnedBrief(ids.projectId))?.status ?? null, DEV_SERVER_WORK).toBe("a_confirmer");
    await waitForDossierAnalysis(ui, ids.projectId);
    const readsBefore = await planReads();
    // The director's hub shows no confirmation button; the confirmation itself is open to every reader of the affaire.
    await signInAs({ app, screen, browser }, director.email);
    await ui.app.open(`/dashboard/affaires/${ids.projectId}`);
    const action = await serverActionId("confirmAffaireBrief", actionManifest());
    const input = { reviewedSections, projectId: ids.projectId, expectedUpdatedAt: (await readOwnedBrief(ids.projectId))!.updated_at, payerNotice: null };
    const plans = await ownedPlanChoices(ids.projectId);
    expect(plans).toHaveLength(1);
    expect((await callServerAction(browser, action, { ...input, plans, framing: DEFAULT_BRIEF_FRAMING })).ok).toBe(false);
    expect((await readOwnedBrief(ids.projectId))?.status).toBe("a_confirmer");
    expect((await callServerAction(browser, action, { ...input, plans: [] })).ok).toBe(true);
    expect(await readOwnedBrief(ids.projectId)).toMatchObject({ status: "confirme", confirmed_by: director.userId });
    expect(await readOwnedLaunchRequests(ids.projectId)).toEqual([]);
    expect(await readOwnedAffaireJobs(ids.projectId)).toEqual([]);
    expect(await planReads()).toBe(readsBefore);
    const hidden = randomUUID();
    await querySql(`insert into public.takeoff_jobs (id,tenant_id,estimate_version_id,created_by,level,status,source_file_name)
      select '${hidden}',p.tenant_id,'${ids.versionId}',p.user_id,'C','processing','ARMY-prive.pdf'
      from public.estimate_projects p where p.id='${ids.projectId}'`);
    const hiddenRead = await director.client.from("takeoff_jobs").select("id").eq("id", hidden);
    expect(hiddenRead.error).toBeNull();
    expect(hiddenRead.data).toEqual([]);
    await ui.app.open(`/dashboard/affaires/${ids.projectId}?view=takeoff#metre`);
    const zone = takeoffZone({ screen });
    await expect(zone.getByText("Une analyse de l’affaire est en cours.", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect(zone).not.toContainText("Métré non demandé");
    await expect(zone).not.toContainText("ARMY-prive.pdf");
    expect(await forbiddenRequests()).toBe(0);
    await recordEvidence(army, "AUTO02-director-confirmation", { ids, request: (await readOwnedLaunchRequests(ids.projectId))[0],
      jobsAfterConfirmation: 0, hiddenVersionJobReportedAsRunning: true, planReads: 0,
      boundary: "Fictional dossier, two owned members, ChatGPT transport fixture on an owned local backend." });
  } finally {
    // The next journey signs its own account in: leave no session of these owners.
    await browser.clearCookies({ domain: new URL(localOrigin).hostname });
    await deactivateOwnedPlanDispatch();
    for (const store of stores) await rm(store, { force: true });
  }
});

if (!existsSync(liveProbePath)) test("AUTO03 a confirmer whose ChatGPT connection goes while the dialog is open engages nobody, sees why, and nothing is spent", {
  tags: ["critical", "local", "chatgpt", "intake", "premetre"], session: "army", trace: "off", timeout: 240_000,
}, async ({ app, screen, browser }) => {
  const owner = await createLocalChatGptOwner();
  // The dossier's classification runs on a connected subscription; the connection is gone at the confirmation.
  const store = await writePlanFixture(owner.email, null, false);
  await activateOwnedPlanDispatch();
  try {
    await signInAs({ app, screen, browser }, owner.email);
    const prefix = `ARMY-auto-offline-${Date.now()}`;
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const ids = await createEstimateViaWizard(ui, { projectName: prefix, title: "Sans forfait connecté" }, army);
    await uploadDossierPlan(ui, ids.projectId, `${prefix}-plan.pdf`, owner.email);
    await expect.poll(async () => (await readOwnedBrief(ids.projectId))?.status ?? null, DEV_SERVER_WORK).toBe("a_confirmer");
    const readsBefore = await planReads();
    // The dialog tells the member who pays, for the subscription connected now; the connection goes while it is open
    // (the dossier was classified and its brief written while it existed): the notice shown no longer holds.
    const confirm = await openBriefConfirmation(ui, ids.projectId, owner.userId, true);
    await confirm.click();
    const dialog = screen.getByRole("region", "Préparer le métré", { exact: true });
    await openPreparationStep(dialog, "Mes documents");
    await dialog.getByRole("checkbox", /plan\.pdf/).check();
    await openPreparationStep(dialog, "Vérifier et lancer");
    await expect(dialog).toContainText(PAYER_NOTICE);
    await rm(store, { force: true });
    await validateTakeoffPreparation(dialog);
    await dialog.getByRole("button", "Lancer le métré", { exact: true }).click();
    await expect(screen.getByText(/Brief confirmé, métré non démarré\.\s*La confirmation du dossier n’a engagé aucun forfait ChatGPT/)).toBeVisible(DEV_SERVER_WORK);
    await expect.poll(async () => (await readOwnedLaunchRequests(ids.projectId)).map(request => [request.state, request.reason_code]),
      DEV_SERVER_WORK).toEqual([["blocked", "MANDATE_REQUIRED"]]);
    expect((await readOwnedLaunchRequests(ids.projectId))[0]).toMatchObject({ payer_id: null, execution_host_id: null });
    // Without a mandate the request has no Mac: no loop claims it until a gesture (takeoff-launch-requests.test.sql).
    expect(await readOwnedAffaireJobs(ids.projectId)).toEqual([]);
    expect(await planReads()).toBe(readsBefore);
    expect(await forbiddenRequests()).toBe(0);
    await recordEvidence(army, "AUTO03-stale-notice", { ids, request: (await readOwnedLaunchRequests(ids.projectId))[0], jobs: 0,
      planReads: 0, boundary: "Fictional dossier and ChatGPT transport fixture on an owned local backend; no API key or other provider." });
  } finally {
    // The next journey signs its own account in: leave no session of these owners.
    await browser.clearCookies({ domain: new URL(localOrigin).hostname });
    await deactivateOwnedPlanDispatch();
    await rm(store, { force: true });
  }
});

if (!existsSync(liveProbePath)) test("AUTO04 a confirmation from a dialog shown without the payer notice engages nobody, and nothing is spent", {
  tags: ["critical", "local", "chatgpt", "intake", "premetre"], session: "army", trace: "off", timeout: 240_000,
}, async ({ app, screen, browser }) => {
  const owner = await createLocalChatGptOwner();
  const store = await writePlanFixture(owner.email, null, false);
  // The notices' cut-off only: the automatic start is off while the member reads the affaire.
  await activateOwnedPlanDispatch();
  await deactivateOwnedPlanDispatch();
  try {
    await signInAs({ app, screen, browser }, owner.email);
    const prefix = `ARMY-auto-unnotified-${Date.now()}`;
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const ids = await createEstimateViaWizard(ui, { projectName: prefix, title: "Confirmation sans mention du forfait" }, army);
    const markedPdf = async (marker: string) => {
      const pdf = await PDFDocument.load(await readFile("e2e/fixtures/sample-plan.pdf"));
      pdf.getPage(0).node.set(PDFName.of("ArmyPlanChoice"), PDFName.of(marker));
      return pdf.save();
    };
    await uploadDossierPlan(ui, ids.projectId, `${prefix}-plan.pdf`, owner.email, "empty", "classified", undefined, await markedPdf("A"));
    await waitForDossierAnalysis(ui, ids.projectId);
    await uploadDossierPlan(ui, ids.projectId, `${prefix}-plan-toiture.pdf`, owner.email, "opened", "classified", undefined, await markedPdf("B"));
    await expect.poll(async () => (await readOwnedBrief(ids.projectId))?.status ?? null, DEV_SERVER_WORK).toBe("a_confirmer");
    const readsBefore = await planReads();
    const confirm = await openBriefConfirmation(ui, ids.projectId, owner.userId, false);
    await confirm.click();
    const dialog = screen.getByRole("region", "Préparer le métré", { exact: true });
    await expect(dialog).toBeVisible();
    // The dialog has answered who pays (its read at the opening) before its absence is read and the start turned on.
    const confirmOnly = dialog.getByRole("button", "Confirmer le brief sans lancer", { exact: true });
    await expect(confirmOnly).toBeEnabled(DEV_SERVER_WORK);
    await openPreparationStep(dialog, "Vérifier et lancer");
    await expect(dialog).not.toContainText(PAYER_NOTICE);
    await activateOwnedPlanDispatch();
    await confirmOnly.click();
    await expect.poll(async () => (await readOwnedBrief(ids.projectId))?.status, DEV_SERVER_WORK).toBe("confirme");
    await ui.app.open(`/dashboard/affaires/${ids.projectId}?view=takeoff#metre`);
    const zone = takeoffZone({ screen });
    await expect(zone.getByText("Métré non demandé", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    expect(await readOwnedLaunchRequests(ids.projectId)).toEqual([]);
    expect(await readOwnedAffaireJobs(ids.projectId)).toEqual([]);
    expect(await planReads()).toBe(readsBefore);
    const progress = await apiRequest<{ data: AnalysisProgress }>(browser, "GET", "/api/affaires/analysis-progress");
    expect(progress.status).toBe(200);
    expect(progress.body.data.affaires.find((affaire) => affaire.id === ids.projectId)?.lines.filter((line) => line.kind === "takeoff") ?? []).toEqual([]);
    await zone.getByRole("button", "Options du métré", { exact: true }).click();
    const manual = screen.getByRole("region", "Préparer le métré", { exact: true });
    const launch = manual.getByRole("button", "Lancer le métré", { exact: true });
    await openPreparationStep(manual, "Vérifier et lancer");
    await expect(launch).toBeDisabled();
    await openPreparationStep(manual, "Mes documents");
    await expect(manual.getByRole("checkbox", /plan-toiture\.pdf/)).toBeVisible();
    const firstTab = browser.tabs().find(tab => tab.isActive())!;
    const other = await browser.newTab();
    await other.activate();
    try {
      await ui.app.open(`/dashboard/affaires/${ids.projectId}?view=takeoff#metre`);
      await showTakeoffPreparation({ screen });
      await openPreparationStep(manual, "Mes documents");
      await manual.getByRole("checkbox", /plan-toiture\.pdf/).check();
      await validateTakeoffPreparation(manual);
      const action = await serverActionId("relaunchTakeoffAction", actionManifest());
      const url = `**/dashboard/affaires/${ids.projectId}*`;
      await browser.route(url, async route => {
        if (route.request.headers["next-action"] === action) await route.abort();
        else await route.fallback();
      });
      try {
        await launch.click();
        await expect(manual).toContainText("Impossible de lancer l'analyse.", DEV_SERVER_WORK);
      } finally { await browser.unroute(url); }
    } finally { await other.close(); await firstTab.activate(); }
    await browser.reload();
    await showTakeoffPreparation({ screen });
    await openPreparationStep(manual, "Mes documents");
    await manual.getByRole("checkbox", /plan\.pdf/).check();
    await validateTakeoffPreparation(manual);
    await launch.click();
    const discard = manual.getByRole("button", "Le mettre de côté", { exact: true });
    await expect(discard).toBeVisible(DEV_SERVER_WORK);
    await openPreparationStep(manual, "Mes documents");
    await manual.getByRole("checkbox", /plan\.pdf/).uncheck();
    await manual.getByRole("checkbox", /plan-toiture\.pdf/).check();
    await discard.click();
    await validateTakeoffPreparation(manual);
    await expect(launch).toBeEnabled();
    expect(await readOwnedLaunchRequests(ids.projectId)).toEqual([]);
    await launch.click();
    await expect.poll(async () => (await readOwnedLaunchRequests(ids.projectId)).map((r) => [r.origin, r.payer_id, r.units_expected, r.outcome]),
      { timeout: 180_000 }).toEqual([["manual", owner.userId, 1, "success"]]);
    const [set] = await readPlanSets(browser, ids.projectId);
    const files = await readPlanFiles(browser, set.id);
    const chosen = files.find(f => f.file_name.endsWith("-plan-toiture.pdf"))!.id;
    expect((await readOwnedLaunchRequests(ids.projectId))[0].manifest_plans).toEqual([chosen]);
    expect((await readOwnedAffaireJobs(ids.projectId)).map(j => j.launch_unit_key)).toEqual([`plan:${chosen}`]);
    const sends = (await readFile(transportLog, "utf8")).trim().split("\n").map(line => JSON.parse(line))
      .filter(row => row.provider === "chatgpt-fixture" && row.inputKind === "pdf").slice(readsBefore);
    expect(sends.map(row => row.planChoice)).toEqual(["B"]);
    await ui.app.open(`/dashboard/affaires/${ids.projectId}?view=takeoff#metre`);
    await expect(zone).toContainText(`${prefix}-plan.pdf (non lu dans cette demande)`, DEV_SERVER_WORK);
    await expect(zone).not.toContainText("Dossier modifié depuis l’analyse");
    await uploadDossierPlan(ui, ids.projectId, `${prefix}-extension.pdf`, owner.email, "opened");
    await ui.app.open(`/dashboard/affaires/${ids.projectId}?view=takeoff#metre`);
    await expect(zone.getByText(`Ajoutés : ${prefix}-extension.pdf`, { exact: true })).toBeVisible(DEV_SERVER_WORK);
    expect(await forbiddenRequests()).toBe(0);
    await recordEvidence(army, "AUTO04-unnotified-confirmation", { ids, requests: await readOwnedLaunchRequests(ids.projectId),
      manualJobs: 1, manualPlanId: chosen, transportPlans: sends.map(row => row.planChoice), automaticReads: 0, boundary: "Fictional dossier and ChatGPT transport fixture on an owned local backend; no API key or other provider." });
  } finally {
    await browser.clearCookies({ domain: new URL(localOrigin).hostname });
    await deactivateOwnedPlanDispatch();
    await rm(store, { force: true });
  }
});

if (!existsSync(liveProbePath)) test("AUTO08 unchecked 201-page PDF", {
  tags: ["critical", "local", "chatgpt", "intake", "premetre"], session: "army", trace: "off", timeout: 240_000,
}, async ({ app, screen, browser }) => {
  const owner = await createLocalChatGptOwner();
  const store = await writePlanFixture(owner.email, null, false);
  await activateOwnedPlanDispatch();
  try {
    await signInAs({ app, screen, browser }, owner.email);
    const prefix = `ARMY-AUTO08-${Date.now()}`;
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const ids = await createEstimateViaWizard(ui, { projectName: prefix, title: "Périmètre du métré" }, army);
    const name = `${prefix}-plan.pdf`;
    await uploadDossierPlan(ui, ids.projectId, name, owner.email);
    await waitForDossierAnalysis(ui, ids.projectId);
    await expect.poll(async () => (await ownedPlanChoices(ids.projectId)).length, DEV_SERVER_WORK).toBe(1);
    const [set] = await readPlanSets(browser, ids.projectId);
    const [first] = await readPlanFiles(browser, set.id);
    const extra = "Plan-long.pdf";
    const id = randomUUID();
    const filePath = `${set.tenant_id}/${set.id}/${id}/${extra}`;
    const pages = await PDFDocument.create();
    for (let i = 0; i < 201; i++) pages.addPage();
    const bytes = await pages.save();
    expect((await owner.client.from("plan_files").insert({ id, tenant_id: set.tenant_id, plan_set_id: set.id,
      file_name: extra, file_path: filePath, file_type: "application/pdf", file_size_bytes: bytes.length, page_count: null })).error).toBeNull();
    expect((await owner.client.storage.from("plan-files").upload(filePath, bytes, { contentType: "application/pdf" })).error).toBeNull();
    const beforeCopyPublication = (await readOwnedBrief(ids.projectId))!.updated_at;
    await ui.app.open(`/dashboard/affaires/${ids.projectId}?view=dossier`);
    await browser.reload();
    await prepareIntakeBrief(screen);
    await expect.poll(async () => (await readOwnedBrief(ids.projectId))?.updated_at, DEV_SERVER_WORK).not.toBe(beforeCopyPublication);
    await waitForDossierAnalysis(ui, ids.projectId);
    await (await openBriefConfirmation(ui, ids.projectId, owner.userId, true)).click();
    const dialog = screen.getByRole("region", "Préparer le métré", { exact: true });
    await openPreparationStep(dialog, "Mes documents");
    await expect(dialog.getByRole("checkbox", /^Utiliser .*\.pdf$/)).toHaveCount(2);
    const before = await planReads();
    await dialog.getByRole("button", "Confirmer le brief sans lancer", { exact: true }).click();
    await expect.poll(async () => (await readOwnedBrief(ids.projectId))?.status, DEV_SERVER_WORK).toBe("confirme");
    await ui.app.open(`/dashboard/affaires/${ids.projectId}?view=takeoff#metre`);
    const options = await showTakeoffPreparation({ screen });
    await openPreparationStep(options, "Mes documents");
    await expect(options.getByRole("checkbox", /Plan-long/)).not.toBeChecked();
    await options.getByRole("checkbox", /-plan\.pdf/).check();
    await openPreparationStep(options, "Vérifier et lancer");
    await validateTakeoffPreparation(options);
    await options.getByRole("button", "Lancer le métré", { exact: true }).click();
    await expect.poll(async () => (await readOwnedLaunchRequests(ids.projectId))[0]?.state, DEV_SERVER_WORK).toBe("closed");
    const [request] = await readOwnedLaunchRequests(ids.projectId);
    expect(request).toMatchObject({ outcome: "success", units_expected: 1, payer_id: owner.userId });
    expect(request.manifest_plans).toHaveLength(1);
    expect(request.manifest_plans).toEqual([first.id]);
    expect(await planReads() - before).toBe(1);
  } finally {
    await browser.clearCookies({ domain: new URL(localOrigin).hostname });
    await deactivateOwnedPlanDispatch();
    await rm(store, { force: true });
  }
});

const copyScenarios = [
  "AUTO09 two checked copies with identical bytes refuse confirmation",
  "AUTO10 a twin of a successful reading cannot be charged again",
  "AUTO11 replacing either checked copy while confirmation waits rolls back the gesture",
  "AUTO12 current brief activation refuses an obsolete publication",
] as const;

for (const scenario of copyScenarios) {
  // The current-brief flag is global. Exercise its activated state on a dedicated local campaign.
  if (existsSync(liveProbePath) || (scenario.startsWith("AUTO12") && Number(process.env.E2E_ARMY_WORKERS || 1) > 1)) continue;
  test(scenario, {
    tags: ["critical", "local", "chatgpt", "intake", "premetre"], session: "army", trace: "off", timeout: 240_000,
  }, async ({ app, browser, screen }) => {
    const owner = await createLocalChatGptOwner();
    const store = await writePlanFixture(owner.email, null, false);
    await activateOwnedPlanDispatch();
    try {
      expect(await querySql("select public.intake_current_brief_active();")).toContain("f");
      await signInAs({ app, screen, browser }, owner.email);
      const prefix = `ARMY-${scenario.slice(0, 6)}-${Date.now()}`;
      const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
      const ui = hydratedUi({ app, screen, browser }, localOrigin);
      const { projectId } = await createEstimateViaWizard(ui, { projectName: prefix, title: "Copies du dossier" }, army);
      const name = "Plan-original.pdf";
      const copy = "Plan-copie.pdf";
      const exerciseClosureRace = scenario.startsWith("AUTO10");
      await uploadDossierPlan(ui, projectId, name, owner.email, "empty", "classified", undefined, undefined,
        exerciseClosureRace ? () => setDecisionsControl({ holdIntakeLaunchClosure: projectId }) : undefined);
      // Release only after a real dossier read sees the published brief while the worker's closure is still held.
      let released = false;
      await waitForDossierAnalysis(ui, projectId, {
        onRead: exerciseClosureRace ? async (workspace) => {
          if (released || workspace.launchRunning !== true || workspace.briefDraft?.status !== "a_confirmer") return;
          const held = (await readFile(transportLog, "utf8")).split("\n").filter(Boolean).map(line => JSON.parse(line))
            .some(row => row.kind === "launch-closure-held" && row.projectId === projectId
              && workspace.pendingUploadIds?.includes(row.uploadId));
          if (held) {
            await setDecisionsControl({});
            released = true;
          }
        } : undefined,
      });
      if (exerciseClosureRace) expect(released).toBe(true);
      if (scenario.startsWith("AUTO12")) {
        // Isolate the global cut-over on a dossier from before manual validation was required.
        await querySql(`update private.affaire_intake_contracts set requires_validated_documents=false where project_id='${projectId}';`);
      }
      await expect.poll(async () => (await ownedPlanChoices(projectId)).length, DEV_SERVER_WORK).toBe(1);
      const [set] = await readPlanSets(browser, projectId);
      const id = randomUUID();
      const filePath = `${set.tenant_id}/${set.id}/${id}/${copy}`;
      const original = await readFile(path.resolve(".e2e/army/critical/artifacts/fixtures", projectId, name));
      const changed = Buffer.from(original);
      // Only the trailing PDF comment changes, preserving both the length and the validity of the PDF.
      changed[changed.length - 2] = 88;
      const bytes = scenario.startsWith("AUTO11") ? changed : original;
      expect((await owner.client.from("plan_files").insert({ id, tenant_id: set.tenant_id, plan_set_id: set.id,
        file_name: copy, file_path: filePath, file_type: "application/pdf", file_size_bytes: bytes.length })).error).toBeNull();
      const bucket = owner.client.storage.from("plan-files");
      expect((await bucket.upload(filePath, bytes, { contentType: "application/pdf" })).error).toBeNull();
      if (!scenario.startsWith("AUTO12")) {
        // The confirmation starts with a current brief. In AUTO11 the later
        // replacement, after the RPC has started, is the change under test.
        const beforeCopyPublication = (await readOwnedBrief(projectId))!.updated_at;
        await ui.app.open(`/dashboard/affaires/${projectId}?view=dossier`);
        await browser.reload();
        await prepareIntakeBrief(screen);
        await expect.poll(async () => (await readOwnedBrief(projectId))?.updated_at, DEV_SERVER_WORK).not.toBe(beforeCopyPublication);
        await waitForDossierAnalysis(ui, projectId);
      }
      await (await openBriefConfirmation(ui, projectId, owner.userId, true)).click();
      const dialog = screen.getByRole("region", "Préparer le métré", { exact: true });
      await openPreparationStep(dialog, "Mes documents");
      const first = dialog.getByRole("checkbox", /Plan-original\.pdf/);
      const twin = dialog.getByRole("checkbox", /Plan-copie\.pdf/);
      await expect(twin).toBeEnabled(DEV_SERVER_WORK);
      const before = await planReads();
      const action = await serverActionId("confirmAffaireBrief", actionManifest());

      if (scenario.startsWith("AUTO09")) {
        await first.check();
        await twin.check();
        // The working copy lacks a recorded hash. The server verifies both selected files before launch.
        const launch = dialog.getByRole("button", "Lancer le métré", { exact: true });
        await validateTakeoffPreparation(dialog);
        await launch.click();
        const refusal = dialog.getByText(/gardez-en un seul/i);
        await expect(refusal).toBeVisible(DEV_SERVER_WORK);
        await expect(refusal).toContainText(name);
        await expect(refusal).toContainText(copy);
        await openPreparationStep(dialog, "Mes documents");
        await expect(first).toBeChecked();
        await expect(twin).toBeChecked();
        await twin.uncheck();
        await validateTakeoffPreparation(dialog);
        await expect(launch).toBeEnabled();
      } else if (scenario.startsWith("AUTO10")) {
        const route = `**/dashboard/affaires/${projectId}*`;
        let payerNotice: string | null = null;
        await browser.route(route, async intercepted => {
          if (intercepted.request.headers["next-action"] === action) {
            payerNotice = JSON.parse(intercepted.request.postData!)[0].payerNotice;
          }
          await intercepted.fallback();
        });
        try {
          await first.check();
          await twin.uncheck();
          await openPreparationStep(dialog, "Vérifier et lancer");
          await validateTakeoffPreparation(dialog);
          await dialog.getByRole("button", "Lancer le métré", { exact: true }).click();
          await expect.poll(async () => (await readOwnedLaunchRequests(projectId))[0]?.outcome, DEV_SERVER_WORK).toBe("success");
        } finally { await browser.unroute(route); }
        expect(payerNotice).toMatch(/^[a-f0-9]{64}$/);
        expect(await planReads() - before).toBe(1);
        await ui.app.open(`/dashboard/affaires/${projectId}#brief`);
        await browser.reload();
        await screen.getByRole("button", "Modifier – Périmètre", { exact: true }).click();
        await screen.getByLabel("Périmètre 1", { exact: true }).fill("Périmètre du dossier mis à jour.");
        await screen.getByRole("button", "Enregistrer", { exact: true }).click();
        // Both identical files carry the previous analysis. Go straight to the brief review.
        await (await openBriefConfirmation(ui, projectId, owner.userId, true, "closed", false)).click();
        await openPreparationStep(dialog, "Mes documents");
        const selection = (await ownedPlanChoices(projectId)).filter(plan => plan.id === id);
        expect(selection).toHaveLength(1);
        // An already-open client can still submit B, with the genuine notice for this payer.
        const answer = await callServerAction(browser, action, { reviewedSections, projectId, plans: selection, payerNotice, framing: DEFAULT_BRIEF_FRAMING,
          expectedUpdatedAt: (await readOwnedBrief(projectId))!.updated_at });
        expect(answer).toMatchObject({ ok: false, errorMessage: `Ce fichier a déjà été analysé sous le nom « ${name} ».` });
        await expect(twin).toBeDisabled();
        await expect(dialog.getByText("Déjà analysé", { exact: true }).first()).toBeVisible();
        expect((await readOwnedBrief(projectId))?.status).toBe("a_confirmer");
        expect(await readOwnedLaunchRequests(projectId)).toHaveLength(1);
        expect(await readOwnedAffaireJobs(projectId)).toHaveLength(1);
        expect(await planReads() - before).toBe(1);
        expect((await bucket.update(filePath, changed, { contentType: "application/pdf" })).error).toBeNull();
        await (await openBriefConfirmation(ui, projectId, owner.userId, true, "closed", false)).click();
        await openPreparationStep(dialog, "Mes documents");
        await expect(twin).toBeEnabled();
        return;
      } else if (scenario.startsWith("AUTO11")) {
        await first.check();
        await twin.check();
        await validateTakeoffPreparation(dialog);
        await expect(browser.locator("[data-save-state]")).toHaveAttribute("data-save-state", "saved", DEV_SERVER_WORK);
        const plans = await ownedPlanChoices(projectId);
        expect(plans).toHaveLength(2);
        const { data: preparation } = await owner.client.from("takeoff_preparations").select("revision").eq("project_id", projectId).single();
        expect(preparation?.revision).toBeGreaterThan(0);
        const expectedUpdatedAt = (await readOwnedBrief(projectId))!.updated_at;
        // Hold the brief row until the real confirmation RPC reaches it, after both files were hashed.
        const tag = `army_brief_${id}`;
        const holder = openOwnedSqlSession(90_000);
        holder.write(`set application_name='${tag}'; begin; select id from public.affaire_briefs where project_id='${projectId}' for update;\n`);
        const pending = async () => (await querySql(`select count(*) from pg_stat_activity b where b.application_name='${tag}'
          and exists(select 1 from pg_stat_activity w where b.pid=any(pg_blocking_pids(w.pid))
          and w.query ilike '%confirm_affaire_brief_framing%');`))[0];
        let answer: ReturnType<typeof callServerAction> | undefined;
        try {
          await expect.poll(async () => (await querySql(`select count(*) from pg_stat_activity where application_name='${tag}' and state='idle in transaction';`))[0]).toBe("1");
          answer = callServerAction(browser, action, { reviewedSections, projectId, expectedUpdatedAt, plans, payerNotice: null,
            framing: { choice: { objective: "measure_all", useSavedPreparation: true }, preparationRevision: preparation!.revision } });
          await expect.poll(pending, DEV_SERVER_WORK).toBe("1");
          expect((await bucket.update(filePath, original, { contentType: "application/pdf" })).error).toBeNull();
        } finally {
          holder.end("rollback;\n");
          expect((await holder.done).code).toBe(0);
        }
        expect(await answer).toMatchObject({ ok: false, errorCode: "TAKEOFF_BRIEF_PLAN_CHANGED",
          errorMessage: "Un plan choisi a changé ou a été retiré. Rouvrez la liste des plans avant de confirmer." });
      } else {
        // The second working copy arrived after the published dossier brief.
        expect(await querySql(`select public.read_affaire_intake_brief_state('${projectId}');`)).toEqual(["legacy"]);
        await querySql("insert into private.intake_current_brief_activation(active_from) values(clock_timestamp());");
        try {
          expect(await querySql("select public.intake_current_brief_active();")).toContain("t");
          await dialog.getByRole("button", "Confirmer le brief sans lancer", { exact: true }).click();
          await expect(dialog).toContainText("Lancez l’analyse pour actualiser le brief avant de confirmer.");
        } finally { await querySql("delete from private.intake_current_brief_activation;"); }
      }
      expect((await readOwnedBrief(projectId))?.status).toBe("a_confirmer");
      expect(await readOwnedLaunchRequests(projectId)).toEqual([]);
      expect(await readOwnedAffaireJobs(projectId)).toEqual([]);
      expect(await planReads()).toBe(before);
    } finally {
      if (scenario.startsWith("AUTO10")) await setDecisionsControl({});
      await browser.clearCookies({ domain: new URL(localOrigin).hostname });
      await deactivateOwnedPlanDispatch();
      await rm(store, { force: true });
    }
  });
}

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
    // A second plan is still being classified when the member confirms: the dossier is not ready.
    await setDecisionsControl({ holdClassification: true });
    await uploadDossierPlan(ui, ids.projectId, `${prefix}-plan-etage.pdf`, owner.email, "opened", "classifying");
    const readsBefore = await planReads();
    const confirm = await openBriefConfirmation(ui, ids.projectId, owner.userId, true, "running");
    await confirm.click();
    const dialog = screen.getByRole("region", "Préparer le métré", { exact: true });
    await openPreparationStep(dialog, "Vérifier et lancer");
    // Beside the launch it offers, the page says who would pay, analysis running or not (as main does once its
    // preparation has loaded; the absence read here before passed only while the page was still loading). What this
    // journey proves is below: the confirmation is refused and engages nothing.
    await expect(dialog.getByRole("button", "Lancer le métré", { exact: true })).toBeVisible();
    await expect(dialog).toContainText(PAYER_NOTICE);
    await dialog.getByRole("button", "Confirmer le brief sans lancer", { exact: true }).click();
    await expect(screen.getByText("Attendez la fin de l’analyse du dossier avant de confirmer.", { exact: true }).first()).toBeVisible(DEV_SERVER_WORK);
    expect(await readOwnedLaunchRequests(ids.projectId)).toEqual([]);
    await rm(store, { force: true });
    // Reconnect the same paying account with a newly issued authorization.
    store = await writePlanFixture(owner.email, null, false, { profileId, authorizationId: randomUUID() });
    await setDecisionsControl({});
    await expect.poll(async () => (await owner.client.from("affaire_intake_uploads").select("id")
      .eq("project_id", ids.projectId).in("status", ["launch_queued", "launch_processing"])).data, DEV_SERVER_WORK).toEqual([]);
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
    const readAgain = dialog.getByRole("checkbox", new RegExp(prefix));
    await expect(dialog.getByRole("navigation", "Étapes de préparation du métré", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await openPreparationStep(dialog, "Mes documents");
    await expect(readAgain).toBeVisible(DEV_SERVER_WORK);
    await expect(readAgain).not.toBeChecked();
    await readAgain.check();
    await validateTakeoffPreparation(dialog);
    const relaunch = dialog.getByRole("button", "Relancer 1 plan avec mon forfait", { exact: true });
    await expect(relaunch).toBeEnabled(DEV_SERVER_WORK);
    await expect(dialog.getByRole("combobox", "Version cible", { exact: true })).toHaveCount(0);
    await relaunch.click();
    await expect(dialog.getByText("Analyse transmise au traitement", { exact: true })).toBeVisible(DEV_SERVER_WORK);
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
    const confirmed = await callServerAction(browser, await serverActionId("confirmAffaireBrief", actionManifest()),
      { reviewedSections, projectId, expectedUpdatedAt: (await readOwnedBrief(projectId))!.updated_at, payerNotice: null, plans: [] });
    expect(confirmed).toMatchObject({ ok: true });
    expect(await readOwnedLaunchRequests(projectId)).toEqual([]);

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

    // The member confirms the preparation with both CCTP retained before launching it.
    await ui.app.open(`/dashboard/affaires/${projectId}?view=takeoff#metre`);
    const page = await showTakeoffPreparation({ screen });
    await expect(page.getByRole("navigation", "Étapes de préparation du métré", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await openPreparationStep(page, "Mes documents");
    const plan = page.getByRole("checkbox", new RegExp(`${prefix}-plan`));
    await expect(plan).toBeVisible(DEV_SERVER_WORK);
    await plan.check();
    await validateTakeoffPreparation(page);
    const launch = page.getByRole("button", "Lancer le métré", { exact: true });
    await expect(launch).toBeEnabled(DEV_SERVER_WORK);
    await launch.click();
    await expect(page.getByText("Analyse transmise au traitement", { exact: true })).toBeVisible(DEV_SERVER_WORK);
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
    // The dossier says it in its two cards, as main's « 1 pièce reçue · Brief à confirmer » did: one piece received, and
    // the brief's tag turned from « À préparer » to « À confirmer » beside its title, without a reload. The count is a
    // meta line, set in capitals.
    await expect(screen.getByRole("region", "Brief de l’affaire", { exact: true })).toContainText(/^Brief de l’affaire\s*À confirmer/, DEV_SERVER_WORK);
    await expect(screen.getByRole("region", "Pièces du dossier", { exact: true })).toContainText(/^Pièces du dossier\s*1 pièce\b/i);
    await screen.getByRole("button", "Vérifier le brief", { exact: true }).click();
    await reviewBriefSections(screen);
    await screen.getByRole("button", "Confirmer le brief", { exact: true }).click();
    const dialog = screen.getByRole("region", "Préparer le métré", { exact: true });
    // Who pays is read when the dialog opens, for the brief as it is now.
    await openPreparationStep(dialog, "Mes documents");
    await dialog.getByRole("checkbox", /plan-rdc\.pdf/).check();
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
    // The page, not a dialog: its four steps, the plans' step first.
    await expect(incomplete.getByRole("navigation", "Étapes de préparation du métré", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect(screen.getByRole("dialog", "Préparer le métré", { exact: true })).toHaveCount(0);
    await openPreparationStep(incomplete, "Mes documents");
    await expect(incomplete.getByRole("heading", "Plans à lire", { exact: true })).toBeVisible();
    const retainA = incomplete.getByRole("button", /^Retenir .*plan-CVC-indice-A\.pdf$/);
    if (await retainA.isVisible()) await retainA.click();
    else await incomplete.getByRole("checkbox", /Utiliser .*plan-CVC-indice-B\.pdf/).uncheck();
    await openPreparationStep(incomplete, "Ce que je veux mesurer");
    await expect(incomplete.getByRole("heading", "Quantités à relever", { exact: true })).toBeVisible();
    await incomplete.getByText("Restreindre", { exact: true }).click();
    await incomplete.getByLabel("Zones", { exact: true }).fill("R+1, local technique");
    expect(await readOwnedLaunchRequests(projectId)).toEqual([]);

    const previousViewport = await browser.evaluate(() => ({ width: window.innerWidth, height: window.innerHeight }));
    await browser.setViewport({ width: 1440, height: 900 });
    await incomplete.getByRole("button", "Vérifier l’échelle sur le plan", { exact: true }).click();
    const calibration = screen.getByRole("dialog", "Vérifier l’échelle du plan", { exact: true });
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
    await openPreparationStep(preparation, "Ce que je veux mesurer");
    await expect(preparation.getByLabel("Zones", { exact: true })).toHaveValue("R+1, local technique");
    // The brief reviewed above stays the one launched: its review is not lost on the way.
    expect((await readOwnedBrief(projectId))?.updated_at).toBe(reviewedBrief);
    await expect(preparation.getByText("Le brief sera confirmé au lancement.", { exact: true })).toBeVisible();
    await openPreparationStep(preparation, "Vérifier et lancer");
    await validateTakeoffPreparation(preparation);
    await preparation.getByRole("button", "Lancer le métré", { exact: true }).click();

    await expect.poll(async () => (await readOwnedLaunchRequests(projectId)).map(({ state, reason_code }) => [state, reason_code]),
      DEV_SERVER_WORK).toEqual([["blocked", "ITEM_LIST_TO_PREPARE"]]);
    const revisions = () => owner.client.from("takeoff_list_revisions").select("id, revision, item_count, sources").eq("project_id", projectId);
    expect((await revisions()).data).toEqual([]);
    expect(await readOwnedAffaireJobs(projectId)).toEqual([]);

    const listUrl = "/dashboard/affaires/" + projectId + "/takeoff?postes=liste";
    await ui.app.open(listUrl);
    const generate = screen.getByRole("button", "Proposer les postes depuis les plans", { exact: true });
    await expect(generate).toBeVisible(DEV_SERVER_WORK);
    await generate.click();
    await expect(screen.getByRole("heading", "Proposition de métré · 5 postes", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect(screen.getByRole("group", "Distribution verticale et gaines techniques", { exact: true })).toContainText("Colonne de ventilation");
    await expect(screen.getByText(name + " · page 1 · CTA-01 dans le local technique", { exact: true })).toBeVisible();
    expect((await revisions()).data).toEqual([]);
    expect(await readOwnedAffaireJobs(projectId)).toEqual([]);

    await screen.getByRole("checkbox", /Panoplie de comptage thermique/).uncheck();
    await screen.getByRole("button", "Valider les postes retenus", { exact: true }).click();
    await expect.poll(async () => (await revisions()).data?.map(({ revision, item_count }) => [revision, item_count]), DEV_SERVER_WORK)
      .toEqual([[1, 4]]);
    const [recorded] = (await revisions()).data!;
    expect(recorded.sources).toMatchObject({ kind: "dossier", cctp: [], plans: [{ name, pages: [1] }] });
    // The consumer checks a blocked list again after two minutes, on its next polling pass.
    await expect.poll(async () => (await readOwnedLaunchRequests(projectId)).map(({ state, outcome }) => [state, outcome]),
      { timeout: 220_000 }).toEqual([["closed", "success"]]);
    const [job] = await readOwnedAffaireJobs(projectId);
    const measurement = await owner.client.from("takeoff_items").select("designation, quantity").eq("job_id", job.id);
    expect(measurement.data?.find(({ designation }) => designation === "Cassette intérieure quatre voies")?.quantity).toBe(1);
    expect(measurement.data?.some(({ designation }) => designation === "Panoplie de comptage thermique")).toBe(false);

    await ui.app.open(listUrl);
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
