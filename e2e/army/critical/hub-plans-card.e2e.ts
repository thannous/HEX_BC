import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect } from "e2e";
import { PDFDocument } from "pdf-lib";

import { localTakeoffFixture } from "../takeoff/fixtures";
import { armyTest, createEstimateViaWizard, createLineViaApi, recordEvidence } from "./fixtures";
import { createPlanSet, duplicateHubVersion, requireLocalPlansBackend, uploadPlansUnderNames, uploadSamplePlan } from "./plans-support";
import { expectLaunchWithoutVersion, fillTakeoffPreparation, openPreparationStep, openScopeFilters, openTakeoffPreparation, retainPlan, saveTakeoffPreparation, takeoffPreparationPage, takeoffZone, validateTakeoffPreparation } from "./preparation-support";

const options = { session: "army", trace: "off" as const, tags: ["critical", "local", "hub-plans"], timeout: 180_000 };

armyTest("HUB-VUES accepte le repérage sans pointer de cote et le retrouve à la réouverture", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  requireLocalPlansBackend();
  const estimate = await createEstimateViaWizard(ui, { projectName: army.runPrefix + "-vues", title: "Atelier fictif" }, army);
  const set = await createPlanSet(ui, army, estimate, "Vues de l’atelier");
  const dir = await mkdtemp(join(tmpdir(), "army-vues-"));
  try {
    const doc = await PDFDocument.create();
    const page = doc.addPage([900, 320]);
    for (const [index, title] of ["Implantation", "Coupe A", "Perspective 3D"].entries()) {
      const x = 25 + index * 300;
      page.drawText(title, { x, y: 272, size: 18 });
      page.drawRectangle({ x, y: 125, width: 120, height: 50, borderWidth: 2 });
      page.drawText("Pompe P01", { x, y: 96, size: 14 });
      if (index < 2) page.drawText("Echelle 1/25", { x, y: 40, size: 14 });
    }
    const path = join(dir, "atelier-fictif.pdf");
    await writeFile(path, await doc.save());
    await uploadSamplePlan(ui, army, set, path);
  } finally { await rm(dir, { recursive: true, force: true }); }

  await app.open(`/dashboard/affaires/${estimate.projectId}?view=estimate`);
  const preparation = await openTakeoffPreparation(ui);
  await retainPlan(preparation, "atelier-fictif.pdf");
  await preparation.getByRole("button", /^Voir le plan atelier-fictif/).click();
  const dialog = screen.getByRole("dialog", "Préparation du plan", { exact: true });
  await dialog.getByRole("button", "Vérification", { exact: true }).click();
  const correct = dialog.getByRole("button", /^Corriger le type/);
  const type = dialog.getByRole("combobox", /^Type de plan/);
  await expect(correct.or(type).first()).toBeVisible();
  if (await correct.isVisible()) await correct.click();
  await type.selectOption({ value: "mixte" });
  await dialog.getByRole("button", "Valider", { exact: true }).click();
  await dialog.getByRole("button", "Vues", { exact: true }).click();
  await expect(dialog.getByRole("button", /^Zone [12] · 1:25$/)).toHaveCount(2, { timeout: 45_000 });
  await expect(dialog.getByRole("checkbox")).toHaveCount(0);
  await app.screenshot("reperage-vues-complementaires");
  await dialog.getByRole("button", "Valider le repérage", { exact: true }).click();
  await expect(dialog.getByText("Vues mises à jour", { exact: true })).toBeVisible();
  await dialog.getByRole("button", "Liste des plans", { exact: true }).click();
  await expect(dialog).toBeHidden();
  await saveTakeoffPreparation(ui);
  await browser.reload();
  await openTakeoffPreparation(ui);
  await retainPlan(preparation, "atelier-fictif.pdf");
  await expect(preparation.getByRole("button", /^Échelle de atelier-fictif/)).toContainText("Repérage");
  await expect(preparation.getByText("Vues à préciser", { exact: true })).toHaveCount(0);
  await preparation.getByRole("button", /^Voir le plan atelier-fictif/).click();
  await dialog.getByRole("button", "Vérification", { exact: true }).click();
  await expect(dialog.getByText("Plan entier · Repérage validé · Vues complémentaires", { exact: true })).toBeVisible();
  await dialog.getByRole("button", "Liste des plans", { exact: true }).click();
  await validateTakeoffPreparation(preparation);
  await expect(preparation.getByRole("button", "Lancer le métré", { exact: true })).toBeEnabled();
});

armyTest("HUB-PERIMETRE a PDF contour survives saving and reopening the cadrage before measuring", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  requireLocalPlansBackend();
  const estimate = await createEstimateViaWizard(ui, { projectName: `${army.runPrefix}-perimetre`, title: "Périmètre fictif" }, army);
  const set = await createPlanSet(ui, army, estimate, "Plan fictif");
  const file = await uploadSamplePlan(ui, army, set);
  await app.open(`/dashboard/affaires/${estimate.projectId}?view=estimate`);
  await openTakeoffPreparation(ui);
  let preparation = await fillTakeoffPreparation(ui, { sources: [file.file_name], objective: "measure_length", confirm: false });
  await openPreparationStep(preparation, "Mes documents");
  await expect(preparation.getByText("Vues à préciser", { exact: true })).toHaveCount(0);
  await preparation.getByRole("button", /^Voir le plan sample-plan/).click();
  const review = screen.getByRole("dialog", "Préparation du plan", { exact: true });
  await review.getByRole("button", "Vues", { exact: true }).click();
  await expect(review.getByRole("button", "Ajouter une zone", { exact: true })).toBeEnabled({ timeout: 45_000 });
  await review.getByRole("button", "Échelle", { exact: true }).click();
  await review.getByRole("button", "Cote connue", { exact: true }).click();
  await expect(review.getByRole("button", /^Plan de calibration/)).toBeEnabled();
  await review.getByRole("button", "Vérification", { exact: true }).click();
  await review.getByRole("combobox", /^Type de plan/).selectOption({ value: "implantation" });
  await review.getByRole("button", "Valider", { exact: true }).click();
  await expect(review.getByRole("button", /^Corriger le type/)).toBeVisible();
  await review.getByRole("button", "Liste des plans", { exact: true }).click();
  await openScopeFilters(preparation);
  await preparation.getByRole("button", "Délimiter une zone", { exact: true }).click();
  const dialog = screen.getByRole("dialog", "Délimiter une zone sur le plan", { exact: true });
  await dialog.getByLabel("Nom de la zone", { exact: true }).fill("Local AEP fictif");
  const plan = dialog.getByRole("button", "Pointer sur le plan, page 1", { exact: true });
  await expect(plan).toBeEnabled({ timeout: 45_000 });
  await plan.focus();
  for (const key of ["Enter", "Shift+ArrowRight", "Enter", "Shift+ArrowDown", "Enter", "Shift+ArrowLeft", "Enter"]) {
    await browser.keyboard.press(key);
  }
  await expect(dialog.getByRole("status").getByText("4 sommets", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("table")).toHaveCount(0);
  await dialog.getByRole("button", "Ajouter et continuer", { exact: true }).click();
  await expect(dialog.getByRole("list", "Zones retenues sur cette page", { exact: true })).toContainText("Exclu · Local AEP fictif");
  await dialog.getByRole("button", "Inclure", { exact: true }).click();
  await expect(dialog.getByRole("button", "Inclure", { exact: true })).toHaveAttribute("aria-pressed", "true");
  await expect(dialog.getByLabel("Nom de la zone", { exact: true })).toHaveValue("");
  await expect(plan).toBeEnabled({ timeout: 45_000 });
  for (const key of ["Shift+ArrowLeft", "Shift+ArrowUp", "Shift+ArrowUp", "Enter", "Shift+ArrowRight", "Shift+ArrowRight", "Shift+ArrowRight", "Enter",
    "Shift+ArrowDown", "Shift+ArrowDown", "Shift+ArrowDown", "Enter", "Shift+ArrowLeft", "Shift+ArrowLeft", "Shift+ArrowLeft", "Enter"]) {
    await plan.press(key);
  }
  await expect(dialog.getByRole("status").getByText("4 sommets", { exact: true })).toBeVisible();
  await dialog.getByLabel("Nom de la zone", { exact: true }).fill("Atelier fictif");
  await dialog.getByRole("button", "Retenir le périmètre", { exact: true }).click();
  await expect(preparation.getByRole("region", "Zones délimitées sur plan", { exact: true }).getByText("Local AEP fictif · À exclure", { exact: true })).toBeVisible();
  await saveTakeoffPreparation(ui);
  await browser.reload();
  await openTakeoffPreparation(ui);
  preparation = screen.getByRole("region", "Préparer le métré", { exact: true });
  await retainPlan(preparation, file.file_name, "zone");
  // Measuring by zone again opens the drawing, where both contours are kept.
  await expect(review.getByRole("list", "Zones retenues sur cette page", { exact: true }).getByRole("listitem")).toHaveCount(2);
  await review.getByRole("button", "Liste des plans", { exact: true }).click();
  await openScopeFilters(preparation);
  const scope = preparation.getByRole("region", "Périmètre retenu", { exact: true });
  await scope.getByRole("button", /1 zone à mesurer · 1 exclusion/).click();
  const contours = scope.getByRole("list", "Contours retenus", { exact: true });
  await expect(contours.getByRole("listitem")).toHaveCount(2);
  await expect(contours).toContainText(file.file_name);
  await expect(contours).toContainText("Atelier fictif · À mesurer");
  await expect(contours).toContainText("Local AEP fictif · À exclure");
  await preparation.getByRole("button", /Vérifier et lancer$/).click();
  await preparation.getByRole("button", /^Périmètre /).click();
  const toggle = preparation.getByRole("button", /1 zone à mesurer · 1 exclusion/);
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await preparation.getByRole("button", "Voir le tracé de Local AEP fictif, page 1", { exact: true }).click();
  await expect(dialog.getByRole("status").getByText("4 sommets", { exact: true })).toBeVisible({ timeout: 45_000 });
  await browser.keyboard.press("Escape");
  await expect(preparation.getByRole("button", /Vérifier et lancer$/)).toHaveAttribute("aria-current", "step");
  await openScopeFilters(preparation);
  await expect(preparation.getByRole("region", "Zones délimitées sur plan", { exact: true }).getByText("Local AEP fictif · À exclure", { exact: true })).toBeVisible();
  await preparation.getByRole("button", "Modifier la zone Local AEP fictif", { exact: true }).click();
  await expect(dialog.getByRole("status").getByText("4 sommets", { exact: true })).toBeVisible({ timeout: 45_000 });
});

armyTest("HUB03 a fresh affaire without plans hides the plans section, the takeoff's zone and any launch", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  requireLocalPlansBackend();
  const estimate = await createEstimateViaWizard(ui, { projectName: `${ui.army.runPrefix}-HUB03`, title: "ARMY hub sans plans" }, ui.army);
  await ui.app.open(`/dashboard/affaires/${estimate.projectId}?view=dossier`);
  await expect(ui.screen.getByRole("heading", "Ajoutez le dossier de consultation", { exact: true })).toBeVisible();
  await expect(ui.screen.getByRole("heading", "Plans, preuves & exceptions", { exact: true })).toHaveCount(0);
  await expect(ui.screen.getByRole("button", "Préparer le métré", { exact: true })).toHaveCount(0);
  await expect(takeoffZone(ui)).toHaveCount(0);
  await expect(ui.screen.getByRole("button", "Options du métré", { exact: true })).toHaveCount(0);
  await recordEvidence(ui.army, "HUB03-no-plans", { estimate, plansSection: false, launchButton: false, takeoffZone: false });
});

armyTest("HUB04 the takeoff's zone opens its options on the retained plan set, without an analysis yet", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  requireLocalPlansBackend();
  const estimate = await createEstimateViaWizard(ui, { projectName: `${ui.army.runPrefix}-HUB04`, title: "ARMY hub avec plans" }, ui.army);
  const set = await createPlanSet(ui, ui.army, estimate, "Lot CVC");
  const file = await uploadSamplePlan(ui, ui.army, set);
  await ui.app.open(`/dashboard/affaires/${estimate.projectId}?view=overview`);
  const zone = takeoffZone(ui);
  await expect(zone).toHaveCount(0);
  await ui.app.open(`/dashboard/affaires/${estimate.projectId}?view=estimate`);
  await expect(zone.getByText("Non démarré", { exact: true })).toBeVisible();
  const dialog = await openTakeoffPreparation(ui);
  await openPreparationStep(dialog, "Mes documents");
  await expect(dialog.getByLabel("Jeu de plans à analyser", { exact: true })).toHaveValue(set.id);
  await retainPlan(dialog, file.file_name);
  await expectLaunchWithoutVersion(dialog);
  await validateTakeoffPreparation(dialog);
  await expect(dialog.getByRole("button", "Lancer le métré", { exact: true })).toBeEnabled();
  await recordEvidence(ui.army, "HUB04-hero", { estimate, planSetId: set.id, fileId: file.id, fileCount: 1, deducedPreparationReady: true });
});

armyTest("HUB-DIRECT create a dossier with the optional fields and no automatic takeoff", options, async ({ app, screen, browser, army }) => {
  requireLocalPlansBackend();
  await app.open("/dashboard/affaires/new");
  const direct = screen.getByRole("navigation", "Direct · de l’affaire au métré", { exact: true });
  const create = screen.getByRole("button", "Créer l’affaire", { exact: true });
  await expect(create).toBeDisabled();
  await expect(direct.getByRole("button", "Préparation", { exact: true })).toBeDisabled();
  await screen.getByLabel(/Nom du projet/).fill(army.runPrefix + "-atelier-direct");
  await screen.getByLabel("Lot à chiffrer", { exact: true }).fill("08 · Plomberie");
  const extras = screen.getByRole("button", "Client, référence et remise de l’offre", { exact: true });
  await extras.click();
  await browser.locator("#details-reference").fill("ATELIER-08");
  await extras.click();
  await browser.locator('input[aria-label="Pièces à déposer"]').setInputFiles("e2e/fixtures/sample-plan.pdf");
  await expect(screen.getByRole("button", "Créer et déposer les pièces", { exact: true })).toBeEnabled();
  await app.screenshot("direct-creation");
  await screen.getByRole("button", "Retirer sample-plan.pdf", { exact: true }).click();
  await create.click();
  await expect.poll(async () => new URL(await browser.url()).searchParams.get("view"), { timeout: 45_000 }).toBe("dossier");
  await expect(direct.getByRole("button", "Dossier", { exact: true })).toHaveAttribute("aria-current", "page");
  await expect(direct.getByRole("button", "Préparation", { exact: true })).toBeEnabled();
  await expect(screen.getByRole("button", "Lancer le métré", { exact: true })).toHaveCount(0);
});

armyTest("HUB-ORDRE compact plans follow levels without losing the selected scope", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  requireLocalPlansBackend();
  const estimate = await createEstimateViaWizard(ui, { projectName: army.runPrefix + "-ordre", title: "Atelier fictif" }, army);
  const set = await createPlanSet(ui, army, estimate, "Réseaux fictifs");
  const names = ["Plan R+2 Z2.pdf", "Plan SS1 Z1.pdf", "Plan R+2 Z1.pdf", "Synoptique.pdf"];
  await screen.getByRole("heading", set.name, { exact: true }).click();
  await uploadPlansUnderNames(ui, army, set, names);
  await app.open(`/dashboard/affaires/${estimate.projectId}?view=dossier`);
  const direct = screen.getByRole("navigation", "Direct · de l’affaire au métré", { exact: true });
  const space = (name: string) => direct.getByRole("button", name, { exact: true });
  await expect(space("Dossier")).toHaveAttribute("aria-current", "page");
  await app.screenshot("direct-dossier");
  await space("Préparation").click();
  const preparation = takeoffPreparationPage(ui);
  await expect(space("Préparation")).toHaveAttribute("aria-current", "page");
  await openPreparationStep(preparation, "Mes documents");
  const rows = preparation.getByRole("list", "Plans à lire", { exact: true }).getByRole("listitem");
  const reading = (position: number, index: number) => rows.nth(position).getByRole("combobox", "Lecture de " + names[index], { exact: true });
  const checkOrder = async (indices: number[]) => {
    for (const [position, index] of indices.entries()) await expect(reading(position, index)).toBeVisible();
  };
  await checkOrder([1, 2, 0, 3]);
  const dimensions = await browser.evaluate(() => {
    const row = document.querySelector(".takeoff-source")!;
    const head = document.querySelector(".plan-register-head")!;
    return { width: row.clientWidth, height: row.clientHeight, fits: row.scrollWidth <= row.clientWidth && head.scrollWidth <= head.clientWidth };
  });
  await recordEvidence(army, "compact-plan-row", dimensions);
  expect(dimensions.fits).toBe(true);
  await app.screenshot("plans-par-niveau");
  await browser.setViewport({ width: 390, height: 844 });
  await expect(space("Suivi")).toBeVisible();
  await expect(preparation.getByRole("button", "En lot", { exact: true })).toBeVisible();
  expect(await browser.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await app.screenshot("direct-mobile");
  await browser.setViewport({ width: 1280, height: 800 });
  await expect(rows).toHaveCount(4);
  await expect(rows.getByRole("checkbox", /pour le lot$/)).toHaveCount(0);
  for (const index of [1, 2]) await retainPlan(preparation, names[index]);
  await preparation.getByRole("button", "En lot", { exact: true }).click();
  await rows.nth(0).getByRole("checkbox", /pour le lot$/).check();
  await expect(reading(0, 1)).toHaveValue("whole");
  await preparation.getByRole("combobox", "Lecture des plans du lot", { exact: true }).selectOption({ value: "excluded" });
  await expect(reading(0, 1)).toHaveValue("excluded");
  await expect(reading(1, 2)).toHaveValue("whole");
  await preparation.getByRole("status").getByRole("button", "Annuler", { exact: true }).click();
  await expect(reading(0, 1)).toHaveValue("whole");
  await reading(0, 1).selectOption({ value: "reference" });
  await preparation.getByRole("button", "Niveau · Trier du toit au sous-sol", { exact: true }).click();
  await checkOrder([2, 0, 1, 3]);
  await expect(reading(2, 1)).toHaveValue("reference");
  await space("Suivi").click();
  await expect(space("Suivi")).toHaveAttribute("aria-current", "page");
  await expect(screen.getByText("Chargement des métrés…", { exact: true })).toBeHidden();
  await expect(screen.getByRole("heading", "Aucun métré lancé sur ces plans", { exact: true })).toBeVisible();
  await app.screenshot("direct-suivi");
  await screen.getByRole("button", /^Localisation et historique des plans/).click();
  await expect(screen.getByRole("table", "Plans du métré", { exact: true })).toContainText("Jamais analysé");
  await space("Dossier").click();
  await expect(space("Dossier")).toHaveAttribute("aria-current", "page");
  await space("Préparation").click();
  await openPreparationStep(preparation, "Mes documents");
  await expect(reading(0, 1)).toHaveValue("reference");
  // The choice of plans follows the member from one space of the open affaire to another.
  await expect(reading(1, 2)).toHaveValue("whole");
});

armyTest("HUB05 carried-over exceptions target the currently linked estimate version", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  requireLocalPlansBackend();
  const source = await createEstimateViaWizard(ui, { projectName: `${ui.army.runPrefix}-HUB05`, title: "ARMY hub carry-over" }, ui.army);
  await createLineViaApi(ui.browser, source.versionId, `${ui.army.runPrefix}-BASE`);
  const target = await duplicateHubVersion(ui.browser, ui.army, source);
  const set = await createPlanSet(ui, ui.army, target, "Plans carry-over");
  await uploadSamplePlan(ui, ui.army, set);
  const fixture = await localTakeoffFixture(ui.army, source);
  // Preserve the historical completed extraction fixture; no worker is invoked.
  const job = await fixture.seed("A", [{ designation: "Reserve technique inutile", quantity: 4, unit: "u", confidence: 0.94 }], "ARMY-carry-over.csv");
  const linkId = randomUUID();
  const link = await fixture.client.from("takeoff_version_links").insert({ id: linkId, tenant_id: fixture.tenantId,
    takeoff_job_id: job.jobId, source_version_id: source.versionId, target_version_id: target.versionId });
  if (link.error) throw new Error(`Owned takeoff link fixture failed: ${link.error.code}`);
  await ui.app.open(`/dashboard/affaires/${source.projectId}#plans`);
  const exceptions = ui.screen.getByRole("button", "Voir les 1 exception", { exact: true });
  await expect(exceptions).toBeVisible();
  await exceptions.click();
  const expectedPath = `/dashboard/affaires/${source.projectId}/takeoff/${job.jobId}/review?versionId=${target.versionId}&view=dpgf&dpgfView=exceptions_only`;
  await expect(ui.browser).toHaveURL(expectedPath);
  await recordEvidence(ui.army, "HUB05-carry-over", { source, target, planSetId: set.id, jobId: job.jobId, resultId: job.resultId, linkId, expectedPath });
});

armyTest("HUB12 plans and métrés each offer one next step, from the plan set to the review", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  requireLocalPlansBackend();
  const estimate = await createEstimateViaWizard(ui, { projectName: `${army.runPrefix}-HUB12`, title: "ARMY prochaine étape" }, army);
  const set = await createPlanSet(ui, army, estimate, "Plans architecte");
  await uploadSamplePlan(ui, army, set);
  const takeoffPath = `/dashboard/affaires/${estimate.projectId}/takeoff`;
  const plansPath = `/dashboard/affaires/${estimate.projectId}/plans`;

  // Plans: the only primary action opens the preparation of the set that holds the PDF.
  await app.open(plansPath);
  await expect(screen.getByRole("heading", "Analyser les plans", { exact: true })).toBeVisible();
  const prepare = screen.getByRole("link", "Préparer le métré", { exact: true });
  await expect(prepare).toHaveCount(1);
  await expect(prepare).toHaveAttribute("href", `${takeoffPath}?launch=1&launchPlanSet=${set.id}`);
  await prepare.click();
  // It opens the affaire's options on that set; the activity center is one address away, without a launch.
  await expect(takeoffPreparationPage(ui).getByLabel("Jeu de plans à analyser", { exact: true })).toHaveValue(set.id);
  await app.open(takeoffPath);

  // Métrés without analysis: one way to start, nothing to follow yet.
  const plans = screen.getByRole("table", "Plans du métré", { exact: true });
  await expect(plans).toContainText("Jamais analysé");
  await expect(screen.getByRole("heading", "Suivi des analyses", { exact: true })).toHaveCount(0);

  // A completed analysis never reported to the estimate becomes the next step.
  await createLineViaApi(browser, estimate.versionId, "ARMY ligne de devis saisie à la main");
  const fixture = await localTakeoffFixture(army, estimate);
  // Historical completed extraction fixture; no worker is invoked.
  const job = await fixture.seed("A", [{ designation: "Radiateur acier 600 W", quantity: 4, unit: "u", confidence: 0.94 }], "ARMY-next-step.csv");
  await browser.reload();
  await expect(plans).toContainText("Jamais analysé");
  await app.open(`${takeoffPath}?tab=jobs`);
  // The reading card shows that analysis and offers its review: the next-step card is not repeated, its step is announced.
  const reviewHref = `${takeoffPath}/${job.jobId}/review?versionId=${estimate.versionId}`;
  await expect(screen.getByRole("heading", "Vérifier le métré proposé", { exact: true })).toHaveCount(0);
  await expect(screen.getByRole("status").filter({ hasText: "Vérifier le métré proposé" })).toBeAttached();
  await expect(screen.getByRole("link", "Ouvrir la revue de cette lecture", { exact: true })).toHaveAttribute("href", reviewHref);
  await expect(screen.getByRole("heading", "Suivi des analyses", { exact: true })).toBeVisible();

  const analysis = screen.getByRole("row").filter({ hasText: "ARMY-next-step.csv" });
  await expect(analysis).toContainText("Lu");
  await expect(analysis).toContainText("1 ligne de métré extraite");
  await expect(analysis).toContainText("Confiance : élevée");
  await expect(analysis).toContainText("Pas encore envoyé au devis");
  await expect(analysis).not.toContainText("Couverture DPGF");
  await expect(analysis.getByText("Mode de traitement : Immédiate", { exact: true })).toBeHidden();
  await expect(analysis.getByRole("link", "Vérifier le métré", { exact: true }))
    .toHaveAttribute("href", `${takeoffPath}/${job.jobId}/review?versionId=${estimate.versionId}`);

  // Filters narrow the list, never the next step; their reset keeps the keyboard focus.
  await app.open(`${takeoffPath}?tab=jobs&status=action_required`);
  await expect(screen.getByRole("status").filter({ hasText: "Vérifier le métré proposé" })).toBeAttached();
  await expect(screen.getByRole("link", "Ouvrir la revue de cette lecture", { exact: true })).toHaveAttribute("href", reviewHref);
  await expect(screen.getByText("Aucune analyse ne correspond à ces filtres.", { exact: true })).toBeVisible();
  await screen.getByRole("button", "Réinitialiser les filtres", { exact: true }).click();
  await expect(browser).toHaveURL(`${takeoffPath}?tab=jobs`);
  await expect(screen.getByRole("button", /^Filtres\b.*, suivi des analyses$/)).toBeFocused();
  await expect(screen.getByText("Aucune analyse ne correspond à ces filtres.", { exact: true })).toHaveCount(0);

  // Once an analysis exists, the plans lead to the métrés instead of a second launch.
  await app.open(plansPath);
  await expect(screen.getByRole("heading", "Suivre le métré", { exact: true })).toBeVisible();
  await expect(screen.getByRole("link", "Préparer le métré", { exact: true })).toHaveCount(0);
  await screen.getByRole("link", "Ouvrir les métrés", { exact: true }).click();
  await expect(browser).toHaveURL(takeoffPath);

  await expect(plans).toContainText("Jamais analysé");
  // This historical CSV extraction has no dossier plan. Its notification still leads to the review.
  await app.open(`${takeoffPath}?job=${job.jobId}`);
  const review = screen.getByRole("row").filter({ hasText: "ARMY-next-step.csv" }).getByRole("link", "Vérifier le métré", { exact: true });
  const reviewPath = reviewHref;
  await expect(review).toHaveAttribute("href", reviewPath);
  await review.click();
  await expect(browser).toHaveURL(reviewPath);
  await expect(screen.getByRole("heading", "Revue des exceptions & preuves", { exact: true, level: 1 })).toBeVisible();
  await recordEvidence(army, "HUB12-next-steps", { estimate, planSetId: set.id, jobId: job.jobId, resultId: job.resultId, reviewPath });
});
