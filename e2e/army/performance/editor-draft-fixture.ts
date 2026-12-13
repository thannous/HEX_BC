import { createHash } from "node:crypto";
import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Browser } from "@e2e-dev/web";
import { expect, type App, type Screen } from "e2e";

import { rankSuggestions } from "../../../src/lib/estimates/suggestion-scoring";
import type { Database } from "../../../src/types/database";
import { apiRequest, ownEstimate, readEstimate, type ArmyState } from "../critical/fixtures";
import { ownedEstimateContext } from "../local/calculation-gate-support";
import { setTenantCalcPolicy } from "../local/engine-v3-persistence-support";
import { businessCorpus } from "../../fixtures/business/corpus";

type Ui = { app: App; browser: Browser; screen: Screen };
type Rule = Database["public"]["Tables"]["estimate_suggestion_rules"]["Row"];
const fixturePath = path.resolve(".e2e/army/performance/fixtures/editor.json");
const TITLES = ["Pose de fenêtres PVC", "Réparations des fenêtres", "PVC", "Cloison", "Enduit", "Isolation thermique", "Menuiserie"];
const KEYWORDS = ["pose de fenetre pvc", "fenêtres", "pose feneetre pvd", "reparation des feneetre", "pvc", "cloison", "enduit", "isolation thermique", "menuiserie"];
const UUID = /^[0-9a-f-]{36}$/i;

// A new receipt must not make an empty or reordered ranking its own oracle.
function verifySuggestions(receipt: { ruleCount: number; titles: Array<{ title: string; suggestions: Array<{ text: string }> }> }) {
  expect(receipt.titles.map(({ title }) => title)).toEqual(TITLES);
  for (const { suggestions } of receipt.titles) expect(suggestions.length).toBeGreaterThan(0);
  // An owner with other rules can also receive suggestions from that catalogue.
  if (receipt.ruleCount === 80) {
    expect(receipt.titles.map(({ suggestions }) => suggestions.map(({ text }) =>
      text.replace(/^ARMY performance rule /, "")))).toEqual([
      ["00 (score 100,00)", "01 (score 72,00)", "04 (score 72,00)", "02 (score 60,74)"],
      ["01 (score 72,00)", "03 (score 65,13)"],
      ["04 (score 100,00)", "00 (score 72,00)", "02 (score 59,33)"],
      ["05 (score 100,00)"],
      ["06 (score 100,00)"],
      ["07 (score 100,00)"],
      ["08 (score 100,00)"],
    ]);
  }
}

/** The existing UI importer preserves the real workbook hierarchy, values and provenance.
 * The temporary policy window affects only this owned local campaign's tenant. It is
 * closed before any measured edit, and no estimate status, access or email is changed. */
export async function editorDraftFixture(ui: Ui, army: ArmyState) {
  const corpus = businessCorpus();
  const workbook = corpus.lots.HYDRAULIQUE.path;
  const workbookSha256 = createHash("sha256").update(await readFile(workbook)).digest("hex");
  try {
    const retained = JSON.parse(await readFile(fixturePath, "utf8"));
    if (retained.schemaVersion !== "dogfood-editor-2" || retained.corpus !== corpus.identity ||
      retained.workbook?.sha256 !== workbookSha256 || !retained.runPrefix?.startsWith("ARMY-") ||
      retained.supabaseHost !== process.env.E2E_ALLOWED_SUPABASE_HOST || !UUID.test(retained.projectId) || !UUID.test(retained.versionId)) {
      throw new Error("The retained editor receipt does not identify this owned local fixture and selected corpus; prepare a new owned receipt explicitly.");
    }
    verifySuggestions(retained);
    return retained;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  await ui.app.open("/dashboard/affaires");
  const created = await apiRequest<{ ok: boolean; data: { project: { id: string }; version: { id: string } } }>(ui.browser, "POST", "/api/estimates", {
    project: { name: `${army.runPrefix} editor performance` },
    version: { expected_calc_engine_version: 3, title: `${army.runPrefix} performance anchor`, margin_multiplier: 1, discount_bp: 0, tax_rate_bp: 2000, rounding_mode: "none", max_section_depth: 3 },
  });
  expect([created.status, created.body.ok]).toEqual([201, true]);
  const projectId = created.body.data.project.id;
  ownEstimate(army, { projectId, versionId: created.body.data.version.id });
  const owner = await ownedEstimateContext(projectId);
  let versionId = "";
  await setTenantCalcPolicy(owner, { engine: 3, fo: "1.30", mo: "1.20", reason: `${army.runPrefix} editor performance fixture` });
  await ui.app.open(`/dashboard/affaires/${projectId}?created=1`);
  await ui.screen.getByRole("button", "Importer la DPGF", { exact: true }).tap();
  const launch = ui.screen.getByRole("button", "Lancer l'import", { exact: true });
  await expect(ui.screen.getByText("Glissez-déposez votre fichier DPGF ici", { exact: true })).toBeVisible({ timeout: 30_000 });
  const workbookInput = ui.browser.locator('input[type="file"]:not([multiple])');
  await expect.poll(async () => {
    if (!(await launch.isVisible())) await workbookInput.setInputFiles(path.resolve(workbook));
    return launch.isVisible();
  }, { timeout: 30_000 }).toBe(true);
  await launch.tap();
  const nextMapping = ui.screen.getByRole("button", "Suivant : Aperçu", { exact: true });
  const editMapping = ui.screen.getByRole("button", "Modifier les colonnes", { exact: true });
  await expect.poll(async () => await nextMapping.isVisible() || await editMapping.isVisible(), { timeout: 60_000 }).toBe(true);
  if (await editMapping.isVisible()) await editMapping.tap();
  await nextMapping.tap();
  await expect(ui.screen.getByText("Coefficients du classeur proposés : FO 1,3 · MO 1,3", { exact: true })).toBeVisible({ timeout: 120_000 });
  await ui.screen.getByRole("button", "Suivant : Confirmation", { exact: true }).tap();
  await ui.screen.getByRole("button", "Créer le chiffrage", { exact: true }).tap();
  await expect(ui.screen.getByRole("heading", "Devis créé", { exact: true })).toBeVisible({ timeout: 120_000 });
  await ui.screen.getByRole("button", "Continuer", { exact: true }).tap();
  const skipPlans = ui.screen.getByRole("button", "Ouvrir le chiffrage", { exact: true });
  const editorUrl = /\/dashboard\/estimates\/[0-9a-f-]{36}\/edit(?:[?#].*)?$/i;
  await expect.poll(async () => editorUrl.test(await ui.browser.url()) || await skipPlans.isVisible(), { timeout: 30_000 }).toBe(true);
  if (await skipPlans.isVisible()) await skipPlans.tap();
  await expect(ui.browser).toHaveURL(editorUrl, { timeout: 30_000 });
  versionId = (await ui.browser.url()).match(/\/estimates\/([0-9a-f-]{36})\/edit/i)![1]!;
  ownEstimate(army, { projectId, versionId });
  const state = await readEstimate(ui.browser, versionId);
  expect(state.items).toHaveLength(2031);
  expect(state.version.calc_engine_version).toBe(3);
  await expect(ui.screen.getByRole("grid", "Lignes de devis", { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(ui.screen.getByTestId("estimate-line-title-input").first()).toBeEnabled({ timeout: 60_000 });
  const targetLineId = await ui.browser.evaluate(() => document.querySelector('[data-testid="estimate-line-row"]')?.getAttribute("data-estimate-item-id") ?? null);
  if (!targetLineId) throw new Error("The real OPTIMA editor has no visible target line.");
  for (let index = 0; index < 80; index += 1) {
    const keyword = KEYWORDS[index] ?? `configuration hydraulique ${String(index).padStart(3, "0")}`;
    const response = await apiRequest(ui.browser, "POST", `/api/estimates/${versionId}/suggestion-rules`, {
      name: `ARMY performance rule ${String(index).padStart(2, "0")}`, match_value: keyword,
      // Imported v3 rows already have a unit and a rule cannot implicitly replace automatic K FO.
      k_mo: 1.15, position: index, is_active: true,
    });
    expect(response.status).toBe(201);
  }
  const detail = await apiRequest<{ data: { suggestion_rules: Rule[] } }>(ui.browser, "GET", `/api/estimates/${versionId}`);
  const rules = detail.body.data.suggestion_rules;
  const receipt = { schemaVersion: "dogfood-editor-2", corpus: corpus.identity, runPrefix: army.runPrefix, projectId, versionId,
    supabaseHost: process.env.E2E_ALLOWED_SUPABASE_HOST, targetLineId, expectedItems: state.items.length,
    expectedTotals: [state.version.total_ht_cents, state.version.total_tax_cents, state.version.total_ttc_cents], ruleCount: rules.length,
    workbook: { path: workbook, sha256: workbookSha256 },
    titles: TITLES.map((title) => ({ title, suggestions: rankSuggestions({ title, rules, limit: 5 })
      .map(({ rule, score }) => ({ value: rule.id, text: `${rule.name} (score ${score.toLocaleString("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })})` })) })),
  };
  verifySuggestions(receipt);
  await mkdir(path.dirname(fixturePath), { recursive: true });
  await writeFile(fixturePath, JSON.stringify(receipt, null, 2) + "\n", { flag: "wx" });
  return receipt;
}
