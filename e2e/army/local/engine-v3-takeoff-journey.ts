import { confirmPreparedCsv } from "../takeoff/prepared-takeoff";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect } from "e2e";
import { recordEvidence, type ArmyState } from "../critical/fixtures";
import { waitForHydration } from "../critical/hydration-support";
import { createPlanSet, ownedTakeoffJobs, requireLocalPlansBackend, uploadSamplePlan } from "../critical/plans-support";
import { confirmPreparationStep, expectLaunchSent, expectLaunchWithoutVersion, fillTakeoffPreparation, LAUNCH_TAKEOFF, openPreparationStep, openTakeoffPreparation, retainPlan, saveTakeoffPreparation, takeoffPreparationPage, takeoffZone, validateTakeoffPreparation } from "../critical/preparation-support";
import { readOwnedLaunchRequests } from "./automatic-start-support";
import { querySql } from "./calculation-gate-support";
import { callServerAction, captureScreen, confirmTakeoffPreparationViaAction, seedLegacyAffaire, createV3Version,
  openPolicy3, policySnapshot, seedSupplyLine, serverActionId, storedVersions, TAKEOFF_V3_REASON, versionInsertsLogged, type Ui,
} from "./engine-v3-creators-support";
import { switchToExpertMode } from "./engine-v3-editor-support";
import type { V3Owner } from "./engine-v3-persistence-support";

const samePolicy = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/** Admission, refusal and replay of the takeoff of an affaire on a v3, on the only supported AI runtime: no version is copied. */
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
        // The link opens the affaire's options on this plan set.
        const preparation = takeoffPreparationPage({ screen });
        await expect(preparation.getByLabel("Jeu de plans à analyser", { exact: true })).toHaveValue(planSet.id, { timeout: 60_000 });
        return preparation;
      };
      // Les options du métré restent accessibles sur une v3, avant toute ligne de devis, depuis la zone du métré.
      await app.open(`/dashboard/affaires/${anchor.projectId}?view=estimate`);
      const zone = takeoffZone({ screen });
      await expect(zone).toBeVisible({ timeout: 60_000 });
      const prepare = zone.getByRole("button", "Options du métré", { exact: true });
      await waitForHydration(browser);
      const preparationEnabled = await prepare.isEnabled();
      await prepare.click();
      let dialog = screen.getByRole("region", "Préparer le métré", { exact: true });
      await expectLaunchWithoutVersion(dialog);
      const proposal = {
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
      await expect(screen.getByRole("heading", "Plans, preuves & exceptions", { exact: true })).toBeVisible({ timeout: 60_000 });
      await openTakeoffPreparation({ ...ui, army });
      dialog = await fillTakeoffPreparation({ ...ui, army }, { sources: [plan.file_name] });
      await expectLaunchWithoutVersion(dialog);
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
      await openPlanPreparation();
      dialog = await fillTakeoffPreparation({ ...ui, army }, { sources: [plan.file_name] });
      // The uploaded CSV is not in the dossier: the options say so and keep it until the member takes it out. It is never
      // dropped without being shown.
      await openPreparationStep(dialog, "Mes documents");
      await expect(dialog.getByText("Fichier téléversé indisponible dans le dossier.", { exact: true })).toBeVisible();
      await dialog.getByRole("button", `Retirer ${csvName} de la préparation`, { exact: true }).click();
      await expect(dialog.getByText("Fichier téléversé indisponible dans le dossier.", { exact: true })).toHaveCount(0);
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
      const launch = async (intentKey: string, revision: number, planFileIds: string[] = []) => callServerAction(browser, await serverActionId("relaunchTakeoffAction", actionManifest),
        { projectId: anchor.projectId, planSetId: planSet.id, preparationRevision: revision, intentKey, predecessorJobId: null,
          ...(planFileIds.length ? { planFileIds } : {}) });
      const versionsBefore = await storedVersions(owner, anchor.projectId);
      const insertsBefore = await versionInsertsLogged(owner, anchor.projectId);
      // A confirmed preparation whose plan is no longer connected is refused, and nothing is recorded.
      const refusal = await provider.unavailable(() => launch(randomUUID(), confirmation.revision!));
      expect(refusal).toMatchObject({ status: 200, digest: null, ok: false, errorStatus: 422, errorCode: "AI_PROVIDER" });
      expect(await readOwnedLaunchRequests(anchor.projectId)).toEqual([]);
      expect(await jobs.list()).toEqual([]);
      // The former command on a source version, sent by an old tab: refused before any copy of that version.
      const former = await callServerAction(browser, await serverActionId("launchPreparedTakeoffFromSourceVersionPlanSetAction", actionManifest),
        { projectId: anchor.projectId, planSetId: planSet.id, sourceVersionId: versionId, level: "C", provider: "chatgpt", preparationRevision: confirmation.revision });
      expect(former).toMatchObject({ status: 200, digest: null, ok: false, errorStatus: 409, errorCode: "CONFLICT" });

      const beforeReopenRevision = await preparationRevision();
      const reopened = await openPlanPreparation();
      await expectLaunchWithoutVersion(reopened);
      expect(await preparationProcessing()).toEqual(savedProcessing);
      const preparationRevisionPreserved = await preparationRevision() === beforeReopenRevision;
      await retainPlan(reopened, plan.file_name);
      await validateTakeoffPreparation(reopened);
      await expect(reopened.getByRole("button", LAUNCH_TAKEOFF)).toBeEnabled();
      await reopened.getByRole("button", LAUNCH_TAKEOFF).click();
      await expectLaunchSent({ screen });
      await expect.poll(async () => (await jobs!.list()).map((job) => [job.level, job.estimate_version_id]), { timeout: 45_000 }).toEqual([["C", null]]);
      const [request] = await readOwnedLaunchRequests(anchor.projectId);
      // The same command sent again answers with the same request: neither a second one nor a second analysis.
      const replay = await launch(request!.intent_key, await preparationRevision(), [plan.id]);
      expect(replay).toMatchObject({ status: 200, digest: null, ok: true, errorCode: null });
      const written = await jobs.list();
      const versionsAfter = await storedVersions(owner, anchor.projectId);
      const observed = { proposal, dialog: { reasonShown, launchEnabled },
        requests: (await readOwnedLaunchRequests(anchor.projectId)).length, jobLevels: written.map((job) => job.level),
        preparationRevisionPreserved,
        versionsAdded: versionsAfter.length - versionsBefore.length,
        versionsInserted: (await versionInsertsLogged(owner, anchor.projectId)) - insertsBefore,
        policyUnchanged: samePolicy(await policySnapshot(owner), policy) };
      await recordEvidence(army, "v3c08", { owner, estimate, planSetId: planSet.id, refusal, former, written, observed, savedProcessing,
        replayBoundary: "The reopened preparation launches the detailed ChatGPT analysis; the replayed command answers with the same request." });
      expect(observed).toEqual({
        proposal: { reasonShown: false, launchEnabled: true },
        dialog: { reasonShown: false, launchEnabled: true },
        requests: 1, jobLevels: ["C"], preparationRevisionPreserved: true, versionsAdded: 0, versionsInserted: 0, policyUnchanged: true,
      });
    } finally {
      if (jobs) await jobs.cancel();
    }
}
