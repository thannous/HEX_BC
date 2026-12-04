import { expect } from "e2e";

import { type ArmyState, type createEstimateViaWizard } from "./fixtures";
import { waitForHydration } from "./hydration-support";

type Ui = Parameters<typeof createEstimateViaWizard>[0] & { army: ArmyState };

/** The takeoff's status and options on the affaire page. */
export function takeoffZone(ui: Pick<Ui, "screen">) {
  return ui.screen.getByRole("region", "Métré de l’affaire", { exact: true });
}

export function takeoffPreparationPage(ui: Pick<Ui, "screen">) {
  return ui.screen.getByRole("region", "Préparer le métré", { exact: true });
}

/** Opens the preparation from the affaire's Métrés zone. */
export async function openTakeoffPreparation(ui: Ui) {
  await waitForHydration(ui.browser);
  const page = takeoffPreparationPage(ui);
  const options = takeoffZone(ui).getByRole("button", "Options du métré", { exact: true });
  await expect.poll(async () => await page.isVisible() || await options.isVisible()).toBe(true);
  if (!(await page.isVisible())) await options.click();
  return openTakeoffOptions(ui);
}

export async function openTakeoffOptions(ui: Ui) {
  const page = takeoffPreparationPage(ui);
  const legacyDialog = ui.screen.getByRole("dialog", "Préparer le métré", { exact: true });
  await expect.poll(async () => await page.isVisible() || await legacyDialog.isVisible()).toBe(true);
  if (await page.isVisible()) {
    await expect(page.getByRole("heading", "Documents", { exact: true })).toBeVisible();
    return page;
  }
  const options = legacyDialog.getByRole("button", "Options du métré", { exact: true });
  await expect(options).toBeVisible();
  if ((await options.getAttribute("aria-expanded")) !== "true") await options.click();
  return legacyDialog;
}

export async function confirmTakeoffSections(preparation: ReturnType<Ui["screen"]["getByRole"]>) {
  for (const label of [
    "Je confirme les documents et les pages à analyser", /^Je confirme (cet objectif|ces objectifs)$/,
    "Je confirme ce périmètre", "Je confirme les conventions de mesure", "Je confirme la destination et la revue des résultats",
  ]) {
    await preparation.getByLabel(label, { exact: true }).check({ timeout: 60_000 });
  }
}

export async function fillTakeoffPreparation(
  ui: Ui,
  input: {
    sources: string[];
    confirm?: boolean;
    objective?: "count" | "measure_length" | "compare_dpgf" | "prepare_purchase" | "extract_quantities";
    unit?: string;
    exclusions?: string;
    inclusions?: string;
    levels?: string;
    zones?: string;
  }
) {
  const dialog = await openTakeoffOptions(ui);
  const legacy = !(await takeoffPreparationPage(ui).isVisible());
  if (legacy) await dialog.getByRole("button", /Mes documents$/).click();
  for (const source of input.sources) {
    await dialog.getByLabel(`Utiliser ${source}`, { exact: true }).check();
  }
  if (input.confirm !== false) await dialog.getByLabel("Je confirme les documents et les pages à analyser", { exact: true }).check();
  if (legacy) await dialog.getByRole("button", /Ce que je veux mesurer$/).click();
  const labels = legacy ? {
    count: "Compter sur les plans",
    measure_length: "Mesurer des longueurs",
    measure_area: "Mesurer des surfaces",
    compare_dpgf: "Comparer au DPGF",
    prepare_purchase: "Préparer les achats",
    extract_quantities: "Lire des quantités documentaires",
  } : {
    count: "Compter les équipements",
    measure_length: "Mesurer les longueurs",
    measure_area: "Mesurer les surfaces",
    compare_dpgf: "Comparer les quantités à la DPGF",
    prepare_purchase: "Préparer les quantités d’achat",
    extract_quantities: "Reprendre les quantités écrites",
  };
  const selectedLabel = labels[input.objective ?? "count"];
  for (const label of Object.values(labels)) {
    if (label !== selectedLabel) await dialog.getByRole("checkbox", { name: label, exact: true }).uncheck();
  }
  await dialog.getByRole("checkbox", { name: selectedLabel, exact: true }).check();
  if (input.confirm !== false) await dialog.getByLabel("Je confirme cet objectif", { exact: true }).check();
  const lots = dialog.getByLabel("Lots", { exact: true });
  if (!(await lots.isVisible())) await dialog.getByText("Préciser le périmètre", { exact: true }).click();
  await lots.fill("Plomberie");
  await dialog.getByLabel("Niveaux", { exact: true }).fill(input.levels ?? "R+1");
  await dialog.getByLabel("Zones", { exact: true }).fill(input.zones ?? "Zone 1");
  await dialog.getByLabel("Éléments à relever", { exact: true }).fill(input.inclusions ?? "Vannes repérées");
  await dialog.getByLabel("Exclusions", { exact: true }).fill(input.exclusions ?? "RDC, Zone 2");
  if (input.confirm !== false) await dialog.getByLabel("Je confirme ce périmètre", { exact: true }).check();
  if (legacy) await dialog.getByRole("button", /Points à préciser$/).click();
  const unit = dialog.getByLabel("Unité de restitution", { exact: true });
  if (await unit.isVisible()) await unit.fill(input.unit ?? "u");
  await dialog.getByLabel("Base de mesure", { exact: true }).selectOption({ value: "documented" });
  if (input.confirm !== false) await dialog.getByLabel("Je confirme les conventions de mesure", { exact: true }).check();
  if (legacy) await dialog.getByRole("button", /Vérifier et lancer$/).click();
  await dialog.getByLabel("Responsable de la revue", { exact: true }).fill("Réviseur ARMY");
  if (input.confirm !== false) await dialog.getByLabel("Je confirme la destination et la revue des résultats", { exact: true }).check();
  return dialog;
}

export async function saveTakeoffPreparation(ui: Ui) {
  const dialog = await openTakeoffOptions(ui);
  await dialog.getByRole("button", "Enregistrer maintenant", { exact: true }).click();
  await expect(dialog.getByText(/^Préparation enregistrée · révision \d+$/)).toBeVisible();
}
