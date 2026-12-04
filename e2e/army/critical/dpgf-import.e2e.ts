import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { expect } from "e2e";

import {
  apiRequest,
  armyTest,
  createEstimateViaWizard,
  ownEstimate,
  readEstimate,
  recordEvidence,
  type ArmyEstimate,
  type ArmyItem,
} from "./fixtures";
import { dpgfZonePdf, ZONE_HEADERS, ZONE_PAGE } from "../takeoff/dpgf-pdf-zone-fixture";
import { approvePdfImport, namePdfColumns, projectDpgfImports, readPdfZone } from "../takeoff/dpgf-pdf-zone-support";

type Envelope<T> = { ok: boolean; data: T };
type ImportRecord = {
  id: string;
  project_id: string;
  filename: string;
  source_format: string;
  status: string;
  parse_mode: string;
  row_count: number;
};
type Preview = {
  validation: { is_valid: boolean };
  rows: Array<{
    row_index: number;
    raw_row: Record<string, unknown>;
    mapped_row: Record<string, unknown>;
    missing_required_fields: string[];
  }>;
};
type ExpectedLine = {
  reference: string;
  title: string;
  quantityText: string;
  quantity: number;
  unit: string;
  priceText: string;
  priceCents: number;
  totalText: string;
  totalHtCents: number;
  taxCents: number;
  totalTtcCents: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function csvCell(value: string): string {
  return `"${value.replaceAll("\"", "\"\"")}"`;
}

function metadata(item: ArmyItem): Record<string, unknown> {
  const value = item.source_metadata;
  expect(value !== null && typeof value === "object" && !Array.isArray(value)).toBe(true);
  return value as Record<string, unknown>;
}

function businessSnapshot(estimate: ArmyEstimate) {
  const version = estimate.version;
  return {
    project: estimate.project,
    version: {
      id: version.id,
      project_id: version.project_id,
      version_number: version.version_number,
      title: version.title,
      status: version.status,
      margin_mode: version.margin_mode,
      margin_multiplier: version.margin_multiplier,
      margin_bp: version.margin_bp,
      tax_rate_bp: version.tax_rate_bp,
      discount_bp: version.discount_bp,
      rounding_mode: version.rounding_mode,
      total_ht_cents: version.total_ht_cents,
      total_tax_cents: version.total_tax_cents,
      total_ttc_cents: version.total_ttc_cents,
    },
    items: estimate.items,
  };
}

(["business", "opaque"] as const).forEach((headerStyle) => armyTest(
  headerStyle === "business"
    ? "CSV DPGF becomes a new estimate with exact values, zero quantities and canonical provenance"
    : "opaque CSV DPGF headers preserve every row and canonical provenance",
  { session: "army", tags: ["critical", "dpgf"], platforms: ["web"], timeout: 120_000 },
  async ({ app, screen, browser, army }) => {
    let projectId: string | null = null;
    let initialVersionId: string | null = null;
    let importedVersionId: string | null = null;
    let importId: string | null = null;
    let mappingId: string | null = null;
    let stage = "create-estimate";
    const token = createHash("sha256").update(army.runPrefix).digest("hex").slice(0, 12);
    const headers = headerStyle === "business"
      ? ["Référence article", "Désignation", "Quantité", "Unité", "Prix fourniture", "Montant HT"]
        .map((label) => `${label} ${token}`)
      : ["a", "b", "c", "d", "e", "f"].map((suffix) => `h_${token}_${suffix}`);
    // The upload API exposes normalized source keys; retain accented CSV input.
    const sourceHeaders = headerStyle === "business"
      ? ["Reference_article", "Designation", "Quantite", "Unite", "Prix_fourniture", "Montant_HT"]
        .map((label) => `${label}_${token}`)
      : headers;
    const targets = ["hex_code", "designation", "quantity", "unit", "unit_price_ht", "total_ht"];
    const mapping = Object.fromEntries(sourceHeaders.map((header, index) => [header, targets[index]]));
    const expected: ExpectedLine[] = [
      {
        reference: `${army.projectName}-R01`, title: `${army.projectName} – Tube; cuivre`,
        quantityText: "2,5", quantity: 2.5, unit: "m", priceText: "12,50", priceCents: 1250,
        totalText: "31,25", totalHtCents: 4145, taxCents: 829, totalTtcCents: 4974,
      },
      {
        reference: `${army.projectName}-R02`, title: `${army.projectName} – Vanne "laiton"`,
        quantityText: "1", quantity: 1, unit: "u", priceText: "65,00", priceCents: 6500,
        totalText: "65,00", totalHtCents: 8619, taxCents: 1724, totalTtcCents: 10343,
      },
      {
        reference: `${army.projectName}-R03`, title: `${army.projectName} – Réserve à quantité zéro`,
        quantityText: "0", quantity: 0, unit: "u", priceText: "7,25", priceCents: 725,
        totalText: "0,00", totalHtCents: 0, taxCents: 0, totalTtcCents: 0,
      },
    ];
    const rows = expected.map((line) => [
      line.reference, line.title, line.quantityText, line.unit, line.priceText, line.totalText,
    ]);
    const csv = `\uFEFF${[headers, ...rows].map((row) => row.map(csvCell).join(";")).join("\r\n")}\r\n`;
    const filename = `${army.projectName}-dpgf.csv`;
    const fixtureDirectory = path.resolve(".e2e/army/critical/artifacts/fixtures");
    await mkdir(fixtureDirectory, { recursive: true });
    const fixturePath = path.join(fixtureDirectory, filename);
    await writeFile(fixturePath, csv, "utf8");
    await recordEvidence(army, "dpgf-input", {
      fixturePath, filename, sha256: createHash("sha256").update(csv).digest("hex"),
      encoding: "utf-8-bom", delimiter: ";", headerStyle, mapping, expected,
      expectedTotals: { ht: 12764, tax: 2553, ttc: 15317 },
    });

    try {
      const initial = await createEstimateViaWizard(
        { app, screen, browser },
        { projectName: army.projectName, title: `${army.projectName} initial` },
        army
      );
      ({ projectId, versionId: initialVersionId } = initial);
      ownEstimate(army, initial);
      const before = await readEstimate(browser, initial.versionId);
      expect(before.version).toMatchObject({
        version_number: 1, margin_mode: "fixed", margin_multiplier: 1,
        tax_rate_bp: 2000, discount_bp: 0, rounding_mode: "none",
      });
      expect(before.items).toHaveLength(0);
      await recordEvidence(army, "dpgf-initial-version", businessSnapshot(before));

      stage = "upload-csv";
      await app.open(`/dashboard/affaires/${projectId}?created=1`);
      await screen.getByRole("button", "Importer la DPGF", { exact: true }).tap();
      await browser.locator('input[type="file"]').setInputFiles(fixturePath);
      await screen.getByRole("button", "Lancer l'import", { exact: true }).tap();

      const nextMapping = screen.getByRole("button", "Suivant : Aperçu", { exact: true });
      const editMapping = screen.getByRole("button", "Modifier le mapping", { exact: true });
      await expect.poll(async () => (await nextMapping.isVisible()) || (await editMapping.isVisible()), {
        timeout: 30_000,
      }).toBe(true);
      if (await editMapping.isVisible()) await editMapping.tap();
      await expect(nextMapping).toBeVisible();

      const imports = await apiRequest<Envelope<ImportRecord[]>>(
        browser, "GET", `/api/imports?project_id=${projectId}`
      );
      expect(imports.status).toBe(200);
      expect(imports.body.ok).toBe(true);
      expect(imports.body.data).toHaveLength(1);
      const imported = imports.body.data[0];
      importId = imported.id;
      expect(importId).toMatch(UUID);
      await recordEvidence(army, "dpgf-raw-import", imported);
      expect(imported).toMatchObject({
        project_id: projectId, filename, source_format: "csv", status: "completed",
        row_count: 3,
      });

      stage = "map-columns";
      const sourceRow = (header: string) => screen.getByRole("row")
        .filter({ has: screen.getByText(header, { exact: true }) });
      const column = (header: string) => sourceRow(header).getByRole("combobox");
      for (const header of sourceHeaders) await column(header).selectOption({ value: "" });
      await expect(nextMapping).toBeDisabled();
      await column(sourceHeaders[0]).selectOption({ value: "designation" });
      await column(sourceHeaders[1]).selectOption({ value: "designation" });
      await expect(nextMapping).toBeDisabled();
      await expect(sourceRow(sourceHeaders[1])).toContainText("Conflit");
      // The conflicting select names its reason to screen readers (aria-describedby), only while in conflict.
      const conflictReason = (label: string) => browser.evaluate((name) => {
        const select = [...document.querySelectorAll("select")].find((node) => node.getAttribute("aria-label") === name);
        const ids = (select?.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
        return ids.map((id) => document.getElementById(id)?.textContent ?? `<missing #${id}>`).join(" ").trim();
      }, label);
      await expect.poll(() => conflictReason(`Champ cible pour ${sourceHeaders[1]}`)).toContain(`aussi assigné à ${sourceHeaders[0]}`);
      for (const [header, target] of Object.entries(mapping)) {
        await column(header).selectOption({ value: target });
      }
      await expect(nextMapping).toBeEnabled();
      await expect.poll(() => conflictReason(`Champ cible pour ${sourceHeaders[1]}`)).toBe("");
      await nextMapping.tap();

      const preview = await apiRequest<Envelope<Preview>>(browser, "POST", "/api/mappings", {
        action: "preview", import_id: importId, mapping, limit: 20,
      });
      expect(preview.status).toBe(200);
      expect(preview.body.ok).toBe(true);
      expect(preview.body.data.validation.is_valid).toBe(true);
      expect(preview.body.data.rows).toHaveLength(3);
      for (const [index, line] of expected.entries()) {
        const row = preview.body.data.rows[index];
        expect(row.row_index).toBe(index);
        expect(row.raw_row).toEqual(Object.fromEntries(sourceHeaders.map((header, cell) => [header, rows[index][cell]])));
        expect(row.mapped_row).toMatchObject({
          hex_code: line.reference, designation: line.title, quantity: line.quantityText,
          unit: line.unit, unit_price_ht: line.priceText, total_ht: line.totalText,
        });
        expect(row.missing_required_fields).toHaveLength(0);
      }
      await recordEvidence(army, "dpgf-mapping-preview", { importId, mapping, preview: preview.body.data });

      stage = "confirm-import";
      const nextPreview = screen.getByRole("button", "Suivant : Confirmation", { exact: true });
      await expect(nextPreview).toBeEnabled();
      await nextPreview.tap();
      const confirm = screen.getByRole("button", "Créer le chiffrage", { exact: true });
      await expect(confirm).toBeEnabled();
      await confirm.tap();
      await expect(screen.getByRole("heading", "Devis créé", { exact: true })).toBeVisible({ timeout: 45_000 });
      await screen.getByRole("button", "Continuer", { exact: true }).tap();
      const skipPlans = screen.getByRole("button", "Continuer sans ajouter de plans", { exact: true });
      await expect.poll(async () => {
        return /\/dashboard\/estimates\/[0-9a-f-]{36}\/edit(?:[?#].*)?$/i.test(await browser.url()) || await skipPlans.isVisible();
      }, { timeout: 30_000 }).toBe(true);
      if (await skipPlans.isVisible()) await skipPlans.tap();
      await expect(browser).toHaveURL(/\/dashboard\/estimates\/[0-9a-f-]{36}\/edit(?:[?#].*)?$/, { timeout: 30_000 });
      importedVersionId = (await browser.url()).match(/\/estimates\/([0-9a-f-]{36})\/edit/i)![1];
      ownEstimate(army, { projectId: initial.projectId, versionId: importedVersionId });
      expect(importedVersionId).not.toBe(initial.versionId);

      stage = "verify-persisted-estimate";
      await expect(screen.getByRole("heading", "Éditer le chiffrage", { exact: true })).toBeVisible();
      const saved = await readEstimate(browser, importedVersionId);
      expect(saved.project).toEqual(before.project);
      expect(saved.version).toMatchObject({
        project_id: initial.projectId, version_number: 2,
        calc_engine_version: 3, sale_coefficient_fo: 1.3, sale_coefficient_mo: 1.2, tax_rate_bp: 2000,
        discount_bp: 0, rounding_mode: "none",
        total_ht_cents: 12764, total_tax_cents: 2553, total_ttc_cents: 15317,
      });
      const sections = saved.items.filter((item) => item.item_type === "section");
      const lines = saved.items.filter((item) => item.item_type === "line");
      expect(sections).toHaveLength(1);
      expect(lines).toHaveLength(3);
      const root = sections[0];
      expect(root).toMatchObject({ parent_id: null, source_provider: "dpgf", source_file_name: filename });
      expect(metadata(root)).toMatchObject({ import_id: importId, kind: "import_root" });
      const observedMappingIds = new Set<string>();
      const mappedRowIds = new Set<string>();
      for (const [index, line] of expected.entries()) {
        const found = lines.filter((item) => item.title === line.title);
        expect(found).toHaveLength(1);
        const actual = found[0];
        expect(actual).toMatchObject({
          parent_id: root.id, position: index + 1, unit_code: line.unit === "m" ? "ml" : line.unit,
          quantity: line.quantity, unit_price_ht_cents: line.priceCents, tax_rate_bp: 2000,
          line_total_ht_cents: line.totalHtCents, line_tax_cents: line.taxCents,
          line_total_ttc_cents: line.totalTtcCents,
          source_provider: "dpgf", source_file_name: filename, source_job_id: null, source_page: null,
          selected_supplier_price_id: null,
        });
        const provenance = metadata(actual);
        expect(provenance).toMatchObject({ import_id: importId, row_index: index });
        expect(provenance).not.toHaveProperty("_timax_provenance");
        expect(provenance.mapping_id).toMatch(UUID);
        expect(provenance.mapped_row_id).toMatch(UUID);
        observedMappingIds.add(provenance.mapping_id as string);
        mappedRowIds.add(provenance.mapped_row_id as string);
        await expect(screen.getByLabel(`Quantité pour ${line.title}`, { exact: true })).toBeVisible();
      }
      expect(observedMappingIds.size).toBe(1);
      expect(mappedRowIds.size).toBe(3);
      mappingId = [...observedMappingIds][0];
      const initialAfter = await readEstimate(browser, initial.versionId);
      expect(businessSnapshot(initialAfter)).toEqual(businessSnapshot(before));
      await recordEvidence(army, "dpgf-persisted-result", {
        importId, mappingId, mappedRowIds: [...mappedRowIds],
        imported: businessSnapshot(saved), initialUnchanged: true,
      });

      stage = "verify-reload";
      await app.open(`/dashboard/estimates/${importedVersionId}/edit`);
      await expect(screen.getByRole("heading", "Éditer le chiffrage", { exact: true })).toBeVisible();
      const reloaded = await readEstimate(browser, importedVersionId);
      expect(businessSnapshot(reloaded)).toEqual(businessSnapshot(saved));
      for (const line of expected) {
        await expect(screen.getByLabel(`Quantité pour ${line.title}`, { exact: true })).toBeVisible();
      }
      await recordEvidence(army, "dpgf-reloaded-result", {
        unchangedAfterReload: true, result: businessSnapshot(reloaded),
      });
      stage = "complete";
    } finally {
      // Retain own import IDs even if the flow fails before a version URL appears.
      const retainedImports = projectId === null ? null : await apiRequest<Envelope<ImportRecord[]>>(
        browser, "GET", `/api/imports?project_id=${projectId}`
      ).then((response) => response.status === 200 && response.body.ok
        ? response.body.data.map((item) => ({ id: item.id, projectId: item.project_id, filename: item.filename }))
        : null).catch(() => null);
      await recordEvidence(army, "dpgf-owned-identities", {
        stage, projectId, initialVersionId, importedVersionId, importId, mappingId,
        fixturePath, retainedImports, cleanup: "none", emails: "none",
      });
    }
  }
));

armyTest("DPGF03 generic mapping keeps catalogue linking a two-row dry run", {
  session: "army", trace: "off", tags: ["critical", "dpgf", "catalogue"], timeout: 180_000,
}, async ({ app, browser, screen, army }) => {
  const bytes = await readFile(path.resolve("e2e/fixtures/dpgf-minimal.csv"));
  const filename = `${army.runPrefix}-catalogue-dry-run.csv`;
  const directory = path.resolve(".e2e/army/critical/artifacts/fixtures");
  await mkdir(directory, { recursive: true });
  const fixturePath = path.join(directory, filename);
  await writeFile(fixturePath, bytes);
  let importId: string | null = null;
  let stage = "upload";
  await recordEvidence(army, "catalogue-dry-run-input", {
    fixturePath, filename, sha256: createHash("sha256").update(bytes).digest("hex"),
    expected: { dry_run: true, scanned_rows: 2, created_catalogue_count: 0, linkedPlusUnmatched: 2 },
  });
  try {
    await app.open("/dashboard/imports");
    await expect(screen.getByRole("heading", /Import DPGF/i)).toBeVisible();
    const fileInput = screen.getByLabel("Fichier DPGF à importer", { exact: true, visible: true });
    await recordEvidence(army, "catalogue-dry-run-upload-controls", {
      matchingInputs: await browser.locator("#import-file-input").count(),
      visibleInputs: await fileInput.count(),
    });
    await expect(fileInput).toHaveCount(1);
    await expect(fileInput).toBeVisible();
    await fileInput.setInputFiles(fixturePath);
    const importButton = screen.getByRole("button", /^(Importer|Lancer l['’]import)$/i, { visible: true });
    await expect(importButton).toHaveCount(1);
    await importButton.tap();
    const mapLink = screen.getByRole("link", /Mapper les colonnes/i);
    await expect(mapLink).toBeVisible({ timeout: 60_000 });
    const mapHref = await mapLink.getAttribute("href");
    expect(mapHref).not.toBeNull();
    importId = new URL(mapHref!, app.baseUrl).searchParams.get("import_id");
    expect(importId).toMatch(UUID);
    await recordEvidence(army, "catalogue-dry-run-import", { importId, filename });
    await mapLink.tap();
    await expect(browser).toHaveURL(/\/dashboard\/mappings\?import_id=/i);
    await expect(screen.getByRole("heading", /Mapping DPGF/i)).toBeVisible();
    stage = "mapping";
    for (const field of ["hex_code", "designation", "unit_price_ht"]) {
      const row = browser.locator("table.data-table tbody tr").filter({ hasText: field }).first();
      await expect(row).toBeVisible();
      await row.getByRole("combobox").selectOption({ value: field });
    }
    await screen.getByRole("button", /Enregistrer le mapping/i).tap();
    const saved = screen.getByText(/Mapping enregistr[ée] avec succ[eè]s/i);
    const memoryError = screen.getByText(/Impossible de mettre a jour la memoire de mapping/i);
    await expect.poll(async () => await saved.isVisible() || await memoryError.isVisible(), { timeout: 60_000 }).toBe(true);
    if (await saved.isVisible()) await screen.getByRole("link", /Lier au catalogue/i).tap();
    else await app.open(`/dashboard/catalogue?import_id=${importId}`);
    await expect(browser).toHaveURL(/\/dashboard\/catalogue\?import_id=/i);
    stage = "catalogue-simulation";
    await screen.getByRole("tab", /Liaison lignes import[ée]es/i).tap();
    await expect(browser.locator("#catalogue-link-import-id")).toHaveValue(importId!);
    await screen.getByLabel(/Simulation/i).check();
    const responsePromise = browser.waitForResponse("**/api/catalogue", { timeout: 60_000 });
    await screen.getByRole("button", /Lancer la liaison/i).tap();
    const response = await responsePromise;
    expect(response.status).toBe(200);
    const payload = await response.json<Envelope<{
      import_id: string; dry_run: boolean; scanned_rows: number; created_catalogue_count: number;
      linked_count: number; unmatched_count: number;
    }>>();
    const summary = payload.data;
    await recordEvidence(army, "catalogue-dry-run-result", { importId, status: response.status, summary });
    expect(summary).toMatchObject({ import_id: importId, dry_run: true, scanned_rows: 2, created_catalogue_count: 0 });
    expect(summary.linked_count + summary.unmatched_count).toBe(2);
    await expect(screen.getByText(/Simulation termin[ée]e|Liaison termin[ée]e/i)).toBeVisible({ timeout: 60_000 });
    stage = "complete";
  } finally {
    await recordEvidence(army, "catalogue-dry-run-identities", { stage, importId, filename, fixturePath, retained: true });
  }
});

armyTest("DPGFZONE01 lit, corrige et approuve une zone scannée depuis le fichier joint", {
  session: "army", trace: "off", tags: ["critical", "import-formats", "local"], timeout: 240_000,
}, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  await browser.setViewport({ width: 1600, height: 940 });
  const ids = await createEstimateViaWizard(ui, { projectName: `${army.runPrefix}-DPGFZONE01`, title: "Zone scannée fictive" }, army);
  const before = await readEstimate(browser, ids.versionId);
  const filename = "dpgf-fictive-scan.pdf";
  const bytes = await dpgfZonePdf("scan");
  const sourceSha256 = createHash("sha256").update(bytes).digest("hex");
  await app.open(`/dashboard/affaires/${ids.projectId}?created=1`);
  const exact = { exact: true } as const;
  await screen.getByRole("button", "Importer la DPGF", exact).click();
  await browser.locator('input[type="file"]').setInputFiles({ name: filename, mimeType: "application/pdf", buffer: bytes });
  const approve = screen.getByRole("button", approvePdfImport, exact);
  await expect(approve).toBeDisabled({ timeout: 30_000 });
  expect(await projectDpgfImports(ui, ids.projectId)).toEqual([]);

  const canceled = await readPdfZone(ui, "ocr");
  await canceled.cells(0).nth(1).fill("Saisie abandonnée");
  await canceled.dialog.getByRole("button", "Annuler", exact).click();
  await expect(canceled.dialog).toBeHidden();
  await expect(approve).toBeDisabled();
  expect(await projectDpgfImports(ui, ids.projectId)).toEqual([]);
  expect((await readEstimate(browser, ids.versionId)).items).toEqual(before.items);

  const review = await readPdfZone(ui, "ocr");
  const readScreenshot = await app.screenshot("dpgf-zone-scan-original-et-cellules");
  await namePdfColumns(review);
  await review.table.getByRole("textbox", "Désignation, ligne 1", exact).fill("Tube cuivre corrigé");
  await review.table.getByRole("textbox", "Prix unitaire HT, ligne 1", exact).fill("13,40");
  await review.table.getByRole("textbox", "Total HT, ligne 1", exact).fill("33,50");
  // The committed spelling and unit come from the human review as well.
  await review.table.getByRole("textbox", "Désignation, ligne 2", exact).fill("Réserve chantier");
  await review.table.getByRole("textbox", "Unité, ligne 2", exact).fill("m²");
  await expect(review.table.getByRole("textbox", "Quantité, ligne 2", exact)).toHaveValue("");
  expect(await projectDpgfImports(ui, ids.projectId)).toEqual([]);
  await review.dialog.getByRole("button", "Valider cette zone", exact).click();
  await expect(review.dialog).toBeHidden();
  await expect(screen.getByText(`Zone validée · page ${ZONE_PAGE} · scan`, exact)).toBeVisible();
  await expect(approve).toBeEnabled();
  expect(await projectDpgfImports(ui, ids.projectId)).toEqual([]);
  await approve.click();

  const next = screen.getByRole("button", "Suivant : Aperçu", exact);
  const edit = screen.getByRole("button", "Modifier le mapping", exact);
  await expect.poll(async () => await next.isVisible() || await edit.isVisible(), { timeout: 45_000 }).toBe(true);
  if (await edit.isVisible()) await edit.click();
  const fields = ["hex_code", "designation", "unit", "quantity", "unit_price_ht", "total_ht"];
  for (const [index, column] of ZONE_HEADERS.entries()) {
    await screen.getByRole("combobox", `Champ cible pour ${column}`, exact).selectOption({ value: fields[index] });
  }
  await next.click();
  const imported = await projectDpgfImports(ui, ids.projectId);
  expect(imported).toEqual([expect.objectContaining({ id: expect.any(String), filename, row_count: 3 })]);
  await screen.getByRole("button", "Suivant : Confirmation", exact).click();
  await screen.getByRole("button", "Créer le chiffrage", exact).click();
  await expect(screen.getByRole("heading", "Devis créé", exact)).toBeVisible({ timeout: 45_000 });
  await screen.getByRole("button", "Continuer", exact).click();
  const estimateEdit = /\/estimates\/([0-9a-f-]{36})\/edit/;
  const skipPlans = screen.getByRole("button", "Continuer sans ajouter de plans", exact);
  await expect.poll(async () => estimateEdit.test(await browser.url()) || await skipPlans.isVisible()).toBe(true);
  if (await skipPlans.isVisible()) await skipPlans.click();
  await expect(browser).toHaveURL(estimateEdit);
  const versionId = (await browser.url()).match(estimateEdit)![1];
  ownEstimate(army, { projectId: ids.projectId, versionId });
  expect(versionId).not.toBe(ids.versionId);

  const saved = await readEstimate(browser, versionId);
  const lines = saved.items.filter(item => item.item_type === "line");
  const expected = [
    { title: "Tube cuivre corrigé", quantity: 2.5, unit_code: "ml", unit_price_ht_cents: 1340 },
    { title: "Réserve chantier", quantity: 0, unit_code: "m2", unit_price_ht_cents: 725, line_total_ht_cents: 0 },
    { title: "Vanne laiton", quantity: 1, unit_code: "u", unit_price_ht_cents: 123456 },
  ];
  expect(lines).toHaveLength(expected.length);
  for (const expectedLine of expected) {
    expect(lines.find(line => line.title === expectedLine.title)).toMatchObject({
      ...expectedLine, source_provider: "dpgf", source_file_name: filename, source_page: ZONE_PAGE,
      source_metadata: { import_id: imported[0].id, _timax_provenance: {
        origin: "user_reviewed_region", reading_method: "ocr", source_sha256: sourceSha256,
      } },
    });
  }
  await browser.reload();
  await expect(screen.getByLabel("Quantité pour Tube cuivre corrigé", exact)).toBeVisible({ timeout: 30_000 });
  expect((await readEstimate(browser, versionId)).items).toEqual(saved.items);
  expect((await readEstimate(browser, ids.versionId)).items).toEqual(before.items);
  await recordEvidence(army, "DPGFZONE01", { filename, sourceSha256, versionId, input: { headers: review.headers, rows: review.rows },
    lines, totals: saved.version.total_ht_cents, screenshot: readScreenshot, cancellationUnchanged: true });
});

armyTest("DPGFZONE03 approuve une zone scannée depuis Imports sans l’associer à une affaire", {
  session: "army", trace: "off", tags: ["critical", "dpgf", "pdf", "local"], timeout: 180_000,
}, async ({ app, screen, browser, army }) => {
  const ui = { app, screen, browser, army };
  const exact = { exact: true } as const;
  await browser.setViewport({ width: 1600, height: 940 });
  await app.open("/dashboard/imports");
  await expect(screen.getByRole("heading", /Import DPGF/i)).toBeVisible();
  const filename = `${army.runPrefix}-import-zone-fictive.pdf`;
  const bytes = await dpgfZonePdf("scan");
  const sourceSha256 = createHash("sha256").update(bytes).digest("hex");
  const matchingImports = async () => {
    const reply = await apiRequest<Envelope<ImportRecord[]>>(browser, "GET", "/api/imports");
    expect(reply.status).toBe(200);
    return reply.body.data.filter(row => row.filename === filename);
  };
  const file = screen.getByLabel("Fichier DPGF à importer", { ...exact, visible: true });
  await expect(file).toHaveCount(1);
  await file.setInputFiles({ name: filename, mimeType: "application/pdf", buffer: bytes });
  const approve = screen.getByRole("button", approvePdfImport, exact);
  await expect(approve).toBeDisabled({ timeout: 30_000 });
  const review = await readPdfZone(ui, "ocr");
  await namePdfColumns(review);
  await review.table.getByRole("textbox", "Désignation, ligne 1", exact).fill("Tube cuivre relu dans Imports");
  const screenshot = await app.screenshot("dpgf-zone-imports-generique");
  await review.dialog.getByRole("button", "Valider cette zone", exact).click();
  await expect(review.dialog).toBeHidden();
  await expect(screen.getByText(`Zone validée · page ${ZONE_PAGE} · scan`, exact)).toBeVisible();
  expect(await matchingImports()).toEqual([]);
  await approve.click();

  const mapping = screen.getByRole("link", /Mapper les colonnes/i);
  await expect(mapping).toBeVisible({ timeout: 45_000 });
  const href = await mapping.getAttribute("href");
  const importId = new URL(href!, app.baseUrl).searchParams.get("import_id");
  expect(importId).toMatch(UUID);
  expect(await matchingImports()).toEqual([expect.objectContaining({ id: importId, project_id: null,
    source_format: "pdf", status: "completed", row_count: 3 })]);
  await mapping.click();
  await expect(screen.getByRole("heading", /Mapping DPGF/i)).toBeVisible();
  await recordEvidence(army, "DPGFZONE03", { filename, id: importId, sourceSha256, screenshot });
});
