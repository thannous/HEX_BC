import { reviewedSections, reviewBriefSections } from "../critical/brief-review-support";
import { activateOwnedPlanDispatch, deactivateOwnedPlanDispatch } from "../takeoff/plan-dispatch-support";
import { readFile, rm } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll } from "@e2e-dev/web";
import { hydratingTest as test } from "../critical/hydrated-navigation";
import { LOCAL_RUNTIME_ACTIONS } from "../../../scripts/tester-army/local-runtime-build.mjs";
import { expect } from "e2e";
import {
  apiRequest, createEstimateViaWizard, readEstimate, recordEvidence,
} from "../critical/fixtures";
import { hydratedUi, waitForHydration } from "../critical/hydration-support";
import { openAdvancedSettings, openPreparationStep, takeoffPreparationPage, takeoffZone, validateTakeoffPreparation } from "../critical/preparation-support";
import { readPlanFiles, readPlanSets } from "../critical/plans-support";
import {
  chatGptLocalServer, liveProbePath, writePlanFixture, type ChatGptLocalServer,
} from "./chatgpt-local-journey-support";
import { createLocalChatGptOwner } from "./chatgpt-server-support";
import { querySql } from "./calculation-gate-support";
import { callServerAction, serverActionId } from "./engine-v3-creators-support";
import {
  ownedPlanChoices, makeOwnedDirector, readOwnedAffaireJobs, readOwnedAffaireNotices,
  readOwnedBrief, readOwnedLaunchRequests,
} from "./automatic-start-support";
import { createIntakePlanActions, DEFAULT_BRIEF_FRAMING, DEV_SERVER_WORK, PAYER_NOTICE } from "./chatgpt-local-intake-support";

// The automatic start of the takeoff (lot 2, migration 20261121170448_takeoff_launch_requests.sql). Each journey has
// owners of its own (createLocalChatGptOwner): their analyses count against no other journey's admission budget, and the
// file's owner keeps no profile for them. The automatic start is activated for the journey only.
const server = chatGptLocalServer();
let serverState: ChatGptLocalServer;
const { signInAs, uploadDossierPlan, waitForDossierAnalysis, openBriefConfirmation, planReads, forbiddenRequests } = createIntakePlanActions(() => serverState);
let localOrigin: string;
beforeAll(async () => {
  serverState = await server.start();
  localOrigin = serverState.origin;
});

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
    const confirmAction = await serverActionId("confirmAffaireBrief", LOCAL_RUNTIME_ACTIONS);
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
    const action = await serverActionId("confirmAffaireBrief", LOCAL_RUNTIME_ACTIONS);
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
    // The notification announces the same reason for a few seconds: read the one that stays.
    await expect(takeoffZone({ screen }).getByRole("status").filter({ hasText: "Forfait ChatGPT non connecté" })).toBeVisible(DEV_SERVER_WORK);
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
