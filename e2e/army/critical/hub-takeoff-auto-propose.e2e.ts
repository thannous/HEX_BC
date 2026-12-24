import { expect } from "e2e";

import { localClient } from "../takeoff/native-ui";
import { armyTest, createEstimateViaWizard, createLineViaApi, recordEvidence, type ArmyState } from "./fixtures";
import { createPlanSet, duplicateHubVersion, markOwnedPlansAsIntake, ownedTakeoffJobs, requireLocalPlansBackend, uploadSamplePlan } from "./plans-support";
import { expectLaunchWithoutVersion, openPreparationStep, openTakeoffPreparation, retainPlan, takeoffZone, validateTakeoffPreparation } from "./preparation-support";

type Ui = Parameters<typeof createEstimateViaWizard>[0] & { army: ArmyState };
const options = { session: "army", trace: "off" as const, tags: ["critical", "local", "hub-auto-propose"], timeout: 180_000 };

// The takeoff of an affaire has one place on its page, its zone (lot 2): its state, the access to its options and the
// gesture its request allows. The former proposal, its 24-hour snooze and its permanent dismissal are gone; every former
// « Préparer le métré » leads to the zone and launches nothing. The options launch without a version.
async function openHubZone(ui: Ui, caseId: string, syncedIntake = false) {
  requireLocalPlansBackend();
  const estimate = await createEstimateViaWizard(ui, { projectName: `${ui.army.runPrefix}-${caseId}`, title: "ARMY zone du métré" }, ui.army);
  // The current hub exposes its plans sidebar once the estimate has a working base.
  await createLineViaApi(ui.browser, estimate.versionId, `${ui.army.runPrefix}-BASE`);
  const set = await createPlanSet(ui, ui.army, estimate, "Plans synchronises dossier");
  const file = await uploadSamplePlan(ui, ui.army, set);
  if (syncedIntake) await markOwnedPlansAsIntake(ui.army, estimate, set, file);
  await ui.app.open(`/dashboard/affaires/${estimate.projectId}#plans`);
  const zone = takeoffZone(ui);
  const plansSection = ui.browser.locator("section").filter({ has: ui.screen.getByRole("heading", "Plans, preuves & exceptions", { exact: true }) });
  await expect(zone).toBeVisible();
  await expect(plansSection).toBeVisible();
  return { estimate, set, file, zone, plansSection };
}

async function readAutoProposeKeys(ui: Ui) {
  return ui.browser.evaluate(() => Object.keys(localStorage).filter((key) => key.startsWith("takeoff-auto-propose")));
}

armyTest("HUB06 the takeoff's zone stays after a reload: no snooze, no dismissal, nothing launched by reading it", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { estimate, set, zone } = await openHubZone(ui, "HUB06");
  const jobs = ownedTakeoffJobs(ui.browser, estimate);
  await expect(zone.getByText("Non démarré", { exact: true })).toBeVisible();
  await expect(zone.getByText("Aucune analyse des plans pour le moment. Lancez-la depuis les options du métré.", { exact: true })).toBeVisible();
  await expect(ui.screen.getByRole("button", "Me rappeler plus tard", { exact: true })).toHaveCount(0);
  await expect(ui.screen.getByRole("button", "Ne plus proposer pour cette affaire", { exact: true })).toHaveCount(0);
  await expect(ui.screen.getByRole("region", "Préparation du métré", { exact: true })).toHaveCount(0);
  await ui.browser.reload();
  await expect(zone).toBeVisible();
  await expect(zone.getByRole("button", "Options du métré", { exact: true })).toBeVisible();
  expect(await readAutoProposeKeys(ui)).toEqual([]);
  expect(await jobs.list()).toEqual([]);
  await recordEvidence(ui.army, "HUB06-zone-persistent", { estimate, planSetId: set.id, snoozeKeys: [], jobsAfterReads: 0 });
});

armyTest("HUB07 every former launch of the affaire leads to its zone, by keyboard too, and launches nothing", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { estimate, zone, plansSection } = await openHubZone(ui, "HUB07");
  const jobs = ownedTakeoffJobs(ui.browser, estimate);
  await expect(ui.screen.getByRole("button", "Préparer le métré", { exact: true })).toHaveCount(0);
  // The « Plus » menu, by keyboard: its item focuses the zone.
  const more = ui.screen.getByRole("button", "Plus", { exact: true });
  await more.focus();
  await ui.browser.keyboard.press("Enter");
  const item = ui.screen.getByRole("menuitem", "État du métré", { exact: true });
  await expect(item).toBeVisible();
  await expect(ui.screen.getByRole("menuitem", "Préparer le métré", { exact: true })).toHaveCount(0);
  await item.focus();
  await ui.browser.keyboard.press("Enter");
  await expect(zone).toBeFocused();
  // The plans card leads there too.
  await plansSection.getByRole("button", "État du métré", { exact: true }).click();
  await expect(zone).toBeFocused();
  // The old overview bookmark focuses the zone in « Métrés ».
  await ui.app.open(`/dashboard/affaires/${estimate.projectId}?view=overview#metre`);
  await expect(ui.screen.getByRole("navigation", "Navigation de l'affaire", { exact: true })
    .getByRole("link", "Métrés", { exact: true })).toHaveAttribute("aria-current", "page");
  await expect(zone).toBeFocused();
  expect(await jobs.list()).toEqual([]);
  await recordEvidence(ui.army, "HUB07-zone-entries", { estimate, entries: ["menu", "plans-card", "anchor"], keyboard: true, jobs: 0 });
});

armyTest("HUB09 intake-synced plans retain provenance, and their launch waits for the brief's confirmation", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { estimate, set, plansSection } = await openHubZone(ui, "HUB09", true);
  const provenance = /synchronis|depuis le dossier|sans reupload|affaire-intake/i;
  await expect(plansSection.getByText(provenance).first()).toBeVisible();
  const dialog = await openTakeoffPreparation(ui);
  await openPreparationStep(dialog, "Mes documents");
  await expect(dialog.getByLabel("Jeu de plans à analyser", { exact: true })).toHaveValue(set.id);
  await expect(dialog.getByText("Plans synchronisés depuis les pièces confirmées du dossier. Toutes les pages des plans retenus sont analysées par défaut.", { exact: true })).toHaveCount(0);
  await expectLaunchWithoutVersion(dialog);
  // The choices can be saved, but no launch is offered beside the one the confirmed brief starts: nothing to pay for yet.
  await expect(dialog.getByText("Vous pourrez choisir les plans à analyser en confirmant le brief.", { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", /^Réglages IA /)).toHaveCount(0);
  await expect(dialog.getByRole("button", "Lancer le métré", { exact: true })).toBeDisabled();
  await recordEvidence(ui.army, "HUB09-intake-provenance", { estimate, planSetId: set.id, hubProvenance: true, dialogProvenance: false, launch: "after the brief" });
});

armyTest("HUB10 an affaire with two versions launches without naming either, and opening its options creates no draft", options, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const { estimate, file } = await openHubZone(ui, "HUB10");
  const current = await duplicateHubVersion(ui.browser, ui.army, estimate);
  await ui.browser.reload();
  const dialog = await openTakeoffPreparation(ui);
  await retainPlan(dialog, file.file_name);
  await expectLaunchWithoutVersion(dialog);
  await validateTakeoffPreparation(dialog);
  await expect(dialog.getByRole("button", "Lancer le métré", { exact: true })).toBeEnabled();
  const { client } = await localClient();
  const versions = await client.from("estimate_versions").select("id").eq("project_id", estimate.projectId);
  expect(versions.error).toBeNull();
  expect(versions.data!.map(({ id }) => id).sort()).toEqual([estimate.versionId, current.versionId].sort());
  await recordEvidence(ui.army, "HUB10-no-version-target", { source: estimate, current, versions: versions.data!.length,
    boundary: "The launch itself, without any draft, runs in AUTO06 (local)." });
});
