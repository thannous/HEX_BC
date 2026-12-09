import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect } from "e2e";
import { PDFDocument, StandardFonts } from "pdf-lib";

import { localClient } from "../takeoff/native-ui";
import { armyTest, createEstimateViaWizard, createLineViaApi, recordEvidence, type ArmyState } from "./fixtures";
import { createPlanSet, ownedTakeoffJobs, requireLocalPlansBackend, uploadSamplePlan } from "./plans-support";
import { fillTakeoffPreparation, openPreparationStep, openStepContent, openTakeoffPreparation, saveTakeoffPreparation } from "./preparation-support";

type Ui = Parameters<typeof createEstimateViaWizard>[0] & { army: ArmyState };
const options = { session: "army", trace: "off" as const, tags: ["critical", "local", "premetre", "building-levels"], timeout: 180_000 };

/**
 * A fictional set of plumbing sheets, one level per page, each printing its finished-floor line in the cartouche: the
 * basement in raw level, the ground floor, the first floor on two zones (same altitude), and the R+7 sheet that also
 * stands for the étage courant R+2 to R+6.
 */
const SHEETS = [
  { title: "PLOMBERIE SOUS-SOL", line: "Niveau brut NGF SS1 : 28,40" },
  { title: "PLOMBERIE REZ-DE-CHAUSSEE", line: "Niveau fini NGF RDC : 31,20" },
  { title: "PLOMBERIE R+1 ZONE 1", line: "Niveau fini NGF R+1 : 34,35" },
  { title: "PLOMBERIE R+1 ZONE 2", line: "Niveau fini NGF R+1 : 34,35" },
  { title: "PLOMBERIE ETAGE COURANT R+7", line: "Niveau fini NGF R+7 : 52,95" },
] as const;

async function levelSheetsPdf() {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (const sheet of SHEETS) {
    const page = pdf.addPage([842, 595]);
    page.drawRectangle({ x: 40, y: 40, width: 762, height: 515, borderWidth: 1 });
    page.drawText(sheet.title, { x: 560, y: 110, font, size: 10 });
    page.drawText(sheet.line, { x: 560, y: 90, font, size: 10 });
    page.drawText("Indice B", { x: 560, y: 70, font, size: 8 });
  }
  return pdf.save();
}

armyTest("LVL01 the cadrage reads the building's levels, the member completes the étage courant, corrects an altitude and saves", options, async ({ app, screen, browser, army }) => {
  const ui: Ui = { app, screen, browser, army };
  requireLocalPlansBackend();
  if (process.env.E2E_ARMY_BLOCK_WORKERS !== "1") throw new Error("The cadrage requires the campaign's worker-blocking server guard.");
  const estimate = await createEstimateViaWizard(ui, { projectName: `${army.runPrefix}-LVL01`, title: "Niveaux du bâtiment" }, army);
  await createLineViaApi(browser, estimate.versionId, `${army.runPrefix}-BASE`);
  const planSet = await createPlanSet(ui, army, estimate, `${army.runPrefix} plans`);
  const dir = await mkdtemp(join(tmpdir(), "army-level-sheets-"));
  const fixture = join(dir, "PLB-niveaux.pdf");
  const file = await (async () => {
    try {
      await writeFile(fixture, await levelSheetsPdf());
      return await uploadSamplePlan(ui, army, planSet, fixture);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  })();
  const jobs = ownedTakeoffJobs(browser, estimate);
  const { client } = await localClient();
  const stored = async () => {
    const stack = await client.from("takeoff_level_stacks").select("revision").eq("project_id", estimate.projectId).maybeSingle();
    if (stack.error) throw new Error(`Owned level stack read failed: ${stack.error.code}`);
    const levels = await client.from("takeoff_building_levels")
      .select("id,level,rank,altitude_m,altitude_nature,altitude_datum,altitude_source,proof_page,plans:takeoff_level_plans(page,basis)")
      .eq("project_id", estimate.projectId).order("rank", { ascending: false });
    if (levels.error) throw new Error(`Owned levels read failed: ${levels.error.code}`);
    return { revision: stack.data?.revision ?? 0, levels: levels.data };
  };

  await app.open(`/dashboard/affaires/${estimate.projectId}?view=estimate`);
  await openTakeoffPreparation(ui);
  let page = await fillTakeoffPreparation(ui, { sources: [file.file_name], confirm: false });
  await saveTakeoffPreparation(ui);
  await openPreparationStep(page, "Ce que je veux mesurer");
  let section = openStepContent(page, "Ce que je veux mesurer");
  await section.getByText("Niveaux du bâtiment", { exact: true }).click();
  await expect(section.getByText(/^Aucun niveau enregistré\./)).toBeVisible();
  await section.getByRole("button", "Lire les niveaux du dossier", { exact: true }).click();
  await expect(section.getByText(/^5 feuille\(s\) lue\(s\), 5 avec une altitude\./)).toBeVisible({ timeout: 60_000 });
  const names = () => section.getByRole("textbox", /^Nom du niveau /);
  await expect(names()).toHaveCount(4);
  await expect(section.getByText("Hauteur de SS1 à RDC : 2,80 m — natures différentes (fini au-dessus, brut au-dessous)", { exact: true })).toBeVisible();
  await expect(section.getByText("Hauteur de R+1 à R+7 : 18,60 m", { exact: true })).toBeVisible();
  const readScreenshot = await app.screenshot("LVL01-levels-read");

  // The R+7 sheet stands for R+2 to R+6: one gesture adds them, altitude unknown.
  await section.getByRole("button", "Étage courant… depuis la feuille du niveau R+7", { exact: true }).click();
  await section.getByLabel("De", { exact: true }).fill("R+2");
  await section.getByLabel("À", { exact: true }).fill("R+6");
  await section.getByRole("button", "Ajouter les niveaux", { exact: true }).click();
  await expect(names()).toHaveCount(9);
  // A corrected altitude becomes a typed value.
  await section.getByLabel("Altitude du niveau RDC", { exact: true }).fill("31,25");
  await section.getByRole("button", "Enregistrer les niveaux", { exact: true }).click();
  await expect(section.getByText("Niveaux enregistrés.", { exact: true })).toBeVisible();

  const saved = await stored();
  expect(saved.revision).toBe(1);
  expect(saved.levels.map((level) => [level.level, level.rank, level.altitude_source])).toEqual([
    ["R+7", 8, "reading"], ["R+6", 7, "unknown"], ["R+5", 6, "unknown"], ["R+4", 5, "unknown"], ["R+3", 4, "unknown"],
    ["R+2", 3, "unknown"], ["R+1", 2, "reading"], ["RDC", 1, "value"], ["SS1", 0, "reading"]]);
  expect(saved.levels.find((level) => level.level === "SS1")).toMatchObject({ altitude_m: 28.40, altitude_nature: "brut", altitude_datum: "NGF" });
  expect(saved.levels.find((level) => level.level === "RDC")).toMatchObject({ altitude_m: 31.25, proof_page: 2 });
  expect(saved.levels.find((level) => level.level === "R+1")?.plans).toEqual(expect.arrayContaining([
    { page: 3, basis: "printed" }, { page: 4, basis: "printed" }]));
  expect(saved.levels.find((level) => level.level === "R+4")?.plans).toEqual([{ page: 5, basis: "stands_for" }]);

  // Reopened, the stored stack shows without reading the plans again.
  await browser.reload();
  page = await openTakeoffPreparation(ui);
  await openPreparationStep(page, "Ce que je veux mesurer");
  section = openStepContent(page, "Ce que je veux mesurer");
  await section.getByText("Niveaux du bâtiment", { exact: true }).click();
  await expect(names()).toHaveCount(9);
  await expect(section.getByLabel("Altitude du niveau RDC", { exact: true })).toHaveValue("31,25");
  await expect(section.getByText(/feuille\(s\) lue\(s\)/)).toHaveCount(0);
  await expect(section.getByRole("button", "Enregistrer les niveaux", { exact: true })).toBeDisabled();
  expect((await stored()).revision).toBe(1);
  expect(await jobs.list()).toEqual([]);
  await recordEvidence(army, "LVL01-building-levels", { estimate, planSetId: planSet.id, fileId: file.id, saved,
    screenshots: [readScreenshot, await app.screenshot("LVL01-levels-saved")],
    boundary: "Fictional level sheets read by the server, completed and saved through the cadrage; no takeoff launched." });
});
