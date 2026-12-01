import { expect } from "e2e";

import { type ArmyState, type createEstimateViaWizard } from "./fixtures";
import { waitForHydration } from "./hydration-support";

type Ui = Parameters<typeof createEstimateViaWizard>[0] & { army: ArmyState };

/** The takeoff's one place on the affaire page (« Vue d’ensemble » and « Chiffrage »): its state and its options. */
export function takeoffZone(ui: Pick<Ui, "screen">) {
  return ui.screen.getByRole("region", "Métré de l’affaire", { exact: true });
}

/** Opens the takeoff's options from its zone, the affaire's only access to them, on their summary. */
export async function openTakeoffOptionsDialog(ui: Ui) {
  // The zone's button is in the server's HTML: a click before hydration is lost.
  await waitForHydration(ui.browser);
  await takeoffZone(ui).getByRole("button", "Options du métré", { exact: true }).click();
  const dialog = ui.screen.getByRole("dialog", "Préparer le métré", { exact: true });
  await expect(dialog).toBeVisible();
  return dialog;
}

/** Opens the takeoff's options from its zone and unfolds their four steps. */
export async function openTakeoffPreparation(ui: Ui) {
  await waitForHydration(ui.browser);
  await takeoffZone(ui).getByRole("button", "Options du métré", { exact: true }).click();
  const dialog = ui.screen.getByRole("dialog", "Préparer le métré", { exact: true });
  await expect(dialog).toBeVisible();
  await openTakeoffOptions(ui);
  return dialog;
}

export async function openTakeoffOptions(ui: Ui) {
  const dialog = ui.screen.getByRole("dialog", "Préparer le métré", { exact: true });
  const options = dialog.getByRole("button", "Options du métré", { exact: true });
  await expect(options).toBeVisible();
  if ((await options.getAttribute("aria-expanded")) !== "true") await options.click();
  await expect(dialog.getByRole("button", /Mes documents$/)).toBeVisible();
  return dialog;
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
  await dialog.getByRole("button", /Mes documents$/).click();
  for (const source of input.sources) {
    await dialog.getByLabel(`Utiliser ${source}`, { exact: true }).check();
  }
  await dialog.getByRole("button", /Ce que je veux mesurer$/).click();
  const labels = {
    count: "Compter sur les plans",
    measure_length: "Mesurer des longueurs",
    measure_area: "Mesurer des surfaces",
    compare_dpgf: "Comparer au DPGF",
    prepare_purchase: "Préparer les achats",
    extract_quantities: "Lire des quantités documentaires",
  };
  const selectedLabel = labels[input.objective ?? "count"];
  for (const label of Object.values(labels)) {
    if (label !== selectedLabel) await dialog.getByRole("checkbox", { name: label, exact: true }).uncheck();
  }
  await dialog.getByRole("checkbox", { name: selectedLabel, exact: true }).check();
  if (input.confirm !== false) await dialog.getByLabel("Je confirme cet objectif", { exact: true }).check();
  await dialog.getByLabel("Lots", { exact: true }).fill("Plomberie");
  await dialog.getByLabel("Niveaux", { exact: true }).fill(input.levels ?? "R+1");
  await dialog.getByLabel("Zones", { exact: true }).fill(input.zones ?? "Zone 1");
  await dialog.getByLabel("Inclusions", { exact: true }).fill(input.inclusions ?? "Vannes repérées");
  await dialog.getByLabel("Exclusions", { exact: true }).fill(input.exclusions ?? "RDC, Zone 2");
  if (input.confirm !== false) await dialog.getByLabel("Je confirme ce périmètre", { exact: true }).check();
  await dialog.getByRole("button", /Points à préciser$/).click();
  await dialog.getByLabel("Unité de restitution", { exact: true }).fill(input.unit ?? "u");
  await dialog.getByLabel("Base de mesure", { exact: true }).selectOption({ value: "documented" });
  if (input.confirm !== false) await dialog.getByLabel("Je confirme les conventions de mesure", { exact: true }).check();
  await dialog.getByRole("button", /Vérifier et lancer$/).click();
  await dialog.getByLabel("Responsable de la revue", { exact: true }).fill("Réviseur ARMY");
  if (input.confirm !== false) await dialog.getByLabel("Je confirme la destination et la revue des résultats", { exact: true }).check();
  return dialog;
}

export async function saveTakeoffPreparation(ui: Ui) {
  const dialog = await openTakeoffOptions(ui);
  await dialog.getByRole("button", "Enregistrer maintenant", { exact: true }).click();
  await expect(dialog.getByText(/^Préparation enregistrée · révision \d+$/)).toBeVisible();
}
