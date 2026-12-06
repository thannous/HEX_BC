import { reviewBriefSections } from "../critical/brief-review-support";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { expect } from "e2e";
import { z } from "zod";

import type { AffaireIntakeWorkspace } from "@/lib/affaires/intake-workspace-server";
import { confirmTakeoffPreparationForLaunch, type TakeoffPreparation } from "@/lib/takeoff/preparation";
import { apiRequest } from "../critical/fixtures";
import { hydratedUi, signIn, waitForHydration } from "../critical/hydration-support";
import { openPreparationStep } from "../critical/preparation-support";
import { readOwnedIntakeLaunchDiagnostics, readOwnedPayerNoticeBasis } from "./automatic-start-support";
import { querySql } from "./calculation-gate-support";
import { callServerAction, serverActionId } from "./engine-v3-creators-support";
import { localChatGptClient, type ChatGptLocalServer } from "./chatgpt-local-journey-support";

// These requests share the CI runner with the other worker and the built application.
export const DEV_SERVER_WORK = { timeout: 60_000 };
export const PAYER_NOTICE = "Une fois les plans prêts, le métré utilisera votre forfait ChatGPT et les réglages de Mon profil.";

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

/** The server-action manifest of a ChatGPT local server's Next workspace. */
export const chatGptActionManifest = (server: Pick<ChatGptLocalServer, "workspace">) =>
  `.build/tester-army/next-${server.workspace.id}/dev/server/server-reference-manifest.json`;

/**
 * Saves the dossier's preparation confirmed, without launching it, for a brief confirmed afterwards. The page confirms
 * its preparation only at its launch: the journey opens « Paramètres du métré », changes the objective there and back,
 * each change saved, so that the page saves the preparation it shows, then confirms that saved preparation as the launch would and saves
 * it through the member's own save action. Returns the saved revision.
 */
export async function saveDossierTakeoffFraming(ui: ReturnType<typeof hydratedUi>, manifest: string) {
  const nav = ui.screen.getByRole("navigation", "Navigation de l'affaire", { exact: true });
  await nav.getByRole("link", "Métrés", { exact: true }).click(DEV_SERVER_WORK);
  const parameters = ui.screen.getByRole("link", "Paramètres du métré", { exact: true });
  await parameters.click(DEV_SERVER_WORK);
  const preparation = ui.screen.getByRole("region", "Préparer le métré", { exact: true });
  await expect(preparation.getByRole("navigation", "Étapes de préparation du métré", { exact: true })).toBeVisible(DEV_SERVER_WORK);
  await openPreparationStep(preparation, "Ce que je veux mesurer");
  // Each change is saved before the next: a draft brought back to what was saved is not saved again.
  const saveState = ui.browser.locator("[data-save-state]");
  await preparation.getByRole("radio", /^Choisir les mesures/).check();
  await expect(saveState).toHaveAttribute("data-save-state", "saved", DEV_SERVER_WORK);
  await preparation.getByRole("radio", /^Tout mesurer/).check();
  await expect(saveState).not.toHaveAttribute("data-save-state", "saved");
  await expect(saveState).toHaveAttribute("data-save-state", "saved", DEV_SERVER_WORK);
  const projectId = z.uuid().parse(new URL(await ui.browser.url()).pathname.split("/")[3]);
  const [row] = await querySql(`select json_build_object('revision', revision, 'draft', draft) from public.takeoff_preparations where project_id='${projectId}'`);
  const saved = JSON.parse(row ?? "null") as { revision: number; draft: TakeoffPreparation } | null;
  if (!saved) throw new Error("The page did not save the dossier's preparation.");
  const draft = confirmTakeoffPreparationForLaunch(saved.draft, saved.draft.sources.filter((source) => source.active).map((source) => source.document_id));
  const result = await callServerAction(ui.browser, await serverActionId("saveTakeoffPreparationAction", manifest),
    { projectId, draft, expectedRevision: saved.revision });
  expect(result).toMatchObject({ ok: true });
  await nav.getByRole("link", "Dossier", { exact: true }).click();
  return saved.revision + 1;
}

type IntakeReadiness = Pick<AffaireIntakeWorkspace, "launchRunning" | "briefDraft" | "pendingUploadIds">;
type DossierAnalysisOptions = {
  launchRunning?: boolean;
  onRead?: (workspace: IntakeReadiness) => Promise<void>;
};

export function createIntakePlanActions(getServer: () => Pick<ChatGptLocalServer, "origin" | "transportLog" | "workspace">) {
  /** Signs `email` in on this file's server, after leaving any session this browser context holds there. */
  async function signInAs(ui: Parameters<typeof signIn>[0], email: string) {
    await ui.browser.clearCookies({ domain: new URL(getServer().origin).hostname });
    await signIn(ui, getServer().origin, email);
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
    await prepareIntakeBrief(ui.screen);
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
    const confirm = ui.screen.getByRole("button", "Confirmer le brief", { exact: true });
    await ui.app.open(`/dashboard/affaires/${projectId}#brief`);
    await ui.browser.reload();
    await waitForHydration(ui.browser);
    await expect(confirm).toBeVisible(DEV_SERVER_WORK);
    if (prepareTakeoff && launchState === "closed") {
      await saveDossierTakeoffFraming(ui, chatGptActionManifest(getServer()));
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

  return { signInAs, uploadDossierPlan, waitForDossierAnalysis, openBriefConfirmation, planCalls, planReads, forbiddenRequests };
}

export async function waitForIntakeLaunchToClose(client: Awaited<ReturnType<typeof localChatGptClient>>["client"], projectId: string) {
  await expect.poll(async () => {
    const { data, error } = await client.from("affaire_intake_uploads").select("id")
      .eq("project_id", projectId).in("status", ["launch_queued", "launch_processing"]);
    if (error) throw error;
    return data.length;
  }, DEV_SERVER_WORK).toBe(0);
}
