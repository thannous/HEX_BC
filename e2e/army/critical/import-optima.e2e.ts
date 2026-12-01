import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import type { Browser } from "@e2e-dev/web";
import { expect, type App, type Screen } from "e2e";
import * as XLSX from "xlsx";

import {
  apiRequest,
  armyTest,
  createEstimateViaWizard,
  ownEstimate,
  readEstimate,
  recordEvidence,
  type ArmyEstimate,
  type ArmyState,
} from "./fixtures";

// Sub-lot 2.3 (P-16, D11, U-03, C-01): failure modes and expected values are in
// docs/testing/estimate-input-import-2.3.md. Written red before the 2.3 implementation.

type Envelope<T> = { ok: boolean; data: T };
type ImportRecord = {
  id: string;
  project_id: string;
  filename: string;
  source_format: string;
  status: string;
  row_count: number;
};

// Real OPTIMA header row (Feuil1!A1:O1 of the workbooks in docs/prd_file), line breaks included.
const OPTIMA_HEADERS = [
  "N°", "Désignation", "Uté", "Qté", "Prix\nUnitaire", "Prix\nTotal", "PR Fourniture unitaire",
  "PR Total\nfourniture", "Tps pose unitaire", "Tps pose unitaire majoré", "Tps pose total",
  "Coeff FO", "Coeff MO", "Majoration MO", "Taux horaire",
];
// The keys the upload stores for those headers (accents and separators normalized).
// Every suggestion outside these value targets must be a check column or a workbook parameter.

// Workbook parameters, row 2 (Feuil1!L2:O2): coefficients 1,3 / 1,3, additive majoration 0, 40 €/h.
const PARAMETERS = { coeffFo: 1.3, coeffMo: 1.3, majorationMo: 0, hourlyRateEuros: 40 };

// Oracle lines O1..O7 (reproductions/d4/D4-extraits.json): numbers only, no client designation
// (design §5.6). Stored line hours = Q × h/u; totals at fixed margin 1,30 and 40 €/h.
const ORACLE = [
  { id: "O1", unit: "ml", quantity: 20, supplyEuros: 54.66, hoursPerUnit: 1.991, lineHours: 39.82, totalCents: 349180 },
  { id: "O2", unit: "U", quantity: 3, supplyEuros: 95.63, hoursPerUnit: 1.75, lineHours: 5.25, totalCents: 64596 },
  { id: "O3", unit: "m2", quantity: 21, supplyEuros: 58.5, hoursPerUnit: 0, lineHours: 0, totalCents: 159705 },
  { id: "O4", unit: "ml", quantity: 1139, supplyEuros: 3.02, hoursPerUnit: 0.2, lineHours: 227.8, totalCents: 1631731 },
  { id: "O5", unit: "U", quantity: 1, supplyEuros: 20, hoursPerUnit: 6, lineHours: 6, totalCents: 33800 },
  { id: "O6", unit: "ml", quantity: 282, supplyEuros: 91.86, hoursPerUnit: 0.998, lineHours: 281.436, totalCents: 4831055 },
  { id: "O7", unit: "ml", quantity: 8, supplyEuros: 8.83, hoursPerUnit: 1.3, lineHours: 10.4, totalCents: 63263 },
];
// Σ 71 333,30 € (design §14, 2.3). The totals are checked against the imported worksheet amounts.

function workbookRows(prefix: string, parameters: typeof PARAMETERS = PARAMETERS) {
  const parameterRow = ["", "", "", 0, null, null, null, null, null, null, null,
    parameters.coeffFo, parameters.coeffMo, parameters.majorationMo, parameters.hourlyRateEuros];
  const lines = ORACLE.map((line) => {
    // Same cached values as the workbook formulas: J = I + I × N2, E = G × L2 + J × M2 × O2.
    const markedUpHours = line.hoursPerUnit + line.hoursPerUnit * parameters.majorationMo;
    const unitPrice = line.supplyEuros * parameters.coeffFo + markedUpHours * parameters.coeffMo * parameters.hourlyRateEuros;
    return [
      "", `${prefix} ${line.id}`, line.unit, line.quantity, unitPrice,
      Math.round(line.quantity * unitPrice * 100) / 100, line.supplyEuros, line.quantity * line.supplyEuros,
      line.hoursPerUnit, markedUpHours, line.quantity * markedUpHours, null, null, null, null,
    ];
  });
  return [OPTIMA_HEADERS, parameterRow, ...lines];
}

function businessSnapshot(estimate: ArmyEstimate) {
  const { version } = estimate;
  return {
    version: {
      id: version.id, project_id: version.project_id, version_number: version.version_number,
      calc_engine_version: version.calc_engine_version, margin_mode: version.margin_mode,
      margin_multiplier: version.margin_multiplier, tax_rate_bp: version.tax_rate_bp,
      total_ht_cents: version.total_ht_cents, total_tax_cents: version.total_tax_cents,
      total_ttc_cents: version.total_ttc_cents,
    },
    lines: estimate.items.filter((item) => item.item_type === "line").map((item) => ({
      id: item.id, title: item.title, description: item.description, quantity: item.quantity,
      unit_price_ht_cents: item.unit_price_ht_cents, k_fo: item.k_fo, h_mo: item.h_mo,
      h_mo_majoration: item.h_mo_majoration, k_mo: item.k_mo, labor_role_id: item.labor_role_id,
      line_total_ht_cents: item.line_total_ht_cents, source_metadata: item.source_metadata,
    })),
  };
}

type Ui = { app: App; screen: Screen; browser: Browser };

async function writeWorkbookFixture(army: ArmyState, name: string, sheet: XLSX.WorkSheet) {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, sheet, "Feuil1");
  const bytes = XLSX.write(workbook, { bookType: "xlsx", type: "buffer" }) as Buffer;
  const filename = `${army.projectName}-${name}.xlsx`;
  const directory = path.resolve(".e2e/army/critical/artifacts/fixtures");
  await mkdir(directory, { recursive: true });
  const fixturePath = path.join(directory, filename);
  await writeFile(fixturePath, bytes);
  return { filename, fixturePath, sha256: createHash("sha256").update(bytes).digest("hex") };
}

/**
 * Opens the affaire's import flow and selects the workbook in its upload step. The flow is loaded on
 * demand and the affaire page also holds the « Ajouter des pièces à l'affaire » input (several files):
 * wait for the upload step, target its single-file input, and select again until « Lancer l'import »
 * appears (a full campaign once selected the file before the step was ready).
 */
async function selectWorkbookInImportFlow({ screen, browser }: Ui, fixturePath: string) {
  await screen.getByRole("button", "Importer la DPGF", { exact: true }).tap();
  await expect(screen.getByText("Glissez-déposez votre fichier DPGF ici", { exact: true })).toBeVisible({
    timeout: 30_000,
  });
  const workbookInput = browser.locator('input[type="file"]:not([multiple])');
  expect(await workbookInput.count(), "single-file input of the import flow").toBe(1);
  const launch = screen.getByRole("button", "Lancer l'import", { exact: true });
  await expect.poll(async () => {
    if (!(await launch.isVisible())) await workbookInput.setInputFiles(fixturePath);
    return launch.isVisible();
  }, { timeout: 30_000 }).toBe(true);
  await launch.tap();
}

/** Uploads a workbook through the affaire's import flow and stays on the mapping step. */
async function uploadThroughAffaire(ui: Ui, projectId: string, fixturePath: string) {
  const { app, screen, browser } = ui;
  await app.open(`/dashboard/affaires/${projectId}?created=1`);
  await selectWorkbookInImportFlow(ui, fixturePath);
  const nextMapping = screen.getByRole("button", "Suivant : Aperçu", { exact: true });
  const editMapping = screen.getByRole("button", "Modifier le mapping", { exact: true });
  await expect.poll(async () => (await nextMapping.isVisible()) || (await editMapping.isVisible()), {
    timeout: 30_000,
  }).toBe(true);
  if (await editMapping.isVisible()) await editMapping.tap();
  await expect(nextMapping).toBeEnabled();
  const imports = await apiRequest<Envelope<ImportRecord[]>>(browser, "GET", `/api/imports?project_id=${projectId}`);
  expect(imports.status).toBe(200);
  return { importId: imports.body.data[0]?.id ?? null, nextMapping };
}

const EDITOR_URL = /\/dashboard\/estimates\/[0-9a-f-]{36}\/edit(?:[?#].*)?$/i;

async function confirmPreviewedImport({ screen, browser }: Ui, army: ArmyState, projectId: string) {
  const nextPreview = screen.getByRole("button", "Suivant : Confirmation", { exact: true });
  await expect(nextPreview).toBeEnabled({ timeout: 30_000 });
  await nextPreview.tap();
  const confirm = screen.getByRole("button", "Créer le chiffrage", { exact: true });
  await expect(confirm).toBeEnabled();
  await confirm.tap();
  await expect(screen.getByRole("heading", "Devis créé", { exact: true })).toBeVisible({ timeout: 45_000 });
  await screen.getByRole("button", "Continuer", { exact: true }).tap();
  const skipPlans = screen.getByRole("button", "Continuer sans ajouter de plans", { exact: true });
  await expect.poll(async () => EDITOR_URL.test(await browser.url()) || await skipPlans.isVisible(), {
    timeout: 30_000,
  }).toBe(true);
  if (await skipPlans.isVisible()) await skipPlans.tap();
  await expect(browser).toHaveURL(EDITOR_URL, { timeout: 30_000 });
  const versionId = (await browser.url()).match(/\/estimates\/([0-9a-f-]{36})\/edit/i)![1];
  ownEstimate(army, { projectId, versionId });
  return versionId;
}

// 2.3 review (E17): with a workbook rate that matches no active role, choosing « no role » in the
// preview sent the request back to « choose a role »; an owner without any active role could not
// import at all. The preview now offers an explicit « Aucun rôle (MO à 0 €/h) » choice.
armyTest(
  "OPTIMA workbook whose hourly rate matches no role imports after an explicit no-role choice",
  { session: "army", tags: ["critical", "dpgf", "optima"], platforms: ["web"], timeout: 240_000 },
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    let projectId: string | null = null;
    let importId: string | null = null;
    let versionId: string | null = null;
    let stage = "write-workbook";
    // The owned CI tenant has exactly one active role, at 40 €/h (run-tester-army-ci.ts).
    const parameters = { ...PARAMETERS, hourlyRateEuros: 45 };
    const rows = workbookRows(army.projectName, parameters);
    const fixture = await writeWorkbookFixture(army, "optima-sans-role", XLSX.utils.aoa_to_sheet(rows));
    await recordEvidence(army, "optima-no-role-input", { ...fixture, parameters, rows });

    try {
      stage = "create-estimate-with-coefficients";
      const initial = await createEstimateViaWizard(
        ui, { projectName: army.projectName, title: `${army.projectName} initial`, marginPercent: "30" }, army,
      );
      projectId = initial.projectId;

      stage = "upload-xlsx";
      const uploaded = await uploadThroughAffaire(ui, projectId, fixture.fixturePath);
      importId = uploaded.importId;
      await uploaded.nextMapping.tap();

      stage = "preview-choice-required";
      const linesPreview = screen.getByTestId("import-lines-preview");
      await expect(linesPreview).toBeVisible({ timeout: 30_000 });
      await expect(linesPreview).toContainText("Total : 570,706 h sur 6 lignes.");
      await expect(linesPreview).toContainText("Aucun rôle actif n’a le taux horaire du classeur");
      const role = screen.getByLabel("Rôle MO des heures importées", { exact: true });
      await expect(role).toHaveAttribute("aria-invalid", "true");
      // The refused choice names its reason to screen readers (aria-describedby), only while refused.
      const roleReason = () => browser.evaluate(() => {
        const ids = (document.getElementById("import-labor-role")?.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
        return ids.map((id) => document.getElementById(id)?.textContent ?? `<missing #${id}>`).join(" ").trim();
      });
      await expect.poll(roleReason).toContain("Aucun rôle actif n’a le taux horaire du classeur");
      const nextPreview = screen.getByRole("button", "Suivant : Confirmation", { exact: true });
      await expect(nextPreview).toBeDisabled();

      stage = "decline-role";
      await role.selectOption({ value: "none" });
      await expect(linesPreview).toContainText("Sans rôle, ces heures sont valorisées à 0 €/h.");
      await expect(role).not.toHaveAttribute("aria-invalid", "true");
      await expect.poll(roleReason).toBe("");

      stage = "confirm-import";
      versionId = await confirmPreviewedImport(ui, army, projectId);

      stage = "verify-persisted-estimate";
      const saved = await readEstimate(browser, versionId);
      await recordEvidence(army, "optima-no-role-result", { importId, result: businessSnapshot(saved) });
      const lines = saved.items.filter((item) => item.item_type === "line");
      expect(lines).toHaveLength(ORACLE.length);
      for (const line of ORACLE) {
        const actual = lines.find((item) => item.title === `${army.projectName} ${line.id}`);
        expect.soft(actual, `${line.id} hours without role`).toMatchObject({ h_mo: line.lineHours, labor_role_id: null });
      }
      expect(saved.version).toMatchObject({ project_id: projectId, version_number: 2, calc_engine_version: 3, sale_coefficient_fo: 1.3, sale_coefficient_mo: 1.3 });
      stage = "complete";
    } finally {
      await recordEvidence(army, "optima-no-role-owned-identities", {
        stage, projectId, importId, versionId, fixturePath: fixture.fixturePath, cleanup: "none", emails: "none",
      });
    }
  },
);

// 2.3 review: Excel stores a cell shown « 115 % » as 1,15; both upload parsers stored the
// fraction, so « Majoration MO (%) » imported ×0,0115 in silence. The cell now imports as the
// percent it shows.
armyTest(
  "percent-formatted « Majoration MO (%) » cell imports as the percent it shows",
  { session: "army", tags: ["critical", "dpgf"], platforms: ["web"], timeout: 240_000 },
  async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser };
    let projectId: string | null = null;
    let importId: string | null = null;
    let versionId: string | null = null;
    let stage = "write-workbook";
    const title = `${army.projectName} PCT`;
    const sheet = XLSX.utils.aoa_to_sheet([
      ["Désignation", "Qté", "Unité", "PR FO", "h MO", "Majoration MO (%)"],
      [title, 2, "u", 10, 1.5, 1.15],
    ]);
    sheet.F2!.z = "0%";
    const fixture = await writeWorkbookFixture(army, "majoration-pourcentage", sheet);
    await recordEvidence(army, "percent-cell-input", { ...fixture, majorationCell: { value: 1.15, format: "0%", shown: "115%" } });

    try {
      stage = "create-estimate";
      const initial = await createEstimateViaWizard(ui, { projectName: army.projectName, title: `${army.projectName} initial` }, army);
      projectId = initial.projectId;

      stage = "upload-xlsx";
      const uploaded = await uploadThroughAffaire(ui, projectId, fixture.fixturePath);
      importId = uploaded.importId;
      const sourceRow = (header: string) => screen.getByRole("row").filter({ has: screen.getByText(header, { exact: true }) });
      await expect(sourceRow("Majoration_MO_pct").getByRole("combobox")).toHaveValue("h_mo_majoration_percent");
      await sourceRow("h_MO").getByRole("combobox").selectOption({ value: "labor_hours_per_unit" });
      await uploaded.nextMapping.tap();

      stage = "confirm-import";
      versionId = await confirmPreviewedImport(ui, army, projectId);

      stage = "verify-persisted-estimate";
      const saved = await readEstimate(browser, versionId);
      const line = saved.items.find((item) => item.title === title);
      await recordEvidence(army, "percent-cell-result", { importId, versionId, line });
      expect(line).toMatchObject({ quantity: 2, unit_price_ht_cents: 1000, h_mo: 3, h_mo_per_unit: 1.5, h_mo_majoration: 1.15 });
      stage = "complete";
    } finally {
      await recordEvidence(army, "percent-cell-owned-identities", {
        stage, projectId, importId, versionId, fixturePath: fixture.fixturePath, cleanup: "none", emails: "none",
      });
    }
  },
);
