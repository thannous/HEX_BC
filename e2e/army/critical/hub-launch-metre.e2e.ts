import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect } from "e2e";
import { PDFDocument } from "pdf-lib";

import type { TakeoffPreparation } from "../../../src/lib/takeoff/preparation";

import { localClient } from "../takeoff/native-ui";
import { prepareEstimate } from "../local/estimate-prerequisite";
import { buildVectorPlanPdf, CALIBRATION_DIMENSIONS, calibrationDimensionEnd, VECTOR_PLAN } from "../takeoff/vector-plan-fixture";
import { armyTest, createEstimateViaWizard, createLineViaApi, recordEvidence, type ArmyState } from "./fixtures";
import { createPlanSet, ownedTakeoffJobs, requireLocalPlansBackend, uploadSamplePlan } from "./plans-support";
import { expectLaunchWithoutVersion, fillTakeoffPreparation, NO_VERSION, RECAP_CONFIRMATION, openAdvancedSettings, openPreparationStep, openScopeFilters, openStepContent, openTakeoffPreparation, retainPlan, saveTakeoffPreparation, validateTakeoffPreparation } from "./preparation-support";

type Ui = Parameters<typeof createEstimateViaWizard>[0] & { army: ArmyState };
type PreparationRow = {
  revision: number;
  draft: TakeoffPreparation;
  confirmed_at: string | null;
  confirmed_snapshot: { preparation_revision: number; preparation: TakeoffPreparation } | null;
};
const options = { session: "army", trace: "off" as const, tags: ["critical", "local", "hub-launch", "premetre"], timeout: 180_000 };

async function setup(ui: Ui, caseId: string, fixturePath?: string) {
  requireLocalPlansBackend();
  if (process.env.E2E_ARMY_BLOCK_WORKERS !== "1") throw new Error("Premetre requires the campaign's worker-blocking server guard.");
  const create = caseId === "HUB01" ? createEstimateViaWizard : prepareEstimate;
  const estimate = await create(ui, { projectName: `${ui.army.runPrefix}-${caseId}`, title: "Préparation du métré" }, ui.army);
  await createLineViaApi(ui.browser, estimate.versionId, `${ui.army.runPrefix}-BASE`);
  const planSet = await createPlanSet(ui, ui.army, estimate, `${ui.army.runPrefix} plans`);
  const file = await uploadSamplePlan(ui, ui.army, planSet, fixturePath);
  await ui.app.open(`/dashboard/affaires/${estimate.projectId}?view=estimate#metre`);
  await expect(ui.screen.getByRole("heading", "Ajoutez le dossier de consultation", { exact: true })).toHaveCount(0);
  // One access to the takeoff's options, in its zone; no competing « Préparer le métré » on the affaire.
  await expect(ui.screen.getByRole("button", "Options du métré", { exact: true })).toHaveCount(1);
  await expect(ui.screen.getByRole("button", "Préparer le métré", { exact: true })).toHaveCount(0);
  const dialog = await openTakeoffPreparation(ui);
  const { client } = await localClient();
  const read = async () => {
    const result = await client.from("takeoff_preparations").select("revision,draft,confirmed_at,confirmed_snapshot").eq("project_id", estimate.projectId).single();
    if (result.error) throw new Error(`Owned preparation read failed: ${result.error.code}`);
    return result.data as PreparationRow;
  };
  return { estimate, planSet, file, dialog, client, read, jobs: ownedTakeoffJobs(ui.browser, estimate) };
}

armyTest("HUB01 retained PDF counting preparation persists exclusions and blocks without a local plan", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { estimate, planSet, file, read, jobs } = await setup(ui, "HUB01");
  try {
    let dialog = await fillTakeoffPreparation(ui, { sources: [file.file_name], confirm: false });
    const launch = dialog.getByRole("button", "Lancer le métré", { exact: true });
    await expect(launch).toBeDisabled();
    await openPreparationStep(dialog, "Mes documents");
    await dialog.getByRole("heading", "Plans à lire", { exact: true }).scrollIntoView();
    const documentsScreenshot = await ui.app.screenshot("HUB01-preparation-plans");
    await openAdvancedSettings(dialog);
    await dialog.getByText(NO_VERSION).scrollIntoView();
    const questionsScreenshot = await ui.app.screenshot("HUB01-preparation-advanced");
    await launch.scrollIntoView();
    const summaryScreenshot = await ui.app.screenshot("HUB01-preparation-launch");
    await saveTakeoffPreparation(ui);
    const saved = await read();
    expect(saved.draft).toMatchObject({ objective: "count", objective_confirmed: false,
      scope: { levels: ["R+1"], zones: ["Zone 1"], exclusions: ["RDC", "Zone 2"], confirmed: false },
      conventions: { unit: "u", measurement_basis: "documented", calibration: null },
      destination: { estimate_version_id: null } });
    expect(saved.draft.sources.filter((source) => source.active).map((source) => source.kind)).toEqual(["plan"]);
    expect(saved.confirmed_at).toBeNull();
    expect(saved.confirmed_snapshot).toBeNull();
    expect(await jobs.list()).toEqual([]);

    await ui.browser.reload();
    dialog = await openTakeoffPreparation(ui);
    await retainPlan(dialog, file.file_name);
    await openPreparationStep(dialog, "Ce que je veux mesurer");
    await expect(dialog.getByRole("radio", /^Choisir les mesures/)).toBeChecked();
    await expect(dialog.getByRole("checkbox", { name: "Compter les équipements", exact: true })).toBeChecked();
    await openScopeFilters(dialog);
    await expect(dialog.getByLabel("Exclusions", { exact: true })).toHaveValue("RDC, Zone 2");
    await expectLaunchWithoutVersion(dialog);
    await dialog.getByRole("button", /^Réglages IA /).click();
    await expect(dialog.getByRole("region", "Réglages IA", { exact: true }).getByRole("link", /Mon profil/)).toBeVisible();
    const launchRecap = dialog.getByRole("region", "Ce que vous lancez", { exact: true });
    await expect(launchRecap).toContainText("Comptages");
    await expect(launchRecap).toContainText("Plomberie · R+1 · Zone 1 · Vannes repérées, sauf RDC · Zone 2");
    await validateTakeoffPreparation(dialog);
    await dialog.getByRole("button", "Lancer le métré", { exact: true }).click();
    await expect(dialog.getByText(/forfait ChatGPT.*local/i).first()).toBeVisible();
    expect(await jobs.list()).toEqual([]);
    await recordEvidence(ui.army, "HUB01-preparation", { estimate, planSetId: planSet.id, file, saved, noJobCreated: true,
      screenshots: [documentsScreenshot, questionsScreenshot, summaryScreenshot],
      boundary: "Real manual preparation and persistence; a launch without the local plan is refused. LOCAL02 covers the successful snapshot and launch." });
  } finally {
    await recordEvidence(ui.army, "HUB01-fixture", { estimate, planSetId: planSet.id, fileId: file.id, jobs: await jobs.list() });
  }
});

armyTest("PRE06 long inclusions and exclusions remain readable and survive a reload", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { estimate, file, read, jobs } = await setup(ui, "PRE06");
  const inclusions = "Compter les appareils WC du schéma TYPE H\nSanitaire R+1 Femme sur la page 1";
  const exclusions = "Ne pas compter l'implantation centrale\nExclure les autres schémas et les accessoires";
  let dialog = await fillTakeoffPreparation(ui, { sources: [file.file_name], inclusions, exclusions });
  await saveTakeoffPreparation(ui);
  const before = await read();
  expect(before.draft.scope.inclusions).toEqual([inclusions]);
  expect(before.draft.scope.exclusions).toEqual([exclusions]);
  await ui.browser.reload();
  dialog = await openTakeoffPreparation(ui);
  await openScopeFilters(dialog);
  await expect(dialog.getByLabel("Éléments à relever", { exact: true })).toHaveValue(inclusions);
  await expect(dialog.getByLabel("Exclusions", { exact: true })).toHaveValue(exclusions);
  const desktopScreenshot = await ui.app.screenshot("PRE06-long-scope-desktop");
  await ui.browser.setViewport({ width: 390, height: 844 });
  await dialog.getByLabel("Éléments à relever", { exact: true }).click();
  await expect(dialog.getByLabel("Éléments à relever", { exact: true })).toHaveValue(inclusions);
  await expect(dialog.getByLabel("Exclusions", { exact: true })).toHaveValue(exclusions);
  const mobileScreenshot = await ui.app.screenshot("PRE06-long-scope-mobile");
  await ui.browser.setViewport({ width: 1280, height: 800 });
  expect(await jobs.list()).toEqual([]);
  await recordEvidence(ui.army, "PRE06-long-scope", { estimate, before, desktopScreenshot, mobileScreenshot,
    boundary: "Fictional long scope, persisted without launching or applying an estimate." });
});

armyTest("PRE05 dossier defaults stay unsaved, retain no plan and require the recap's one confirmation before launch", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { estimate, file, jobs, dialog, client } = await setup(ui, "PRE05");
  const stored = async () => {
    const result = await client.from("takeoff_preparations").select("revision,draft").eq("project_id", estimate.projectId).maybeSingle();
    if (result.error) throw new Error(`Owned preparation read failed: ${result.error.code}`);
    return result.data;
  };
  const navigation = dialog.getByRole("navigation", "Étapes de préparation du métré", { exact: true });
  const compact = dialog.getByRole("button", "Détailler les postes et mesures", { exact: true });
  await expect(navigation.getByRole("button")).toHaveCount(await compact.isVisible() ? 2 : 3);
  await expect(navigation.getByRole("button", /Plans et périmètre$/)).toHaveAttribute("aria-current", "step");
  await app.screenshot("PRE05-synthese");
  // The member says which plans to read: none is retained for them.
  const reading = dialog.getByRole("combobox", `Lecture de ${file.file_name}`, { exact: true });
  await expect(reading).toHaveValue("excluded");
  await expect(dialog.getByRole("button", "Retenez au moins un plan à lire.", { exact: true })).toBeVisible();
  expect(await stored()).toBeNull();
  await retainPlan(dialog, file.file_name);
  // Only the confirmation is left: it is the last step's, so no earlier step waits for it.
  for (const title of await compact.isVisible() ? ["Plans et périmètre"] : ["Plans et périmètre", "Postes et mesures"]) {
    await expect(navigation.getByRole("button", new RegExp(`${title}$`))).not.toContainText("À compléter");
  }
  await openPreparationStep(dialog, "Vérifier et lancer");
  await expect(dialog.getByRole("region", "Ce que vous lancez", { exact: true })).toContainText("Tout mesurer");
  await expect(dialog.getByRole("button", /^Réglages IA /)).toBeVisible();
  await expect(dialog.getByRole("heading", /^À finaliser/)).toHaveCount(0);
  await expect(dialog.getByLabel("Source IA", { exact: true })).toHaveCount(0);
  await expect(dialog.getByText("1 plan · Tout mesurer", { exact: true })).toHaveCount(0);
  const launch = dialog.getByRole("button", "Lancer le métré", { exact: true });
  await expect(launch).toBeDisabled();
  await expect(dialog.getByRole("radio", "Standard", { exact: true })).toHaveCount(0);
  await expect(dialog.getByLabel("Fournisseur IA", { exact: true })).toHaveCount(0);
  await openPreparationStep(dialog, "Mes documents");
  await expect(reading).toHaveValue("whole");
  await openPreparationStep(dialog, "Ce que je veux mesurer");
  await expect(dialog.getByRole("radio", /^Tout mesurer/)).toBeChecked();
  await saveTakeoffPreparation(ui);
  const before = await stored();
  await ui.browser.reload();
  const reopened = await openTakeoffPreparation(ui);
  await openPreparationStep(reopened, "Ce que je veux mesurer");
  await expect(reopened.getByRole("radio", /^Tout mesurer/)).toBeChecked();
  expect(await stored()).toEqual(before);
  await retainPlan(reopened, file.file_name);
  await saveTakeoffPreparation(ui);
  const kept = await stored();
  await openPreparationStep(reopened, "Vérifier et lancer");
  const recap = reopened.getByRole("region", "Ce que vous lancez", { exact: true });
  await expect(recap).toContainText("Tout mesurer");
  await expect(recap).toContainText("Tous les ouvrages des plans retenus");
  const plansRow = recap.getByRole("button", /^Plans 1 plan/);
  const measuresRow = recap.getByRole("button", /^Quantités /);
  await expect(plansRow).toHaveAttribute("aria-expanded", "false");
  await plansRow.click();
  // The recap leads to the only editable register. Opening a summary must not mount a second selector.
  await expect(recap.getByRole("button", `Modifier le plan ${file.file_name}`, { exact: true })).toBeVisible();
  await expect(recap.getByRole("combobox", `Lecture de ${file.file_name}`, { exact: true })).toHaveCount(0);
  await expect(measuresRow).toHaveAttribute("aria-expanded", "false");
  await recap.getByRole("button", "Tout déplier", { exact: true }).click();
  await expect(measuresRow).toHaveAttribute("aria-expanded", "true");
  await recap.getByRole("button", "Tout replier", { exact: true }).click();
  await expect(plansRow).toHaveAttribute("aria-expanded", "false");
  expect(await stored()).toEqual(kept);
  await plansRow.click();
  await recap.getByRole("button", `Modifier le plan ${file.file_name}`, { exact: true }).click();
  await expect(reopened.getByRole("button", /Plans et périmètre$/)).toHaveAttribute("aria-current", "step");
  await expect(reopened.getByRole("combobox", `Lecture de ${file.file_name}`, { exact: true })).toHaveValue("whole");
  await openPreparationStep(reopened, "Vérifier et lancer");
  await plansRow.click();
  await expect(plansRow).toHaveAttribute("aria-expanded", "false");
  await expect(plansRow).toContainText("1 plan");
  expect(await stored()).toEqual(kept);
  await expect(launch).toBeDisabled();
  await validateTakeoffPreparation(reopened);
  await expect(launch).toBeEnabled();
  // Unticked, the recap holds the launch again.
  await reopened.getByLabel(RECAP_CONFIRMATION, { exact: true }).uncheck();
  await expect(launch).toBeDisabled();
  await validateTakeoffPreparation(reopened);
  await expect(launch).toBeEnabled();
  expect(await jobs.list()).toEqual([]);
  await recordEvidence(ui.army, "PRE05-dossier-defaults", { estimate, stored: before, screenshot: await ui.app.screenshot("PRE05-dossier-defaults") });
});

armyTest("PRE07 opening the disclosures sends nothing the save or the assistance would wait for", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { estimate, file, read, jobs } = await setup(ui, "PRE07");
  const serverActions = /\/dashboard\/affaires\//;
  const held: string[] = [];
  const forwarded: Promise<void>[] = [];
  let holding = false;
  let waitingForSave = false;
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => { release = resolve; });
  await ui.browser.route(serverActions, async (route) => {
    const action = Object.entries(route.request.headers).find(([name]) => name.toLowerCase() === "next-action")?.[1];
    // An autosave is the person's own write (its arguments carry the draft): it goes through.
    const save = route.request.postData?.includes('"draft":') ?? false;
    if (waitingForSave && action && save && route.request.postData?.includes("Bouclage ECS")) {
      waitingForSave = false;
      holding = false;
    }
    if (!holding || route.request.method !== "POST" || !action || save) return route.fallback();
    held.push(route.request.postData?.slice(0, 80) ?? "");
    // The campaign's own route (restrictCriticalBrowser) still decides once the request is released.
    const handed = released.then(() => route.fallback());
    forwarded.push(handed);
    await handed;
  });
  try {
    // Selecting the plans and saving the initial scope both need their own list.
    const dialog = await fillTakeoffPreparation(ui, { sources: [file.file_name] });
    await saveTakeoffPreparation(ui);
    const saved = await read();
    expect(saved.draft.scope.exclusions).toEqual(["RDC", "Zone 2"]);
    expect(saved.draft.processing).toEqual({ level: "C", provider: "chatgpt" });
    holding = true;
    // Moving between the steps and closing and opening their disclosures sends nothing. The assistance sits in
    // the preparation below the fields, whichever step is open.
    await dialog.getByText("Ouvrir l’assistant", { exact: true }).click();
    const assistance = dialog.getByRole("region", "Assistance au cadrage", { exact: true })
      .getByLabel("Consigne pour le métré", { exact: true });
    await expect(assistance).toBeVisible();
    const quantities = openStepContent(dialog, "Vérifier et lancer").getByRole("button", /^Quantités /);
    for (const expanded of ["true", "false"]) {
      await quantities.click();
      await expect(quantities).toHaveAttribute("aria-expanded", expanded);
    }
    await openScopeFilters(dialog);
    await dialog.getByText("Filtres, zones et exclusions", { exact: true }).click();
    await expect(dialog.getByLabel("Lots", { exact: true })).toBeHidden();
    await dialog.getByText("Filtres, zones et exclusions", { exact: true }).click();
    await openAdvancedSettings(dialog);
    await expect(assistance).toBeVisible();
    holding = false;
    await dialog.getByRole("button", "Proposer un cadrage", { exact: true }).click();
    await expect(dialog.getByText(/IA non configurée sur cette instance/).first()).toBeVisible();
    expect(held).toEqual([]);
    expect((await read()).draft).toEqual(saved.draft);
    expect(await jobs.list()).toEqual([]);
    // A draft scope must not put a read ahead of its own save (#1747). The final saved scope can read again.
    await openScopeFilters(dialog);
    const exclusions = dialog.getByLabel("Exclusions", { exact: true });
    holding = true;
    waitingForSave = true;
    await exclusions.fill("Bouclage ECS");
    await expect(exclusions).toHaveValue("Bouclage ECS");
    expect(held).toEqual([]);
    await saveTakeoffPreparation(ui);
    expect(waitingForSave).toBe(false);
    expect(held).toEqual([]);
    expect((await read()).draft.scope.exclusions).toEqual(["Bouclage ECS"]);
    await recordEvidence(ui.army, "PRE07-steps-send-no-request", { estimate, savedRevision: saved.revision, heldStepRequests: held.length, assistanceVisibleInPreparation: true,
      screenshot: await ui.app.screenshot("PRE07-scope-assistance"),
      boundary: "Server Actions sent while the disclosures were opened are held in the browser; the save and the assistance answer without them." });
  } finally {
    release();
    await Promise.allSettled(forwarded);
    await ui.browser.unroute(serverActions);
  }
});

armyTest("PRE01 geometry requires a usable measurement basis; without a DPGF the comparison is a reservation, not a block", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const pdf = await PDFDocument.load(await buildVectorPlanPdf({ printedScale: false, calibrationDimensions: true }));
  const [secondPage] = await pdf.copyPages(pdf, [0]);
  pdf.addPage(secondPage);
  const bytes = await pdf.save();
  const dir = await mkdtemp(join(tmpdir(), "army-calibration-plan-"));
  const fixture = join(dir, "calibration.pdf");
  const { estimate, file, read, jobs } = await (async () => {
    try {
      await writeFile(fixture, bytes);
      return await setup(ui, "PRE01", fixture);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  })();
  let dialog = await fillTakeoffPreparation(ui, { sources: [file.file_name], objective: "measure_length", unit: "m" });
  const launch = dialog.getByRole("button", "Lancer le métré", { exact: true });
  const missing = dialog.getByRole("list", "Pour lancer le métré", { exact: true });
  // The launch button lives in the last step; what it still waits for stays beside every step.
  const expectLaunch = async (enabled: boolean, back: "Ce que je veux mesurer" | "Vérifier et lancer" = "Ce que je veux mesurer") => {
    if (enabled) await validateTakeoffPreparation(dialog);
    await openPreparationStep(dialog, "Vérifier et lancer");
    await (enabled ? expect(launch).toBeEnabled() : expect(launch).toBeDisabled());
    await openPreparationStep(dialog, back);
  };
  await openAdvancedSettings(dialog, "Mes documents");
  await dialog.getByRole("button", `Choisir les pages de ${file.file_name}`, { exact: true }).click();
  const pages = dialog.getByLabel(`Pages de ${file.file_name}`, { exact: true });
  await pages.fill("1, 2");
  await openPreparationStep(dialog, "Ce que je veux mesurer");
  await dialog.getByRole("button", "Vérifier · " + file.file_name + " · page 2", { exact: true }).click();
  const preview = screen.getByRole("dialog", "Vérifier l’échelle du plan", { exact: true });
  await preview.getByRole("button", "Cote connue", { exact: true }).click();
  const secondCanvas = preview.getByRole("button", "Plan de calibration, page 2", { exact: true });
  await expect(secondCanvas).toBeEnabled({ timeout: 30_000 });
  const wheel = await browser.evaluate(() => {
    const sheet = document.querySelector<HTMLElement>('[aria-label="Plan de calibration, page 2"]');
    if (!sheet) throw new Error("The measurement plan is not rendered.");
    const rect = sheet.getBoundingClientRect();
    const options = { bubbles: true, cancelable: true, deltaY: -120, clientX: rect.left + rect.width / 2, clientY: rect.top + 100 };
    return { width: rect.width, unmodified: sheet.dispatchEvent(new WheelEvent("wheel", options)),
      modified: sheet.dispatchEvent(new WheelEvent("wheel", { ...options, ctrlKey: true })) };
  });
  expect(wheel.unmodified).toBe(true);
  expect(wheel.modified).toBe(false);
  await expect.poll(() => browser.evaluate(() => document.querySelector('[aria-label="Plan de calibration, page 2"]')?.getBoundingClientRect().width ?? 0))
    .toBeGreaterThan(wheel.width);
  await preview.getByRole("button", "Ajuster à la largeur", { exact: true }).click();
  const enlarge = preview.getByRole("button", "Agrandir le plan de calibration", { exact: true });
  for (let step = 0; step < 4; step++) await enlarge.click();
  await expect(enlarge).toBeDisabled();
  await preview.getByRole("button", "Ajuster à la largeur", { exact: true }).click();
  await expect(secondCanvas).toBeEnabled({ timeout: 30_000 });
  const scaleInput = preview.getByLabel("Échelle indiquée sur le plan (facultatif)", { exact: true });
  await scaleInput.fill("50");
  await secondCanvas.press("Enter");
  await secondCanvas.press("Shift+ArrowRight");
  await secondCanvas.press("Enter");
  await expect(preview.getByText("3,528 mm sur la feuille", { exact: true })).toBeVisible();
  await expect(preview.getByText("0,176 m à 1/50", { exact: true })).toBeVisible();
  await scaleInput.fill("100");
  await expect(preview.getByText("0,353 m à 1/100", { exact: true })).toBeVisible();
  const secondPoint = preview.getByRole("button", "Point 2", { exact: true });
  await secondPoint.scrollIntoView();
  const drag = await browser.evaluate(() => {
    const sheet = document.querySelector('[aria-label="Plan de calibration, page 2"]')?.getBoundingClientRect();
    const point = document.querySelector('[aria-label="Point 2"]')?.getBoundingClientRect();
    if (!sheet || !point) throw new Error("The measurement point is not rendered.");
    return { x: point.left + point.width / 2, y: point.top + point.height / 2, width: sheet.width };
  });
  await browser.mouse.move(drag.x, drag.y);
  await browser.mouse.down();
  await browser.mouse.move(drag.x + 10 * drag.width / VECTOR_PLAN.pageSize[0], drag.y);
  await browser.mouse.up();
  await expect(preview.getByText(/^0,(69\d|70\d|71\d) m à 1\/100$/)).toBeVisible();
  await preview.getByRole("button", "Supprimer ce point", { exact: true }).click();
  await expect(secondPoint).toHaveCount(0);
  await expect(preview.getByRole("button", "Point 1", { exact: true })).toBeVisible();
  await expect(preview.getByText("Pointez la fin de la première cote.", { exact: true })).toBeVisible();
  await secondCanvas.press("Shift+ArrowRight");
  await secondCanvas.press("Enter");
  await expect(preview.getByText("0,353 m à 1/100", { exact: true })).toBeVisible();
  await scaleInput.fill("");
  await expect(preview.getByRole("button", "Utiliser cette cote", { exact: true })).toHaveCount(0);
  await expect(secondCanvas).toBeVisible();
  await preview.getByLabel("Longueur réelle de la référence", { exact: true }).fill("1");
  await expect(preview.getByText(/^Échelle calculée à partir du pointage/)).toBeVisible();
  await expect(preview.getByRole("button", "Appliquer la calibration", { exact: true })).toHaveCount(0);
  // The check retains a sheet's ratio only once the cote agrees with the ratio typed from the plan.
  await expect(preview.getByRole("button", "Retenir cette échelle", { exact: true })).toBeDisabled();
  await preview.getByRole("button", "Retour à la préparation", { exact: true }).click();
  await openAdvancedSettings(dialog, "Mes documents");
  await expect(pages).toHaveValue("1, 2");

  // The plan's scale shows next to the chosen length; a calibration left incomplete blocks the launch.
  await pages.fill("1");
  await openPreparationStep(dialog, "Ce que je veux mesurer");
  await expect(dialog.getByRole("group", "Échelles des plans", { exact: true })).toBeVisible();
  const method = () => dialog.getByRole("button", /^Méthode de mesure/);
  await method().click();
  const basis = () => dialog.getByLabel("Base de mesure", { exact: true });
  await expect(basis()).toHaveValue("documentary_evidence");
  await basis().selectOption({ value: "calibrated" });
  await expect(missing.getByRole("button", "Renseignez une référence et une distance de calibration strictement positives.", { exact: true })).toBeVisible();
  await expectLaunch(false);
  await dialog.getByText("Saisir une référence déjà mesurée", { exact: true }).click();
  await dialog.getByLabel("Plan de calibration", { exact: true }).selectOption({ value: file.id });
  await dialog.getByLabel("Page de calibration", { exact: true }).fill("1");
  await dialog.getByLabel("Longueur de référence", { exact: true }).fill("4.8768");
  await dialog.getByLabel("Unité de la référence", { exact: true }).selectOption({ value: "m" });
  await dialog.getByLabel("Unité de portée sur le plan", { exact: true }).selectOption({ value: "paper_mm" });
  await dialog.getByLabel("Portée mesurée sur le plan (mm à 100 %)", { exact: true }).fill("97.536");
  await saveTakeoffPreparation(ui);
  const primaryCalibration = (await read()).draft.conventions.calibration;
  expect(primaryCalibration).toEqual({ document_id: file.id, page: 1, reference_length: 4.8768, reference_unit: "m",
    measured_span: 97.536, measured_span_unit: "paper_mm" });
  const start = () => dialog.getByRole("button", /^(Vérifier|Retenue) · .* · page 1$/);
  const scale = screen.getByRole("dialog", "Vérifier l’échelle du plan", { exact: true });
  await start().click();
  await scale.getByRole("button", "Cote connue", { exact: true }).click();
  const canvas = scale.getByRole("button", "Plan de calibration, page 1", { exact: true });
  await expect(canvas).toBeEnabled({ timeout: 30_000 });
  await scale.getByRole("button", "Agrandir le plan de calibration", { exact: true }).click();
  await expect(canvas).toBeEnabled({ timeout: 30_000 });
  const [reference] = CALIBRATION_DIMENSIONS;
  for (const [index, x] of [reference.x, calibrationDimensionEnd(reference)].entries()) {
    await expect(scale.getByText(index === 0 ? "Pointez le début de la première cote." : "Pointez la fin de la première cote.",
      { exact: true })).toBeVisible();
    await browser.evaluate(({ x, y, width, height }) => {
      const target = document.querySelector<HTMLElement>('[aria-label="Plan de calibration, page 1"]');
      if (!target) throw new Error("The calibration plan is not rendered.");
      const rect = target.getBoundingClientRect();
      target.dispatchEvent(new PointerEvent("click", { bubbles: true, detail: 1,
        clientX: Math.round(rect.left + x * rect.width / width), clientY: Math.round(rect.top + y * rect.height / height) }));
      return null;
    }, { x, y: reference.y, width: VECTOR_PLAN.pageSize[0], height: VECTOR_PLAN.pageSize[1] });
  }
  await expect(scale.getByRole("button", "Utiliser cette cote", { exact: true })).toHaveCount(0);
  await scale.getByLabel("Longueur réelle de la référence", { exact: true }).fill("4.8768");
  await scale.getByLabel("Échelle indiquée sur le plan (facultatif)", { exact: true }).fill("");
  await scale.getByRole("button", "Appliquer la calibration", { exact: true }).click();
  await expect(dialog.getByRole("button", "Retenue · " + file.file_name + " · page 1", { exact: true })).toBeVisible();
  await saveTakeoffPreparation(ui);
  const anchoredCalibration = (await read()).draft.conventions.calibration;
  expect(anchoredCalibration).toMatchObject({ document_id: file.id, page: 1, reference_length: 4.8768, reference_unit: "m",
    measured_span_unit: "pdf_points", reference_line: { source_sha256: createHash("sha256").update(bytes).digest("hex") } });
  const [from, to] = anchoredCalibration?.reference_line?.points ?? [];
  expect(from?.x).toBeCloseTo(reference.x, 0);
  expect(from?.y).toBeCloseTo(reference.y, 0);
  expect(to?.x).toBeCloseTo(calibrationDimensionEnd(reference), 0);
  expect(to?.y).toBeCloseTo(reference.y, 0);
  expect(anchoredCalibration?.measured_span).toBeCloseTo(calibrationDimensionEnd(reference) - reference.x, 0);
  await browser.reload();
  dialog = await openTakeoffPreparation(ui);
  await retainPlan(dialog, file.file_name);
  await openPreparationStep(dialog, "Ce que je veux mesurer");
  await expect(dialog.getByRole("button", "Retenue · " + file.file_name + " · page 1", { exact: true })).toBeVisible();
  await start().click();
  await scale.getByRole("button", "Reprendre le pointage", { exact: true }).click();
  await expect(scale.getByText("Pointez le début de la première cote.", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(scale.getByRole("button", "Utiliser cette cote", { exact: true })).toHaveCount(0);
  await scale.getByRole("button", "Retour à la préparation", { exact: true }).click();
  await expectLaunch(true);
  if (!(await basis().isVisible())) await method().click();
  await basis().selectOption({ value: "dimensioned" });
  await expectLaunch(true);
  const count = dialog.getByRole("checkbox", { name: "Compter les équipements", exact: true });
  await count.check();
  const measures = dialog.getByRole("group", "Mesures à relever", { exact: true });
  await expect(measures.getByText("À vérifier un par un", { exact: true })).toBeVisible();
  await expect(measures.getByText("Derrière relecture", { exact: true })).toHaveCount(2);
  await expect(measures).not.toContainText("%");
  const objectiveQualifications = await measures.textContent();
  await openPreparationStep(dialog, "Vérifier et lancer");
  await expect(dialog.getByRole("region", "Ce que vous lancez", { exact: true })).toContainText("Comptages, longueurs");
  await openPreparationStep(dialog, "Ce que je veux mesurer");
  await count.uncheck();
  await openAdvancedSettings(dialog, "Ce que je veux mesurer");
  await dialog.getByRole("checkbox", { name: "Comparer les quantités à la DPGF", exact: true }).check();
  await expect(dialog.getByRole("checkbox", { name: "Mesurer les longueurs", exact: true })).toBeChecked();
  // TI-775: the plan is read without the DPGF, so a missing one only defers the comparison and leaves the launch open.
  await expectLaunch(true, "Vérifier et lancer");
  await expect(dialog.getByText("Aucune DPGF dans la préparation : la lecture démarre et mesure les plans. La comparaison vient ensuite d’une DPGF importée : dans le tableau des postes, une fois sa liste de postes acceptée ; dans la revue d’une analyse, par la version de devis qui la porte.", { exact: true })).toBeVisible();
  expect(await jobs.list()).toEqual([]);
  await saveTakeoffPreparation(ui);
  const saved = await read();
  expect(saved.draft).toMatchObject({
    objective: ["measure_length", "compare_dpgf"], objective_confirmed: true,
    conventions: { unit: null, unit_mode: "per_item", measurement_basis: "dimensioned" },
  });
  await recordEvidence(ui.army, "PRE01-conditional-prerequisites", {
    estimate, noJobCreated: true, geometricWithoutCalibrationBlocked: true, primaryCalibration, anchoredCalibration, dimensionedGeometryReady: true,
    comparisonWithoutDpgfReserved: true, savedObjectives: saved.draft.objective, objectiveQualifications,
  });
});

armyTest("PRE02 purchase preparation retains unknown losses across reload and accepts an explicit zero", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { estimate, file, read, jobs } = await setup(ui, "PRE02");
  let dialog = await fillTakeoffPreparation(ui, { sources: [file.file_name], objective: "prepare_purchase", unit: "m" });
  // The purchase conventions sit next to the usage, among the advanced settings of what to measure.
  await openAdvancedSettings(dialog, "Ce que je veux mesurer");
  await dialog.getByLabel("Déductions", { exact: true }).fill("Aucune déduction");
  await dialog.getByLabel("Arrondi d'achat", { exact: true }).fill("Au mètre supérieur");
  await dialog.getByLabel("Conditionnement", { exact: true }).fill("Barres de 3 m");
  await expect(dialog.getByLabel("Pertes (%)", { exact: true })).toHaveValue("");
  await saveTakeoffPreparation(ui);
  expect((await read()).draft.conventions.purchase?.waste_percent).toBeNull();
  await ui.browser.reload();
  dialog = await openTakeoffPreparation(ui);
  await expect(dialog.getByRole("button", /Plans et périmètre$/)).toHaveAttribute("aria-current", "step");
  await retainPlan(dialog, file.file_name);
  await openPreparationStep(dialog, "Ce que je veux mesurer");
  await expect(dialog.getByRole("button", /Postes et mesures$/)).toHaveAttribute("aria-current", "step");
  await expect(dialog.getByLabel("Pertes (%)", { exact: true })).toHaveValue("");
  await expect(dialog.getByRole("list", "Pour lancer le métré", { exact: true })).toContainText(/zéro perte doit être indiqué explicitement/);
  await openPreparationStep(dialog, "Vérifier et lancer");
  await expect(dialog.getByRole("button", "Lancer le métré", { exact: true })).toBeDisabled();
  await openPreparationStep(dialog, "Ce que je veux mesurer");
  await dialog.getByLabel("Pertes (%)", { exact: true }).fill("0");
  await validateTakeoffPreparation(dialog);
  await saveTakeoffPreparation(ui);
  const persisted = await read();
  expect(persisted.draft.conventions.purchase).toEqual({ deductions: "Aucune déduction", waste_percent: 0, rounding: "Au mètre supérieur", packaging: "Barres de 3 m" });
  await openPreparationStep(dialog, "Vérifier et lancer");
  await expect(dialog.getByRole("button", "Lancer le métré", { exact: true })).toBeEnabled();
  expect(await jobs.list()).toEqual([]);
  await recordEvidence(ui.army, "PRE02-unknown-and-zero", { estimate, persisted, unknownLossesSurviveReload: true, explicitZeroReady: true });
});

armyTest("PRE03 a source changed after preparation blocks launch and retains the recorded scope", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { estimate, file, read, jobs, client } = await setup(ui, "PRE03");
  const dialog = await fillTakeoffPreparation(ui, { sources: [file.file_name] });
  await saveTakeoffPreparation(ui);
  const before = await read();
  const changed = await client.from("plan_files").update({ file_hash: "b".repeat(64) }).eq("id", file.id).select("id,file_hash").single();
  expect(changed.error).toBeNull();
  expect(changed.data!.file_hash).toBe("b".repeat(64));
  await dialog.getByRole("button", "Lancer le métré", { exact: true }).click();
  await expect(dialog.getByRole("button", "Reprendre la dernière préparation", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/La source.*sample-plan\.pdf.*a changé/).first()).toBeVisible();
  await expect(dialog.getByText(/Vérifiez sa version avant de confirmer/).first()).toBeVisible();
  await expect(dialog.getByText(/Minified React error/)).toHaveCount(0);
  expect(await jobs.list()).toEqual([]);
  const retained = await read();
  expect(retained.draft.scope).toEqual(before.draft.scope);
  expect(retained.confirmed_snapshot).toBeNull();
  await recordEvidence(ui.army, "PRE03-source-change", { estimate, fileId: file.id, before, retained,
    boundary: "Owned plan metadata identity changed after saving. Launch must reject stale source selection before creating any job; the original Storage bytes are unchanged." });
});

armyTest("PRE04 unavailable writing AI and Decisions preserve the manually prepared answers", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { estimate, file, read, jobs } = await setup(ui, "PRE04");
  const dialog = await fillTakeoffPreparation(ui, { sources: [file.file_name] });
  await saveTakeoffPreparation(ui);
  const before = await read();
  await openAdvancedSettings(dialog);
  await dialog.getByText("Ouvrir l’assistant", { exact: true }).click();
  await dialog.getByLabel("Consigne pour le métré", { exact: true }).fill("Compter les vannes au R+1, zone 1, sans les locaux techniques.");
  await dialog.getByRole("button", "Analyser la consigne", { exact: true }).click();
  // One muted line says why; a sentence that is no explicit exclusion is not proposed without AI.
  await expect(dialog.getByText(/IA non configurée sur cette instance/)).toHaveCount(1);
  await expect(dialog.getByRole("button", /^Ajouter « /)).toHaveCount(0);
  await expect(dialog.getByRole("button", "Lancer le métré", { exact: true })).toBeEnabled();
  expect((await read()).draft).toEqual(before.draft);
  await dialog.getByRole("button", "Ajouter une exclusion", { exact: true }).click();
  await dialog.getByLabel("Exclusion à ajouter", { exact: true }).fill("Locaux techniques");
  await dialog.getByRole("button", "Ajouter l’exclusion au métré", { exact: true }).click();
  await expect(dialog.getByText("Exclusion ajoutée au métré.", { exact: true })).toBeVisible();
  // The recap « Ce que vous lancez » says the scope sent to the reader, the new exclusion included. The step
  // « Ce que je veux mesurer » repeats it in the steps' navigation, under its title: the recap's row is the one asserted.
  await expect(dialog.getByRole("region", "Ce que vous lancez", { exact: true })
    .getByText("Plomberie · R+1 · Zone 1 · Vannes repérées, sauf RDC · Zone 2 · Locaux techniques", { exact: true })).toBeVisible();
  await saveTakeoffPreparation(ui);
  const after = await read();
  expect(after.draft.scope.exclusions).toEqual([...before.draft.scope.exclusions, "Locaux techniques"]);
  expect(after.confirmed_snapshot).toBeNull();
  expect(await jobs.list()).toEqual([]);
  // Local classification and manual selection remain available when paid triage is disabled.
  await openAdvancedSettings(dialog, "Mes documents");
  await expect(dialog.getByRole("button", "Proposer le tri des pages", { exact: true })).toHaveCount(0);
  const triage = dialog.getByRole("region", "Tri des pages", { exact: true });
  await triage.getByRole("button", "Tri automatique indisponible", { exact: true }).click();
  await expect(triage.getByText("Decisions n’est pas activé pour le métré. La sélection manuelle des pages reste disponible.", { exact: true })).toBeVisible();
  await dialog.getByRole("button", "Classer sans IA", { exact: true }).click();
  await expect(dialog.getByRole("list", "Classement local des feuilles", { exact: true })).toBeVisible();
  expect((await read()).draft).toEqual(after.draft);
  await dialog.getByRole("button", `Choisir les pages de ${file.file_name}`, { exact: true }).click();
  const pages = dialog.getByLabel(`Pages de ${file.file_name}`, { exact: true });
  // A refused page list names its reason to screen readers (aria-describedby), only while refused; the format hint stays.
  const pagesReason = () => ui.browser.evaluate((name) => {
    const input = [...document.querySelectorAll("input")].find((node) => node.getAttribute("aria-label") === name);
    const ids = (input?.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
    return ids.map((id) => document.getElementById(id)?.textContent ?? `<missing #${id}>`).join(" ").trim();
  }, `Pages de ${file.file_name}`);
  await pages.fill("0");
  await expect(pages).toHaveAttribute("aria-invalid", "true");
  await expect.poll(pagesReason).toContain("« 0 » : la première page est la page 1.");
  await pages.fill("1");
  await expect.poll(pagesReason).toBe("Vide : toutes les pages. Exemple : 1-3, 5.");
  await saveTakeoffPreparation(ui);
  const manual = await read();
  expect(manual.draft.sources.filter((source) => source.active).map((source) => ({ pages: source.pages, page_triage: source.page_triage }))).toEqual([{ pages: [1], page_triage: null }]);
  expect({ ...manual.draft, sources: manual.draft.sources.map((source) => ({ ...source, pages: [] as number[], confirmed: false })) })
    .toEqual({ ...after.draft, sources: after.draft.sources.map((source) => ({ ...source, pages: [] as number[], confirmed: false })) });
  await ui.browser.reload();
  await openTakeoffPreparation(ui);
  expect((await read()).draft).toEqual(manual.draft);
  await recordEvidence(ui.army, "PRE04-manual-fallback", { estimate, before, after, manualPages: [1], pageTriageDisabled: true,
    boundary: "External AI keys and ChatGPT are unavailable in the owned campaign. Real server capability handling preserves the manual answers; no AI response is simulated and no paid provider is called." });
});
