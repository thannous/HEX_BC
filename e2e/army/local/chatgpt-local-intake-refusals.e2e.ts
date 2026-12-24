import { reviewedSections } from "../critical/brief-review-support";
import type { AnalysisProgress } from "@/lib/affaires/analysis-progress-contract";
import { activateOwnedPlanDispatch, deactivateOwnedPlanDispatch } from "../takeoff/plan-dispatch-support";
import { readFile, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { PDFDocument, PDFName } from "pdf-lib";
import { afterAll, beforeAll } from "@e2e-dev/web";
import { hydratingTest as test } from "../critical/hydrated-navigation";
import { LOCAL_RUNTIME_ACTIONS } from "../../../scripts/tester-army/local-runtime-build.mjs";
import { expect } from "e2e";
import { apiRequest, createEstimateViaWizard, recordEvidence } from "../critical/fixtures";
import { hydratedUi } from "../critical/hydration-support";
import { openPreparationStep, takeoffPreparationPage, takeoffZone, validateTakeoffPreparation } from "../critical/preparation-support";
import { readPlanFiles, readPlanSets } from "../critical/plans-support";
import {
  chatGptLocalServer, liveProbePath, writeDecisionsControl, writePlanFixture, type ChatGptLocalServer,
} from "./chatgpt-local-journey-support";
import { createLocalChatGptOwner } from "./chatgpt-server-support";
import { openOwnedSqlSession, querySql } from "./calculation-gate-support";
import { callServerAction, serverActionId } from "./engine-v3-creators-support";
import { ownedPlanChoices, readOwnedAffaireJobs, readOwnedBrief, readOwnedLaunchRequests } from "./automatic-start-support";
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
const setDecisionsControl = (input: Parameters<typeof writeDecisionsControl>[1]) => writeDecisionsControl(decisionsControl, input);
beforeAll(async () => {
  serverState = await server.start();
  ({ origin: localOrigin, transportLog, decisionsControl } = serverState);
});

afterAll(() => server.stop());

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
      const action = await serverActionId("relaunchTakeoffAction", LOCAL_RUNTIME_ACTIONS);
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
      const action = await serverActionId("confirmAffaireBrief", LOCAL_RUNTIME_ACTIONS);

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
          // The page may reread the dossier before or after the press: it then asks for the same update in place of the panel.
          const confirm = dialog.getByRole("button", "Confirmer le brief sans lancer", { exact: true });
          const updateBrief = /actualiser le brief avant de confirmer|[Aa]ctualisez le brief avant de préparer le métré/;
          await expect.poll(async () => {
            if (await confirm.isVisible()) await confirm.click({ timeout: 2_000 }).catch(() => undefined);
            return updateBrief.test(await dialog.textContent() ?? "");
          }, DEV_SERVER_WORK).toBe(true);
          const refused = await callServerAction(browser, action, { reviewedSections, projectId, plans: [], payerNotice: null,
            expectedUpdatedAt: (await readOwnedBrief(projectId))!.updated_at });
          expect(refused).toMatchObject({ ok: false, errorMessage: "Lancez l’analyse pour actualiser le brief avant de confirmer." });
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
