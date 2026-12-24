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

/** The launch of the page (« Lancer le métré ») or of the dialog. */
export const LAUNCH_TAKEOFF = /^(?:Confirmer et lancer|Lancer) le métré$/;

type Container = Awaited<ReturnType<typeof openTakeoffOptions>>;

export type PreparationStep = "Mes documents" | "Ce que je veux mesurer" | "Postes à mesurer" | "Points à préciser" | "Vérifier et lancer";

// The page groups related fields. The step-by-step dialog keeps its original labels.
function stepPattern(title: PreparationStep) {
  const pageTitle = title === "Mes documents" ? "Plans et périmètre"
    : title === "Vérifier et lancer" ? title : "Postes et mesures";
  return new RegExp(`(?:${title}|${pageTitle})$`);
}

export async function openPreparationStep(page: Container, title: PreparationStep) {
  const step = page.getByRole("navigation", "Étapes de préparation du métré", { exact: true }).getByRole("button", stepPattern(title));
  if (title !== "Mes documents" && title !== "Vérifier et lancer") {
    // The page folds this step away while the automatic method is ready, and offers « Détailler les postes et mesures »
    // instead. Resolving a plan's index switches from one to the other, sometimes between two reads: take whichever way
    // is open until the step is the current one (TI734, #1601).
    const detail = page.getByRole("button", "Détailler les postes et mesures", { exact: true });
    const reach = async () => {
      if (await detail.isVisible()) await detail.click({ timeout: 2_000 });
      else if (!(await step.isVisible())) await openPreparationStep(page, "Mes documents");
      else if ((await step.getAttribute("aria-current")) !== "step") await step.click({ timeout: 2_000 });
      return await step.isVisible() && (await step.getAttribute("aria-current")) === "step";
    };
    await expect.poll(() => reach().catch((cause: unknown) => String(cause)), { timeout: 30_000, message: `« ${title} » opens` }).toBe(true);
    return;
  }
  if ((await step.getAttribute("aria-current")) !== "step") await step.click();
  await expect(step).toHaveAttribute("aria-current", "step");
}

/**
 * The open step's content. The page keeps the other steps' fields in place out of sight (a typed value survives a
 * change of step), so a text several steps share, such as « Réglages avancés », is looked up in the open one.
 */
export function openStepContent(page: Container, title: PreparationStep) {
  return page.getByRole("region", stepPattern(title));
}

/** The page's one confirmation, under « Ce que vous lancez » in its last step: it gives every confirmation at once. */
export const RECAP_CONFIRMATION = "Je confirme ce récapitulatif";

/** The dialog's own confirmations, step by step (TakeoffPreparationFields). */
const DIALOG_CONFIRMATIONS: Partial<Record<PreparationStep, readonly RegExp[]>> = {
  "Mes documents": [/^Je confirme les documents et les pages à analyser$/],
  "Ce que je veux mesurer": [/^Je confirme (cet objectif|ces objectifs)$/, /^Je confirme ce périmètre$/],
  "Points à préciser": [/^Je confirme l’unité, la base de mesure et les réponses ci-dessus$/],
  "Vérifier et lancer": [/^Je confirme : résultats /],
};

/** The page asks one confirmation, on its last step; the dialog one or two per step. */
export async function isPreparationPage(page: Container) {
  return await page.getByRole("navigation", "Étapes de préparation du métré", { exact: true })
    .getByRole("button", /Plans et périmètre$/).count() > 0;
}

/**
 * Confirms what `title` holds. On the page every confirmation is the recap's, on « Vérifier et lancer »: confirming an
 * earlier step there confirms the whole recap, as the member would once back on the last step.
 */
export async function confirmPreparationStep(page: Container, title: PreparationStep) {
  if (await isPreparationPage(page)) {
    await openPreparationStep(page, "Vérifier et lancer");
    await page.getByLabel(RECAP_CONFIRMATION, { exact: true }).check();
    return;
  }
  await openPreparationStep(page, title);
  for (const label of DIALOG_CONFIRMATIONS[title] ?? []) {
    await page.getByLabel(label).check();
  }
}

export async function validateTakeoffPreparation(page: Container) {
  const navigation = page.getByRole("navigation", "Étapes de préparation du métré", { exact: true });
  const options = page.getByRole("button", "Options du métré", { exact: true });
  await expect.poll(async () => await navigation.isVisible() || await options.isVisible(), { timeout: 30_000 }).toBe(true);
  if (!(await navigation.isVisible())) await options.click();
  if (await isPreparationPage(page)) return confirmPreparationStep(page, "Vérifier et lancer");
  for (const title of ["Mes documents", "Ce que je veux mesurer", "Points à préciser", "Vérifier et lancer"] as const) {
    await confirmPreparationStep(page, title);
  }
}

/** What each step's « Réglages avancés » holds, to tell them open. */
const ADVANCED_MARKS: Partial<Record<PreparationStep, string>> = {
  "Mes documents": "Références communes à plusieurs indices",
  "Ce que je veux mesurer": "Usages des quantités",
  "Vérifier et lancer": "Destination des résultats",
};

/** What the recap's « Devis » row says of a launch that names no version. */
export const NO_VERSION = /^Aucun lié · destinataire choisi à l’envoi/;

/**
 * Opens a step's closed « Réglages avancés », by default the launch's destination; they may already
 * be open, by the member or by themselves.
 */
export async function openAdvancedSettings(page: Container, step: PreparationStep = "Vérifier et lancer") {
  await openPreparationStep(page, step);
  const content = openStepContent(page, step);
  const mark = content.getByRole("heading", ADVANCED_MARKS[step]!, { exact: true });
  if (step === "Vérifier et lancer" && await isPreparationPage(page)) {
    const destination = content.getByRole("button", /^Devis /);
    // A launch without a version says all of it on the row: there is nothing to open.
    await expect(destination.or(content.getByText(NO_VERSION)).first()).toBeVisible();
    if (await destination.isVisible() && (await destination.getAttribute("aria-expanded")) !== "true") await destination.click();
    return;
  }
  if (!(await mark.isVisible())) {
    if (await isPreparationPage(page)) {
      await content.getByTestId(step === "Mes documents" ? "preparation-advanced-plans" : "preparation-advanced-quantities").click();
    } else await content.getByText("Réglages avancés", { exact: true }).click();
  }
  await expect(mark).toBeVisible();
}

/** The launch names none of the affaire's versions: the one that receives the quantities is chosen when they are sent. */
export async function expectLaunchWithoutVersion(page: Container) {
  await openAdvancedSettings(page);
  await expect(openStepContent(page, "Vérifier et lancer").getByText(NO_VERSION)).toBeVisible();
  await expect(page.getByLabel("Version cible", { exact: true })).toHaveCount(0);
}

/** The options give way to the launch's tracking once the server admitted the command. */
export async function expectLaunchSent(ui: Pick<Ui, "screen">) {
  await expect(ui.screen.getByRole("region", "Suivi du métré", { exact: true })
    .getByRole("heading", "Analyse transmise au traitement", { exact: true })).toBeVisible({ timeout: 45_000 });
}

/** A first launch retains no plan by itself, and a reload forgets the choice: the member says which plans to read. */
export async function retainPlan(page: Container, fileName: string, value: "whole" | "zone" = "whole") {
  await openPreparationStep(page, "Mes documents");
  const reading = page.getByRole("combobox", `Lecture de ${fileName}`, { exact: true });
  if (await reading.inputValue() === "excluded") await reading.selectOption({ value });
  await expect(reading).toHaveValue(value);
}

export async function openScopeFilters(page: Container) {
  await openPreparationStep(page, "Mes documents");
  const lots = page.getByLabel("Lots", { exact: true });
  if (!(await lots.isVisible())) await page.getByRole("button", /^Filtres, zones et exclusions/).click();
  await expect(lots).toBeVisible();
}

/** Opens the preparation from the affaire's Métrés zone. */
export async function openTakeoffPreparation(ui: Ui) {
  await waitForHydration(ui.browser);
  const page = takeoffPreparationPage(ui);
  const options = takeoffZone(ui).getByRole("button", "Options du métré", { exact: true });
  // On « Chiffrage », the zone is one line: its options stand under its fold.
  const fold = takeoffZone(ui).getByRole("button", "Détails et actions du métré", { exact: true });
  await expect.poll(async () => {
    if (await page.isVisible() || await options.isVisible()) return true;
    if (await fold.isVisible() && (await fold.getAttribute("aria-expanded")) !== "true") await fold.click();
    return false;
  }).toBe(true);
  if (!(await page.isVisible())) await options.click();
  return openTakeoffOptions(ui);
}

export async function openTakeoffOptions(ui: Ui) {
  const page = takeoffPreparationPage(ui);
  const legacyDialog = ui.screen.getByRole("dialog", "Préparer le métré", { exact: true });
  await expect.poll(async () => await page.isVisible() || await legacyDialog.isVisible()).toBe(true);
  if (await page.isVisible()) {
    await expect(page.getByRole("navigation", "Étapes de préparation du métré", { exact: true })).toBeVisible();
    return page;
  }
  const options = legacyDialog.getByRole("button", "Options du métré", { exact: true });
  await expect(options).toBeVisible();
  if ((await options.getAttribute("aria-expanded")) !== "true") await options.click();
  return legacyDialog;
}

type PreparationInput = {
  sources: string[];
  confirm?: boolean;
  objective?: "count" | "measure_length" | "compare_dpgf" | "prepare_purchase" | "extract_quantities";
  unit?: string;
  exclusions?: string;
  inclusions?: string;
  levels?: string;
  zones?: string;
};

const PAGE_MEASURES = {
  count: "Compter les équipements",
  measure_length: "Mesurer les longueurs",
  measure_area: "Mesurer les surfaces",
  extract_quantities: "Reprendre les quantités écrites",
} as const;
const PAGE_USAGES = { compare_dpgf: "Comparer les quantités à la DPGF", prepare_purchase: "Préparer les quantités d’achat" } as const;

export async function fillTakeoffPreparation(ui: Ui, input: PreparationInput) {
  const dialog = await openTakeoffOptions(ui);
  if (!(await takeoffPreparationPage(ui).isVisible())) return fillLegacyTakeoffPreparation(dialog, input);
  await openPreparationStep(dialog, "Mes documents");
  for (const source of input.sources) {
    const role = dialog.getByRole("combobox", `Lecture de ${source}`, { exact: true });
    const use = dialog.getByLabel(`Utiliser ${source}`, { exact: true });
    // The plans come after the page: which of the two controls this one has is only known once it is listed.
    await expect(role.or(use).first()).toBeVisible();
    if (await role.isVisible()) {
      if (await role.inputValue() === "excluded") await role.selectOption({ value: "whole" });
    } else await use.check();
  }
  // Only the chosen measure or usage, as the dialog's single objective.
  const objective = input.objective ?? "count";
  await openPreparationStep(dialog, "Ce que je veux mesurer");
  await dialog.getByRole("radio", /^Choisir les mesures/).check();
  if (objective in PAGE_MEASURES) {
    const selected = PAGE_MEASURES[objective as keyof typeof PAGE_MEASURES];
    await dialog.getByRole("checkbox", { name: selected, exact: true }).check();
    for (const label of Object.values(PAGE_MEASURES)) {
      if (label !== selected) await dialog.getByRole("checkbox", { name: label, exact: true }).uncheck();
    }
  } else {
    for (const label of Object.values(PAGE_MEASURES)) await dialog.getByRole("checkbox", { name: label, exact: true }).uncheck();
    await openAdvancedSettings(dialog, "Ce que je veux mesurer");
    await dialog.getByRole("checkbox", { name: PAGE_USAGES[objective as keyof typeof PAGE_USAGES], exact: true }).check();
  }
  for (const [value, label] of Object.entries(PAGE_USAGES)) {
    const usage = dialog.getByRole("checkbox", { name: label, exact: true });
    if (value !== objective && await usage.isVisible()) await usage.uncheck();
  }
  await openScopeFilters(dialog);
  await dialog.getByLabel("Lots", { exact: true }).fill("Plomberie");
  await dialog.getByLabel("Niveaux", { exact: true }).fill(input.levels ?? "R+1");
  await dialog.getByLabel("Zones", { exact: true }).fill(input.zones ?? "Zone 1");
  await dialog.getByLabel("Éléments à relever", { exact: true }).fill(input.inclusions ?? "Vannes repérées");
  await dialog.getByLabel("Exclusions", { exact: true }).fill(input.exclusions ?? "RDC, Zone 2");
  // The choice of a measure sets its unit, among the step's advanced settings; a launch on a version names its
  // reviewer among the launch's.
  await openAdvancedSettings(dialog, "Ce que je veux mesurer");
  const unit = dialog.getByLabel("Unité de restitution", { exact: true });
  if (input.unit && await unit.isVisible()) await unit.fill(input.unit);
  await openAdvancedSettings(dialog);
  const reviewer = dialog.getByLabel("Responsable de la revue", { exact: true });
  if (await reviewer.isVisible()) await reviewer.fill("Réviseur ARMY");
  if (input.confirm !== false) await validateTakeoffPreparation(dialog);
  return dialog;
}

async function fillLegacyTakeoffPreparation(dialog: Container, input: PreparationInput) {
  await dialog.getByRole("button", /Mes documents$/).click();
  for (const source of input.sources) {
    await dialog.getByLabel(`Utiliser ${source}`, { exact: true }).check();
  }
  if (input.confirm !== false) await dialog.getByLabel("Je confirme les documents et les pages à analyser", { exact: true }).check();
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
  const lots = dialog.getByLabel("Lots", { exact: true });
  if (!(await lots.isVisible())) await dialog.getByText("Préciser le périmètre", { exact: true }).click();
  await lots.fill("Plomberie");
  await dialog.getByLabel("Niveaux", { exact: true }).fill(input.levels ?? "R+1");
  await dialog.getByLabel("Zones", { exact: true }).fill(input.zones ?? "Zone 1");
  await dialog.getByLabel("Éléments à relever", { exact: true }).fill(input.inclusions ?? "Vannes repérées");
  await dialog.getByLabel("Exclusions", { exact: true }).fill(input.exclusions ?? "RDC, Zone 2");
  if (input.confirm !== false) await dialog.getByLabel("Je confirme ce périmètre", { exact: true }).check();
  await dialog.getByRole("button", /Points à préciser$/).click();
  const unit = dialog.getByLabel("Unité de restitution", { exact: true });
  if (await unit.isVisible()) await unit.fill(input.unit ?? "u");
  await dialog.getByLabel("Base de mesure", { exact: true }).selectOption({ value: "documented" });
  if (input.confirm !== false) await dialog.getByLabel("Je confirme l’unité, la base de mesure et les réponses ci-dessus", { exact: true }).check();
  await dialog.getByRole("button", /Vérifier et lancer$/).click();
  await dialog.getByLabel("Responsable de la revue", { exact: true }).fill("Réviseur ARMY");
  if (input.confirm !== false) await dialog.getByLabel(/^Je confirme : résultats /).check();
  return dialog;
}

/**
 * Waits for the preparation to be saved. The page saves by itself after each change and shows no save status, only
 * its failure: its saved state is read from its `data-save-state`. The dialog keeps « Enregistrer maintenant ».
 */
export async function saveTakeoffPreparation(ui: Ui) {
  const dialog = await openTakeoffOptions(ui);
  if (await takeoffPreparationPage(ui).isVisible()) {
    await expect(ui.browser.locator("[data-save-state]")).toHaveAttribute("data-save-state", "saved", { timeout: 30_000 });
    return;
  }
  await dialog.getByRole("button", "Enregistrer maintenant", { exact: true }).click();
  await expect(dialog.getByText(/^Préparation enregistrée · révision \d+$/)).toBeVisible();
}
