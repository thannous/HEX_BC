import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";

import ExcelJS from "exceljs";
import { expect } from "e2e";

import { seedLegacyAffaire, seedLegacyLines, signUpCreatorOwner } from "../local/engine-v3-creators-support";

import {
  apiRequest,
  armyTest,
  createEstimateViaWizard,
  createLineViaApi,
  ownEstimate,
  readEstimate,
  recordEvidence,
  resolveDownload,
  setLineCoreValues,
  type ArmyState,
} from "./fixtures";

type Ui = Parameters<typeof createEstimateViaWizard>[0];

// Failure plan and independent centime oracles: docs/testing/commercial-rounding.md.
// Engine 3 rounds net HT before calculating TVA. The historical modes have their own journey.
async function expectSavedRounding(
  ui: Ui,
  versionId: string,
  expected: { mode: string; step: number; ht: number; ttc: number },
  army: ArmyState,
  label: string,
) {
  await expect.poll(async () => {
    const { version } = await readEstimate(ui.browser, versionId);
    return {
      mode: version.rounding_mode, step: version.rounding_step_cents,
      ht: version.total_ht_cents, ttc: version.total_ttc_cents,
    };
  }, { timeout: 30_000, intervals: [500] }).toEqual(expected);
  const snapshot = await readEstimate(ui.browser, versionId);
  await recordEvidence(army, `rounding-${label}`, {
    versionId, expected,
    actual: {
      mode: snapshot.version.rounding_mode,
      step: snapshot.version.rounding_step_cents,
      ht: snapshot.version.total_ht_cents,
      ttc: snapshot.version.total_ttc_cents,
      adjustment: snapshot.version.rounding_adjustment_cents,
    },
    lines: snapshot.items.filter((item) => item.item_type === "line").map((item) => ({
      id: item.id, title: item.title, quantity: item.quantity,
      unitPrice: item.unit_price_ht_cents, taxRate: item.tax_rate_bp,
    })),
  });
  return snapshot;
}

async function openSettings(ui: Ui, versionId: string) {
  await ui.browser.goto(`/dashboard/estimates/${versionId}/edit?openSettings=rounding`, { waitUntil: "domcontentloaded" });
  await expect(ui.screen.getByLabel("Arrondi", { exact: true })).toBeVisible();
}

// A reloaded editor renders before it holds its draft lease: it stays read-only and its sync
// status reads « Connexion… » (« Verrouillé » while the unloaded page still holds it) until then.
// apiRequest sends the page's lock session, so an API write waits for the state in which the
// user could write, « À jour » or « Sauvegardé ». Otherwise it gets 409: LOCK_REQUIRED, or
// CONFLICT while the unloaded page still holds the lease.
async function waitForEditorLease(ui: Ui) {
  await expect(ui.screen.getByTestId("estimate-page-toolbar-autosave-status"))
    .toHaveText(/^(À jour|Sauvegardé)$/, { timeout: 30_000 });
}

async function saveSettings(ui: Ui) {
  await ui.screen.getByRole("button", "Enregistrer le paramétrage", { exact: true }).tap();
  await expect(ui.screen.getByRole("button", "Enregistrer le paramétrage", { exact: true })).toBeEnabled();
}

async function downloadWorkbook(download: { path: string; absolutePath: string; suggestedFilename: string }) {
  const absolutePath = await resolveDownload(download);
  const bytes = await readFile(absolutePath);
  expect(Array.from(bytes.subarray(0, 4))).toEqual([0x50, 0x4b, 0x03, 0x04]);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(absolutePath);
  return { workbook, artifact: {
    path: absolutePath, suggestedFilename: download.suggestedFilename,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  } };
}

armyTest(
  "commercial rounding uses lower steps from creation through save reload exports and print",
  { session: "army", tags: ["critical", "commercial-rounding"], timeout: 240_000 },
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    // Exercise the wizard's actual selected mode, not an API-only creation.
    await app.open("/dashboard/estimates/new");
    await screen.getByLabel(/Nom du projet/).fill(army.projectName);
    await screen.getByLabel(/Titre de la version/).fill(`${army.runPrefix} rounding`);
    await screen.getByRole("button", "Suivant", { exact: true }).tap();
    for (const component of ["FO", "MO"]) {
      const field = screen.getByLabel(`Coefficient de vente ${component}`, { exact: true });
      await field.fill("1");
      await field.press("Tab");
    }
    await screen.getByLabel(/TVA \(%\)/).fill("20");
    await screen.getByLabel(/TVA \(%\)/).press("Tab");
    await screen.getByLabel("Arrondi", { exact: true }).selectOption({ value: "100" });
    await screen.getByRole("button", "Suivant", { exact: true }).tap();
    const [created] = await Promise.all([
      browser.waitForResponse("**/api/estimates", { timeout: 60_000 }),
      screen.getByRole("button", /Créer le chiffrage|Creer le chiffrage/).tap(),
    ]);
    expect(created.status).toBe(201);
    const response = await created.json<{ ok: boolean; data: { project: { id: string }; version: { id: string } } }>();
    expect(response.ok).toBe(true);
    const ids = { projectId: response.data.project.id, versionId: response.data.version.id };
    ownEstimate(army, ids);
    await expect(browser).toHaveURL(/\/estimates\/[0-9a-f-]{36}\/edit/, { timeout: 60_000 });
    expect((await readEstimate(browser, ids.versionId)).version.rounding_mode).toBe("down");
    const title = `${army.runPrefix} rounding line`;
    // Item creation seeds the hierarchy and a neutral line, not the saved footer.
    // The real editor must price and save it before persistence can be asserted.
    // The created editor is still taking its lease when the address changes: seeding then answered 409 once on main.
    await waitForEditorLease(ui);
    await createLineViaApi(browser, ids.versionId, title, { description: "u" });
    await browser.reload();
    await expect(screen.getByRole("grid", "Lignes de devis", { exact: true })).toBeVisible();
    await setLineCoreValues(ui, title, { quantity: "1", unitPriceHt: "760,63" });
    await screen.getByLabel(`Prix d’achat unitaire HT pour ${title}`, { exact: true }).press("ControlOrMeta+s");
    await expectSavedRounding(ui, ids.versionId, { mode: "down", step: 100, ht: 76000, ttc: 91200 }, army, "created");
    await openSettings(ui, ids.versionId);
    await expect(screen.getByLabel("Arrondi", { exact: true })).toHaveValue("100");

    for (const [step, ht, ttc] of [[1000, 76000, 91200], [5000, 75000, 90000], [10000, 70000, 84000], [1, 76063, 91276], [100, 76000, 91200]]) {
      const mode = step === 1 ? "none" : "down";
      const value = step === 1 ? "none" : String(step);
      await screen.getByLabel("Arrondi", { exact: true }).selectOption({ value });
      await saveSettings(ui);
      await expectSavedRounding(ui, ids.versionId, { mode, step, ht, ttc }, army, `step-${step}`);
      await openSettings(ui, ids.versionId);
      await expect(screen.getByLabel("Arrondi", { exact: true })).toHaveValue(value);
    }
    await screen.getByTestId("estimate-editor-drawer-close-button").tap();
    await screen.getByRole("button", "Exporter", { exact: true }).tap();
    const standard = await downloadWorkbook(await browser.waitForDownload(
      () => screen.getByRole("button", "Excel (.xlsx)", { exact: true }).tap(), { timeout: 60_000 },
    ));
    const summary = standard.workbook.getWorksheet("Resume");
    expect(Boolean(summary)).toBe(true);
    const footer: Record<string, ExcelJS.CellValue> = {};
    summary!.eachRow((row) => { footer[row.getCell(1).text] = row.getCell(2).value; });
    const taxLabel = Object.keys(footer).find((label) => /^TVA 20 % sur 760,00/.test(label));
    expect(taxLabel).toBeDefined();
    const expectedFooter = { "Total HT brut": 760.63, "Arrondi commercial": -0.63, "Total HT net": 760, [taxLabel!]: 152, "Total TTC": 912 };
    const actualFooter = Object.fromEntries(Object.keys(expectedFooter).map((key) => [key, footer[key]]));
    await recordEvidence(army, "rounding-xlsx", { artifact: standard.artifact, expected: expectedFooter, actual: actualFooter });
    expect(actualFooter).toEqual(expectedFooter);
    await screen.getByTestId("estimate-page-toolbar-more-actions-button").tap();
    const dpgf = await downloadWorkbook(await browser.waitForDownload(
      () => screen.getByTestId("estimate-page-toolbar-export-dpgf-button").tap(), { timeout: 60_000 },
    ));
    const dpgfRows: ExcelJS.CellValue[][] = [];
    dpgf.workbook.getWorksheet("Données")!.eachRow((row) => {
      if (row.getCell(3).text.trim() === title) dpgfRows.push([4, 5, 8].map((column) => row.getCell(column).value));
    });
    await recordEvidence(army, "rounding-dpgf", { artifact: dpgf.artifact, rows: dpgfRows });
    expect(dpgfRows).toEqual([[1, "u", 760.63]]);
    await browser.goto(`/dashboard/estimates/${ids.versionId}/print?price_mode=unit_and_total&detail_level=lines`, { waitUntil: "domcontentloaded" });
    await expect(screen.getByRole("heading", "Devis", { exact: true })).toBeVisible();
    await expect(screen.getByTestId("estimate-v3-document-totals")).toBeVisible();
    const print = await browser.evaluate(() => Array.from(
      document.querySelectorAll('[data-testid="estimate-v3-document-totals"] dt')
    ).filter(term => term.getClientRects().length > 0).map(term => ({
      label: (term.textContent ?? "").replace(/\s+/g, " ").trim(),
      value: (term.nextElementSibling?.textContent ?? "").replace(/\s+/g, " ").trim(),
    })));
    await recordEvidence(army, "rounding-print", { versionId: ids.versionId, footer: print });
    expect(print).toEqual([
      { label: "Total HT brut", value: "760,63 €" },
      { label: "Arrondi commercial", value: "−0,63 €" },
      { label: "Total HT net", value: "760,00 €" },
      { label: "TVA 20 % sur 760,00 €", value: "152,00 €" },
      { label: "Total TTC", value: "912,00 €" },
    ]);
    await browser.goto(`/dashboard/estimates/${ids.versionId}/edit`, { waitUntil: "domcontentloaded" });
    await waitForEditorLease(ui);
    await setLineCoreValues(ui, title, { quantity: "1", unitPriceHt: "761,00" });
    // Explicit save qualifies the exact-multiple boundary; autosave has its own suite.
    await screen.getByLabel(`Prix d’achat unitaire HT pour ${title}`, { exact: true }).press("ControlOrMeta+s");
    await expectSavedRounding(ui, ids.versionId, { mode: "down", step: 100, ht: 76100, ttc: 91320 }, army, "exact-multiple");
    await browser.reload();
    await expect(screen.getByLabel(`Prix d’achat unitaire HT pour ${title}`, { exact: true })).toHaveValue("761.00");
  },
);

armyTest(
  "commercial rounding displays historical modes explicitly and preserves them on unrelated saves",
  { session: "army", tags: ["critical", "commercial-rounding"], timeout: 180_000 },
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    const owner = await signUpCreatorOwner(ui, army);
    const ids = await seedLegacyAffaire(army, owner, army.projectName, { title: `${army.runPrefix} historical rounding` });
    await seedLegacyLines(ui, ids.versionId, [{
      title: `${army.runPrefix} historical line`, item_type: "line", line_nature: "supply_only",
      quantity: 1, unit_price_ht_cents: 76063, tax_rate_bp: 2000, k_fo: 1,
    }]);
    await app.open(`/dashboard/estimates/${ids.versionId}/edit`);
    for (const [mode, step, ttc, optionLabel] of [
      ["nearest", 100, 91300, "Réglage conservé : au plus proche, pas de 1,00 €"],
      ["up", 1000, 92000, "Réglage conservé : au palier supérieur, pas de 10,00 €"],
      ["down", 250, 91250, "Réglage conservé : au palier inférieur, pas de 2,50 €"],
    ] as const) {
      await waitForEditorLease(ui);
      const before = await readEstimate(browser, ids.versionId);
      const seeded = await apiRequest<{ error?: { code?: string } }>(browser, "PATCH", `/api/estimates/${ids.versionId}`, {
        rounding_mode: mode, rounding_step_cents: step,
        expected_content_revision: before.version.content_revision,
      }, { "If-Match": before.version.updated_at });
      expect(seeded.status, seeded.body.error?.code ?? "without error code").toBe(200);
      await openSettings(ui, ids.versionId);
      await expect(screen.getByRole("option", optionLabel, { exact: true })).toBeSelected();
      const updatedTitle = `${army.runPrefix} keep-${mode}`;
      await screen.getByLabel("Titre", { exact: true }).fill(updatedTitle);
      await saveSettings(ui);
      await expect.poll(async () => (await readEstimate(browser, ids.versionId)).version.title,
        { timeout: 30_000, intervals: [500] }).toBe(updatedTitle);
      await expectSavedRounding(ui, ids.versionId, { mode, step, ht: 76063, ttc }, army, `historical-${mode}`);
      await openSettings(ui, ids.versionId);
      await expect(screen.getByLabel("Titre", { exact: true })).toHaveValue(updatedTitle);
      await expect(screen.getByRole("option", optionLabel, { exact: true })).toBeSelected();
      const drawer = screen.getByRole("dialog", "Paramétrage du devis", { exact: true });
      await drawer.getByRole("button", "Fermer", { exact: true }).tap();
      await expect(drawer).toBeHidden();
    }
  },
);
