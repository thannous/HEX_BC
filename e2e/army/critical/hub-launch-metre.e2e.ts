import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect } from "e2e";

import type { TakeoffPreparation } from "../../../src/lib/takeoff/preparation";

import { localClient } from "../takeoff/native-ui";
import { buildVectorPlanPdf, CALIBRATION_DIMENSIONS, calibrationDimensionEnd, VECTOR_PLAN } from "../takeoff/vector-plan-fixture";
import { armyTest, createEstimateViaWizard, createLineViaApi, recordEvidence, type ArmyState } from "./fixtures";
import { createPlanSet, ownedTakeoffJobs, requireLocalPlansBackend, uploadSamplePlan } from "./plans-support";
import { fillTakeoffPreparation, openTakeoffPreparation, saveTakeoffPreparation } from "./preparation-support";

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
  const estimate = await createEstimateViaWizard(ui, { projectName: `${ui.army.runPrefix}-${caseId}`, title: "Préparation du métré" }, ui.army);
  await createLineViaApi(ui.browser, estimate.versionId, `${ui.army.runPrefix}-BASE`);
  const planSet = await createPlanSet(ui, ui.army, estimate, `${ui.army.runPrefix} plans`);
  const file = await uploadSamplePlan(ui, ui.army, planSet, fixturePath);
  await ui.app.open(`/dashboard/affaires/${estimate.projectId}?view=estimate`);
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
    let dialog = await fillTakeoffPreparation(ui, { sources: [file.file_name] });
    await expect(dialog.getByRole("button", "Confirmer et lancer le métré", { exact: true })).toBeEnabled();
    await dialog.getByRole("button", /Documents$/).click();
    const documentsScreenshot = await ui.app.screenshot("HUB01-preparation-documents");
    await dialog.getByRole("button", /Conventions et échelle$/).click();
    const questionsScreenshot = await ui.app.screenshot("HUB01-preparation-questions");
    await dialog.getByRole("button", /Revue et lancement$/).click();
    const summaryScreenshot = await ui.app.screenshot("HUB01-preparation-summary");
    await saveTakeoffPreparation(ui);
    const saved = await read();
    expect(saved.draft).toMatchObject({ objective: "count", objective_confirmed: true,
      scope: { levels: ["R+1"], zones: ["Zone 1"], exclusions: ["RDC", "Zone 2"], confirmed: true },
      conventions: { unit: "u", measurement_basis: "documented", calibration: null },
      destination: { estimate_version_id: null } });
    expect(saved.draft.sources.filter((source) => source.active).map((source) => source.kind)).toEqual(["plan"]);
    expect(saved.confirmed_at).toBeNull();
    expect(saved.confirmed_snapshot).toBeNull();
    expect(await jobs.list()).toEqual([]);

    await ui.browser.reload();
    dialog = await openTakeoffPreparation(ui);
    await dialog.getByRole("button", /Mesures et périmètre$/).click();
    await expect(dialog.getByRole("checkbox", { name: "Compter les équipements", exact: true })).toBeChecked();
    await expect(dialog.getByLabel("Exclusions", { exact: true })).toHaveValue("RDC, Zone 2");
    await expect(dialog.getByLabel("Je confirme ce périmètre", { exact: true })).toBeChecked();
    await dialog.getByRole("button", /Revue et lancement$/).click();
    await expect(dialog.getByLabel("Version cible", { exact: true })).toHaveValue(estimate.versionId);
    await expect(dialog.getByText("Analyse détaillée avec votre forfait ChatGPT", { exact: true })).toBeVisible();
    await dialog.getByRole("button", "Confirmer et lancer le métré", { exact: true }).click();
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
  await dialog.getByRole("button", /Mesures et périmètre$/).click();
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

armyTest("PRE05 dossier defaults stay visible on reopening without creating an analysis", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { estimate, file, read, jobs, dialog } = await setup(ui, "PRE05");
  await expect(dialog.getByRole("button", "Tout mesurer", { exact: true })).toBeVisible();
  await expect(dialog.getByText(/Unité par ouvrage/)).toBeVisible();
  await expect(dialog.getByText("Préparation à enregistrer", { exact: true })).toBeVisible();
  await expect(dialog.getByText("Complétez le cadrage avant le lancement", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", "Confirmer et lancer le métré", { exact: true })).toBeDisabled();
  await expect(dialog.getByRole("radio", "Standard", { exact: true })).toHaveCount(0);
  await expect(dialog.getByLabel("Fournisseur IA", { exact: true })).toHaveCount(0);
  await saveTakeoffPreparation(ui);
  const saved = await read();
  expect(saved.draft).toMatchObject({
    objective: "measure_all", objective_confirmed: false, processing: { level: "C", provider: "chatgpt" },
    conventions: { unit_mode: "per_item", unit: null }, destination: { kind: "analysis_only", estimate_version_id: null },
  });
  expect(saved.draft.sources.filter((source) => source.active)).toMatchObject([{ document_id: file.id, revision: null, pages: [] }]);
  await ui.browser.reload();
  const reopened = await openTakeoffPreparation(ui);
  await reopened.getByRole("button", /Revue et lancement$/).click();
  await expect(reopened.getByRole("button", "Tout mesurer", { exact: true })).toBeVisible();
  expect(await read()).toEqual(saved);
  expect(await jobs.list()).toEqual([]);
  await recordEvidence(ui.army, "PRE05-dossier-defaults", { estimate, saved, screenshot: await ui.app.screenshot("PRE05-dossier-defaults") });
});

armyTest("PRE07 visiting the steps sends nothing the save or the assistance would wait for", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { estimate, file, read, jobs } = await setup(ui, "PRE07");
  const serverActions = /\/dashboard\/affaires\//;
  const held: string[] = [];
  const forwarded: Promise<void>[] = [];
  let holding = false;
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => { release = resolve; });
  await ui.browser.route(serverActions, async (route) => {
    const action = Object.entries(route.request.headers).find(([name]) => name.toLowerCase() === "next-action")?.[1];
    // An autosave is the person's own write (its arguments carry the draft): it goes through.
    const save = route.request.postData?.includes('"draft":') ?? false;
    if (!holding || route.request.method !== "POST" || !action || save) return route.fallback();
    held.push(route.request.postData?.slice(0, 80) ?? "");
    // The campaign's own route (restrictCriticalBrowser) still decides once the request is released.
    const handed = released.then(() => route.fallback());
    forwarded.push(handed);
    await handed;
  });
  try {
    holding = true;
    const dialog = await fillTakeoffPreparation(ui, { sources: [file.file_name] });
    holding = false;
    expect(held).toEqual([]);
    await saveTakeoffPreparation(ui);
    const saved = await read();
    expect(saved.draft.scope.exclusions).toEqual(["RDC", "Zone 2"]);
    expect(saved.draft.processing).toEqual({ level: "C", provider: "chatgpt" });
    holding = true;
    const assistance = dialog.getByText("Assistance au cadrage", { exact: true });
    await dialog.getByRole("button", /Documents$/).click();
    await expect(assistance).toBeVisible();
    await dialog.getByRole("button", /Mesures et périmètre$/).click();
    await expect(assistance).toBeVisible();
    await dialog.getByRole("button", /Conventions et échelle$/).click();
    await expect(assistance).toBeVisible();
    await dialog.getByRole("button", /Revue et lancement$/).click();
    await expect(assistance).toBeVisible();
    await dialog.getByRole("button", /Mesures et périmètre$/).click();
    holding = false;
    await assistance.click();
    await dialog.getByRole("button", "Proposer un cadrage", { exact: true }).click();
    await expect(dialog.getByText(/Aucune assistance rédactionnelle n.est configurée/).first()).toBeVisible();
    expect(held).toEqual([]);
    expect((await read()).draft).toEqual(saved.draft);
    expect(await jobs.list()).toEqual([]);
    await recordEvidence(ui.army, "PRE07-steps-send-no-request", { estimate, savedRevision: saved.revision, heldStepRequests: held.length, assistanceVisibleInPreparation: true,
      screenshot: await ui.app.screenshot("PRE07-scope-assistance"),
      boundary: "Server Actions sent while the steps were visited are held in the browser; the save and the assistance answer without them." });
  } finally {
    release();
    await Promise.allSettled(forwarded);
    await ui.browser.unroute(serverActions);
  }
});

armyTest("PRE01 geometry requires a usable measurement basis; without a DPGF the comparison is a reservation, not a block", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const bytes = await buildVectorPlanPdf({ printedScale: false, calibrationDimensions: true });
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
  const launch = dialog.getByRole("button", "Confirmer et lancer le métré", { exact: true });
  await expect(launch).toBeDisabled();
  await expect(dialog.getByText("Une mesure géométrique nécessite des cotes fiables ou une calibration.", { exact: true })).toBeVisible();
  await dialog.getByRole("button", /Documents$/).click();
  await dialog.getByLabel(`Pages de ${file.file_name}`, { exact: true }).fill("1");
  await dialog.getByRole("button", /Conventions et échelle$/).click();
  const basis = () => dialog.getByLabel("Base de mesure", { exact: true });
  await basis().selectOption({ value: "calibrated" });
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
  const start = () => dialog.getByRole("button", "Vérifier l’échelle sur le plan", { exact: true });
  const scale = screen.getByRole("dialog", "Vérifier l’échelle du plan", { exact: true });
  await start().click();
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
  await scale.getByRole("button", "Utiliser cette cote", { exact: true }).click();
  await scale.getByLabel("Longueur réelle de la référence", { exact: true }).fill("4.8768");
  await scale.getByRole("button", "Appliquer la calibration", { exact: true }).click();
  await expect(dialog.getByText(/Échelle calculée · 1:/)).toBeVisible();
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
  await dialog.getByRole("button", /Conventions et échelle$/).click();
  await expect(dialog.getByText(/Échelle calculée · 1:/)).toBeVisible();
  await start().click();
  await scale.getByRole("button", "Reprendre le pointage", { exact: true }).click();
  await expect(scale.getByText("Pointez le début de la première cote.", { exact: true })).toBeVisible({ timeout: 30_000 });
  await expect(scale.getByRole("button", "Utiliser cette cote", { exact: true })).toHaveCount(0);
  await scale.getByRole("button", "Retour à la préparation", { exact: true }).click();
  await dialog.getByLabel("Je confirme les documents et les pages à analyser", { exact: true }).check();
  await dialog.getByLabel("Je confirme les conventions de mesure", { exact: true }).check();
  await dialog.getByRole("button", /Revue et lancement$/).click();
  await expect(dialog.getByRole("button", "Confirmer et lancer le métré", { exact: true })).toBeEnabled();
  await dialog.getByRole("button", /Conventions et échelle$/).click();
  await basis().selectOption({ value: "dimensioned" });
  await dialog.getByLabel("Je confirme les conventions de mesure", { exact: true }).check();
  await dialog.getByRole("button", /Revue et lancement$/).click();
  await expect(launch).toBeEnabled();
  await dialog.getByRole("button", /Mesures et périmètre$/).click();
  const count = dialog.getByRole("checkbox", { name: "Compter les équipements", exact: true });
  await count.check();
  const objectiveOptions = dialog.getByRole("group", "Objectifs du métré", { exact: true });
  await expect(objectiveOptions.getByText("À vérifier un par un", { exact: true })).toBeVisible();
  await expect(objectiveOptions.getByText("Derrière relecture", { exact: true })).toHaveCount(2);
  await dialog.getByLabel("Je confirme ces objectifs", { exact: true }).check();
  await dialog.getByRole("button", /Revue et lancement$/).click();
  const selectedObjectives = dialog.getByRole("list", "Objectifs retenus", { exact: true });
  const selectedItems = selectedObjectives.getByRole("listitem");
  await expect(selectedItems).toHaveCount(2);
  await expect(selectedItems.filter({ hasText: "Compter sur les plans" })).toContainText("À vérifier un par un");
  await expect(selectedItems.filter({ hasText: "Mesurer des longueurs" })).toContainText("Derrière relecture");
  await expect(selectedObjectives).not.toContainText("%");
  const objectiveQualifications = await selectedObjectives.textContent();
  await dialog.getByRole("button", /Mesures et périmètre$/).click();
  await count.uncheck();
  await dialog.getByRole("checkbox", { name: "Comparer les quantités à la DPGF", exact: true }).check();
  await expect(dialog.getByRole("checkbox", { name: "Mesurer les longueurs", exact: true })).toBeChecked();
  await dialog.getByLabel("Je confirme ces objectifs", { exact: true }).check();
  await dialog.getByRole("button", /Conventions et échelle$/).click();
  await dialog.getByLabel("Je confirme les conventions de mesure", { exact: true }).check();
  await dialog.getByRole("button", /Revue et lancement$/).click();
  // TI-775: the plan is read without the DPGF, so a missing one only defers the comparison and leaves the launch open.
  await expect(launch).toBeEnabled();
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
  await dialog.getByRole("button", /Conventions et échelle$/).click();
  await dialog.getByLabel("Déductions", { exact: true }).fill("Aucune déduction");
  await dialog.getByLabel("Arrondi d'achat", { exact: true }).fill("Au mètre supérieur");
  await dialog.getByLabel("Conditionnement", { exact: true }).fill("Barres de 3 m");
  await expect(dialog.getByLabel("Pertes (%)", { exact: true })).toHaveValue("");
  await dialog.getByLabel("Je confirme les conventions de mesure", { exact: true }).check();
  await saveTakeoffPreparation(ui);
  expect((await read()).draft.conventions.purchase?.waste_percent).toBeNull();
  await ui.browser.reload();
  dialog = await openTakeoffPreparation(ui);
  await dialog.getByRole("button", /Conventions et échelle$/).click();
  await expect(dialog.getByLabel("Pertes (%)", { exact: true })).toHaveValue("");
  await dialog.getByRole("button", /Revue et lancement$/).click();
  await expect(dialog.getByRole("button", "Confirmer et lancer le métré", { exact: true })).toBeDisabled();
  await expect(dialog.getByText(/zéro perte doit être indiqué explicitement/)).toBeVisible();
  await dialog.getByRole("button", /Conventions et échelle$/).click();
  await dialog.getByLabel("Pertes (%)", { exact: true }).fill("0");
  await dialog.getByLabel("Je confirme les conventions de mesure", { exact: true }).check();
  await saveTakeoffPreparation(ui);
  const persisted = await read();
  expect(persisted.draft.conventions.purchase).toEqual({ deductions: "Aucune déduction", waste_percent: 0, rounding: "Au mètre supérieur", packaging: "Barres de 3 m" });
  await dialog.getByRole("button", /Revue et lancement$/).click();
  await expect(dialog.getByRole("button", "Confirmer et lancer le métré", { exact: true })).toBeEnabled();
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
  await dialog.getByRole("button", "Confirmer et lancer le métré", { exact: true }).click();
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
  await dialog.getByRole("button", /Mesures et périmètre$/).click();
  await dialog.getByText("Assistance au cadrage", { exact: true }).click();
  await dialog.getByLabel("Décrire le périmètre ou corriger le cadrage", { exact: true }).fill("Compter les vannes au R+1, zone 1, sans le RDC.");
  await dialog.getByRole("button", "Proposer un cadrage", { exact: true }).click();
  await expect(dialog.getByText(/Aucune assistance rédactionnelle n.est configurée/).first()).toBeVisible();
  await expect(dialog.getByText(/Decisions :.*Accès API distinct de la connexion ChatGPT/)).toBeVisible();
  await expect(dialog.getByRole("button", /^Utiliser la proposition/)).toHaveCount(0);
  await dialog.getByRole("button", /Revue et lancement$/).click();
  await expect(dialog.getByRole("button", "Confirmer et lancer le métré", { exact: true })).toBeEnabled();
  const after = await read();
  expect(after.draft).toEqual(before.draft);
  expect(after.confirmed_snapshot).toBeNull();
  expect(await jobs.list()).toEqual([]);
  // Page triage without MERGEONE_TAKEOFF_DECISIONS: disabled with its reason; manual pages still work.
  await dialog.getByRole("button", /Documents$/).click();
  const triage = dialog.getByRole("region", "Tri des pages", { exact: true });
  await expect(triage.getByRole("button", "Proposer le tri des pages", { exact: true })).toBeDisabled();
  await expect(triage.getByText(/Decisions n.est pas activé pour le métré\. La sélection manuelle des pages reste disponible\./)).toBeVisible();
  const pages = dialog.getByLabel(`Pages de ${file.file_name}`, { exact: true });
  // A refused page list names its reason to screen readers (aria-describedby), only while refused.
  const pagesReason = () => ui.browser.evaluate((name) => {
    const input = [...document.querySelectorAll("input")].find((node) => node.getAttribute("aria-label") === name);
    const ids = (input?.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
    return ids.map((id) => document.getElementById(id)?.textContent ?? `<missing #${id}>`).join(" ").trim();
  }, `Pages de ${file.file_name}`);
  await pages.fill("0");
  await expect(pages).toHaveAttribute("aria-invalid", "true");
  await expect.poll(pagesReason).toContain("Indiquez des pages entières positives");
  await pages.fill("1");
  await expect.poll(pagesReason).toBe("");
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
