import { activateOwnedPlanDispatch, deactivateOwnedPlanDispatch } from "../takeoff/plan-dispatch-support";
import { readFile, rm } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll } from "@e2e-dev/web";
import { hydratingTest as test } from "../critical/hydrated-navigation";
import { LOCAL_RUNTIME_ACTIONS } from "../../../scripts/tester-army/local-runtime-build.mjs";
import { expect } from "e2e";
import { reviewedSections } from "../critical/brief-review-support";
import { apiRequest } from "../critical/fixtures";
import { openPreparationStep, takeoffZone, validateTakeoffPreparation } from "../critical/preparation-support";
import {
  chatGptLocalServer, liveProbePath, writeDecisionsControl, writePlanFixture, type ChatGptLocalServer,
} from "./chatgpt-local-journey-support";
import { createLocalChatGptOwner } from "./chatgpt-server-support";
import { querySql } from "./calculation-gate-support";
import { callServerAction, serverActionId } from "./engine-v3-creators-support";
import { readOwnedBrief, readOwnedLaunchRequests } from "./automatic-start-support";
import { createIntakePlanActions, DEV_SERVER_WORK } from "./chatgpt-local-intake-support";

// Plans already read, or replaced since: reading them again is a deliberate choice, never a default.
const server = chatGptLocalServer();
let serverState: ChatGptLocalServer;
const { waitForDossierAnalysis, planCalls, planReads, startTwoPlanRequest } = createIntakePlanActions(() => serverState);
let localOrigin: string;
const setDecisionsControl = (input: Parameters<typeof writeDecisionsControl>[1]) => writeDecisionsControl(serverState.decisionsControl, input);

beforeAll(async () => {
  serverState = await server.start();
  localOrigin = serverState.origin;
});

afterAll(() => server.stop());

for (const throughTwin of [false, true]) {
if (!existsSync(liveProbePath)) test(throughTwin
  ? "RELANCE06 a successful reading through identical bytes clears the default and permits an explicit reread"
  : "RELANCE04 a stale default is cleared before paying again and a deliberate reread can proceed", {
  tags: ["critical", "local", "chatgpt", "intake", "premetre"], session: "army", trace: "off", timeout: 360_000,
}, async ({ app, screen, browser }) => {
  const owner = await createLocalChatGptOwner();
  const store = await writePlanFixture(owner.email, null, false);
  await activateOwnedPlanDispatch();
  try {
    const { ui, projectId, first } = await startTwoPlanRequest({ app, screen, browser }, owner, { timeoutWriting: true });
    await expect.poll(async () => (await readOwnedLaunchRequests(projectId))[0], DEV_SERVER_WORK)
      .toMatchObject({ state: "closed", units_failed: 1, units_not_started: 1 });
    await setDecisionsControl({});
    const readsBefore = await planReads();
    let twin: { id: string; setId: string } | null = null;
    if (throughTwin) {
      const created = await apiRequest<{ data: { plan_set: { id: string; tenant_id: string } } }>(browser, "POST",
        "/api/takeoff/plan-sets", { project_id: projectId, name: "Copies de lecture" });
      expect(created.status).toBe(201);
      const set = created.body.data.plan_set;
      const id = randomUUID();
      const name = "Copie-N01.pdf";
      const filePath = `${set.tenant_id}/${set.id}/${id}/${name}`;
      const bytes = await readFile(path.resolve(".e2e/army/critical/artifacts/fixtures", projectId, "N01.pdf"));
      expect((await owner.client.from("plan_files").insert({ id, tenant_id: set.tenant_id, plan_set_id: set.id,
        file_name: name, file_path: filePath, file_type: "application/pdf", file_size_bytes: bytes.length })).error).toBeNull();
      expect((await owner.client.storage.from("plan-files").upload(filePath, bytes, { contentType: "application/pdf" })).error).toBeNull();
      twin = { id, setId: set.id };
      // Even an identical copy changes the plan inventory. Confirm the updated brief without starting another reading.
      await ui.app.open(`/dashboard/affaires/${projectId}?view=dossier`);
      await screen.getByRole("button", "Actualiser le brief", { exact: true }).click(DEV_SERVER_WORK);
      await waitForDossierAnalysis(ui, projectId);
      const confirmed = await callServerAction(browser, await serverActionId("confirmAffaireBrief", LOCAL_RUNTIME_ACTIONS),
        { reviewedSections, projectId, expectedUpdatedAt: (await readOwnedBrief(projectId))!.updated_at, payerNotice: null, plans: [] });
      expect(confirmed).toMatchObject({ status: 200, ok: true });
      expect(await readOwnedLaunchRequests(projectId)).toHaveLength(1);
      expect(await planReads()).toBe(readsBefore);
    }
    const openRelaunch = async () => {
      await ui.app.open(`/dashboard/affaires/${projectId}?view=takeoff#metre`);
      await takeoffZone({ screen }).getByRole("button", "Options du métré", { exact: true }).click();
      await openPreparationStep(screen.getByRole("region", "Préparer le métré", { exact: true }), "Mes documents");
      await expect(screen.getByRole("region", "Préparer le métré", { exact: true }).getByRole("listitem", "N01.pdf Échec", { exact: true }).getByRole("combobox", /^Lecture de /))
        .toHaveValue("whole", DEV_SERVER_WORK);
      await screen.getByRole("region", "Préparer le métré", { exact: true }).getByRole("listitem", "N02.pdf Non lu", { exact: true }).getByRole("combobox", /^Lecture de /).selectOption({ value: "excluded" });
    };
    const dialog = screen.getByRole("region", "Préparer le métré", { exact: true });
    const launch = dialog.getByRole("button", "Relancer 1 plan avec mon forfait", { exact: true });
    await openRelaunch();
    await validateTakeoffPreparation(dialog);
    // Keep an already validated revision in the first tab. After the other tab launches, changing this draft
    // would correctly conflict with that newer revision before the stale selection can be refreshed.
    await expect(browser.locator("[data-save-state]")).toHaveAttribute("data-save-state", "saved", DEV_SERVER_WORK);
    const firstTab = browser.tabs().find((tab) => tab.isActive())!;
    const other = await browser.newTab();
    try {
      await other.activate();
      await openRelaunch();
      if (twin) {
        await dialog.getByLabel("Jeu de plans à analyser", { exact: true }).selectOption({ value: twin.setId });
        await dialog.getByRole("listitem", /Copie-N01\.pdf.*Non lu/).getByRole("combobox", /^Lecture de /).selectOption({ value: "whole" }, DEV_SERVER_WORK);
      }
      await validateTakeoffPreparation(dialog);
      await launch.click();
      await expect.poll(async () => (await readOwnedLaunchRequests(projectId))[1], DEV_SERVER_WORK)
        .toMatchObject({ state: "closed", outcome: "success", manifest_plans: [twin?.id ?? first.id] });
      await firstTab.activate();
      await openPreparationStep(dialog, "Mes documents");
      await expect(dialog.getByRole("listitem", "N01.pdf Échec", { exact: true }).getByRole("combobox", /^Lecture de /)).toHaveValue("whole");
      await openPreparationStep(dialog, "Vérifier et lancer");
      await launch.click();
      await expect(dialog).toContainText("La sélection a été actualisée", DEV_SERVER_WORK);
      await openPreparationStep(dialog, "Mes documents");
      const read = dialog.getByRole("listitem", twin ? /N01\.pdf Lu.*Copie-N01\.pdf/ : "N01.pdf Lu", { exact: true }).getByRole("combobox", /^Lecture de /);
      await expect(read).toBeVisible(DEV_SERVER_WORK);
      await expect(read).toHaveValue("excluded");
      expect(await readOwnedLaunchRequests(projectId)).toHaveLength(2);
      expect(await planReads() - readsBefore).toBe(1);

      await read.selectOption({ value: "whole" });
      await validateTakeoffPreparation(dialog);
      await launch.click();
      await expect.poll(async () => (await readOwnedLaunchRequests(projectId))[2], DEV_SERVER_WORK)
        .toMatchObject({ state: "closed", outcome: "success", manifest_plans: [first.id] });
      expect((await planCalls()).slice(readsBefore).map(call => call.planChoice)).toEqual(["N01", "N01"]);
    } finally {
      await other.close();
    }
  } finally {
    await setDecisionsControl({});
    await browser.clearCookies({ domain: new URL(localOrigin).hostname });
    await deactivateOwnedPlanDispatch();
    await rm(store, { force: true });
  }
});

}

if (!existsSync(liveProbePath)) test("RELANCE05 a new document generation disables the old copy before another reading", {
  tags: ["critical", "local", "chatgpt", "intake", "premetre"], session: "army", trace: "off", timeout: 360_000,
}, async ({ app, screen, browser }) => {
  const owner = await createLocalChatGptOwner();
  const store = await writePlanFixture(owner.email, null, false);
  await activateOwnedPlanDispatch();
  try {
    const { ui, projectId, first, second } = await startTwoPlanRequest({ app, screen, browser }, owner, { timeoutWriting: true });
    await expect.poll(async () => (await readOwnedLaunchRequests(projectId))[0], DEV_SERVER_WORK)
      .toMatchObject({ state: "closed", units_failed: 1, units_not_started: 1 });
    await setDecisionsControl({});
    const readsBefore = await planReads();
    await ui.app.open(`/dashboard/affaires/${projectId}?view=takeoff#metre`);
    await takeoffZone({ screen }).getByRole("button", "Options du métré", { exact: true }).click();
    const dialog = screen.getByRole("region", "Préparer le métré", { exact: true });
    await openPreparationStep(dialog, "Mes documents");
    const oldPlan = dialog.getByRole("combobox", /^Lecture de .*N01\.pdf/);
    await expect(oldPlan).toHaveValue("whole", DEV_SERVER_WORK);

    // Simulate the interval before synchronization has replaced the old plan file and its bytes.
    const changed = await querySql(`update public.affaire_intake_documents
      set classified_at = clock_timestamp()
      where project_id = '${projectId}' and id = (
        select (metadata ->> 'intake_document_id')::uuid from public.plan_files where id = '${first.id}'
      ) returning case when plan_copy_generation::text is distinct from (
        select metadata ->> 'intake_generation' from public.plan_files where id = '${first.id}'
      ) then 'generation changed' else 'generation unchanged' end;`);
    expect(changed).toContain("generation changed");
    await validateTakeoffPreparation(dialog);
    await dialog.getByRole("button", "Relancer 2 plans avec mon forfait", { exact: true }).click();
    await expect(dialog.getByText(/La sélection a été actualisée/)).toBeVisible(DEV_SERVER_WORK);
    await openPreparationStep(dialog, "Mes documents");
    const stalePlan = dialog.getByRole("listitem", /N01\.pdf.*Copie de travail manquante/).getByRole("combobox", /^Lecture de /);
    await expect(stalePlan).toBeDisabled(DEV_SERVER_WORK);
    await expect(stalePlan).toHaveValue("excluded");
    expect(await readOwnedLaunchRequests(projectId)).toHaveLength(1);
    expect(await planReads()).toBe(readsBefore);

    await validateTakeoffPreparation(dialog);
    const launch = dialog.getByRole("button", "Relancer 1 plan avec mon forfait", { exact: true });
    await expect(launch).toBeEnabled();
    await launch.click();
    await expect.poll(async () => (await readOwnedLaunchRequests(projectId))[1], DEV_SERVER_WORK)
      .toMatchObject({ state: "closed", outcome: "success", manifest_plans: [second.id] });
    expect(await planReads() - readsBefore).toBe(1);
  } finally {
    await setDecisionsControl({});
    await browser.clearCookies({ domain: new URL(localOrigin).hostname });
    await deactivateOwnedPlanDispatch();
    await rm(store, { force: true });
  }
});
