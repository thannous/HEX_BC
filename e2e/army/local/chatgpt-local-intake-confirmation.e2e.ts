import { reviewedSections, reviewBriefSections } from "../critical/brief-review-support";
import type { AnalysisProgress } from "@/lib/affaires/analysis-progress-contract";
import { activateOwnedPlanDispatch, deactivateOwnedPlanDispatch } from "../takeoff/plan-dispatch-support";
import { readFile, rm } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { PDFDocument, PDFName } from "pdf-lib";
import { afterAll, beforeAll } from "@e2e-dev/web";
import { hydratingTest as test } from "../critical/hydrated-navigation";
import { expect } from "e2e";

import {
  apiRequest, createEstimateViaWizard, readEstimate, recordEvidence,
} from "../critical/fixtures";
import { hydratedUi, waitForHydration } from "../critical/hydration-support";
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
  readOwnedBrief, readOwnedLaunchRequests,
} from "./automatic-start-support";
import { createIntakePlanActions, DEFAULT_BRIEF_FRAMING, DEV_SERVER_WORK, PAYER_NOTICE, prepareIntakeBrief } from "./chatgpt-local-intake-support";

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
    await dialog.getByRole("combobox", /^Lecture de .*plan-toiture\.pdf/).selectOption({ value: "excluded" });
    await dialog.getByRole("combobox", /^Lecture de .*plan-rdc\.pdf/).selectOption({ value: "whole" });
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

if (!existsSync(liveProbePath)) test("AUTO03 a lost ChatGPT connection requires a fresh confirmation and leaves the request blocked without spending", {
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
    await dialog.getByRole("combobox", /^Lecture de .*plan\.pdf/).selectOption({ value: "whole" });
    await openPreparationStep(dialog, "Vérifier et lancer");
    await expect(dialog).toContainText(PAYER_NOTICE);
    await rm(store, { force: true });
    await validateTakeoffPreparation(dialog);
    await dialog.getByRole("button", "Lancer le métré", { exact: true }).click();
    // The full page refreshes the vanished connection before sending any confirmation.
    await expect(dialog.getByText("Vérifiez les réglages IA actualisés avant de relancer. Aucun métré n’a été lancé.", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect(dialog.getByRole("button", /^Réglages IA /)).toContainText("Source IA à vérifier dans Mon profil");
    expect((await readOwnedBrief(ids.projectId))?.status).toBe("a_confirmer");
    expect(await readOwnedLaunchRequests(ids.projectId)).toEqual([]);
    expect(await readOwnedAffaireJobs(ids.projectId)).toEqual([]);
    await dialog.getByRole("button", "Lancer le métré", { exact: true }).click();
    await expect(screen.getByText("Brief confirmé, métré non démarré.", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect(screen.getByRole("status").filter({ hasText: "Forfait ChatGPT non connecté" })).toBeVisible(DEV_SERVER_WORK);
    await expect.poll(async () => (await readOwnedLaunchRequests(ids.projectId)).map(request => [request.state, request.reason_code]),
      DEV_SERVER_WORK).toEqual([["blocked", "CHATGPT_NOT_CONNECTED"]]);
    expect((await readOwnedLaunchRequests(ids.projectId))[0]).toMatchObject({ payer_id: owner.userId, execution_host_id: null });
    // The second confirmation used the refreshed notice. No execution host can claim the blocked request.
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

if (!existsSync(liveProbePath)) test("AUTO13 a reviewed instruction proposes document roles without launching or sending plans", {
  tags: ["critical", "local", "chatgpt", "intake", "premetre"], session: "army", trace: "off", timeout: 240_000,
}, async ({ app, screen, browser }) => {
  const owner = await createLocalChatGptOwner();
  const store = await writePlanFixture(owner.email, null, false);
  try {
    await signInAs({ app, screen, browser }, owner.email);
    const prefix = `ARMY-roles-${Date.now()}`;
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const ids = await createEstimateViaWizard(ui, { projectName: prefix, title: "Atelier de menuiserie" }, army);
    await uploadDossierPlan(ui, ids.projectId, `${prefix}-plan-rdc.pdf`, owner.email);
    await waitForDossierAnalysis(ui, ids.projectId);
    await uploadDossierPlan(ui, ids.projectId, `${prefix}-plan-toiture.pdf`, owner.email, "opened");
    await waitForDossierAnalysis(ui, ids.projectId);
    await ui.app.open(`/dashboard/affaires/${ids.projectId}#brief`);
    // Changing only the fragment can leave the first plan's brief on screen after the second was published.
    await browser.reload();
    await waitForHydration(browser);
    const brief = screen.getByRole("region", "Brief affaire", { exact: true });
    await brief.getByRole("button", "Définir ma consigne", { exact: true }).click();
    await brief.getByLabel("Ma consigne de chiffrage", { exact: true }).fill("Atelier du RDC uniquement. Toiture pour information.");
    await brief.getByRole("button", "Enregistrer la consigne", { exact: true }).click();
    await expect(brief.getByRole("button", "Modifier la consigne", { exact: true })).toBeEnabled();
    await reviewBriefSections(screen);
    await brief.getByRole("button", "Préparer le métré", { exact: true }).click();
    const page = takeoffPreparationPage({ screen });
    await openPreparationStep(page, "Mes documents");
    const roof = page.getByRole("combobox", /^Lecture de .*plan-toiture\.pdf/);
    await expect(roof).toHaveValue("whole");
    const reads = await planReads();
    await page.getByRole("button", "Proposer les rôles avec l’IA", { exact: true }).click();
    await expect(page.getByText("Toiture donnée pour information.", { exact: true })).toBeVisible(DEV_SERVER_WORK);
    await expect(roof).toHaveValue("whole");
    await page.getByRole("button", "Appliquer au brouillon", { exact: true }).click();
    await expect(roof).toHaveValue("excluded");
    await expect(page.getByRole("combobox", /^Lecture de .*plan-rdc\.pdf/)).toHaveValue("whole");
    expect(await planReads()).toBe(reads);
    expect(await readOwnedLaunchRequests(ids.projectId)).toEqual([]);
  } finally {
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
    await expect(manual.getByRole("combobox", /^Lecture de .*plan-toiture\.pdf/)).toBeVisible();
    const firstTab = browser.tabs().find(tab => tab.isActive())!;
    const other = await browser.newTab();
    await other.activate();
    try {
      await ui.app.open(`/dashboard/affaires/${ids.projectId}?view=takeoff#metre`);
      await showTakeoffPreparation({ screen });
      await openPreparationStep(manual, "Mes documents");
      await manual.getByRole("combobox", /^Lecture de .*plan-toiture\.pdf/).selectOption({ value: "whole" });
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
    await manual.getByRole("combobox", /^Lecture de .*plan\.pdf/).selectOption({ value: "whole" });
    await validateTakeoffPreparation(manual);
    await launch.click();
    const discard = manual.getByRole("button", "Le mettre de côté", { exact: true });
    await expect(discard).toBeVisible(DEV_SERVER_WORK);
    await openPreparationStep(manual, "Mes documents");
    await manual.getByRole("combobox", /^Lecture de .*plan\.pdf/).selectOption({ value: "excluded" });
    await manual.getByRole("combobox", /^Lecture de .*plan-toiture\.pdf/).selectOption({ value: "whole" });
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
    await expect(dialog.getByRole("combobox", /^Lecture de .*\.pdf$/)).toHaveCount(2);
    const before = await planReads();
    await dialog.getByRole("button", "Confirmer le brief sans lancer", { exact: true }).click();
    await expect.poll(async () => (await readOwnedBrief(ids.projectId))?.status, DEV_SERVER_WORK).toBe("confirme");
    await ui.app.open(`/dashboard/affaires/${ids.projectId}?view=takeoff#metre`);
    const options = await showTakeoffPreparation({ screen });
    await openPreparationStep(options, "Mes documents");
    await expect(options.getByRole("combobox", /^Lecture de .*Plan-long/)).toHaveValue("excluded");
    await options.getByRole("combobox", /^Lecture de .*-plan\.pdf/).selectOption({ value: "whole" });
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
      const first = dialog.getByRole("combobox", /^Lecture de .*Plan-original\.pdf/);
      const twin = dialog.getByRole("combobox", /^Lecture de .*Plan-copie\.pdf/);
      await expect(twin).toBeEnabled(DEV_SERVER_WORK);
      const before = await planReads();
      const action = await serverActionId("confirmAffaireBrief", actionManifest());

      if (scenario.startsWith("AUTO09")) {
        await first.selectOption({ value: "whole" });
        await twin.selectOption({ value: "whole" });
        // The working copy lacks a recorded hash. The server verifies both selected files before launch.
        const launch = dialog.getByRole("button", "Lancer le métré", { exact: true });
        await validateTakeoffPreparation(dialog);
        await launch.click();
        const refusal = dialog.getByText(/gardez-en un seul/i);
        await expect(refusal).toBeVisible(DEV_SERVER_WORK);
        await expect(refusal).toContainText(name);
        await expect(refusal).toContainText(copy);
        await openPreparationStep(dialog, "Mes documents");
        await expect(first).toHaveValue("whole");
        await expect(twin).toHaveValue("whole");
        await twin.selectOption({ value: "excluded" });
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
          await first.selectOption({ value: "whole" });
          await twin.selectOption({ value: "excluded" });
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
        const beforeReplacement = (await readOwnedBrief(projectId))!.updated_at;
        expect((await bucket.update(filePath, changed, { contentType: "application/pdf" })).error).toBeNull();
        // A new plan revision invalidates the brief. Reconcile it before selecting the changed copy.
        await ui.app.open(`/dashboard/affaires/${projectId}?view=dossier`);
        await browser.reload();
        await prepareIntakeBrief(screen);
        await expect.poll(async () => (await readOwnedBrief(projectId))?.updated_at, DEV_SERVER_WORK).not.toBe(beforeReplacement);
        await (await openBriefConfirmation(ui, projectId, owner.userId, true, "closed", false)).click();
        await openPreparationStep(dialog, "Mes documents");
        await expect(twin).toBeEnabled();
        return;
      } else if (scenario.startsWith("AUTO11")) {
        await first.selectOption({ value: "whole" });
        await twin.selectOption({ value: "whole" });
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
