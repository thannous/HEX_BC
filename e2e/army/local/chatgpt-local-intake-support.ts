import { reviewBriefSections } from "../critical/brief-review-support";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { PDFDocument, PDFName } from "pdf-lib";
import { expect } from "e2e";
import { z } from "zod";

import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import { apiRequest, createEstimateViaWizard } from "../critical/fixtures";
import { hydratedUi, signIn, waitForHydration } from "../critical/hydration-support";
import { openPreparationStep, validateTakeoffPreparation } from "../critical/preparation-support";
import { ownedPlanChoices, readOwnedBrief, readOwnedIntakeLaunchDiagnostics, readOwnedPayerNoticeBasis } from "./automatic-start-support";
import type { createLocalChatGptOwner } from "./chatgpt-server-support";
import { querySql } from "./calculation-gate-support";
import { localChatGptClient, writeDecisionsControl, type ChatGptLocalServer } from "./chatgpt-local-journey-support";

// These requests share the CI runner with the other worker and the built application.
export const DEV_SERVER_WORK = { timeout: 60_000 };
export const PAYER_NOTICE = "Forfait ChatGPT · army-plan-model · Effort par défaut";

export async function validateIntakeDocument(screen: ReturnType<typeof hydratedUi>["screen"], name: string, category?: string) {
  const table = screen.getByRole("table", "Documents reçus", { exact: true });
  if (category) await table.getByRole("combobox", `Catégorie de ${name}`, { exact: true }).selectOption({ value: category });
  await table.getByRole("button", `Valider la classification de ${name}`, { exact: true }).click(DEV_SERVER_WORK);
}

export async function prepareIntakeBrief(screen: ReturnType<typeof hydratedUi>["screen"]) {
  await screen.getByRole("button", /^(Préparer|Actualiser) le brief$/).click(DEV_SERVER_WORK);
}

// The brief's choice is strict (briefTakeoffChoiceSchema): « Tout mesurer », as on main. A list of measures with lengths or
// surfaces would need a measurement basis that the brief's framing does not carry.
export const DEFAULT_BRIEF_FRAMING = { choice: { objective: "measure_all" }, preparationRevision: null } as const;

/** Saves the member's confirmed preparation for a later brief confirmation. */
export async function saveDossierTakeoffFraming(ui: ReturnType<typeof hydratedUi>) {
  const nav = ui.screen.getByRole("navigation", "Navigation de l'affaire", { exact: true });
  await nav.getByRole("link", "Métrés", { exact: true }).click(DEV_SERVER_WORK);
  const parameters = ui.screen.getByRole("link", "Paramètres du métré", { exact: true });
  await parameters.click(DEV_SERVER_WORK);
  const preparation = ui.screen.getByRole("region", "Préparer le métré", { exact: true });
  await expect(preparation.getByRole("navigation", "Étapes de préparation du métré", { exact: true })).toBeVisible(DEV_SERVER_WORK);
  await validateTakeoffPreparation(preparation);
  const saveState = ui.browser.locator("[data-save-state]");
  await expect(saveState).toHaveAttribute("data-save-state", "saved", DEV_SERVER_WORK);
  const projectId = z.uuid().parse(new URL(await ui.browser.url()).pathname.split("/")[3]);
  const [row] = await querySql(`select revision from public.takeoff_preparations where project_id='${projectId}'`);
  const revision = z.coerce.number().int().positive().parse(row);
  await nav.getByRole("link", "Dossier", { exact: true }).click();
  return revision;
}

type IntakeReadiness = Pick<AffaireIntakeWorkspace, "launchRunning" | "briefDraft" | "pendingUploadIds">;
type DossierAnalysisOptions = {
  launchRunning?: boolean;
  onRead?: (workspace: IntakeReadiness) => Promise<void>;
};

export function createIntakePlanActions(getServer: () => Pick<ChatGptLocalServer, "origin" | "transportLog" | "workspace" | "decisionsControl">) {
  /** Signs `email` in on this file's server, after leaving any session this browser context holds there. */
  async function signInAs(ui: Parameters<typeof signIn>[0], email: string) {
    const { origin } = getServer();
    // An open dossier can refresh after the session is cleared. Its redirect to /login then
    // cancels the next member's navigation (AUTO02). Leave the page while it still has its session.
    await ui.app.open("about:blank");
    await ui.browser.clearCookies({ domain: new URL(origin).hostname });
    await signIn(ui, origin, email);
  }
  async function uploadDossierPlan(ui: ReturnType<typeof hydratedUi>, projectId: string, name: string, email: string,
    dossier: "empty" | "opened" = "empty", until: "classified" | "classifying" = "classified",
    /** Runs on the page once it is open, before the plan is added. */
    onOpened?: () => Promise<void>, pdfBytes?: Uint8Array, beforePrepare?: () => Promise<void>) {
    const { client } = await localChatGptClient(email);
    const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", projectId);
    await mkdir(directory, { recursive: true });
    const file = path.join(directory, name);
    // Bytes of its own for each plan (a comment after the end of the PDF): the dossier refuses a second identical copy.
    await writeFile(file, pdfBytes ?? Buffer.concat([await readFile(path.resolve("e2e/fixtures/sample-plan.pdf")), Buffer.from(`\n% ${name}\n`)]));
    if (dossier === "empty") {
      // An affaire without a dossier offers its drop surface on the page.
      await ui.app.open(`/dashboard/affaires/${projectId}`);
      await onOpened?.();
      await ui.browser.locator('input[type="file"][aria-label="Ajouter des pièces à l\'affaire"]').first().setInputFiles(file);
    } else {
      // A dossier already opened adds its pieces from « Ajouter des pièces ».
      await ui.app.open(`/dashboard/affaires/${projectId}?view=dossier`);
      await ui.screen.getByRole("button", "Ajouter des pièces", { exact: true }).click();
      await ui.screen.getByRole("dialog", "Ajouter des documents", { exact: true })
        .getByLabel("Ajouter des pièces à l'affaire", { exact: true }).setInputFiles(file);
    }
    await expect.poll(async () => (await client.from("affaire_intake_documents").select("upload_status")
      .eq("project_id", projectId).eq("file_name", name).single()).data?.upload_status, DEV_SERVER_WORK).toBe("uploaded");
    // Continue through the workbench so the open page receives the new dossier state itself.
    if (dossier === "empty") {
      await ui.screen.getByRole("navigation", "Navigation de l'affaire", { exact: true })
        .getByRole("link", "Dossier", { exact: true }).click(DEV_SERVER_WORK);
    } else {
      // The deposit closes « Ajouter des documents » itself; while it leaves, the drawer under it holds two « Fermer ».
      await expect(ui.screen.getByRole("dialog", "Ajouter des documents", { exact: true })).toBeHidden(DEV_SERVER_WORK);
      const drawer = ui.screen.getByRole("dialog", "Documents du dossier", { exact: true });
      if (await drawer.isVisible()) await drawer.getByRole("button", "Fermer", { exact: true }).click(DEV_SERVER_WORK);
      if (!(await ui.screen.getByRole("button", "Classer les pièces", { exact: true }).isVisible())) {
        await ui.browser.reload();
        await waitForHydration(ui.browser);
      }
    }
    await ui.screen.getByRole("button", "Classer les pièces", { exact: true }).click(DEV_SERVER_WORK);
    await expect.poll(async () => {
      const { data } = await client.from("affaire_intake_documents").select("file_name,classification_status,document_kind").eq("project_id", projectId);
      return (data ?? []).some((doc) => doc.file_name === name && (until === "classifying"
        ? ["queued", "processing"].includes(doc.classification_status)
        : doc.classification_status === "classified" && doc.document_kind === "plans"));
    }, DEV_SERVER_WORK).toBe(true);
    if (until === "classifying") return;
    await waitForIntakeLaunchToClose(client, projectId);
    await validateIntakeDocument(ui.screen, name);
    await beforePrepare?.();
    const publishedAt = async () => (await client.from("affaire_briefs").select("last_generated_at")
      .eq("project_id", projectId).maybeSingle()).data?.last_generated_at ?? null;
    const previous = await publishedAt();
    await prepareIntakeBrief(ui.screen);
    // The click returns before the launch is admitted: until then an opened dossier still reads « à confirmer » and idle
    // with its previous brief, and an edit started on that one is refused once the new one is published (AUTO13).
    if (dossier === "opened") await expect.poll(publishedAt, DEV_SERVER_WORK).not.toBe(previous);
  }
  /** Wait at the same dossier read the page uses. Publication can precede closure. */
  async function waitForDossierAnalysis(ui: ReturnType<typeof hydratedUi>, projectId: string,
    { launchRunning = false, onRead }: DossierAnalysisOptions = {}) {
    let observed: { status: number; launchRunning: boolean | null; brief: string | null } | undefined;
    try {
      await expect.poll(async () => {
        const response = await apiRequest<{ data?: { workspace: IntakeReadiness } }>(
          ui.browser, "GET", `/api/affaires/${projectId}/intake`);
        const workspace = response.body?.data?.workspace;
        observed = { status: response.status, launchRunning: workspace?.launchRunning ?? null,
          brief: workspace?.briefDraft?.status ?? null };
        if (workspace) await onRead?.(workspace);
        return observed;
      }, DEV_SERVER_WORK).toEqual({ status: 200, launchRunning, brief: "a_confirmer" });
    } catch (cause) {
      const launches = await readOwnedIntakeLaunchDiagnostics(projectId).catch(() => "unavailable");
      throw new Error(`Dossier ${projectId} did not reach brief confirmation readiness (launchRunning=${launchRunning}). ` +
        `Last dossier API state: ${JSON.stringify(observed ?? null)}. Intake worker launches: ${JSON.stringify(launches)}.`, { cause });
    }
  }
  /**
   * Opens the brief of the affaire for `memberId` on a page the server rendered once what its payer notice depends on is
   * stored, with (`notice`) or without the automatic start. The server reads the notice once, when it renders the page,
   * and only for a brief to confirm; the hub's own reads of the dossier then bring the brief over that render without it.
   * The page the upload opened was rendered before the brief existed, and opening its address again only moves to the
   * fragment: its button showed the brief those reads brought, with a dialog that had no notice (CI run 44999469481,
   * AUTO03 then AUTO01). The page is therefore loaded again after the stored state is read. The hub opens the brief's
   * section from the address once hydrated, and `next dev` hydrates only after the `load` a reload waits for.
   */
  async function openBriefConfirmation(ui: ReturnType<typeof hydratedUi>, projectId: string, memberId: string, notice: boolean,
    launchState: "closed" | "running" = "closed", prepareTakeoff = notice) {
    await waitForDossierAnalysis(ui, projectId, { launchRunning: launchState === "running" });
    await expect.poll(() => readOwnedPayerNoticeBasis(projectId, memberId), DEV_SERVER_WORK)
      .toEqual({ brief: "a_confirmer", active: notice, payer: true });
    const confirm = ui.screen.getByRole("region", "Brief affaire", { exact: true }).getByRole("button", "Préparer le métré", { exact: true });
    await ui.app.open(`/dashboard/affaires/${projectId}#brief`);
    await ui.browser.reload();
    await waitForHydration(ui.browser);
    await expect(confirm).toBeVisible(DEV_SERVER_WORK);
    if (prepareTakeoff && launchState === "closed") {
      await saveDossierTakeoffFraming(ui);
      await ui.app.open(`/dashboard/affaires/${projectId}#brief`);
      await expect(confirm).toBeVisible(DEV_SERVER_WORK);
    }
    await reviewBriefSections(ui.screen);
    return confirm;
  }
  const planCalls = async () => (await readFile(getServer().transportLog, "utf8")).trim().split("\n").filter(Boolean).map(line => JSON.parse(line))
    .filter(entry => entry.provider === "chatgpt-fixture" && entry.inputKind === "pdf");
  const planReads = async () => (await planCalls()).length;
  const forbiddenRequests = async () => (await readFile(getServer().transportLog, "utf8")).trim().split("\n").filter(Boolean).map(line => JSON.parse(line))
    .filter(entry => entry.provider === "forbidden").length;

  /** An affaire whose confirmed takeoff has asked for two fictional plans, N01 then N02, under the given provider control. */
  async function startTwoPlanRequest({ app, screen, browser }: Parameters<typeof hydratedUi>[0],
    owner: Awaited<ReturnType<typeof createLocalChatGptOwner>>, control: Parameters<typeof writeDecisionsControl>[1]) {
    await signInAs({ app, screen, browser }, owner.email);
    const prefix = `ARMY-relaunch-${Date.now()}`;
    const army = { runPrefix: prefix, projectName: prefix, ownedEstimates: [] };
    const ui = hydratedUi({ app, screen, browser }, getServer().origin);
    const { projectId } = await createEstimateViaWizard(ui, { projectName: prefix, title: "Relance de plans fictifs" }, army);
    const markedPlan = async (marker: string) => {
      const pdf = await PDFDocument.load(await readFile("e2e/fixtures/sample-plan.pdf"));
      pdf.getPage(0).node.set(PDFName.of("ArmyPlanChoice"), PDFName.of(marker));
      return pdf.save();
    };
    await uploadDossierPlan(ui, projectId, "N01.pdf", owner.email, "empty", "classified", undefined, await markedPlan("N01"));
    await waitForDossierAnalysis(ui, projectId);
    await uploadDossierPlan(ui, projectId, "N02.pdf", owner.email, "opened", "classified", undefined, await markedPlan("N02"));
    await expect.poll(async () => (await readOwnedBrief(projectId))?.status, DEV_SERVER_WORK).toBe("a_confirmer");
    await expect.poll(async () => (await ownedPlanChoices(projectId)).length, DEV_SERVER_WORK).toBe(2);
    const [first, second] = await ownedPlanChoices(projectId);
    expect(first && second).toBeTruthy();
    await (await openBriefConfirmation(ui, projectId, owner.userId, true)).click();
    const brief = screen.getByRole("region", "Préparer le métré", { exact: true });
    await openPreparationStep(brief, "Mes documents");
    await brief.getByRole("combobox", /^Lecture de .*N01\.pdf/).selectOption({ value: "whole" });
    await brief.getByRole("combobox", /^Lecture de .*N02\.pdf/).selectOption({ value: "whole" });
    const readsBefore = await planReads();
    await writeDecisionsControl(getServer().decisionsControl, control);
    await validateTakeoffPreparation(brief);
    await brief.getByRole("button", "Lancer le métré", { exact: true }).click();
    return { ui, army, projectId, first, second, readsBefore };
  }

  return { signInAs, uploadDossierPlan, waitForDossierAnalysis, openBriefConfirmation, planCalls, planReads, forbiddenRequests, startTwoPlanRequest };
}

export async function waitForIntakeLaunchToClose(client: Awaited<ReturnType<typeof localChatGptClient>>["client"], projectId: string) {
  await expect.poll(async () => {
    const { data, error } = await client.from("affaire_intake_uploads").select("id")
      .eq("project_id", projectId).in("status", ["launch_queued", "launch_processing"]);
    if (error) throw error;
    return data.length;
  }, DEV_SERVER_WORK).toBe(0);
}
