import { confirmPreparedCsv } from "../takeoff/prepared-takeoff";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect } from "e2e";
import { ownEstimate, recordEvidence, type ArmyState } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { createPlanSet, ownedTakeoffJobs, requireLocalPlansBackend, uploadSamplePlan } from "../critical/plans-support";
import { confirmPreparationStep, fillTakeoffPreparation, LAUNCH_TAKEOFF, openAdvancedSettings, openTakeoffPreparation, saveTakeoffPreparation, takeoffZone } from "../critical/preparation-support";
import { querySql } from "./calculation-gate-support";
import { callServerAction, captureScreen, confirmTakeoffPreparationViaAction, seedLegacyAffaire, createV3Version,
  openPolicy3, policySnapshot, seedSupplyLine, serverActionId, storedVersions, TAKEOFF_V3_REASON, versionInsertsLogged, type Ui,
} from "./engine-v3-creators-support";
import { switchToExpertMode } from "./engine-v3-editor-support";
import type { V3Owner } from "./engine-v3-persistence-support";

const samePolicy = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/** Preserve V3 admission, source-copy and replay coverage on the only supported AI runtime. */
export async function verifyV3TakeoffCreation(ui: Ui, army: ArmyState, owner: V3Owner, actionManifest: string, provider: {
  /** Runs with the member's ChatGPT plan disconnected, then reconnects the same profile. */
  unavailable: <T>(run: () => Promise<T>) => Promise<T>;
}) {
  const { app, screen, browser } = ui;
    requireLocalPlansBackend();
    if (process.env.E2E_ARMY_BLOCK_WORKERS !== "1") throw new Error("V3C08 requires the campaign's worker-blocking server guard.");
    const anchor = await seedLegacyAffaire(army, owner, `ARMY-L2-V3C08-${army.runPrefix}`);
    const policy = await openPolicy3(owner, army, "V3C08");
    let jobs: ReturnType<typeof ownedTakeoffJobs> | null = null;
    let copyJobs: ReturnType<typeof ownedTakeoffJobs> | null = null;
    try {
      const versionId = await createV3Version(ui, army, anchor.projectId, `${army.runPrefix} cible metre v3`);
      const estimate = { projectId: anchor.projectId, versionId };
      jobs = ownedTakeoffJobs(browser, estimate);
      await switchToExpertMode(ui);
      const planSet = await createPlanSet(ui, army, estimate, `${army.runPrefix} lot metre v3`);
      const plan = await uploadSamplePlan(ui, army, planSet);
      const openPlanPreparation = async () => {
        // The hub follows a pending request; the plan center remains the explicit
        // entry for consulting its preparation and recovering the same request.
        await app.open(`/dashboard/affaires/${anchor.projectId}/plans`);
        await screen.getByRole("heading", planSet.name, { exact: true }).click();
        const link = screen.getByRole("link", "Analyser ce jeu", { exact: true });
        await expect(link).toHaveAttribute("href", `/dashboard/affaires/${anchor.projectId}/takeoff?launch=1&launchPlanSet=${planSet.id}`);
        await link.click();
        const preparation = screen.getByRole("dialog", "Préparer le métré", { exact: true });
        await expect(preparation).toBeVisible();
        return preparation;
      };
      // Les options du métré restent accessibles sur une v3, avant toute ligne de devis, depuis la zone du métré.
      await app.open(`/dashboard/affaires/${anchor.projectId}?view=estimate#metre`);
      const zone = takeoffZone({ screen });
      await expect(zone).toBeVisible({ timeout: 60_000 });
      const prepare = zone.getByRole("button", "Options du métré", { exact: true });
      await waitForHydration(browser);
      const preparationEnabled = await prepare.isEnabled();
      await prepare.click();
      let dialog = screen.getByRole("region", "Préparer le métré", { exact: true });
      // The target version sits among the launch step's advanced settings.
      await openAdvancedSettings(dialog);
      const proposal = {
        targetsV3: await dialog.getByLabel("Version cible", { exact: true }).inputValue() === versionId,
        reasonShown: (await dialog.getByText(TAKEOFF_V3_REASON, { exact: true }).count()) > 0,
        launchEnabled: preparationEnabled,
      };
      await captureScreen(ui, army, "v3c08-takeoff-proposal");
      await dialog.getByRole("button", "Retour aux métrés", { exact: true }).click();
      // Une ligne dans la v3 conserve l'accès manuel à la même préparation (HUB01).
      await seedSupplyLine(ui, versionId, `${army.runPrefix} ligne metre`, 3);
      await app.open(`/dashboard/affaires/${anchor.projectId}#plans`);
      // The prerequisite uses the API; reload the hub to read its committed line count.
      await browser.reload();
      await waitForHydration(browser);
      await expect(screen.getByRole("heading", "Plans et métrés", { exact: true })).toBeVisible({ timeout: 60_000 });
      await openTakeoffPreparation({ ...ui, army });
      dialog = await fillTakeoffPreparation({ ...ui, army }, { sources: [plan.file_name] });
      const target = await dialog.getByLabel("Version cible", { exact: true }).inputValue();
      const reasonShown = (await dialog.getByText(TAKEOFF_V3_REASON, { exact: true }).count()) > 0;
      const launchEnabled = await dialog.getByRole("button", LAUNCH_TAKEOFF).isEnabled();
      await captureScreen(ui, army, "v3c08-takeoff-dialog");
      await saveTakeoffPreparation({ ...ui, army });
      await dialog.getByRole("button", "Retour aux métrés", { exact: true }).click();
      // Une préparation niveau A d'un fichier de métré confirmée sur la v3 : le jeu de plans la refuse ensuite.
      const csvName = `${army.runPrefix}-metre.csv`;
      const csvPath = path.resolve(".e2e/army/critical/artifacts/fixtures", csvName);
      await mkdir(path.dirname(csvPath), { recursive: true });
      await writeFile(csvPath, "designation;quantity;unit\nBloc beton;12;u");
      await confirmPreparedCsv(ui, estimate, csvPath, "chatgpt", actionManifest);
      // R1 : action serveur « Créer un brouillon depuis V… » du hub, sur la v3. La copie garde le moteur 3 (P-15) et
      // l'analyse du jeu de plans est lancée sur elle (niveau C).
      await openPlanPreparation();
      dialog = await fillTakeoffPreparation({ ...ui, army }, { sources: [plan.file_name] });
      // The uploaded CSV is not in the dossier: the plan-set preparation keeps it and blocks the launch until the
      // member takes it out of the sources.
      const escapedCsvName = csvName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      await expect(dialog.getByText(new RegExp(`^Le fichier téléversé « ${escapedCsvName} » est indisponible dans le dossier[.]`))).toBeVisible();
      await dialog.getByRole("button", /Mes documents$/).click();
      await dialog.getByLabel(`Utiliser ${csvName}`, { exact: true }).uncheck();
      await confirmPreparationStep(dialog, "Mes documents");
      await saveTakeoffPreparation({ ...ui, army });
      const preparationRevision = async () => {
        const [row] = await querySql(`select revision from public.takeoff_preparations where project_id='${anchor.projectId}' and tenant_id='${owner.tenantId}' and current_user='postgres';`);
        if (!row || !/^\d+$/.test(row)) throw new Error("Owned v3 preparation revision unavailable.");
        return Number(row);
      };
      const confirmation = await confirmTakeoffPreparationViaAction(browser, {
        actionId: await serverActionId("confirmTakeoffPreparationAction", actionManifest),
        previewActionId: await serverActionId("loadTakeoffExecutionPreviewAction", actionManifest),
        projectId: anchor.projectId, expectedRevision: await preparationRevision(),
      });
      expect(confirmation).toMatchObject({ status: 200, digest: null, ok: true, errorCode: null });
      expect(confirmation.revision).toBeGreaterThan(0);
      const preparationProcessing = async () => {
        const [row] = await querySql(`select draft->'processing' from public.takeoff_preparations where project_id='${anchor.projectId}' and tenant_id='${owner.tenantId}' and current_user='postgres';`);
        if (!row) throw new Error("Owned preparation processing unavailable.");
        return JSON.parse(row) as { level: string; provider: string };
      };
      const savedProcessing = await preparationProcessing();
      expect(savedProcessing).toEqual({ level: "C", provider: "chatgpt" });
      const launchFromSource = async () => callServerAction(browser, await serverActionId("launchPreparedTakeoffFromSourceVersionPlanSetAction", actionManifest),
        { projectId: anchor.projectId, planSetId: planSet.id, sourceVersionId: versionId, level: "C", provider: "chatgpt", preparationRevision: confirmation.revision });
      // A confirmed preparation whose plan is no longer connected is refused before any copy of the source version.
      // Every job of the affaire, with or without a version: none may be created by the refused launch.
      const affaireJobs = async () => Number((await querySql(`select count(*) from public.takeoff_jobs where project_id='${anchor.projectId}' and tenant_id='${owner.tenantId}' and current_user='postgres';`))[0]);
      const refusal = await provider.unavailable(async () => {
        const versions = await storedVersions(owner, anchor.projectId);
        const inserts = await versionInsertsLogged(owner, anchor.projectId);
        const jobsBefore = await affaireJobs();
        const result = await launchFromSource();
        return { result, versionsAdded: (await storedVersions(owner, anchor.projectId)).length - versions.length,
          versionsInserted: (await versionInsertsLogged(owner, anchor.projectId)) - inserts, jobsAdded: (await affaireJobs()) - jobsBefore };
      });
      expect(refusal).toMatchObject({ result: { status: 200, digest: null, ok: false, errorStatus: 422, errorCode: "AI_PROVIDER" },
        versionsAdded: 0, versionsInserted: 0, jobsAdded: 0 });
      const versionsBefore = await storedVersions(owner, anchor.projectId);
      const insertsBefore = await versionInsertsLogged(owner, anchor.projectId);
      const action = await launchFromSource();
      expect(action).toMatchObject({ status: 200, digest: null, ok: true, errorCode: null });
      const versionsAfter = await storedVersions(owner, anchor.projectId);
      const copy = versionsAfter.find((version) => !versionsBefore.some((known) => known.id === version.id)) ?? null;
      if (copy) {
        ownEstimate(army, { projectId: anchor.projectId, versionId: copy.id });
        copyJobs = ownedTakeoffJobs(browser, { projectId: anchor.projectId, versionId: copy.id });
      }
      const fromSource = { status: action.status, masked: action.digest !== null,
        versionsAdded: versionsAfter.length - versionsBefore.length,
        versionsInserted: (await versionInsertsLogged(owner, anchor.projectId)) - insertsBefore,
        copyEngine: copy?.engine ?? null, copyJobLevels: copyJobs ? (await copyJobs.list()).map((job) => job.level) : [] };
      if (!copy || !copyJobs) throw new Error("The source-version launch did not create its owned fork.");
      const forkJobs = await copyJobs.list();
      const beforeReopenRevision = await preparationRevision();
      const reopenedDialog = await openPlanPreparation();
      const reopenedTarget = await reopenedDialog.getByLabel("Version cible", { exact: true }).inputValue();
      await expect(reopenedDialog.getByText("Analyse détaillée avec votre forfait ChatGPT", { exact: true })).toBeVisible();
      expect(await preparationProcessing()).toEqual(savedProcessing);
      await expect(reopenedDialog.getByRole("button", LAUNCH_TAKEOFF)).toBeEnabled();
      await reopenedDialog.getByRole("button", LAUNCH_TAKEOFF).click();
      await expect(reopenedDialog.getByRole("link", "Voir dans Métrés", { exact: true })).toBeVisible();
      const replayedForkJobs = await copyJobs.list();
      const reopen = { targetIsCopy: reopenedTarget === copy.id,
        preparationRevisionPreserved: await preparationRevision() === beforeReopenRevision,
        versionsAdded: (await storedVersions(owner, anchor.projectId)).length - versionsAfter.length,
        sameJobIds: JSON.stringify(replayedForkJobs.map((job) => job.id)) === JSON.stringify(forkJobs.map((job) => job.id)) };
      const written = await jobs.list();
      const observed = { proposal, dialog: { targetIsV3: target === versionId, reasonShown, launchEnabled },
        fromSource, reopen, jobLevels: written.map((job) => job.level),
        policyUnchanged: samePolicy(await policySnapshot(owner), policy) };
      await recordEvidence(army, "v3c08", { owner, estimate, planSetId: planSet.id, refusal, action, copyId: copy?.id ?? null, written, observed, savedProcessing,
        replayBoundary: "Reopen retains the detailed ChatGPT analysis; same preparation, fork and job IDs." });
      expect(observed).toEqual({
        proposal: { targetsV3: true, reasonShown: false, launchEnabled: true },
        dialog: { targetIsV3: true, reasonShown: false, launchEnabled: true },
        fromSource: { status: 200, masked: false, versionsAdded: 1, versionsInserted: 1, copyEngine: 3, copyJobLevels: ["C"] },
        reopen: { targetIsCopy: true, preparationRevisionPreserved: true, versionsAdded: 0, sameJobIds: true },
        jobLevels: [], policyUnchanged: true,
      });
    } finally {
      if (jobs) await jobs.cancel();
      if (copyJobs) await copyJobs.cancel();
    }
}
