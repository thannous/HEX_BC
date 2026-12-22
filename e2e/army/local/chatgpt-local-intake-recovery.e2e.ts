import { activateOwnedPlanDispatch, deactivateOwnedPlanDispatch, readOwnedPlanJobs } from "../takeoff/plan-dispatch-support";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll } from "@e2e-dev/web";
import { hydratingTest as test } from "../critical/hydrated-navigation";
import { LOCAL_RUNTIME_ACTIONS } from "../../../scripts/tester-army/local-runtime-build.mjs";
import { expect } from "e2e";
import { createEstimateViaWizard, recordEvidence } from "../critical/fixtures";
import { hydratedUi, signIn } from "../critical/hydration-support";
import { openPreparationStep, takeoffZone, validateTakeoffPreparation } from "../critical/preparation-support";
import {
  chatGptLocalServer, liveProbePath, localChatGptClient, writeDecisionsControl, writePlanFixture, type ChatGptLiveProbe, type ChatGptLocalServer,
} from "./chatgpt-local-journey-support";
import { createLocalChatGptOwner } from "./chatgpt-server-support";
import { querySql } from "./calculation-gate-support";
import { callServerAction, serverActionId } from "./engine-v3-creators-support";
import { makeOwnedDirector, readOwnedLaunchRequests } from "./automatic-start-support";
import { createIntakePlanActions, DEV_SERVER_WORK, prepareIntakeBrief, validateIntakeDocument } from "./chatgpt-local-intake-support";

// Interrupted dossier launches and explicitly selected plan rereads.
const server = chatGptLocalServer();
let serverState: ChatGptLocalServer;
const { signInAs, planCalls, planReads, forbiddenRequests, startTwoPlanRequest } = createIntakePlanActions(() => serverState);
let localOrigin: string;
let fixtureStore: string | undefined;
let liveProbe: ChatGptLiveProbe | null = null;
let transportLog: string;
let recoverySecret: string;
let decisionsControl: string;
let fixtureEmail: string;
const localClient = () => localChatGptClient(fixtureEmail);
const setDecisionsControl = (input: Parameters<typeof writeDecisionsControl>[1]) => writeDecisionsControl(decisionsControl, input);
/** Writes the owner's temporary ChatGPT profile unless a test of this file already left one. */
async function preparePlanFixture(unsetPreferences = false) {
  if (fixtureStore) return false;
  fixtureStore = await writePlanFixture(fixtureEmail, liveProbe, unsetPreferences);
  return true;
}

beforeAll(async () => {
  serverState = await server.start();
  ({ origin: localOrigin, email: fixtureEmail, liveProbe, transportLog, recoverySecret, decisionsControl } = serverState);
});

afterAll(() => server.stop(fixtureStore));

test("INTRIGHT01 a payer demoted during a classification loses the launch and its two unread pieces wait again", {
  tags: ["critical", "local", "chatgpt", "intake"], session: "army", timeout: 180_000,
}, async ({ app, screen, browser }) => {
  if (liveProbe) throw new Error("This journey requires the fictional transport.");
  const { client, userId: owner } = await localClient();
  const payer = await createLocalChatGptOwner();
  await makeOwnedDirector(owner, payer.userId);
  await querySql(`update public.tenant_memberships set role='admin' where user_id='${payer.userId}' and is_default`);
  const store = await writePlanFixture(payer.email, null, false);
  try {
    await setDecisionsControl({ holdClassification: true });
    await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
    const name = `ARMY-intake-right-${Date.now()}`;
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const { projectId } = await createEstimateViaWizard(ui, { projectName: name, title: name },
      { runPrefix: name, projectName: name, ownedEstimates: [] });
    await ui.app.open(`/dashboard/affaires/${projectId}?view=dossier`);
    const pdf = await readFile(path.resolve("e2e/fixtures/sample-plan.pdf"));
    const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", name);
    await mkdir(directory, { recursive: true });
    const files = ["Plan A.pdf", "Plan B.pdf"].map(file => path.join(directory, file));
    await Promise.all(files.map(file => writeFile(file, Buffer.concat([pdf, Buffer.from(`\n% ${path.basename(file)}\n`)]))));
    await browser.locator('input[type="file"][aria-label="Ajouter des pièces à l\'affaire"]').first().setInputFiles(files);
    // The local dev server may still be compiling the upload routes after file selection.
    // Time the visible update from receipt of both documents, as in INTHOST01.
    await expect.poll(async () => (await client.from("affaire_intake_documents")
      .select("file_name,upload_status,classification_status").eq("project_id", projectId)
      .order("file_name")).data, DEV_SERVER_WORK).toEqual(files.map(file => ({
      file_name: path.basename(file), upload_status: "uploaded", classification_status: "awaiting_launch",
    })));
    await expect(screen.getByText("2 pièces à classer", { exact: true }).first()).toBeVisible();
    await signInAs({ app, screen, browser }, payer.email);
    await ui.app.open(`/dashboard/affaires/${projectId}?view=dossier`);
    const sends = async () => (await readFile(transportLog, "utf8")).split("\n").filter(Boolean)
      .map(line => JSON.parse(line)).filter(entry => entry.provider === "chatgpt-fixture");
    const before = (await sends()).length;
    await screen.getByRole("button", "Classer les pièces", { exact: true }).click();
    await expect.poll(async () => (await sends()).slice(before).map(entry => entry.inputKind), DEV_SERVER_WORK)
      .toEqual(["intake-classification"]);
    await querySql(`update public.tenant_memberships set role='director' where user_id='${payer.userId}' and is_default`);
    await setDecisionsControl({});
    await expect.poll(async () => (await client.from("affaire_intake_uploads").select("status,last_error")
      .eq("project_id", projectId).eq("created_by", payer.userId).single()).data, DEV_SERVER_WORK)
      .toEqual({ status: "failed", last_error: "payer_access_lost" });
    const docs = await client.from("affaire_intake_documents").select("analysis_launch_id,classification_status")
      .eq("project_id", projectId);
    expect(docs.data).toEqual(Array(2).fill({ analysis_launch_id: null, classification_status: "awaiting_launch" }));
    expect((await sends()).slice(before).map(entry => entry.inputKind)).toEqual(["intake-classification"]);
  } finally {
    await setDecisionsControl({});
    await rm(store, { force: true });
  }
});

test("INTHOST01 a signed-out host leaves a launch for its authorised host, and an orphan can be launched again", {
  tags: ["critical", "local", "chatgpt", "intake"], session: "army", timeout: 180_000,
}, async ({ app, screen, browser }) => {
  if (liveProbe || !await preparePlanFixture()) throw new Error("A fictional plan is required.");
  const store = fixtureStore!;
  const selected = await readFile(store, "utf8");
  const signedOut = JSON.stringify({ selectedId: null, profiles: [] });
  const sweep = () => fetch(new URL("/api/internal/workflows/recover", localOrigin), { headers: { authorization: `Bearer ${recoverySecret}` } });
  try {
    await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
    const name = `ARMY-host-recovery-${Date.now()}`;
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const { projectId } = await createEstimateViaWizard(ui, { projectName: name, title: name },
      { runPrefix: name, projectName: name, ownedEstimates: [] });
    const { client } = await localClient();
    await ui.app.open(`/dashboard/affaires/${projectId}?view=dossier`);
    const depositAndReserve = async (firstDeposit: boolean) => {
      if (firstDeposit) {
        await browser.locator('input[type="file"][aria-label="Ajouter des pièces à l\'affaire"]').first()
          .setInputFiles(path.resolve("e2e/fixtures/sample-plan.pdf"));
      } else {
        const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", name);
        await mkdir(directory, { recursive: true });
        const file = path.join(directory, "Plan annexe.pdf");
        const bytes = await readFile(path.resolve("e2e/fixtures/sample-plan.pdf"));
        await writeFile(file, Buffer.concat([bytes, Buffer.from("\n% Plan annexe\n")]));
        await screen.getByRole("button", "Ajouter des pièces", { exact: true }).click();
        await screen.getByRole("dialog", "Ajouter des documents", { exact: true })
          .getByLabel("Ajouter des pièces à l'affaire", { exact: true }).setInputFiles(file);
      }
      await expect.poll(async () => (await client.from("affaire_intake_documents").select("upload_status")
        .eq("project_id", projectId).eq("classification_status", "awaiting_launch").single()).data?.upload_status, DEV_SERVER_WORK).toBe("uploaded");
      // Interrupt immediately after reservation, before Next's after() takes the lot.
      const result = await client.rpc("start_affaire_intake_analysis", { p_project_id: projectId, p_read_scans: true });
      expect(result.data?.[0].outcome).toBe("launched");
      return result.data![0].launch_id;
    };
    const batch = async (id: string) => (await client.from("affaire_intake_uploads").select("status,attempt_count,last_error").eq("id", id).single()).data;
    const first = await depositAndReserve(true);
    // Both filesystem snapshots belong to this same user/tenant on two Macs.
    await writeFile(store, signedOut, { mode: 0o600 });
    await sweep();
    expect(await batch(first)).toMatchObject({ status: "launch_queued", attempt_count: 0 });
    await writeFile(store, selected, { mode: 0o600 });
    await expect.poll(async () => { await sweep(); return (await batch(first))?.status; }, DEV_SERVER_WORK).toBe("ready");
    await ui.app.open(`/dashboard/affaires/${projectId}?view=dossier`);
    const orphan = await depositAndReserve(false);
    await writeFile(store, signedOut, { mode: 0o600 });
    await querySql(`update public.affaire_intake_uploads set next_retry_at=clock_timestamp()-interval '31 minutes' where id='${orphan}'`);
    await expect.poll(async () => { await sweep(); return batch(orphan); }, DEV_SERVER_WORK)
      .toMatchObject({ status: "failed", attempt_count: 0, last_error: "connection_unavailable" });
    const waiting = await client.from("affaire_intake_documents").select("analysis_launch_id,issues")
      .eq("project_id", projectId).eq("classification_status", "awaiting_launch").single();
    expect(waiting.data).toMatchObject({ analysis_launch_id: null, issues: expect.arrayContaining([expect.stringContaining("aucune connexion ChatGPT")]) });
    await ui.app.open(`/dashboard/affaires/${projectId}?view=dossier`);
    await screen.getByRole("button", "Classer les pièces", { exact: true }).click();
    await expect.poll(async () => (await client.from("affaire_intake_uploads").select("status").eq("project_id", projectId)
      .eq("launch_read_scans", false).single()).data?.status, DEV_SERVER_WORK).toMatch(/^(ready|partial_failure)$/);
  } finally {
    await rm(store, { force: true });
    fixtureStore = undefined;
  }
});

test("INTPROFILE01 a second usable profile cannot take or pay for the first profile’s interrupted launch", {
  tags: ["critical", "local", "chatgpt", "intake"], session: "army", timeout: 240_000,
}, async ({ app, screen, browser }) => {
  if (liveProbe || !await preparePlanFixture()) throw new Error("Two fictional profiles are required.");
  const store = fixtureStore!;
  const saved = JSON.parse(await readFile(store, "utf8"));
  const primary = { ...saved.profiles[0], authorizationId: "army-first-grant" };
  const secondary = { ...primary, id: "army-second-profile", authorizationId: "army-second-grant", accessToken: "army-chatgpt-fixture-second" };
  const select = (id: string) => writeFile(store, JSON.stringify({ selectedId: id, profiles: [primary, secondary] }), { mode: 0o600 });
  const transport = async () => (await readFile(transportLog, "utf8")).split("\n").filter(Boolean)
    .map(line => JSON.parse(line)).filter(row => row.provider === "chatgpt-fixture" || row.provider === "decisions-fixture");
  const sends = async () => (await transport()).length;
  const sweep = () => fetch(new URL("/api/internal/workflows/recover", localOrigin), { headers: { authorization: `Bearer ${recoverySecret}` } });
  try {
    await select(primary.id);
    await querySql("insert into private.intake_current_brief_activation(active_from) values(clock_timestamp())");
    await setDecisionsControl({ holdClassification: true });
    await signIn({ app, screen, browser }, localOrigin, fixtureEmail);
    const name = `ARMY-pinned-${Date.now()}`;
    const ui = hydratedUi({ app, screen, browser }, localOrigin);
    const { projectId } = await createEstimateViaWizard(ui, { projectName: name, title: name },
      { runPrefix: name, projectName: name, ownedEstimates: [] });
    const { client } = await localClient();
    await ui.app.open(`/dashboard/affaires/${projectId}?view=dossier`);
    await browser.locator('input[type="file"]').first().setInputFiles(path.resolve("e2e/fixtures/sample-plan.pdf"));
    const before = await sends();
    await screen.getByRole("button", "Classer les pièces", { exact: true }).first().click();
    await expect.poll(sends, DEV_SERVER_WORK).toBe(before + 1);
    const batch = async () => (await client.from("affaire_intake_uploads").select("id,status,attempt_count,last_error")
      .eq("project_id", projectId).eq("launch_read_scans",true).single()).data!;
    const lot = (await batch()).id;
    expect(await querySql(`select (selection#>>'{connection,profileId}') || '/' || (selection#>>'{connection,authorizationId}') from private.affaire_intake_ai_batches where launch_id='${lot}'`))
      .toEqual([`${primary.id}/${primary.authorizationId}`]);
    await select(secondary.id);
    await querySql(`update public.affaire_intake_uploads set processing_lease_expires_at=clock_timestamp()-interval '1 second' where id='${lot}'`);
    await setDecisionsControl({});
    await sweep();
    expect(await batch()).toMatchObject({ attempt_count: 1, status: "launch_processing" });
    expect(await sends()).toBe(before + 1);
    // Withdrawing the cut-over cannot change the payer's original mandate.
    await querySql("delete from private.intake_current_brief_activation where singleton");
    await sweep();
    expect(await batch()).toMatchObject({ attempt_count: 1, status: "launch_processing" });
    expect(await sends()).toBe(before + 1);
    await querySql(`update public.affaire_intake_uploads set processing_lease_expires_at=clock_timestamp()-interval '31 minutes' where id='${lot}'`);
    await expect.poll(async () => { await sweep(); return batch(); }, DEV_SERVER_WORK)
      .toMatchObject({ attempt_count: 1, status: "failed", last_error: "ai_connection_unavailable" });
    expect(await sends()).toBe(before + 1);
    await ui.app.open(`/dashboard/affaires/${projectId}?view=dossier`);
    await expect(screen.getByText("Analyse interrompue. La connexion IA choisie au lancement n’est plus disponible.", { exact: true }).first()).toBeVisible();
    await querySql("insert into private.intake_current_brief_activation(active_from) values(clock_timestamp())");
    // A later deposit cannot erase the explanation for the outstanding launch.
    const late = await browser.evaluate(async project => {
      const form = new FormData();
      form.set("files", new File(["Notice fictive"], "Notice.txt", { type: "text/plain" }));
      const response = await fetch(`/api/affaires/${project}/intake/files`, { method: "POST", body: form });
      if (!response.ok) throw new Error(`Deposit failed: ${response.status}`);
      return (await response.json()).data.files[0].documentId as string;
    }, projectId);
    expect((await callServerAction(browser, await serverActionId("reclassifyAffaireDocument", LOCAL_RUNTIME_ACTIONS), {
      projectId, documentId: late, category: "annexes",
    }))).toMatchObject({ status: 200, digest: null });
    await ui.app.open(`/dashboard/affaires/${projectId}?view=dossier`);
    await expect(screen.getByText("Analyse interrompue. La connexion IA choisie au lancement n’est plus disponible.", { exact: true }).first()).toBeVisible();
    await expect(screen.getByText("1 pièce à classer", { exact: true }).first()).toBeVisible();
    await screen.getByRole("button", "Classer les pièces", { exact: true }).first().click();
    await validateIntakeDocument(screen, "sample-plan.pdf");
    await prepareIntakeBrief(screen);
    await expect.poll(async () => (await client.from("affaire_briefs").select("id").eq("project_id",projectId)).data?.length, DEV_SERVER_WORK).toBe(1);
    await ui.app.open(`/dashboard/affaires/${projectId}?view=dossier`);
    await expect(screen.getByText("Analyse interrompue. La connexion IA choisie au lancement n’est plus disponible.", { exact: true })).toHaveCount(0);
    expect((await transport()).slice(before + 1).map(row => [row.inputKind, row.fixtureProfile])).toEqual([
      ["intake-classification", "second"], ["intake-brief", "second"],
    ]);
    expect(await querySql(`select count(*) from private.affaire_intake_ai_batches s join public.affaire_intake_uploads u on u.id=s.launch_id
      where u.project_id='${projectId}' and s.selection#>>'{connection,profileId}'='army-second-profile'
        and s.selection#>>'{connection,authorizationId}'='army-second-grant'`)).toEqual(["2"]);
  } finally {
    await setDecisionsControl({});
    await querySql("delete from private.intake_current_brief_activation where singleton");
    await rm(store, { force: true });
    fixtureStore = undefined;
  }
});

async function relaunchAfterProviderTimeout({ app, screen, browser }: Parameters<typeof hydratedUi>[0], untickSecond: boolean) {
  const owner = await createLocalChatGptOwner();
  const store = await writePlanFixture(owner.email, null, false);
  await activateOwnedPlanDispatch();
  try {
    const { ui, army, projectId, first, second } = await startTwoPlanRequest({ app, screen, browser }, owner, { timeoutWriting: true });
    await expect.poll(async () => (await readOwnedLaunchRequests(projectId))[0], { timeout: 180_000 }).toMatchObject({
      state: "closed", units_expected: 2, units_failed: 1, units_not_started: 1, manifest_plans: [first.id, second.id],
    });
    const failedJobs = await readOwnedPlanJobs(projectId);
    expect(failedJobs.map((job) => [job.plans, job.error_code])).toEqual([
      [[first.id], "AI_PROVIDER"], [[second.id], "TAKEOFF_USAGE_UNRECORDED"],
    ]);

    // The affaire's zone opens the preparation page; a plan row of the takeoff page still opens the dialog.
    const dialog = screen.getByRole("region", "Préparer le métré", { exact: true });
    const rowDialog = screen.getByRole("dialog", "Relancer ce plan", { exact: true });
    const n01 = dialog.getByRole("listitem", "N01.pdf Échec", { exact: true }).getByRole("combobox", /^Lecture de /);
    const n02 = dialog.getByRole("listitem", "N02.pdf Non lu", { exact: true }).getByRole("combobox", /^Lecture de /);
    const launchLabel = (count: number) => `Relancer ${count} plan${count > 1 ? "s" : ""} avec mon forfait`;
    const launchButton = (count: number) => dialog.getByRole("button", launchLabel(count), { exact: true });
    // The relaunch button lives in the last step, the plans in the first.
    const expectLaunch = async (count: number, enabled: boolean) => {
      if (enabled) await validateTakeoffPreparation(dialog);
      await openPreparationStep(dialog, "Vérifier et lancer");
      await (enabled ? expect(launchButton(count)).toBeEnabled() : expect(launchButton(count)).toBeDisabled());
      await openPreparationStep(dialog, "Mes documents");
    };
    if (untickSecond) {
      await ui.app.open(`/dashboard/affaires/${projectId}/takeoff`);
      const row = screen.getByRole("table", "Plans du métré").getByRole("row").filter({hasText:"N02.pdf"});
      await expect(row).toContainText("N02.pdf", DEV_SERVER_WORK);
      await row.getByRole("button", "Relancer ce plan", { exact: true }).click();
      await expect(rowDialog.getByLabel(/N02.pdf/)).toBeVisible(DEV_SERVER_WORK);
      await expect(rowDialog.getByLabel(/N01.pdf/)).toHaveCount(0);
      await expect(rowDialog.getByRole("button", "Confirmer la lecture", { exact: true })).toBeEnabled();
      await browser.keyboard.press("Escape");
      await expect(rowDialog).toBeHidden(DEV_SERVER_WORK);
      expect(await readOwnedLaunchRequests(projectId)).toHaveLength(1);
    }

    await ui.app.open(`/dashboard/affaires/${projectId}?view=takeoff#metre`);
    await takeoffZone({ screen }).getByRole("button", "Options du métré", { exact: true }).click();
    await openPreparationStep(dialog, "Mes documents");
    await expect(n01).toHaveValue("whole", DEV_SERVER_WORK);
    await expect(n02).toHaveValue("whole");
    const unreadSign = browser.locator('li.takeoff-source:has(select[aria-label="Lecture de N02.pdf"]) [data-slot="state-sign"]');
    await expect(unreadSign).toHaveAttribute("data-kind", "manual");
    await expect(screen.getByText("Brief confirmé.", { exact: true })).toBeHidden();
    await expectLaunch(2, true);
    const screenshots: string[] = [];
    if (untickSecond) {
      await n02.selectOption({ value: "excluded" });
      await expect(unreadSign).toHaveAttribute("data-kind", "manual");
      await n01.selectOption({ value: "excluded" });
      await expect(dialog.getByText("Retenez au moins un plan à relancer.", { exact: true })).toBeVisible();
      await expectLaunch(0, false);
      await n01.selectOption({ value: "whole" });
      await expect(n01).toHaveValue("whole");
      await expect(n02).toHaveValue("excluded");
      await expectLaunch(1, true);
    } else {
      for (const width of [1440, 390]) {
        await browser.setViewport({ width, height: 844 });
        await expect(unreadSign).toHaveAttribute("data-kind", "manual");
        await expect(n01).toBeEnabled();
        // Either PDF can be listed first. Check that the first reading control can be
        // reached before scrolling and that the frame fits on the screen.
        await expect.poll(() => browser.evaluate(() => {
          const frame = document.getElementById("affaire-takeoff-preparation-title")?.closest("section");
          if (!frame) return false;
          const bounds = frame.getBoundingClientRect();
          const first = frame.querySelector('li.takeoff-source .plan-reading select');
          const box = first?.getBoundingClientRect();
          return !!box && document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === first
            && document.documentElement.scrollWidth <= document.documentElement.clientWidth
            && bounds.left >= 0 && bounds.right <= window.innerWidth && frame.scrollWidth <= frame.clientWidth;
        })).toBe(true);
        if (width === 390) await browser.evaluate(() => {
          document.querySelector("li.takeoff-source")?.scrollIntoView({ block: "center", behavior: "instant" });
          return null;
        });
        screenshots.push(await app.screenshot(`relance-plans-${width}`));
      }
    }

    const selected = untickSecond ? [first.id] : [first.id, second.id];
    const readsBefore = await planReads();
    await setDecisionsControl({ holdPlanReading: true });
    await openPreparationStep(dialog, "Vérifier et lancer");
    await launchButton(selected.length).click();
    await expect(screen.getByText("Analyse transmise au traitement", { exact: true }).first()).toBeVisible(DEV_SERVER_WORK);
    await ui.app.open(`/dashboard/affaires/${projectId}/takeoff`);
    const coverage = screen.getByRole("table", "Plans du métré");
    const planRow = (name: string) => coverage.getByRole("row").filter({hasText:name});
    // The fixture holds the first read. The second plan must still be waiting for its own turn.
    await expect(planRow("N01.pdf")).toContainText("Identification et mesure IA", DEV_SERVER_WORK);
    if (!untickSecond) await expect(planRow("N02.pdf")).toContainText("En file d’attente", DEV_SERVER_WORK);
    await expect.poll(planReads, DEV_SERVER_WORK).toBe(readsBefore + 1);
    await setDecisionsControl({});
    await expect.poll(async () => (await readOwnedLaunchRequests(projectId))[1], { timeout: 180_000 }).toMatchObject({
      state: "closed", outcome: "success", payer_id: owner.userId, units_expected: selected.length, manifest_plans: selected,
    });
    await expect(planRow("N01.pdf")).toContainText("Analysé le", DEV_SERVER_WORK);
    if (!untickSecond) await expect(planRow("N02.pdf")).toContainText("Analysé le", DEV_SERVER_WORK);
    const requests = await readOwnedLaunchRequests(projectId);
    const jobs = (await readOwnedPlanJobs(projectId)).filter((job) => job.launch_request_id === requests[1].id);
    expect(jobs.map((job) => [job.plans, job.status])).toEqual(selected.map((id) => [[id], "completed"]));
    expect(await planReads() - readsBefore).toBe(selected.length);
    expect(await forbiddenRequests()).toBe(0);
    if (untickSecond) {
      await screen.getByRole("table", "Plans du métré").getByRole("row").filter({hasText:"N02.pdf"})
        .getByRole("button", "Relancer ce plan", { exact: true }).click();
      await expect(rowDialog.getByLabel(/N02.pdf/)).toBeVisible(DEV_SERVER_WORK);
      await rowDialog.getByRole("button", "Confirmer la lecture", { exact: true }).click();
      await expect.poll(async () => (await readOwnedLaunchRequests(projectId))[2], DEV_SERVER_WORK)
        .toMatchObject({ outcome: "success", manifest_plans: [second.id] });
      expect((await planCalls()).slice(readsBefore).map(call => call.planChoice)).toEqual(["N01", "N02"]);
    }
    await recordEvidence(army, untickSecond ? "RELANCE02-selection-reduite" : "RELANCE01-deux-plans", {
      projectId, requests, failedJobs, jobs, screenshots, reads: selected.length,
      boundary: "Fictional PDFs, owned backend and simulated ChatGPT transport.",
    });
  } finally {
    await setDecisionsControl({});
    await browser.clearCookies({ domain: new URL(localOrigin).hostname });
    await deactivateOwnedPlanDispatch();
    await rm(store, { force: true });
  }
}

if (!existsSync(liveProbePath)) test("RELANCE01 a failed and an unstarted plan are both checked and read on the clicker's subscription", {
  tags: ["critical", "local", "chatgpt", "intake", "premetre"], session: "army", trace: "off", timeout: 360_000,
}, ({ app, screen, browser }) => relaunchAfterProviderTimeout({ app, screen, browser }, false));

if (!existsSync(liveProbePath)) test("RELANCE02 a plan row checks just its own plan and the affaire relaunch reads only what remains checked", {
  tags: ["critical", "local", "chatgpt", "intake", "premetre"], session: "army", trace: "off", timeout: 360_000,
}, ({ app, screen, browser }) => relaunchAfterProviderTimeout({ app, screen, browser }, true));

if (!existsSync(liveProbePath)) test("RELANCE03 stopping a request offers its interrupted and unstarted plans and reads the checked plan", {
  tags: ["critical", "local", "chatgpt", "intake", "premetre"], session: "army", trace: "off", timeout: 360_000,
}, async ({ app, screen, browser }) => {
  const owner = await createLocalChatGptOwner();
  const store = await writePlanFixture(owner.email, null, false);
  await activateOwnedPlanDispatch();
  try {
    const { ui, projectId, first, second, readsBefore } = await startTwoPlanRequest({ app, screen, browser }, owner, { holdPlanReading: true });
    await expect.poll(async () => (await readOwnedPlanJobs(projectId)).map((job) => [job.plans, job.status]), DEV_SERVER_WORK)
      .toEqual([[[first.id], "processing"], [[second.id], "pending"]]);
    await expect.poll(planReads, DEV_SERVER_WORK).toBe(readsBefore + 1);
    const [request] = await readOwnedLaunchRequests(projectId);
    expect(await querySql(`select outcome from public.stop_takeoff_launch_request(
      (select tenant_id from public.estimate_projects where id = '${projectId}'),
      '${projectId}', '${owner.userId}', '${request.id}');`)).toContain("stopped");
    await setDecisionsControl({});
    await expect.poll(async () => (await readOwnedPlanJobs(projectId)).map((job) => job.status), DEV_SERVER_WORK)
      .toEqual(["canceled", "canceled"]);

    await ui.app.open(`/dashboard/affaires/${projectId}?view=takeoff#metre`);
    await takeoffZone({ screen }).getByRole("button", "Options du métré", { exact: true }).click();
    const dialog = screen.getByRole("region", "Préparer le métré", { exact: true });
    await openPreparationStep(dialog, "Mes documents");
    const interrupted = dialog.getByRole("listitem", /N01\.pdf.*Échec/).getByRole("combobox", /^Lecture de /);
    const unstarted = dialog.getByRole("listitem", /N02\.pdf.*Non lu/).getByRole("combobox", /^Lecture de /);
    await expect(unstarted).toHaveValue("whole", DEV_SERVER_WORK);
    await expect(interrupted).toHaveValue("whole");
    await expect(dialog).toContainText("Arrêté avant le démarrage");
    await expect(dialog).toContainText("Lecture arrêtée");
    await interrupted.selectOption({ value: "excluded" });
    await validateTakeoffPreparation(dialog);
    await dialog.getByRole("button", "Relancer 1 plan avec mon forfait", { exact: true }).click();
    await expect.poll(async () => (await readOwnedLaunchRequests(projectId))[1], DEV_SERVER_WORK)
      .toMatchObject({ state: "closed", outcome: "success", manifest_plans: [second.id] });
    expect(await planReads() - readsBefore).toBe(2);
  } finally {
    await setDecisionsControl({});
    await browser.clearCookies({ domain: new URL(localOrigin).hostname });
    await deactivateOwnedPlanDispatch();
    await rm(store, { force: true });
  }
});
