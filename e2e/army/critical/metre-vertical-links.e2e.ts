import { expect } from "e2e";

import { localClient } from "../takeoff/native-ui";
import { armyTest, createEstimateViaWizard, recordEvidence, type ArmyState } from "./fixtures";

type Ui = Parameters<typeof createEstimateViaWizard>[0] & { army: ArmyState };
const options = { session: "army", trace: "off" as const, tags: ["critical", "local", "premetre", "vertical-links"], timeout: 240_000 };

/**
 * A fictional building: a basement and twelve floors, 3,15 m apart in NGF (finished floors), saved as typed values
 * through the member's own writer, as the cadrage's « Niveaux du bâtiment » would.
 */
const LEVELS = ["SS1", "RDC", ...Array.from({ length: 11 }, (_, index) => `R+${index + 1}`)]
  .map((level, rank) => ({ level, rank, altitude_m: Math.round((28.05 + 3.15 * rank) * 100) / 100 }));

armyTest("MVL01 the estimator declares a series of verticals in a gaine, checks each tronçon's calculation and its subtotal, and saves", options, async ({ app, screen, browser, army }) => {
  const ui: Ui = { app, screen, browser, army };
  const estimate = await createEstimateViaWizard(ui, { projectName: `${army.runPrefix}-MVL01`, title: "Liaisons verticales" }, army);
  const { client } = await localClient();
  const stack = await client.rpc("save_takeoff_level_stack", { p_project_id: estimate.projectId, p_expected_revision: 0, p_levels: LEVELS.map((level) => ({
    id: null, building: "", level: level.level, rank: level.rank, altitude_m: level.altitude_m, altitude_nature: "fini", altitude_datum: "NGF",
    altitude_source: "value", proof: null, plans: [] })) });
  if (stack.error) throw new Error(`Owned level stack save failed: ${stack.error.code}`);
  const stored = async () => {
    const register = await client.from("takeoff_vertical_registers").select("revision").eq("project_id", estimate.projectId).maybeSingle();
    if (register.error) throw new Error(`Owned register read failed: ${register.error.code}`);
    const verticals = await client.from("takeoff_verticals").select("nature,number,rank,shaft:takeoff_vertical_shafts(number)")
      .eq("project_id", estimate.projectId).order("rank");
    if (verticals.error) throw new Error(`Owned verticals read failed: ${verticals.error.code}`);
    const runs = await client.from("takeoff_vertical_runs").select("id", { count: "exact", head: true }).eq("project_id", estimate.projectId);
    if (runs.error) throw new Error(`Owned runs read failed: ${runs.error.code}`);
    return { revision: register.data?.revision ?? 0, verticals: verticals.data, runs: runs.count ?? 0 };
  };

  // From the métré of the affaire, its « Liaisons verticales ».
  await app.open(`/dashboard/affaires/${estimate.projectId}/takeoff`);
  await screen.getByRole("button", /^Plus · Autres actions du métré$/).click();
  await screen.getByRole("menuitem", "Liaisons verticales", { exact: true }).click();
  await expect(screen.getByRole("heading", "Liaisons verticales", { exact: true })).toBeVisible();
  await expect(screen.getByText("Aucune liaison verticale", { exact: true })).toBeVisible();

  // A series of three EU in a new gaine: the names are announced before adding.
  const adding = screen.getByRole("group", "Ajouter une liaison verticale", { exact: true });
  await adding.getByLabel("Nombre", { exact: true }).fill("3");
  await adding.getByLabel("Gaine", { exact: true }).selectOption({ value: "new" });
  await expect(adding.getByText(/^Ajoutera EU\.1 à EU\.3, avec un tronçon proposé/)).toBeVisible();
  await adding.getByRole("button", "Ajouter 3 liaisons", { exact: true }).click();
  await expect(screen.getByRole("article", /^Liaison EU\./)).toHaveCount(3);

  // Each tronçon is proposed from the lowest to the highest level; the estimator stops EU.1 at R+3, and the calculation
  // shows both altitudes, the difference, then the complement and its note.
  const eu1 = screen.getByRole("article", "Liaison EU.1", { exact: true });
  await eu1.getByLabel("Niveau haut du tronçon 1 de EU.1", { exact: true }).selectOption({ label: "R+3" });
  await eu1.getByLabel("Complément du tronçon 1 de EU.1", { exact: true }).fill("0,50");
  await eu1.getByLabel("Motif du complément du tronçon 1 de EU.1", { exact: true }).fill("Raccordement en pied");
  await expect(eu1.getByText("R+3 (40,65) − SS1 (28,05) = 12,60 + 0,50 (Raccordement en pied) = 13,10 m", { exact: true })).toBeVisible();
  // Two spellings of one material and of one outside diameter make one line; a nominal size (« DN ») stays apart.
  for (const [vertical, material, diameter] of [["EU.1", "PVC", "Ø100"], ["EU.2", "pvc", "ø 100 mm"], ["EU.3", "PVC", "DN 100"]] as const) {
    const block = screen.getByRole("article", `Liaison ${vertical}`, { exact: true });
    await block.getByLabel(`Matériau du tronçon 1 de ${vertical}`, { exact: true }).fill(material);
    await block.getByLabel(`Diamètre du tronçon 1 de ${vertical}`, { exact: true }).fill(diameter);
  }
  await expect(screen.getByRole("article", "Liaison EU.2", { exact: true })
    .getByText("R+11 (65,85) − SS1 (28,05) = 37,80 m", { exact: true })).toBeVisible();

  // The subtotal under GT 1: the DN 100 line (EU.3: 37,80 m, 12 slabs), then the Ø100 line (EU.1 and EU.2: 13,10 + 37,80 m,
  // 4 + 12 slabs); the affaire's totals say the same.
  for (const table of [screen.getByRole("table", "Sous-total GT 1", { exact: true }),
    screen.getByRole("table", "Totaux de l’affaire par nature, matériau et diamètre", { exact: true })]) {
    await expect(table.getByRole("row")).toHaveCount(3);
    await expect(table.getByRole("row").nth(1)).toHaveText("EU PVC DN 100 1 37,80 12 aucun");
    await expect(table.getByRole("row").nth(2)).toHaveText("EU PVC Ø100 2 50,90 16 aucun");
  }
  const editedScreenshot = await app.screenshot("MVL01-series-and-subtotal");

  await screen.getByRole("button", "Enregistrer les liaisons verticales", { exact: true }).click();
  await expect(screen.getByText("Liaisons verticales enregistrées.", { exact: true })).toBeVisible();
  const saved = await stored();
  expect(saved.revision).toBe(1);
  expect(saved.verticals.map((vertical) => [vertical.nature, vertical.number, (vertical.shaft as unknown as { number: number } | null)?.number ?? null]))
    .toEqual([["EU", "1", 1], ["EU", "2", 1], ["EU", "3", 1]]);
  expect(saved.runs).toBe(3);

  // Reopened, the rubric shows as saved, with its calculation.
  await browser.reload();
  await expect(screen.getByRole("article", /^Liaison EU\./)).toHaveCount(3);
  await expect(screen.getByText("R+3 (40,65) − SS1 (28,05) = 12,60 + 0,50 (Raccordement en pied) = 13,10 m", { exact: true })).toBeVisible();
  await expect(screen.getByRole("button", "Enregistrer les liaisons verticales", { exact: true })).toBeDisabled();

  await recordEvidence(army, "MVL01-vertical-links", { estimate, saved,
    screenshots: [editedScreenshot, await app.screenshot("MVL01-vertical-links-saved")],
    boundary: "Fictional levels saved through the member's writer; verticals declared, saved and reread through the page on an owned local affaire." });
});
