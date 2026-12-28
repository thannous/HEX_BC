import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import * as XLSX from "xlsx";
import { expect, type Screen } from "e2e";

import { COSTING_WORKBOOK_SHEET } from "@/lib/catalogue/costing-workbook";
import { headersOf, KIT_LINE_TYPES, MERGEONE_SHEETS, MERGEONE_WORKBOOK_VERSION } from "@/lib/catalogue/mergeone-workbook-format";

import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { readWidthThreshold } from "../stylesheet-threshold-support";
import type { CostingWorkbookImportReport, CostingWorkbookSupplierReferenceReport } from "@/lib/catalogue/costing-workbook-contract";
import type { CostingWorkbookSuggestionsRequest } from "@/lib/catalogue/costing-workbook-suggestions-contract";
import type { CatalogueImportBatchPage } from "@/lib/catalogue/import-review-contract";

import { apiRequest, armyTest, recordEvidence } from "./fixtures";

type Envelope<T> = { ok: boolean; data: T; error?: { code: string; message: string } };
type Browser = Parameters<typeof apiRequest>[0];
type SupplyType = { id: string; code: string; name: string };
type Product = { id: string; reference: string | null; designation: string; catalogue_status: string; unit_price_cents: number };
type CatalogueItem = Product & {
  product_type: string | null; material: string | null; grade: string | null; dimensions: string | null;
  unit: string | null; reliability_score: number | null; supply_type_id: string | null;
};

// TI-690, lot 1. Failure modes, written before the journey was first run against the product:
// - something is written before the office has seen the preview, or confirming writes twice;
// - the preview's counts are wrong or not said in words: new drafts, articles already in the catalogue,
//   drafts without a supply type, the supplier references left for purchasing (lot 2), the rows to check;
// - (CAT07) an ordinary list of articles, with neither the « All_data » sheet nor the costing workbook's columns, is
//   refused; its usual headers need a click; its drafts lose their unit or their price (« 12,50 € », a thousands
//   separator), or get a family the file does not give;
// - an imported article is validated (it must stay a draft), loses its reliability mark, its unit or its price,
//   or gets another supply type than the company's own with the proposed code;
// - an article already in the catalogue is modified;
// - the catalogue cannot be shown on its drafts from the import page;
// - importing the same workbook again creates anything;
// - (TI-711) a price corrected in the screen is not the draft's price, or the Excel values are sent instead;
// - (TI-711) an article already in the catalogue at another price is not shown as a gap, or is modified;
// - (TI-711) the drafts of an import can only be validated one by one, an incomplete draft is validated with the
//   others, or undoing the import removes an article somebody validated;
// - (lot 4a) the main import is sent without a recap of what it does, or a filter of the preview hides rows that
//   it still imports, with nothing said.
const HEADERS = [
  "Fiabilité (/10)", "ID", "Matériau", "Dimension", "Caractéristique", "Précision", "norme", "Qté", "Unité",
  "PR. FO", "Type FO", "K FO", "h MO", "Type MO", "K MO", "Commentaire", "h / \"", "soudure (\")",
  "F1_nom", "F1_prix", "F1_ref", "F1_URL", "F2_nom", "F2_prix", "F2_ref", "F2_URL",
  "F3_nom", "F3_prix", "F3_ref", "F3_URL", "Type_ligne",
];
type Cell = string | number | null;
const row = (values: Record<string, Cell>): Cell[] => HEADERS.map((header) => (header in values ? values[header] : null));

async function cataloguePage(browser: Browser, query: string, status: "draft" | "validated") {
  const response = await apiRequest<Envelope<{ items: CatalogueItem[] }>>(
    browser, "GET", `/api/catalogue?view=page&q=${encodeURIComponent(query)}&catalogue_status=${status}&size=25`,
  );
  expect(response.status).toBe(200);
  return response.body.data.items;
}

async function catalogueItem(browser: Browser, id: string) {
  const response = await apiRequest<Envelope<{ items: Array<Record<string, unknown>> }>>(
    browser, "GET", `/api/catalogue?id=${id}&include_inactive=true&limit=1`,
  );
  expect(response.status).toBe(200);
  return response.body.data.items.find((item) => item.id === id);
}

async function supplyTypes(browser: Browser) {
  const response = await apiRequest<Envelope<{ items: SupplyType[] }>>(browser, "GET", "/api/catalogue/supply-types");
  expect(response.status).toBe(200);
  return response.body.data.items;
}

function workbookColumnDialog(screen: Screen) {
  return screen.getByRole("dialog", "Colonnes à afficher", { exact: true });
}

/** The columns dialog opens on a first workbook only: the display chosen there is kept for the next ones. */
async function showWorkbookPreview(screen: Screen) {
  await workbookColumnDialog(screen).getByRole("button", "Afficher l'aperçu", { exact: true }).tap({ timeout: 30_000 });
}

type Scope = Pick<Screen, "getByRole">;

/** The main import of either tab opens its recap: it is sent from the recap's button, which bears the same words. */
async function confirmImport(screen: Screen, scope: Scope, label: string, timeout = 5_000) {
  await scope.getByRole("button", label, { exact: true }).tap({ timeout });
  const recap = screen.getByRole("alertdialog", /^Importer /);
  await recap.getByRole("button", label, { exact: true }).tap();
  await expect(recap).toBeHidden();
}

armyTest(
  "CAT09 correcting incomplete kits unblocks import and preserves the exact quantities, prices and coefficients",
  { session: "army", tags: ["critical", "catalogue", "local"], timeout: 90_000 },
  async ({ app, screen, browser, army }) => {
    await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "CAT09" });
    const kits = [1.125, 2.25, 3.75].map((quantity, index) => ({
      code: `${army.runPrefix}-KIT-${index + 1}`, name: `${army.runPrefix} Ouvrage ${index + 1}`, unit: "u", quantity,
    }));
    const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", army.runPrefix);
    await mkdir(directory, { recursive: true });
    await app.open("/dashboard/estimates/assemblies");
    await screen.getByRole("button", "Plus - Actions des ouvrages", { exact: true }).tap();
    await screen.getByRole("menuitem", "Importer depuis Excel", { exact: true }).tap();
    const dialog = screen.getByRole("dialog", "Importer des ouvrages depuis Excel", { exact: true });
    const preview = dialog.getByRole("region", "Aperçu de la feuille Kits", { exact: true });
    const confirm = dialog.getByRole("button", "Confirmer l'import", { exact: true });
    async function savedKits() {
      const response = await apiRequest<Envelope<{ assemblies: { id: string; name: string; review_state: string }[] }>>(
        browser, "GET", `/api/estimates/assemblies?scope=library&search=${encodeURIComponent(army.runPrefix)}`,
      );
      expect(response.status).toBe(200);
      return response.body.data.assemblies;
    }

    async function selectWorkbook(count: number) {
      const book = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
        ["Classeur fictif"], ["Version du modèle", MERGEONE_WORKBOOK_VERSION],
      ]), MERGEONE_SHEETS.readme);
      XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
        headersOf("kits"), ...kits.map(({ code, name, unit }) => ["", code, name, unit]),
      ]), MERGEONE_SHEETS.kits);
      XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([
        // Reverse the lines to verify the association by kit code.
        headersOf("kitLines"), ...kits.slice(0, count).reverse().map(({ code, quantity }) => [
          "", code, 1, KIT_LINE_TYPES.material, "", "Coude", quantity, "u", 1.073456, "", "", 4.5,
        ]),
      ]), MERGEONE_SHEETS.kitLines);
      // The estimator corrects the same file. Selecting it starts the comparison automatically.
      const file = path.join(directory, "ouvrages.xlsx");
      await writeFile(file, XLSX.write(book, { type: "buffer", bookType: "xlsx" }));
      await dialog.getByLabel("Fichier XLSX", { exact: true }).setInputFiles(file);
    }

    await selectWorkbook(1);
    await expect(preview.getByText("1 créé", { exact: true })).toBeVisible();
    await expect(preview.getByText("2 en erreur", { exact: true })).toBeVisible();
    await expect(preview.getByText(/Un nouvel ouvrage a besoin d'au moins une ligne/)).toHaveCount(2);
    await expect(confirm).toBeDisabled();
    // The estimator must be able to read the last error above the confirmation bar.
    const incomplete = [];
    for (const viewport of [{ width: 390, height: 844 }, { width: 1280, height: 800 }]) {
      await browser.setViewport(viewport);
      await expect.poll(() => browser.evaluate(() => {
        const last = document.querySelector('[aria-label="Aperçu de la feuille Kits"] li:last-child');
        const footer = last?.closest('dialog, [role="dialog"]')?.querySelector('[data-slot="dialog-footer"]');
        if (!last || !footer) return false;
        last.scrollIntoView({ block: "end", behavior: "instant" });
        const row = last.getBoundingClientRect();
        const bar = footer.getBoundingClientRect();
        return row.top >= 0 && row.bottom <= bar.top && bar.bottom <= window.innerHeight;
      })).toBe(true);
      incomplete.push(await app.screenshot(`cat09-ouvrages-incomplets-${viewport.width}`));
    }
    await selectWorkbook(3);
    await expect(preview.getByText("3 créés", { exact: true })).toBeVisible();
    await expect(preview.getByText(/en erreur/)).toBeHidden();
    await expect(confirm).toBeEnabled();
    expect(await savedKits()).toEqual([]);
    const corrected = await app.screenshot("cat09-ouvrages-corriges");
    await confirm.tap();
    await expect(dialog.getByText(/3 ouvrages créés/)).toBeVisible();
    const saved = await savedKits();
    expect(saved.map(kit => kit.name).sort()).toEqual(kits.map(kit => kit.name));
    // An imported ouvrage is a draft: it is validated before the estimate picker offers it.
    expect(saved.map(kit => kit.review_state)).toEqual(kits.map(() => "draft"));
    for (const { id, name } of saved) {
      const { quantity } = kits.find(kit => kit.name === name)!;
      const result = await apiRequest<Envelope<{ assembly: { items: unknown[] } }>>(browser, "GET", `/api/estimates/assemblies/${id}`);
      expect(result.status).toBe(200);
      const { items } = result.body.data.assembly;
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ title: "Coude", unit: "u", default_quantity: quantity, unit_cost_ht_cents: 450, k_fo: 1.073456 });
    }
    await recordEvidence(army, "catalogue-kit-import", { incomplete, corrected, imported: saved.length });
  },
);

armyTest(
  "CAT06 the costing workbook uses the key once, returns to the profile plan and imports only the rows the user keeps",
  { session: "army", tags: ["critical", "catalogue"], timeout: 180_000 },
  async ({ app, screen, browser, army }) => {
    const refs = ["GALVA-A", "GALVA-B", "INOX"].map((suffix) => `${army.runPrefix}-${suffix}`);
    const sheet = [
      ["Classeur fictif"],
      HEADERS,
      row({ ID: refs[0], "Type_ligne": "Art", "Caractéristique": "Tube acier galvanisé", "Matériau": "Acier galvanisé", "Unité": "ml", "PR. FO": 12,
        F1_nom: `${army.runPrefix} Fournisseur fictif`, F1_ref: "TG-12" }),
      [],
      row({ ID: refs[1], "Type_ligne": "Art", "Caractéristique": "Coude galvanisé", "Matériau": "Acier galvanisé", "Unité": "u", "PR. FO": 9,
        F1_nom: `${army.runPrefix} Fournisseur fictif`, F1_ref: "CG-09" }),
      row({ ID: refs[2], "Type_ligne": "Art", "Caractéristique": "Tube inox", "Matériau": "Inox 304L", "Unité": "ml", "PR. FO": 18 }),
    ];
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(sheet), COSTING_WORKBOOK_SHEET);
    const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", army.runPrefix);
    await mkdir(directory, { recursive: true });
    const filename = path.join(directory, "bible-exclusions-ia.xlsx");
    await writeFile(filename, XLSX.write(book, { bookType: "xlsx", type: "buffer" }) as Buffer);

    const criterion = "Supprime les articles en acier galvanisé.";
    const requests: CostingWorkbookSuggestionsRequest[] = [];
    const firstResponse = Promise.withResolvers<void>();
    const keyOffer = "00000000-0000-4000-8000-000000000001";
    const planOffer = "00000000-0000-4000-8000-000000000002";
    let keyRegistered = false;
    await browser.route("**/api/catalogue/workbook-import/suggestions", async (route) => {
      if (route.request.method === "GET") {
        await route.fulfill({ json: { ok: true, data: {
          defaultProvider: "chatgpt_plan",
          providers: {
            chatgpt_plan: { available: true, offerId: planOffer, message: "", models: [
              { id: "plan-a", name: "Forfait A", reasoningEfforts: ["low"], defaultReasoningEffort: "low" },
              { id: "plan-b", name: "Forfait B", reasoningEfforts: ["medium"], defaultReasoningEffort: "medium" },
            ], preferences: { model: "plan-a", reasoningEffort: "low" } },
            personal_api_key: keyRegistered ? {
              available: true, offerId: keyOffer, message: "Clé API OpenAI enregistrée.", models: [
                { id: "key-a", name: "API A", reasoningEfforts: ["low"], defaultReasoningEffort: "low" },
                { id: "key-b", name: "API B", reasoningEfforts: ["medium"], defaultReasoningEffort: "medium" },
              ], preferences: { model: "key-a", reasoningEffort: "low" },
            } : { available: false, message: "Configurez votre clé API OpenAI dans Mon profil.", models: [], preferences: null },
            decisions: { available: false, message: "" },
          },
        } } });
        return;
      }
      const request = JSON.parse(route.request.postData ?? "{}") as CostingWorkbookSuggestionsRequest & {
        provider: "personal_api_key" | "chatgpt_plan"; model: string;
      };
      requests.push(request);
      if (requests.length === 1) await firstResponse.promise;
      await route.fulfill({ json: { ok: true, data: {
        task: "row_exclusions", provider: request.provider, model: request.model, analysed: 3, status: "available", message: "",
        items: [{ row: 3 }, { row: 5 }],
      } } });
    });

    await app.open("/dashboard/products/import-workbook");
    await screen.getByRole("button", "Choisir un fichier Excel", { exact: true }).setInputFiles(filename);
    await showWorkbookPreview(screen);
    const importThree = screen.getByRole("button", "Importer 3 articles en brouillon", { exact: true });
    await expect(importThree).toBeEnabled({ timeout: 30_000 });
    const settings = screen.getByRole("button", "Réglages IA", { exact: true });
    const dialog = screen.getByRole("dialog", "Écarter des lignes avec l'IA", { exact: true });
    const instruction = screen.getByRole("textbox", "Quelles lignes souhaitez-vous écarter de l'import ?", { exact: true });
    const analyseButton = screen.getByRole("button", "Analyser 3 lignes", { exact: true });
    const results = screen.getByRole("button", "Consulter les résultats de l'analyse IA", { exact: true });
    async function analyse() {
      await analyseButton.tap();
      await results.tap();
      await expect(dialog.getByText("2 lignes proposées sur 3 lignes analysées", { exact: true })).toBeVisible();
      await expect(dialog.getByRole("button", "Écarter les lignes sélectionnées", { exact: true })).toBeDisabled();
    }
    await instruction.fill(criterion);
    await settings.tap();
    const apiKeySetup = screen.getByRole("link", /^Configurer la clé API/);
    await expect(apiKeySetup).toHaveAttribute("href", "/dashboard/profile#section-cle-api");
    await expect(apiKeySetup).toHaveAttribute("target", "_blank");
    keyRegistered = true;
    await screen.getByRole("button", "Actualiser les sources d'IA", { exact: true }).tap();
    await expect(screen.getByRole("link", /^Gérer la clé API/)).toBeVisible();
    await expect(instruction).toHaveValue(criterion);
    await screen.getByRole("combobox", "Propositions", { exact: true }).selectOption({ value: "personal_api_key" });
    await screen.getByRole("combobox", "Modèle", { exact: true }).selectOption({ value: "key-b" });
    await settings.tap();
    const running = screen.getByRole("button", "Analyse IA en cours - 0 / 3", { exact: true });
    try {
      await analyseButton.tap();
      await expect(running).toBeEnabled();
      await running.tap();
      await dialog.getByRole("button", "Fermer les résultats", { exact: true }).tap();
      await expect(running).toBeEnabled();
      await expect(instruction).toHaveValue(criterion);
      await running.tap();
      await expect(dialog.getByText("0 sur 3 lignes analysées…", { exact: true })).toBeVisible();
      await dialog.getByRole("button", "Fermer les résultats", { exact: true }).tap();
    } finally {
      firstResponse.resolve();
    }
    await expect(results).toBeEnabled();
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      task: "row_exclusions", criterion, provider: "personal_api_key", offerId: keyOffer, model: "key-b", reasoning_effort: "medium",
      lines: refs.map((ref, index) => ({ row: [3, 5, 6][index], description: expect.stringContaining(ref) })),
    });
    await expect(importThree).toBeEnabled();
    expect(await cataloguePage(browser, army.runPrefix, "draft")).toEqual([]);

    async function excludeOne() {
      await dialog.getByRole("checkbox", /^Ligne Excel 3\b/).check();
      await dialog.getByRole("button", "Écarter 1 ligne de l'import", { exact: true }).tap();
      await expect(screen.getByText("1 ligne écartée de l'import", { exact: true })).toBeVisible();
      await expect(screen.getByRole("button", "Importer 2 articles en brouillon", { exact: true })).toBeEnabled({ timeout: 30_000 });
    }
    await results.tap();
    await expect(dialog.getByText("2 lignes proposées sur 3 lignes analysées", { exact: true })).toBeVisible();
    await expect(dialog.getByRole("button", "Écarter les lignes sélectionnées", { exact: true })).toBeDisabled();
    await excludeOne();
    await screen.getByRole("button", "Tout réintégrer", { exact: true }).tap();
    await expect(importThree).toBeEnabled({ timeout: 30_000 });
    await expect(instruction).toHaveValue(criterion);
    await settings.tap();
    await expect(screen.getByRole("combobox", "Propositions", { exact: true })).toHaveValue("chatgpt_plan");
    await expect(screen.getByRole("combobox", "Modèle", { exact: true })).toHaveValue("plan-a");
    await settings.tap();
    await analyse();
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({
      task: "row_exclusions", criterion, provider: "chatgpt_plan", offerId: planOffer, model: "plan-a", reasoning_effort: "low",
    });
    await excludeOne();
    const [supplierPreview] = await Promise.all([
      browser.waitForResponse("**/api/catalogue/workbook-import/supplier-references"),
      screen.getByRole("tab", "Références fournisseur", { exact: true }).tap(),
    ]);
    expect(supplierPreview.status).toBe(200);
    const { data } = await supplierPreview.json<Envelope<CostingWorkbookSupplierReferenceReport>>();
    expect(data.for_decision).toMatchObject([{ row: 5, slot: 1 }]);
    await screen.getByRole("tab", "Articles en brouillon", { exact: true }).tap();
    await confirmImport(screen, screen, "Importer 2 articles en brouillon");
    await expect(screen.getByText("Import terminé : 2 brouillons créés.", { exact: true })).toBeVisible({ timeout: 30_000 });
    const persisted = await cataloguePage(browser, army.runPrefix, "draft");
    expect(persisted.map(({ reference }) => reference).sort()).toEqual(refs.slice(1).sort());
  },
);

armyTest(
  "CAT02 filters workbook display columns without changing the imported draft",
  { session: "army", tags: ["critical", "catalogue"] },
  async ({ app, screen, browser, army }) => {
    const reference = `${army.runPrefix}-CHOIX-COLONNES`;
    const otherReference = `${army.runPrefix}-FILTRE-EXACT`;
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      HEADERS,
      row({
        ID: otherReference, Caractéristique: "Tube", Matériau: "Inox", Type_ligne: "Art",
        Dimension: "DN150", Unité: "ml", "PR. FO": 20, "Fiabilité (/10)": 10,
      }),
      ...Array.from({ length: 14 }, (_, index) => row({
        ID: `${army.runPrefix}-FILTRE-TEMOIN-${index + 1}`, Caractéristique: `Profilé témoin ${index + 1}`,
        Matériau: "Inox", Type_ligne: "Art", Dimension: "DN20", Unité: "ml", "PR. FO": 25, "Fiabilité (/10)": 8,
      })),
      row({
        ID: reference, Caractéristique: "Tube", Matériau: "Inox", Type_ligne: "Art",
        Dimension: "DN15", Unité: "ml", "PR. FO": 12.5, "Fiabilité (/10)": 0, Commentaire: "Repère de préfiltre",
      }),
    ]), COSTING_WORKBOOK_SHEET);
    const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", army.runPrefix);
    await mkdir(directory, { recursive: true });
    const workbookPath = path.join(directory, "choix-colonnes.xlsx");
    await writeFile(workbookPath, XLSX.write(workbook, { bookType: "xlsx", type: "buffer" }) as Buffer);

    await app.open("/dashboard/products/import-workbook");
    await screen.getByRole("button", "Choisir un fichier Excel", { exact: true }).setInputFiles(workbookPath);
    const importLabel = "Importer 16 articles en brouillon";
    const importButton = screen.getByRole("button", importLabel, { exact: true });

    const table = screen.getByRole("table", "Articles proposés en brouillon", { exact: true });
    const dialog = workbookColumnDialog(screen);
    await expect(dialog).toBeVisible({ timeout: 30_000 });
    await expect(table).toBeHidden();
    await dialog.getByRole("button", "Tout sélectionner", { exact: true }).tap();
    await expect(dialog.getByRole("checkbox", /^Commentaire - /)).toBeChecked();
    await dialog.getByRole("button", "Tout désélectionner", { exact: true }).tap();
    await expect(dialog.getByRole("checkbox", /^Référence - /)).not.toBeChecked();
    await expect(dialog.getByRole("checkbox", /^Commentaire - /)).not.toBeChecked();
    await expect(dialog.getByRole("button", "Afficher l'aperçu", { exact: true })).toBeDisabled();
    await dialog.getByRole("button", "Rétablir", { exact: true }).tap();
    await dialog.getByRole("checkbox", /^Commentaire - /).tap();
    await dialog.getByRole("checkbox", /^Prix - /).tap();
    await dialog.getByRole("checkbox", "Fiabilité (/10) - A", { exact: true }).tap();
    await dialog.getByRole("checkbox", "Dimension - D", { exact: true }).tap();
    await dialog.getByRole("button", "Monter Dimension - D", { exact: true }).tap();
    await showWorkbookPreview(screen);
    await expect(importButton).toBeEnabled({ timeout: 30_000 });
    await app.open("/dashboard/products");
    await app.open("/dashboard/products/import-workbook");
    await screen.getByRole("button", "Choisir un fichier Excel", { exact: true }).setInputFiles(workbookPath);
    // The display chosen is kept: the same workbook again goes straight to its preview, with those columns.
    await expect(importButton).toBeEnabled({ timeout: 30_000 });
    await expect(dialog).toBeHidden();
    const headers = await table.getByRole("columnheader").allTextContents();
    expect(headers).toContain("Dimension");
    expect(headers).toContain("Fiabilité (/10)");
    expect(headers.indexOf("Dimension")).toBeLessThan(headers.indexOf("Fiabilité (/10)"));
    await expect(table.getByText("Repère de préfiltre", { exact: true })).toBeVisible();
    await expect(table.getByText(/12,50\s*€/)).toBeHidden();
    const pageSize = screen.getByRole("combobox", "Résultats par page", { exact: true });
    await pageSize.selectOption({ value: "15" });
    await expect(table.getByText(reference, { exact: true })).toBeHidden();
    await expect(table.getByText(otherReference, { exact: true })).toBeVisible();

    for (const [label, exact, similar] of [
      ["Fiabilité (/10) - A", "0", "10"],
      ["Dimension - D", "DN15", "DN150"],
    ]) {
      const header = table.getByRole("button", `${label} - filtrer`, { exact: true });
      await header.tap();
      const filter = screen.getByRole("dialog", label, { exact: true });
      await expect(filter.getByRole("combobox", "Mode de filtre", { exact: true })).toHaveValue("values");
      const picker = filter.getByRole("combobox", `Valeur exacte ${label}`, { exact: true });
      await picker.tap();
      await picker.fill(exact);
      await expect(screen.getByRole("option", similar, { exact: true })).toBeVisible();
      await screen.getByRole("option", exact, { exact: true }).tap();
      await expect(table.getByText(reference, { exact: true })).toBeVisible();
      await expect(table.getByText(otherReference, { exact: true })).toBeHidden();
      await filter.getByRole("button", "Effacer le filtre", { exact: true }).tap();
      await header.tap();
      await expect(filter).toBeHidden();
    }

    await pageSize.selectOption({ value: "all" });
    await expect(table.getByRole("row")).toHaveCount(17);
    const filterButton = table.getByRole("button", /^Commentaire - P - filtrer/);
    await filterButton.tap();
    const commentFilter = screen.getByRole("dialog", "Commentaire - P", { exact: true });
    await commentFilter.getByRole("combobox", "Mode de filtre", { exact: true }).selectOption({ value: "contains" });
    const search = commentFilter.getByRole("searchbox", "Filtre Commentaire - P", { exact: true });
    await search.fill("Inexistant");
    await expect(table.getByText("Aucun article ne correspond à la recherche.", { exact: true })).toBeVisible();
    await expect(importButton).toBeEnabled();
    // The table shows none of the articles the button still imports: the screen says so.
    await expect(screen.getByText("0 article affiché sur 16 : l'import prend les 16.", { exact: true })).toBeVisible();
    await search.fill("");
    await filterButton.tap();
    await expect(table.getByText("Repère de préfiltre", { exact: true })).toBeVisible();
    const material = table.getByRole("button", "Matière - filtrer", { exact: true });
    await material.tap();
    await screen.getByRole("combobox", "Filtre Matière", { exact: true }).selectOption({ value: "Inox" });
    await material.tap();
    await expect(table.getByText("Repère de préfiltre", { exact: true })).toBeVisible();
    await expect(screen.getByText("16 articles affichés sur 16 : l'import prend les 16.", { exact: true })).toBeVisible();
    expect(await cataloguePage(browser, reference, "draft")).toEqual([]);
    // The recap before the import says what it does while a filter is active, and the import keeps every row.
    const sentImports: unknown[] = [];
    await browser.route("**/api/catalogue/workbook-import", async (route) => {
      sentImports.push(JSON.parse(route.request.postData ?? "{}"));
      await route.fallback();
    });
    await importButton.tap();
    const recap = screen.getByRole("alertdialog", `${importLabel} ?`, { exact: true });
    await expect(recap.getByText("Les filtres de l'aperçu ne changent pas l'import.", { exact: true })).toBeVisible();
    await expect(recap.getByRole("list", "Avant l'import", { exact: true }).getByText("Doublons possibles : non cherchés", { exact: true })).toBeVisible();
    await expect(recap.getByText("Les articles déjà au catalogue ne sont pas modifiés. Annulable ensuite depuis « Imports récents ».", { exact: true })).toBeVisible();
    await recap.getByRole("button", "Revenir à l'aperçu", { exact: true }).tap();
    await expect(recap).toBeHidden();
    expect(sentImports).toEqual([]);
    await confirmImport(screen, screen, importLabel);
    await expect(screen.getByText("Import terminé : 16 brouillons créés.", { exact: true })).toBeVisible();
    expect(sentImports).toMatchObject([{ confirm: true }]);
    expect((sentImports[0] as { rows: unknown[]; selected_rows?: unknown }).selected_rows).toBeUndefined();
    expect((sentImports[0] as { rows: unknown[] }).rows).toHaveLength(17);
    const drafts = await cataloguePage(browser, reference, "draft");
    expect(drafts).toMatchObject([{
      reference, catalogue_status: "draft", unit_price_cents: 1250, dimensions: "DN15", unit: "ml", reliability_score: 0,
    }]);
    await recordEvidence(army, "catalogue-workbook-column-selection", { reference, draft: drafts[0] });
  },
);

armyTest(
  "CAT02 the costing workbook becomes catalogue drafts after a preview, and a second import creates nothing",
  { session: "army", tags: ["critical", "catalogue"], timeout: 240_000 },
  async ({ app, screen, browser, army }) => {
    const prefix = army.runPrefix;
    await app.open("/dashboard/products");

    // Supply types are the company's, never created by the import: the drafts get the ones with the code the
    // workbook proposes. A company receives the seven families when it is created (20261130082628); one created
    // between the historical seed and that migration has none, so the journey gives it « Tube » and « Raccord »
    // (codes tube and raccord) and leaves « Vanne » as it finds it.
    for (const name of ["Tube", "Raccord"]) {
      if ((await supplyTypes(browser)).some((type) => type.code === name.toLowerCase())) continue;
      const createdType = await apiRequest<Envelope<{ item: SupplyType }>>(browser, "POST", "/api/catalogue/supply-types", { name });
      expect([201, 409]).toContain(createdType.status);
    }
    const typeIdOf = new Map((await supplyTypes(browser)).map((type) => [type.code, type.id]));
    const expectedType = (code: string) => typeIdOf.get(code) ?? null;
    const withoutSupplyType = ["tube", "raccord", "vanne"].filter((code) => !typeIdOf.has(code)).length;

    // Supplier references are not imported (the catalogue keeps one with its price: purchasing, lot 2); those of
    // the new articles are counted. The suppliers named here are invented and never created.
    const supplierName = `${prefix} Fournisseur fictif`;

    const tubeRef = `${prefix}-Tub.X4so.20`;
    const elbowRef = `${prefix}-Cou.X4so.20`;
    const valveRef = `${prefix}-Van.R.15`;
    const existingRef = `${prefix}-Tub.EXIST.32`;
    const existing = await apiRequest<Envelope<{ item: Product }>>(browser, "POST", "/api/products", {
      action: "create",
      item: { reference: existingRef, designation: `${prefix} tube déjà au catalogue`, unit: "ml", unit_price_cents: 999 },
    });
    expect(existing.status).toBe(201);
    const existingId = existing.body.data.item.id;
    const existingBefore = await catalogueItem(browser, existingId);
    expect(existingBefore).toMatchObject({ reference: existingRef, catalogue_status: "validated", unit_price_cents: 999 });

    // An invented workbook in the shape of the office's: a summary sheet, then « All_data » with a section row,
    // a tube, a fitting, a valve without unit and the article the catalogue already holds.
    const sheetRows: Cell[][] = [
      HEADERS,
      row({ "Type_ligne": "Rub", "Caractéristique": "Tuyauterie inox" }),
      row({
        "Type_ligne": "Art", "ID": tubeRef, "Matériau": "Inox 304L soudé", "Dimension": "DN20", "Caractéristique": "Tube",
        "Précision": "21,3x1,6", "Unité": "ml", "PR. FO": 12.5, "Type FO": "I4L", "Fiabilité (/10)": 8,
        "F1_nom": supplierName, "F1_ref": `${prefix}-T20`, "F1_URL": "https://fournisseur.example/t20",
      }),
      row({
        "Type_ligne": "Art", "ID": elbowRef, "Matériau": "Inox 304L soudé", "Dimension": "DN20",
        "Caractéristique": "Coude 90° à souder", "Unité": "U", "PR. FO": "5,44", "Type FO": "I4L", "Fiabilité (/10)": 6,
        "F1_nom": supplierName, "F1_ref": `${prefix}-C20`,
      }),
      row({
        "Type_ligne": "Art", "ID": valveRef, "Matériau": "Robinetterie", "Dimension": "DN15",
        "Caractéristique": "Vanne à boisseau sphérique", "Type FO": "ROB",
      }),
      row({
        "Type_ligne": "Art", "ID": existingRef, "Matériau": "Inox 304L soudé", "Dimension": "DN32", "Caractéristique": "Tube",
        "Unité": "ml", "PR. FO": 30, "Type FO": "I4L", "Fiabilité (/10)": 9,
        "F1_nom": supplierName, "F1_ref": `${prefix}-T32`,
      }),
    ];
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([["Bible de chiffrage (fictive)"]]), "Sommaire");
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(sheetRows), COSTING_WORKBOOK_SHEET);
    const bytes = Buffer.from(XLSX.write(book, { bookType: "xlsm", type: "buffer" }) as Buffer);
    const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", prefix);
    await mkdir(directory, { recursive: true });
    const workbookPath = path.join(directory, "bible-chiffrage.xlsm");
    await writeFile(workbookPath, bytes);

    // Every request the import page sends, by its confirm flag.
    const sent: boolean[] = [];
    await browser.route("**/api/catalogue/workbook-import", async (route) => {
      sent.push((JSON.parse(route.request.postData ?? "{}") as { confirm?: unknown }).confirm === true);
      await route.fallback();
    });

    const openImport = async () => {
      await screen.getByRole("button", "Plus - Actions du catalogue", { exact: true }).tap();
      await screen.getByRole("menuitem", "Importer des articles depuis Excel", { exact: true }).tap();
      const importPage = screen.getByRole("region", "Importer des articles depuis Excel", { exact: true });
      await expect(importPage).toBeVisible({ timeout: 15_000 });
      return importPage;
    };
    const importPage = await openImport();
    await expect(browser).toHaveURL(/\/dashboard\/products\/import-workbook(?:\?|$)/);
    await expect(screen.getByRole("dialog", "Importer des articles depuis Excel", { exact: true })).toBeHidden();
    const fileInput = importPage.getByRole("button", /^(Choisir un|Changer de) fichier Excel$/);

    // The preview: nothing written, the counts in words.
    const [previewResponse] = await Promise.all([
      browser.waitForResponse("**/api/catalogue/workbook-import"),
      fileInput.setInputFiles(workbookPath).then(() => showWorkbookPreview(screen)),
    ]);
    expect(previewResponse.status).toBe(200);
    const aiSettings = importPage.getByRole("button", "Réglages IA", { exact: true });
    await aiSettings.tap();
    await expect(screen.getByRole("combobox", "Propositions", { exact: true })).toHaveValue("");
    await expect(screen.getByText(/^Source par défaut indisponible : /)).toBeVisible();
    await aiSettings.tap();
    const unitIssue = { row: 5, reference: valveRef, message: "Unité absente : « u » retenue." };
    const expectedPreview: CostingWorkbookImportReport = {
      confirmed: false, articles: 4, new_articles: 3, already_in_catalogue: 1, without_supply_type: withoutSupplyType,
      supplier_references_not_imported: 2, issues: [unitIssue], issue_count: 1, sections: 1,
      proposed_articles: [
        { row: 3, without_supply_type: expectedType("tube") === null },
        { row: 4, without_supply_type: expectedType("raccord") === null },
        { row: 5, without_supply_type: expectedType("vanne") === null },
      ],
      // The catalogue holds this tube at 9,99 €, the workbook says 30 €: a gap to read, never written.
      catalogue_differences: [{ row: 6, product_id: existingId, unit_price_cents: 999, unit: "ml", is_active: true }],
      // That row is recognised by its reference: counted, not listed with the rows found by an imported code.
      catalogue_matches: [],
    };
    // The company's supply types come with the preview; other journeys of the run may add theirs meanwhile.
    const readReport = async (response: { json<T>(): Promise<T> }) => {
      const { supply_types: offered, review_tenant_id: reviewedTenant, ...report } = (await response.json<Envelope<CostingWorkbookImportReport>>()).data;
      expect(reviewedTenant).toMatch(/^[0-9a-f-]{36}$/);
      return { report, offeredCodes: (offered ?? []).map((type) => type.code) };
    };
    const firstPreview = await readReport(previewResponse);
    expect(firstPreview.report).toEqual(expectedPreview);
    expect(["tube", "raccord"].filter((code) => !firstPreview.offeredCodes.includes(code))).toEqual([]);
    expect(sent).toEqual([false]);
    expect(await cataloguePage(browser, prefix, "draft")).toEqual([]);

    // The main action says how many drafts, a filter how many have no family.
    await expect(importPage.getByRole("button", "Importer 3 articles en brouillon", { exact: true })).toBeVisible();
    await expect(importPage.getByText("1 déjà au catalogue (inchangé)", { exact: true })).toBeVisible();
    // The reasons show once the articles to examine are chosen.
    const states = importPage.getByRole("group", "État des articles", { exact: true });
    await states.getByRole("button", /^À examiner/).tap();
    if (withoutSupplyType > 0) {
      await expect(importPage.getByRole("button", `Sans famille ${withoutSupplyType}`, { exact: true })).toBeVisible();
    }

    const draftTable = importPage.getByRole("table", "Articles proposés en brouillon", { exact: true });
    const draftSearch = importPage.getByRole("searchbox", "Rechercher un article proposé", { exact: true });
    const priceFilter = importPage.getByRole("button", "Sans prix (0 €) 1", { exact: true });
    await priceFilter.tap();
    await expect(priceFilter).toHaveAttribute("aria-pressed", "true");
    await expect(draftTable.getByRole("row")).toHaveCount(2);
    await priceFilter.tap();
    await states.getByRole("button", "Tous", { exact: true }).tap();
    await expect(draftTable.getByRole("row")).toHaveCount(4);
    await draftSearch.fill("van.r.15");
    await expect(draftTable.getByText(valveRef, { exact: true })).toBeVisible();
    await expect(draftTable.getByRole("row")).toHaveCount(2);
    await expect(draftTable.getByText("sans prix", { exact: true })).toBeVisible();

    // The valve has no price in the workbook: the office gives it in the screen. The preview is computed again
    // with the corrected cell; the Excel file keeps its value and the journal says what to copy back.
    const priceAddress = XLSX.utils.encode_cell({ r: 4, c: HEADERS.indexOf("PR. FO") });
    await draftTable.getByRole("button", `Corriger la cellule ${priceAddress}`, { exact: true }).tap();
    await importPage.getByRole("textbox", `Nouvelle valeur de la cellule ${priceAddress}`, { exact: true }).fill("45,10");
    const [correctedResponse] = await Promise.all([
      browser.waitForResponse("**/api/catalogue/workbook-import"),
      importPage.getByRole("button", `Appliquer la correction de ${priceAddress}`, { exact: true }).tap(),
    ]);
    expect(correctedResponse.status).toBe(200);
    expect((await readReport(correctedResponse)).report).toEqual(expectedPreview);
    expect(sent).toEqual([false, false]);
    await expect(importPage.getByText("1 correction appliquée à l'aperçu.", { exact: true })).toBeVisible();
    await expect(draftTable.getByText("sans prix", { exact: true })).toBeHidden();
    expect(await cataloguePage(browser, prefix, "draft")).toEqual([]);

    await importPage.getByRole("button", "Écarts avec le catalogue", { exact: true }).tap();
    await expect(importPage.getByRole("table", "1 article du catalogue diffère du classeur", { exact: true })).toBeVisible();
    const gap = importPage.getByRole("row", new RegExp(existingRef.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    await expect(gap).toContainText("30,00");
    await expect(gap).toContainText("9,99");
    await importPage.getByRole("button", "Remarques sur le classeur", { exact: true }).tap();
    await expect(importPage.getByRole("list", "Remarques sur le classeur", { exact: true }).getByRole("listitem")).toHaveCount(1);
    await expect(importPage.getByText(`Ligne 5 - ${valveRef} : Unité absente : « u » retenue.`, { exact: true })).toBeVisible();

    // The import: one confirmed request, the drafts, then the catalogue on its drafts.
    const importButton = importPage.getByRole("button", "Importer 3 articles en brouillon", { exact: true });
    await expect(importButton).toBeEnabled();
    const [importResponse] = await Promise.all([
      browser.waitForResponse("**/api/catalogue/workbook-import"),
      confirmImport(screen, importPage, "Importer 3 articles en brouillon"),
    ]);
    expect(importResponse.status).toBe(200);
    const expectedConfirmed = { ...expectedPreview, confirmed: true };
    delete expectedConfirmed.proposed_articles;
    delete expectedConfirmed.catalogue_differences;
    delete expectedConfirmed.catalogue_matches;
    // The drafts belong to one import: what the office validates together or undoes.
    const { import_batch_id: importBatchId, ...confirmed } = (await importResponse.json<Envelope<CostingWorkbookImportReport>>()).data;
    expect(confirmed).toEqual(expectedConfirmed);
    expect(importBatchId).toMatch(/^[0-9a-f-]{36}$/);
    await expect(importPage.getByText("Import terminé : 3 brouillons créés.", { exact: true })).toBeVisible({ timeout: 30_000 });
    expect(sent).toEqual([false, false, true]);

    const drafts = await cataloguePage(browser, prefix, "draft");
    expect(drafts.map((item) => item.reference).sort()).toEqual([elbowRef, tubeRef, valveRef].sort());
    const draftOf = (reference: string) => drafts.find((item) => item.reference === reference)!;
    expect(draftOf(tubeRef)).toMatchObject({
      // The precision, absent from the wording, follows the size in parentheses.
      catalogue_status: "draft", designation: "Tube — Inox 304L soudé DN20 (21,3x1,6)", product_type: "Tube",
      material: "Inox 304L soudé", grade: "304L", dimensions: "DN20 — 21,3x1,6",
      unit: "ml", unit_price_cents: 1250, reliability_score: 8, supply_type_id: expectedType("tube"),
    });
    expect(draftOf(elbowRef)).toMatchObject({
      catalogue_status: "draft", designation: "Coude 90° à souder — Inox 304L soudé DN20", product_type: "Coude 90° à souder",
      unit: "u", unit_price_cents: 544, reliability_score: 6, supply_type_id: expectedType("raccord"),
    });
    expect(draftOf(valveRef)).toMatchObject({
      // The price is the one corrected in the screen, not the workbook's empty cell.
      catalogue_status: "draft", designation: "Vanne à boisseau sphérique DN15", product_type: "Vanne à boisseau sphérique",
      unit: "u", unit_price_cents: 4510, reliability_score: null, supply_type_id: expectedType("vanne"),
    });

    // The article already in the catalogue is untouched.
    expect(await catalogueItem(browser, existingId)).toEqual(existingBefore);

    // The price corrected in the screen is still the office's work (the references step reads it): leaving asks.
    await importPage.getByRole("link", "Voir les brouillons", { exact: true }).tap();
    await screen.getByRole("alertdialog", "Quitter l'import ?", { exact: true }).getByRole("button", "Quitter", { exact: true }).tap();
    await expect(importPage).toBeHidden();
    await expect(browser).toHaveURL(/[?&]catalogue_status=draft(?:&|$)/);

    // The same workbook again: a preview that creates nothing, and nothing to confirm.
    const again = await openImport();
    const [againResponse] = await Promise.all([
      browser.waitForResponse("**/api/catalogue/workbook-import"),
      // The display chosen for the first workbook is kept: no columns dialog this time.
      again.getByRole("button", "Choisir un fichier Excel", { exact: true }).setInputFiles(workbookPath),
    ]);
    expect(againResponse.status).toBe(200);
    expect((await readReport(againResponse)).report).toEqual({
      ...expectedPreview, new_articles: 0, already_in_catalogue: 4, without_supply_type: 0,
      supplier_references_not_imported: 0, proposed_articles: [],
    });
    await expect(again.getByText("Aucun nouvel article en brouillon", { exact: true })).toBeVisible();
    await expect(again.getByText("4 déjà au catalogue (inchangés)", { exact: true })).toBeVisible();
    await expect(again.getByRole("button", "Importer 0 article en brouillon", { exact: true })).toBeDisabled();
    expect(sent).toEqual([false, false, true, false]);
    expect((await cataloguePage(browser, prefix, "draft")).map((item) => item.id).sort()).toEqual(drafts.map((item) => item.id).sort());

    // The office gives a draft the company's own reference: the workbook still names it by the code it was
    // imported under, so the same workbook proposes no second draft. The reference is then put back.
    const renamedRef = `${prefix}-TUB-I4L-DN20`;
    const rename = (reference: string) => apiRequest<Envelope<{ item: Product }>>(browser, "POST", "/api/products", {
      action: "update", id: draftOf(tubeRef).id, item: { reference },
    });
    expect((await rename(renamedRef)).body.data.item.reference).toBe(renamedRef);
    const afterRename = await apiRequest<Envelope<CostingWorkbookImportReport>>(
      browser, "POST", "/api/catalogue/workbook-import", { rows: sheetRows, confirm: false },
    );
    expect(afterRename.status).toBe(200);
    expect(afterRename.body.data).toMatchObject({ new_articles: 0, already_in_catalogue: 4, proposed_articles: [] });
    // Only the renamed tube is listed, recognised by the code it was imported under.
    expect(afterRename.body.data.catalogue_matches).toEqual([{
      row: 3, product_id: draftOf(tubeRef).id, matched_by: "imported_code", reference: renamedRef, designation: draftOf(tubeRef).designation,
    }]);
    // The preview says which row was recognised by that code, and on which article, with a link to it (lot 9).
    const [refreshed] = await Promise.all([
      browser.waitForResponse("**/api/catalogue/workbook-import"),
      again.getByRole("button", "Actualiser l'aperçu", { exact: true }).tap(),
    ]);
    expect(refreshed.status).toBe(200);
    const recognised = again.getByRole("region", "Articles reconnus par leur code d'import", { exact: true });
    await expect(recognised.getByText(`Reconnu par son code d'import « ${tubeRef} » : article`, { exact: false })).toBeVisible();
    await expect(recognised.getByRole("link", `« ${renamedRef} - Tube — Inox 304L soudé DN20 (21,3x1,6) » (nouvel onglet)`, { exact: true }))
      .toHaveAttribute("href", `/dashboard/products?product_id=${draftOf(tubeRef).id}`);
    await expect(again.getByText("4 déjà au catalogue (inchangés)", { exact: true })).toBeVisible();
    expect((await rename(tubeRef)).body.data.item.reference).toBe(tubeRef);

    // The complete drafts of the import are validated together; one without a supply type stays a draft.
    const complete = [tubeRef, elbowRef, valveRef].filter((reference) => draftOf(reference).supply_type_id !== null);
    const imports = screen.getByRole("list", "Imports récents", { exact: true });
    const thisImport = imports.getByRole("listitem").filter({ hasText: "3 articles en brouillon" });
    await expect(thisImport).toContainText("bible-chiffrage.xlsm");
    await thisImport.getByRole("button", "Valider les brouillons complets", { exact: true }).tap();
    await expect(screen.getByText(new RegExp(`^${complete.length} brouillons? validés?\\.`))).toBeVisible({ timeout: 30_000 });
    expect((await cataloguePage(browser, prefix, "validated")).map((item) => item.reference).filter((reference) => reference !== existingRef).sort())
      .toEqual([...complete].sort());
    expect((await cataloguePage(browser, prefix, "draft")).map((item) => item.reference).sort())
      .toEqual([tubeRef, elbowRef, valveRef].filter((reference) => !complete.includes(reference)).sort());

    // Undoing the import removes what nobody touched: the validated articles stay.
    const remaining = screen.getByRole("list", "Imports récents", { exact: true }).getByRole("listitem").filter({ hasText: "bible-chiffrage.xlsm" });
    if (complete.length < 3) {
      await remaining.getByRole("button", "Annuler l'import", { exact: true }).tap();
      await screen.getByRole("alertdialog", "Annuler cet import d'articles ?", { exact: true })
        .getByRole("button", "Annuler l'import", { exact: true }).tap();
      await expect(screen.getByText(/^Import annulé : 1 brouillon supprimé\./)).toBeVisible({ timeout: 30_000 });
      expect(await cataloguePage(browser, prefix, "draft")).toEqual([]);
    } else {
      // Nothing left to undo once every draft is validated.
      await expect(remaining.getByRole("button", "Annuler l'import", { exact: true })).toBeHidden();
    }
    expect((await cataloguePage(browser, prefix, "validated")).map((item) => item.reference).filter((reference) => reference !== existingRef).sort())
      .toEqual([...complete].sort());

    await recordEvidence(army, "catalogue-workbook-import", {
      workbook: { file: path.basename(workbookPath), sha256: createHash("sha256").update(bytes).digest("hex"), rows: sheetRows.length },
      supplyTypes: Object.fromEntries(typeIdOf), existingId,
      draftIds: Object.fromEntries(drafts.map((item) => [item.reference, item.id])), requests: sent,
      correctedInScreen: { cell: priceAddress, unit_price_cents: 4510 }, catalogueDifferences: 1,
      importBatchId, validatedTogether: complete, undone: complete.length < 3,
    });
  },
);


armyTest(
  "CAT07 an ordinary list of articles becomes catalogue drafts with its units and prices, without pointing a column",
  { session: "army", tags: ["critical", "catalogue"], timeout: 180_000 },
  async ({ app, screen, browser, army }) => {
    const prefix = army.runPrefix;
    const fittingRef = `${prefix}-RAC-001`;
    const tubeRef = `${prefix}-TUB-020`;
    const valveRef = `${prefix}-VAN-100`;
    // An invented price list as any company keeps one: a single sheet « Tarif », the usual four headers, no
    // family, a price as a number, one written « 12,50 € » and one with its thousands separator.
    const sheetRows: Cell[][] = [
      ["Référence", "Désignation", "Unité", "Prix HT"],
      [fittingRef, `${prefix} raccord laiton 15/21`, "u", 4.2],
      [tubeRef, `${prefix} tube cuivre écroui 20x22`, "ml", "12,50 €"],
      [valveRef, `${prefix} vanne à sphère DN100`, "U", "1 234,50 €"],
    ];
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(sheetRows), "Tarif");
    const bytes = Buffer.from(XLSX.write(book, { bookType: "xlsx", type: "buffer" }) as Buffer);
    const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", prefix);
    await mkdir(directory, { recursive: true });
    const filename = path.join(directory, "tarif-fictif.xlsx");
    await writeFile(filename, bytes);

    // Every request the import page sends: its confirm flag and the header row the server reads. One preview can be
    // held at the door (lot 5): it stays in flight until the journey lets it through.
    const sent: Array<{ confirm: boolean; header: Cell[] }> = [];
    let holdNextPreview = false;
    let previewHeld: () => void = () => {};
    const heldPreview = new Promise<void>((resolve) => { previewHeld = resolve; });
    let releasePreview: () => void = () => {};
    const previewReleased = new Promise<void>((resolve) => { releasePreview = resolve; });
    await browser.route("**/api/catalogue/workbook-import", async (route) => {
      const body = JSON.parse(route.request.postData ?? "{}") as { confirm?: unknown; rows?: Cell[][] };
      sent.push({ confirm: body.confirm === true, header: body.rows?.[0] ?? [] });
      if (holdNextPreview && body.confirm !== true) {
        holdNextPreview = false;
        previewHeld();
        await previewReleased;
      }
      // The page may have aborted the held preview for a newer one meanwhile.
      await route.fallback().catch(() => {});
    });

    await app.open("/dashboard/products/import-workbook");
    const [previewResponse] = await Promise.all([
      browser.waitForResponse("**/api/catalogue/workbook-import"),
      screen.getByRole("button", "Choisir un fichier Excel", { exact: true }).setInputFiles(filename).then(() => showWorkbookPreview(screen)),
    ]);
    expect(previewResponse.status).toBe(200);
    // Every row is an article to create; none has a family, by default or by its first word (« tube »).
    expect((await previewResponse.json<Envelope<CostingWorkbookImportReport>>()).data).toMatchObject({
      confirmed: false, articles: 3, new_articles: 3, already_in_catalogue: 0, without_supply_type: 3,
      supplier_references_not_imported: 0, issues: [], issue_count: 0, sections: 0,
      proposed_articles: [2, 3, 4].map((row) => ({ row, without_supply_type: true })),
      catalogue_differences: [],
    });
    const columns = ["ID", "Caractéristique", "Unité", "PR. FO"];
    expect(sent).toEqual([{ confirm: false, header: columns }]);
    await expect(screen.getByText("tarif-fictif.xlsx - 4 lignes lues dans l'onglet « Tarif »", { exact: true })).toBeVisible();
    await expect(screen.getByText(
      "Colonnes reconnues : « Référence » → Référence, « Désignation » → Désignation, « Prix HT » → Prix. Modifiez-les dans « Colonnes du classeur ».",
      { exact: true },
    )).toBeVisible();
    // The headers read at load are not corrections of the office.
    await expect(screen.getByRole("region", "Corrections appliquées à l'aperçu", { exact: true })).toBeHidden();
    const draftTable = screen.getByRole("table", "Articles proposés en brouillon", { exact: true });
    await expect(draftTable.getByRole("row")).toHaveCount(4);
    await expect(draftTable.getByText(tubeRef, { exact: true })).toBeVisible();
    expect(await cataloguePage(browser, prefix, "draft")).toEqual([]);

    // (lot 5) Two designations corrected one after the other, without waiting for the preview: Enter sends the
    // first and moves to the next row's cell. The preview of the first is held in flight while the second is
    // corrected, so the screen proves it takes a correction during a request; the import waits for the preview of both.
    const designationOf = (row: number) => XLSX.utils.encode_cell({ r: row - 1, c: 1 });
    const fittingDesignation = `${prefix} raccord laiton 15/21 corrigé`;
    const tubeDesignation = `${prefix} tube cuivre écroui 20x22 corrigé`;
    await draftTable.getByRole("button", `Corriger la cellule ${designationOf(2)}`, { exact: true }).tap();
    const firstCell = screen.getByRole("textbox", `Nouvelle valeur de la cellule ${designationOf(2)}`, { exact: true });
    await firstCell.fill(fittingDesignation);
    holdNextPreview = true;
    await firstCell.press("Enter");
    const nextCell = draftTable.getByRole("button", `Corriger la cellule ${designationOf(3)}`, { exact: true });
    await expect(nextCell).toBeFocused();
    await heldPreview;
    const importLabel = "Importer 3 articles en brouillon";
    await expect(screen.getByRole("button", importLabel, { exact: true })).toBeDisabled();
    await expect(screen.getByText("Mise à jour de l'aperçu…", { exact: true })).toBeVisible();
    await nextCell.press("Enter");
    const secondCell = screen.getByRole("textbox", `Nouvelle valeur de la cellule ${designationOf(3)}`, { exact: true });
    await secondCell.fill(tubeDesignation);
    await secondCell.press("Enter");
    await expect(draftTable.getByText(tubeDesignation, { exact: true })).toBeVisible();
    await expect(screen.getByText("2 corrections appliquées à l'aperçu.", { exact: true })).toBeVisible();
    releasePreview();

    // The recap says what the import does: the three drafts, each to examine (no family, no material before
    // validation), and the two corrections of the office: the headers read at load are not counted as corrections.
    await expect(screen.getByRole("button", importLabel, { exact: true })).toBeEnabled({ timeout: 30_000 });
    await screen.getByRole("button", importLabel, { exact: true }).tap();
    const recap = screen.getByRole("alertdialog", `${importLabel} ?`, { exact: true });
    expect(await recap.getByRole("list", "Avant l'import", { exact: true }).getByRole("listitem").allTextContents())
      .toEqual(["3 à examiner", "3 sans famille", "2 corrections appliquées", "Doublons possibles : non cherchés"]);
    await expect(recap.getByText("Les articles déjà au catalogue ne sont pas modifiés. Annulable ensuite depuis « Imports récents ».", { exact: true })).toBeVisible();
    // Three previews, never confirmed: the file, the first correction (held, then aborted or dropped), both corrections.
    const previewed = sent.length;
    expect(previewed).toBe(3);
    expect(sent).toEqual(Array.from({ length: previewed }, () => ({ confirm: false, header: columns })));
    const [importResponse] = await Promise.all([
      browser.waitForResponse("**/api/catalogue/workbook-import"),
      recap.getByRole("button", importLabel, { exact: true }).tap(),
    ]);
    await expect(recap).toBeHidden();
    expect(importResponse.status).toBe(200);
    const { import_batch_id: importBatchId, ...confirmed } = (await importResponse.json<Envelope<CostingWorkbookImportReport>>()).data;
    expect(confirmed).toMatchObject({ confirmed: true, articles: 3, new_articles: 3, already_in_catalogue: 0, without_supply_type: 3 });
    expect(importBatchId).toMatch(/^[0-9a-f-]{36}$/);
    await expect(screen.getByText("Import terminé : 3 brouillons créés.", { exact: true })).toBeVisible({ timeout: 30_000 });
    expect(sent).toEqual([...Array.from({ length: previewed }, () => ({ confirm: false, header: columns })), { confirm: true, header: columns }]);

    // The drafts: the file's references, the designations corrected in the screen, the file's units and prices in
    // cents, and no family.
    const drafts = await cataloguePage(browser, prefix, "draft");
    expect(drafts.map((item) => item.reference).sort()).toEqual([fittingRef, tubeRef, valveRef].sort());
    const draftOf = (reference: string) => drafts.find((item) => item.reference === reference)!;
    expect(draftOf(fittingRef)).toMatchObject({
      catalogue_status: "draft", designation: fittingDesignation, unit: "u", unit_price_cents: 420,
      supply_type_id: null, material: null, dimensions: null, reliability_score: null,
    });
    expect(draftOf(tubeRef)).toMatchObject({
      catalogue_status: "draft", designation: tubeDesignation, unit: "ml", unit_price_cents: 1250, supply_type_id: null,
    });
    expect(draftOf(valveRef)).toMatchObject({
      catalogue_status: "draft", designation: `${prefix} vanne à sphère DN100`, unit: "u", unit_price_cents: 123450, supply_type_id: null,
    });

    // The same list again creates nothing: its articles are recognised by their references.
    const again = await apiRequest<Envelope<CostingWorkbookImportReport>>(browser, "POST", "/api/catalogue/workbook-import", {
      rows: [columns, ...sheetRows.slice(1)], confirm: false,
    });
    expect(again.status).toBe(200);
    expect(again.body.data).toMatchObject({ articles: 3, new_articles: 0, already_in_catalogue: 3, proposed_articles: [] });

    await recordEvidence(army, "catalogue-article-list-import", {
      workbook: { file: path.basename(filename), sha256: createHash("sha256").update(bytes).digest("hex"), sheet: "Tarif", rows: sheetRows.length },
      recognisedColumns: { "Référence": "ID", "Désignation": "Caractéristique", "Prix HT": "PR. FO" }, requests: sent, importBatchId,
      drafts: Object.fromEntries(drafts.map((item) => [item.reference, { id: item.id, unit: item.unit, unit_price_cents: item.unit_price_cents, supply_type_id: item.supply_type_id }])),
    });
  },
);

armyTest(
  "CAT05 validates a reviewed workbook family in bulk after correcting a series of units",
  { session: "army", tags: ["critical", "catalogue"], timeout: 240_000 },
  async ({ app, screen, browser, army }) => {
    const prefix = `${army.runPrefix}-Fam`;
    await app.open("/dashboard/products/import-workbook");

    if (!(await supplyTypes(browser)).some((type) => type.code === "tube")) {
      const type = await apiRequest(browser, "POST", "/api/catalogue/supply-types", { name: "Tube" });
      expect([201, 409]).toContain(type.status);
    }
    const tube = (suffix: string, unit: string | null, price: number | null) => row({
      "Type_ligne": "Art", "ID": `${prefix}-${suffix}`, "Caractéristique": "Tube", "Matériau": "Cuivre",
      "Dimension": `DN${suffix}`, "Type FO": "I4L", "Unité": unit, "PR. FO": price,
    });
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      HEADERS,
      tube("12", null, 4.25), tube("14", null, 5.3), tube("16", "ml", 6), tube("18", "ml", null),
      row({
        "Type_ligne": "Art", "ID": `${prefix}-ROB`, "Caractéristique": "Vanne", "Matériau": "Laiton",
        "Type FO": "ROB", "Unité": "u", "PR. FO": 15,
      }),
    ]), COSTING_WORKBOOK_SHEET);
    const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", prefix);
    await mkdir(directory, { recursive: true });
    const workbookPath = path.join(directory, "familles.xlsx");
    await writeFile(workbookPath, XLSX.write(workbook, { bookType: "xlsx", type: "buffer" }));

    const page = screen.getByRole("region", "Importer des articles depuis Excel", { exact: true });
    await page.getByRole("button", "Choisir un fichier Excel", { exact: true }).setInputFiles(workbookPath);
    await showWorkbookPreview(screen);
    const family = page.getByRole("combobox", "Code famille du classeur", { exact: true });
    const table = page.getByRole("table", "Articles proposés en brouillon", { exact: true });
    await family.selectOption({ value: "family:I4L" });
    await expect(table.getByRole("row")).toHaveCount(5);
    await page.getByRole("button", "À examiner 3", { exact: true }).tap();
    await page.getByRole("combobox", "Unité dans le classeur", { exact: true }).selectOption({ value: ":" });
    await expect(table.getByRole("row")).toHaveCount(3);
    await page.getByRole("textbox", "Nouvelle unité pour ces lignes", { exact: true }).fill("ml");
    await page.getByRole("button", "Corriger l'unité de 2 lignes", { exact: true }).tap();
    await expect(page.getByRole("button", "Prêts à valider 3", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", "À examiner 1", { exact: true })).toBeVisible();

    await page.getByRole("button", "Prêts à valider 3", { exact: true }).tap();
    await table.getByRole("checkbox", `Sélectionner ${prefix}-16 pour la validation`, { exact: true }).tap();
    await page.getByRole("button", "Importer et valider 2 des 3 articles affichés", { exact: true }).tap();
    await screen.getByRole("button", "Confirmer la validation", { exact: true }).tap();
    await expect(page.getByText(/^2 brouillons validés\./)).toBeVisible({ timeout: 30_000 });

    const validated = await cataloguePage(browser, prefix, "validated");
    expect(validated.map(({ reference, unit, unit_price_cents }) => [reference, unit, unit_price_cents]).sort())
      .toEqual([[`${prefix}-12`, "ml", 425], [`${prefix}-14`, "ml", 530]]);
    expect(await cataloguePage(browser, prefix, "draft")).toEqual([]);
    await page.getByRole("button", "Tous", { exact: true }).tap();
    await expect(table.getByText(`${prefix}-16`, { exact: true })).toBeVisible();
    await expect(table.getByText(`${prefix}-18`, { exact: true })).toBeVisible();
  },
);

armyTest(
  "CAT03 the costing workbook imports only matched supplier references for review, with an actionable report",
  { session: "army", tags: ["critical", "catalogue"], timeout: 240_000 },
  async ({ app, screen, browser, army }) => {
    await app.open("/dashboard/products?size=100");
    const prefix = army.runPrefix;
    const supplierName = prefix + " Comptoir Atlas";
    const existingSupplierName = prefix + " Dépôt Boréal";
    const supplier = async (name: string) => {
      const response = await apiRequest<Envelope<{ item: { id: string } }>>(browser, "POST", "/api/suppliers", {
        action: "create", item: { name, is_active: true },
      });
      expect(response.status).toBe(201);
      return response.body.data.item.id;
    };
    const supplierId = await supplier(supplierName);
    const existingSupplierId = await supplier(existingSupplierName);
    const competingSupplierName = prefix + " Quincaillerie Silex";
    await supplier(competingSupplierName);
    const productRef = prefix + "-ATLAS-T32";
    const designation = prefix + " Tube Atlas";
    const created = await apiRequest<Envelope<{ item: Product }>>(browser, "POST", "/api/products", {
      action: "create", item: { reference: productRef, designation, unit: "ml", unit_price_cents: 2799 },
    });
    expect(created.status).toBe(201);
    const productId = created.body.data.item.id;
    const itemPath = "/api/products/" + productId + "/supplier-items";
    const readItems = async () => {
      const result = await apiRequest<Envelope<{ items: Record<string, unknown>[] }>>(browser, "GET", itemPath);
      expect(result.status).toBe(200);
      return result.body.data.items;
    };
    const existing = await apiRequest(browser, "PUT", itemPath, {
      supplier_id: existingSupplierId, supplier_sku: "SKU-EN-SERVICE",
    });
    expect(existing.status).toBe(200);
    const before = await readItems();
    // An article the catalogue archived: the draft import skips its reference, so its supplier references are
    // cells to examine. « draftRef » is new: the draft import creates it, and its reference waits for that.
    const newRef = prefix + "-ARTICLE-ABSENT";
    const archived = await apiRequest<Envelope<{ item: Product }>>(browser, "POST", "/api/products", {
      action: "create", item: { reference: newRef, designation: prefix + " Tube archivé", unit: "ml", unit_price_cents: 100 },
    });
    expect(archived.status).toBe(201);
    expect((await apiRequest(browser, "POST", "/api/products", {
      action: "update", id: archived.body.data.item.id, item: { is_active: false },
    })).status).toBe(200);
    const draftRef = prefix + "-ARTICLE-NOUVEAU";
    const unknownSupplier = prefix + " Fournisseur absent";
    const base = { "Type_ligne": "Art", "ID": productRef, "Caractéristique": "Tube", "Unité": "ml", "F1_prix": 17.99 };
    const book = XLSX.utils.book_new();
    const sheetRows = [
      HEADERS,
      row({ ...base, "F1_nom": supplierName, "F1_ref": 4205, "F2_nom": existingSupplierName, "F2_ref": "000928",
        "F3_nom": supplierName, "F3_ref": "Devis n° 70102" }),
      row({ ...base, "F1_nom": supplierName, "F1_ref": "004205", "F2_nom": unknownSupplier, "F2_ref": "NS-32",
        "F3_nom": competingSupplierName, "F3_ref": "SLX-320" }),
      row({ ...base, "ID": newRef, "Caractéristique": "Tube de démonstration", "Matériau": "Inox 304L", "Dimension": "DN32", "F1_nom": supplierName, "F1_ref": "NA-32",
        "F2_nom": supplierName, "F2_ref": "Doc n° 50210" }),
      row({ ...base, "F1_nom": competingSupplierName, "F1_ref": "Devis n° 90210",
        "F2_nom": competingSupplierName, "F2_ref": "SLX-321" }),
      ...Array.from({ length: 30 }, (_, index) => row({
        ...base, "ID": index === 29 ? newRef.toLowerCase() : newRef, "Matériau": "Inox 304L", "Dimension": "DN32",
        "Caractéristique": index === 29 ? "Clapet de démonstration" : "Tube de démonstration",
        "F1_nom": supplierName, "F1_ref": "NA-32",
      })),
      // Last, so that the rows above keep the numbers the report names.
      row({ ...base, "ID": draftRef, "Caractéristique": "Manchon de démonstration", "Matériau": "Inox 304L", "Dimension": "DN40",
        "F1_nom": supplierName, "F1_ref": "DR-40" }),
    ];
    const reorderedHeaders = [...HEADERS.filter((header) => header !== "F1_ref"), "F1_ref"];
    const sheet = XLSX.utils.aoa_to_sheet(sheetRows.map((cells) => reorderedHeaders.map((header) => cells[HEADERS.indexOf(header)])));
    const proposedAddress = XLSX.utils.encode_cell({ r: 1, c: reorderedHeaders.indexOf("F1_ref") });
    sheet[proposedAddress].z = "000000";
    XLSX.utils.book_append_sheet(book, sheet, COSTING_WORKBOOK_SHEET);
    const bytes = Buffer.from(XLSX.write(book, { bookType: "xlsx", type: "buffer" }) as Buffer);
    const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", prefix);
    await mkdir(directory, { recursive: true });
    const workbookPath = path.join(directory, "references-fournisseur.xlsx");
    const secondWorkbookPath = path.join(directory, "references-fournisseur-relues.xlsx");
    const uniqueWorkbookPath = path.join(directory, "reference-fournisseur-identifiant-unique.xlsx");
    await writeFile(workbookPath, bytes);
    await writeFile(secondWorkbookPath, bytes);
    const uniqueBook = XLSX.utils.book_new();
    const uniqueRows = [sheetRows[0], sheetRows[2]].map((cells) => reorderedHeaders.map((header) => cells[HEADERS.indexOf(header)]));
    XLSX.utils.book_append_sheet(uniqueBook, XLSX.utils.aoa_to_sheet(uniqueRows), COSTING_WORKBOOK_SHEET);
    await writeFile(uniqueWorkbookPath, XLSX.write(uniqueBook, { bookType: "xlsx", type: "buffer" }) as Buffer);
    const open = async () => {
      await screen.getByRole("button", "Plus - Actions du catalogue", { exact: true }).tap();
      await screen.getByRole("menuitem", "Importer des articles depuis Excel", { exact: true }).tap();
      const importPage = screen.getByRole("region", "Importer des articles depuis Excel", { exact: true });
      const referencesTab = importPage.getByRole("tab", "Références fournisseur", { exact: true });
      await referencesTab.tap();
      // The file is read in the mode the tab shows: a click lost on the screen is said here, not by the preview (#738).
      await expect(referencesTab).toHaveAttribute("aria-selected", "true");
      await importPage.getByRole("button", "Choisir un fichier Excel", { exact: true }).setInputFiles(workbookPath);
      return importPage;
    };

    const importPage = await open();
    await expect(importPage.getByRole("button", "Proposées à l'import", { exact: true })).toBeVisible({ timeout: 30_000 });
    const articlesMode = importPage.getByRole("tab", "Articles en brouillon", { exact: true });
    const referencesMode = importPage.getByRole("tab", "Références fournisseur", { exact: true });
    await articlesMode.tap();
    await showWorkbookPreview(screen);
    await expect(importPage.getByRole("button", "Importer 1 article en brouillon", { exact: true })).toBeVisible({ timeout: 30_000 });
    const selectedFile = await browser.evaluate(() =>
      document.querySelector<HTMLInputElement>('#costing-workbook-file')?.files?.[0]?.name ?? null,
    );
    expect(selectedFile).toBe(path.basename(workbookPath));
    await referencesMode.tap();
    const decisionSearch = importPage.getByRole("searchbox", "Rechercher par article, fournisseur ou code fournisseur", { exact: true });
    await importPage.getByRole("button", "Proposées à l'import", { exact: true }).tap();
    const proposals = importPage.getByRole("table", "Références proposées à l'import", { exact: true });
    await expect(proposals.getByRole("row")).toHaveCount(2);
    await expect(proposals.getByRole("cell", productRef, { exact: true })).toBeVisible();
    await expect(proposals.getByRole("cell", supplierName, { exact: true })).toBeVisible();
    await expect(proposals.getByRole("cell", "004205", { exact: true })).toBeVisible();
    const copyAddress = proposals.getByRole("button", `Copier la cellule Excel ${proposedAddress}`, { exact: true });
    await browser.evaluate(() => {
      const clipboard = navigator.clipboard;
      const writeText = clipboard.writeText.bind(clipboard);
      Object.defineProperty(clipboard, "writeText", {
        configurable: true,
        value: async (address: string) => {
          document.body.dataset.workbookCellCopy = address;
          try {
            await writeText(address);
            document.body.dataset.workbookCellCopyResult = "copied";
          } catch (error) {
            document.body.dataset.workbookCellCopyResult = "refused";
            throw error;
          }
        },
      });
      return null;
    });
    await copyAddress.tap();
    const readCopyResult = () => browser.evaluate(() => document.body.dataset.workbookCellCopyResult ?? "");
    await expect.poll(readCopyResult).toMatch(/^(copied|refused)$/);
    expect(await browser.evaluate(() => document.body.dataset.workbookCellCopy ?? "")).toBe(proposedAddress);
    const copyFeedback = await readCopyResult() === "copied" ? `${proposedAddress} copiée.` : "Sélectionnez l'adresse pour la copier.";
    await expect(proposals.getByText(copyFeedback, { exact: true })).toBeVisible();
    // The new article's reference is not a cell to fix: it waits for the draft import, and says so.
    await importPage.getByRole("button", "Articles à créer d'abord", { exact: true }).tap();
    await expect(importPage.getByText("1 référence attend 1 article à créer", { exact: true })).toBeVisible();
    await expect(importPage.getByRole("list", "Articles à créer d'abord", { exact: true })).toContainText(draftRef);
    const allDecisions = importPage.getByRole("button", "Toutes à examiner", { exact: true });
    await allDecisions.tap();
    const exportCorrections = importPage.getByRole("button", "Exporter les corrections", { exact: true });
    await expect(exportCorrections).toBeEnabled();
    const readCorrections = async (reason: string) => {
      const download = await browser.waitForDownload(() => exportCorrections.tap());
      expect(download.suggestedFilename).toBe(`corrections-${reason}.xlsx`);
      const exported = XLSX.read(await readFile(download.absolutePath), { type: "buffer", cellNF: true });
      expect(exported.SheetNames).toEqual(["Corrections"]);
      const sheet = exported.Sheets.Corrections;
      const exportedRows = XLSX.utils.sheet_to_json<Record<string, string>>(sheet, { defval: "" });
      return { sheet, rows: exportedRows };
    };
    await importPage.getByRole("button", "Sources de prix", { exact: true }).tap();
    await expect(importPage.getByText("3 sources de prix écartées", { exact: true })).toBeVisible();
    const values = importPage.getByRole("list", "Valeurs avec sources de prix", { exact: true });
    const mixed = values.getByRole("listitem", { name: productRef + " - " + supplierName, exact: true });
    await expect(mixed).toContainText("004205");
    await expect(mixed).toContainText("Ligne 2 - F1_ref");
    await expect(mixed).toContainText("Devis n° 70102");
    await expect(mixed).toContainText("Ligne 2 - F3_ref");
    await expect(mixed).toContainText("Source de prix - Devis");
    const unmatched = values.getByRole("listitem", { name: newRef + " - " + supplierName, exact: true });
    await expect(unmatched).toContainText("NA-32");
    await expect(unmatched).toContainText("Doc n° 50210");
    await importPage.getByRole("button", "Codes fournisseur à départager", { exact: true }).tap();
    const conflicts = importPage.getByRole("list", "Codes fournisseur à départager", { exact: true });
    await expect(conflicts.getByRole("listitem")).toHaveCount(1);
    const competitors = conflicts.getByRole("listitem", { name: productRef + " - " + competingSupplierName, exact: true });
    await expect(competitors).toContainText("Devis n° 90210");
    await expect(competitors).toContainText("SLX-320");
    await expect(competitors).toContainText("Ligne 3 - F3_ref");
    await expect(competitors).toContainText("SLX-321");
    await expect(competitors).toContainText("Ligne 5 - F2_ref");
    await allDecisions.tap();
    const rejected = importPage.getByRole("table", "33 références à examiner", { exact: true });
    await expect(rejected.getByRole("columnheader", "Motif", { exact: true })).toBeVisible();
    await expect(rejected.getByText("000928", { exact: true })).toBeVisible();
    await expect(rejected.getByText("NS-32", { exact: true })).toBeVisible();
    // Every reason in one file: the office fills it in one pass.
    const everyCorrection = await readCorrections("a-examiner");
    expect(everyCorrection.rows).toHaveLength(33);
    // What the catalogue holds against the workbook's code is said with the reason.
    await expect(rejected.getByText("SKU-EN-SERVICE", { exact: true })).toBeVisible();
    await expect(rejected.getByText("Ligne 4 - ID", { exact: true })).toBeVisible();
    await expect(rejected.getByRole("row")).toHaveCount(31);
    await expect(importPage.getByText("1-30 sur 33", { exact: true })).toBeVisible();
    await importPage.getByRole("button", "Suivante", { exact: true }).tap();
    await expect(importPage.getByText("31-33 sur 33", { exact: true })).toBeVisible();
    await expect(rejected.getByRole("row")).toHaveCount(4);
    await expect(rejected.getByText("Ligne 35 - ID", { exact: true })).toBeVisible();
    await importPage.getByRole("button", "Article actif introuvable", { exact: true }).tap();
    const missingArticles = importPage.getByRole("table", "31 références à examiner", { exact: true });
    await expect(importPage.getByText("1 article distinct", { exact: true })).toBeVisible();
    await expect(missingArticles.getByRole("row")).toHaveCount(2);
    const catalogueLookup = missingArticles.getByRole("link", "Chercher dans le catalogue", { exact: true });
    await expect(catalogueLookup).toHaveAttribute("href", `/dashboard/products?${new URLSearchParams({ q: "Tube de démonstration" })}`);
    await expect(catalogueLookup).toHaveAttribute("target", "_blank");
    await expect(missingArticles.getByText("Tube de démonstration - Inox 304L - DN32", { exact: true })).toBeVisible();
    await missingArticles.getByText("31 occurrences", { exact: false }).tap();
    await expect(missingArticles.getByText("Ligne 35 - ID", { exact: true })).toBeVisible();
    await expect(missingArticles.getByRole("button", "Copier la cellule Excel B35", { exact: true })).toBeVisible();
    await expect(missingArticles.getByText("Clapet de démonstration - Inox 304L - DN32", { exact: true })).toBeVisible();
    await expect(missingArticles.getByText(newRef.toLowerCase(), { exact: true })).toBeVisible();
    await expect(missingArticles.getByText("NS-32", { exact: true })).toBeHidden();
    const articleCorrections = await readCorrections("article-not-found");
    expect(articleCorrections.rows).toHaveLength(31);
    expect(articleCorrections.rows[0]).toMatchObject({
      "Motif": "Article actif introuvable", "Onglet": COSTING_WORKBOOK_SHEET,
      "Cellule à vérifier": "B4", "Colonne": "ID", "Valeur d’origine": newRef,
      "Désignation": "Tube de démonstration", "Code fournisseur": "NA-32",
    });
    expect(articleCorrections.rows.at(-1)).toMatchObject({
      "Cellule à vérifier": "B35", "Valeur d’origine": newRef.toLowerCase(), "Identifiant unique à l’export": "Non",
    });
    await decisionSearch.fill(" atlas-t32 ");
    await expect(importPage.getByText("Aucune référence ne correspond à la recherche.", { exact: true })).toBeVisible();
    await expect(exportCorrections).toBeDisabled();
    await importPage.getByRole("button", "Fournisseur actif introuvable", { exact: true }).tap();
    const missingSuppliers = importPage.getByRole("table", "1 référence à examiner", { exact: true });
    // One supplier name, one decision: associate it, create it, or open its cells.
    await expect(importPage.getByText("1 fournisseur distinct", { exact: true })).toBeVisible();
    await expect(missingSuppliers.getByRole("button", `Créer le fournisseur ${unknownSupplier}`, { exact: true })).toBeVisible();
    await missingSuppliers.getByText("Voir les cellules", { exact: true }).tap();
    await expect(missingSuppliers.getByText("NS-32", { exact: true })).toBeVisible();
    await expect(missingSuppliers.getByText("Ligne 3 - F2_nom", { exact: true })).toBeVisible();
    const supplierAddress = XLSX.utils.encode_cell({ r: 2, c: reorderedHeaders.indexOf("F2_nom") });
    await expect(missingSuppliers.getByRole("button", `Copier la cellule Excel ${supplierAddress}`, { exact: true })).toBeVisible();
    const supplierCorrections = await readCorrections("supplier-not-found");
    expect(supplierCorrections.rows).toHaveLength(1);
    expect(supplierCorrections.rows[0]).toMatchObject({
      "Cellule à vérifier": supplierAddress, "Colonne": "F2_nom", "Valeur d’origine": unknownSupplier, "Code fournisseur": "NS-32",
      "Identifiant unique à l’export": "Non",
    });
    await expect(importPage.getByRole("button", "Suivante", { exact: true })).toBeHidden();
    await decisionSearch.fill("DEPOT BOREAL");
    await expect(importPage.getByText("Aucune référence ne correspond à la recherche.", { exact: true })).toBeVisible();
    await allDecisions.tap();
    await expect(missingSuppliers.getByText("000928", { exact: true })).toBeVisible();
    const existingReference = importPage.getByRole("button", "Une autre référence ou liaison existe déjà", { exact: true });
    await existingReference.tap();
    await decisionSearch.fill("0009");
    await articlesMode.tap();
    await expect(importPage.getByRole("button", "Importer 1 article en brouillon", { exact: true })).toBeVisible();
    await referencesMode.tap();
    await expect(existingReference).toHaveAttribute("aria-pressed", "true");
    await expect(decisionSearch).toHaveValue("0009");
    await expect(missingSuppliers.getByText("000928", { exact: true })).toBeVisible();
    const existingCorrections = await readCorrections("different-existing-reference");
    expect(existingCorrections.rows).toHaveLength(1);
    expect(existingCorrections.rows[0]).toMatchObject({ "Code fournisseur": "000928", "Valeur d’origine": "000928" });
    const codeColumn = XLSX.utils.sheet_to_json<string[]>(existingCorrections.sheet, { header: 1 })[0].indexOf("Code fournisseur");
    expect(existingCorrections.sheet[XLSX.utils.encode_cell({ r: 1, c: codeColumn })]).toMatchObject({ t: "s", v: "000928" });
    const entryColumn = XLSX.utils.sheet_to_json<string[]>(existingCorrections.sheet, { header: 1 })[0].indexOf("Correction à renseigner");
    expect(existingCorrections.sheet[XLSX.utils.encode_cell({ r: 1, c: entryColumn })]).toMatchObject({ z: "@" });
    await allDecisions.tap();
    await decisionSearch.fill("NA-32");
    await importPage.getByRole("button", "Suivante", { exact: true }).tap();
    await articlesMode.tap();
    await expect(importPage.getByRole("button", "Importer 1 article en brouillon", { exact: true })).toBeVisible();
    await referencesMode.tap();
    await expect(decisionSearch).toHaveValue("NA-32");
    await expect(importPage.getByText("31-31 sur 31", { exact: true })).toBeVisible();
    const changeWorkbook = importPage.getByRole("button", "Changer de fichier Excel", { exact: true });
    await changeWorkbook.setInputFiles(uniqueWorkbookPath);
    await expect(importPage.getByText(path.basename(uniqueWorkbookPath), { exact: false })).toBeVisible();
    await importPage.getByRole("button", "Fournisseur actif introuvable", { exact: true }).tap();
    const uniqueCorrection = await readCorrections("supplier-not-found");
    expect(uniqueCorrection.rows).toMatchObject([{
      "Cellule à vérifier": XLSX.utils.encode_cell({ r: 1, c: reorderedHeaders.indexOf("F2_nom") }),
      "Valeur d’origine": unknownSupplier, "Identifiant unique à l’export": "Oui",
    }]);
    await changeWorkbook.setInputFiles(secondWorkbookPath);
    await expect(decisionSearch).toHaveValue("");
    await expect(allDecisions).toHaveAttribute("aria-pressed", "true");
    await expect(importPage.getByText("1-30 sur 33", { exact: true })).toBeVisible();
    await expect(rejected.getByText("000928", { exact: true })).toBeVisible();
    expect(await readItems()).toEqual(before);
    expect(await cataloguePage(browser, newRef, "draft")).toEqual([]);

    // The recap of the references says what the tab says, in its units: cells to examine, the article they wait
    // for, one group of codes to settle as the menu counts it, the price sources; none of them imported.
    await importPage.getByRole("button", "Importer 1 référence", { exact: true }).tap();
    const referencesRecap = screen.getByRole("alertdialog", "Importer 1 référence fournisseur ?", { exact: true });
    const recapLines = await referencesRecap.getByRole("list", "Avant l'import", { exact: true }).getByRole("listitem").allTextContents();
    expect(recapLines).toEqual(expect.arrayContaining([
      "33 références à examiner, non importées",
      "1 référence attend 1 article à créer, non importée",
      "3 sources de prix, non importées",
    ]));
    expect(recapLines.filter((line) => /^Codes fournisseur à départager : 1 \(\d+ références non importées\)$/.test(line))).toHaveLength(1);
    expect(recapLines.some((line) => /importée une fois|en double dans le classeur/.test(line))).toBe(false);
    await referencesRecap.getByRole("button", "Revenir à l'aperçu", { exact: true }).tap();
    await expect(referencesRecap).toBeHidden();

    await confirmImport(screen, importPage, "Importer 1 référence");
    await expect(importPage.getByText("1 référence importée, à vérifier.", { exact: true })).toBeVisible({ timeout: 30_000 });
    await articlesMode.tap();
    // The display chosen for the first workbook is kept: no columns dialog for the one read again.
    await expect(importPage.getByRole("button", "Importer 1 article en brouillon", { exact: true })).toBeVisible({ timeout: 30_000 });
    await referencesMode.tap();
    await expect(importPage.getByText("1 référence importée, à vérifier.", { exact: true })).toBeVisible();
    await expect(rejected.getByRole("row")).toHaveCount(31);
    const imported = await readItems();
    expect(imported).toHaveLength(2);
    expect(imported.find((item) => item.supplier_id === existingSupplierId)).toEqual(before[0]);
    expect(imported.find((item) => item.supplier_id === supplierId)).toMatchObject({
      supplier_sku: "004205", reference_needs_review: true, is_active: false, has_price: false,
    });
    expect((await catalogueItem(browser, productId))?.unit_price_cents).toBe(2799);
    expect(await cataloguePage(browser, newRef, "draft")).toEqual([]);

    // The screen keeps what it imported: the office knows which references to verify, and where.
    await importPage.getByRole("button", "Importées, à vérifier", { exact: true }).tap();
    const importedList = importPage.getByRole("table", "Références importées", { exact: true });
    await expect(importedList.getByText("004205", { exact: true })).toBeVisible();
    await expect(importedList.getByRole("link", "Vérifier sur la fiche", { exact: true }))
      .toHaveAttribute("href", `/dashboard/products?${new URLSearchParams({ product_id: productId })}`);

    // The new article first, then its reference: the draft import leads back to the references it left.
    await articlesMode.tap();
    await confirmImport(screen, importPage, "Importer 1 article en brouillon");
    await expect(importPage.getByText("Import terminé : 1 brouillon créé.", { exact: true })).toBeVisible({ timeout: 30_000 });
    const [draft] = await cataloguePage(browser, draftRef, "draft");
    expect(draft).toMatchObject({ reference: draftRef, catalogue_status: "draft" });
    await importPage.getByRole("button", "Reprendre leurs références fournisseur", { exact: true }).tap();
    await expect(importPage.getByRole("button", "Articles à créer d'abord", { exact: true })).toBeHidden({ timeout: 30_000 });
    await confirmImport(screen, importPage, "Importer 1 référence");
    await expect(importPage.getByText("1 référence importée, à vérifier.", { exact: true })).toBeVisible({ timeout: 30_000 });
    const draftItems = await apiRequest<Envelope<{ items: Record<string, unknown>[] }>>(browser, "GET", `/api/products/${draft.id}/supplier-items`);
    expect(draftItems.body.data.items).toMatchObject([{ supplier_id: supplierId, supplier_sku: "DR-40", reference_needs_review: true, is_active: false }]);

    // A supplier the catalogue lacks is created from the screen: its reference is then proposed, without Excel.
    await importPage.getByRole("button", "Actualiser l'aperçu", { exact: true }).tap();
    await importPage.getByRole("button", "Fournisseur actif introuvable", { exact: true }).tap();
    await importPage.getByRole("button", `Créer le fournisseur ${unknownSupplier}`, { exact: true }).tap();
    const createdReference = importPage.getByRole("button", "Importer 1 référence", { exact: true });
    await expect(createdReference).toBeEnabled({ timeout: 30_000 });
    await expect(importPage.getByRole("button", "Fournisseur actif introuvable", { exact: true })).toBeHidden();
    await confirmImport(screen, importPage, "Importer 1 référence");
    await expect(importPage.getByText("1 référence importée, à vérifier.", { exact: true })).toBeVisible({ timeout: 30_000 });
    const afterCreation = await readItems();
    expect(afterCreation).toHaveLength(3);
    expect(afterCreation.find((item) => item.supplier_name === unknownSupplier)).toMatchObject({
      supplier_sku: "NS-32", reference_needs_review: true, is_active: false,
    });

    // The trail is the page's own, at its top, at every width.
    const productsBreadcrumb = screen.getByRole("navigation", "Fil d'Ariane", { exact: true })
      .getByRole("link", "Produits", { exact: true });
    await expect(productsBreadcrumb).toHaveAttribute("href", "/dashboard/products?size=100");
    await productsBreadcrumb.tap();
    await expect(browser).toHaveURL(/\/dashboard\/products\?size=100$/);
    const again = await open();
    await expect(again.getByText("3 références déjà enregistrées", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(again.getByRole("button", "Importer 0 référence", { exact: true })).toBeDisabled();
    expect(await readItems()).toEqual(afterCreation);
    await productsBreadcrumb.tap();
    await browser.goto("/dashboard/products?product_id=" + productId, { waitUntil: "domcontentloaded" });
    // Two references of this article wait for a check: the one imported first and the created supplier's.
    await expect(screen.getByText("À vérifier", { exact: true })).toHaveCount(2, { timeout: 60_000 });
    await expect(screen.getByText("Réf. 004205", { exact: true })).toBeVisible();
    await screen.getByRole("button", "Modifier " + supplierName, { exact: true }).tap();
    await screen.getByRole("button", "Valider la référence", { exact: true }).tap();
    await expect(screen.getByText("À vérifier", { exact: true })).toHaveCount(1);
    expect((await readItems()).find((item) => item.supplier_id === supplierId)).toMatchObject({
      supplier_sku: "004205", reference_needs_review: false, is_active: true, has_price: false,
    });

    await recordEvidence(army, "catalogue-workbook-supplier-references", {
      source: { sha256: createHash("sha256").update(bytes).digest("hex"), rows: sheetRows.length },
      productId, supplierId, existingSupplierId, previewWrites: 0, imported: 3, forDecision: 33,
      comparisonGroups: 3, priceSources: 3, retryWrites: 0, keptWorkbookOnModeChange: true,
      draftFirst: { draftId: draft.id, reference: "DR-40" }, supplierCreatedInScreen: unknownSupplier,
    });
  },
);


// TI-711. Failure modes, written before the journey was first run against the product:
// - a supplier the workbook abbreviates must be fixed in Excel, or the association is forgotten at the next preview;
// - the link the workbook gives with a reference is lost;
// - an imported reference can only be checked from its article's form, one by one;
// - undoing an import removes a reference the office already checked, or leaves the untouched ones.
armyTest(
  "CAT04 a workbook name is remembered for its supplier, references are checked together and an import is undone",
  { session: "army", tags: ["critical", "catalogue"], timeout: 240_000 },
  async ({ app, screen, browser, army }) => {
    await app.open("/dashboard/products");
    const prefix = army.runPrefix;
    const supplierName = prefix + " Négoce Lumen";
    const createdSupplier = await apiRequest<Envelope<{ item: { id: string } }>>(browser, "POST", "/api/suppliers", {
      action: "create", item: { name: supplierName, is_active: true },
    });
    expect(createdSupplier.status).toBe(201);
    const supplierId = createdSupplier.body.data.item.id;
    const productRef = prefix + "-LUMEN-T40";
    const created = await apiRequest<Envelope<{ item: Product }>>(browser, "POST", "/api/products", {
      action: "create", item: { reference: productRef, designation: prefix + " Tube Lumen", unit: "ml", unit_price_cents: 1500 },
    });
    expect(created.status).toBe(201);
    const productId = created.body.data.item.id;
    const draftRef = prefix + "-LUMEN-NOUVEAU";
    const itemsOf = async (id: string) => {
      const result = await apiRequest<Envelope<{ items: Record<string, unknown>[] }>>(browser, "GET", `/api/products/${id}/supplier-items`);
      expect(result.status).toBe(200);
      return result.body.data.items;
    };

    // The workbook abbreviates the supplier on the article the catalogue holds, and names it in full on a new one.
    const workbookName = prefix + " Nég. Lumen";
    const base = { "Type_ligne": "Art", "Unité": "ml", "Matériau": "Inox 304L" };
    const sheetRows = [
      HEADERS,
      row({ ...base, "ID": productRef, "Caractéristique": "Tube", "F1_nom": workbookName, "F1_ref": "NL-40", "F1_URL": "https://lumen.example/nl-40" }),
      row({ ...base, "ID": draftRef, "Caractéristique": "Manchon", "Dimension": "DN40", "F1_nom": supplierName, "F1_ref": "NL-41" }),
    ];
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet(sheetRows), COSTING_WORKBOOK_SHEET);
    const bytes = Buffer.from(XLSX.write(book, { bookType: "xlsx", type: "buffer" }) as Buffer);
    const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", prefix);
    await mkdir(directory, { recursive: true });
    const workbookPath = path.join(directory, "bible-lumen.xlsx");
    await writeFile(workbookPath, bytes);

    await screen.getByRole("button", "Plus - Actions du catalogue", { exact: true }).tap();
    await screen.getByRole("menuitem", "Importer des articles depuis Excel", { exact: true }).tap();
    const importPage = screen.getByRole("region", "Importer des articles depuis Excel", { exact: true });
    const referencesTab = importPage.getByRole("tab", "Références fournisseur", { exact: true });
    await referencesTab.tap();
    await expect(referencesTab).toHaveAttribute("aria-selected", "true");
    await importPage.getByRole("button", "Choisir un fichier Excel", { exact: true }).setInputFiles(workbookPath);

    // The abbreviated name is one decision: the catalogue supplier it looks like is proposed, and remembered.
    await importPage.getByRole("button", "Fournisseur actif introuvable", { exact: true }).tap({ timeout: 30_000 });
    await importPage.getByRole("button", `Associer ${workbookName} à ${supplierName}`, { exact: true }).tap();
    const importReference = importPage.getByRole("button", "Importer 1 référence", { exact: true });
    await expect(importReference).toBeEnabled({ timeout: 30_000 });
    await expect(importPage.getByRole("button", "Fournisseur actif introuvable", { exact: true })).toBeHidden();
    await importPage.getByRole("button", "Noms associés", { exact: true }).tap();
    await expect(importPage.getByRole("list", "Noms associés", { exact: true })).toContainText(`« ${workbookName} » est ${supplierName}`);
    expect(await itemsOf(productId)).toEqual([]);

    await confirmImport(screen, importPage, "Importer 1 référence");
    await expect(importPage.getByText("1 référence importée, à vérifier.", { exact: true })).toBeVisible({ timeout: 30_000 });
    expect(await itemsOf(productId)).toMatchObject([{
      supplier_id: supplierId, supplier_sku: "NL-40", product_url: "https://lumen.example/nl-40", reference_needs_review: true, is_active: false,
    }]);

    // The reference is checked with the others of its import, from one list, not from the article's form.
    await importPage.getByRole("link", "Les vérifier ensemble", { exact: true }).tap();
    await expect(browser).toHaveURL(/\/dashboard\/products\/supplier-references\?import_batch_id=/);
    const queue = screen.getByRole("table", "Références fournisseur à vérifier", { exact: true });
    await expect(queue.getByRole("row")).toHaveCount(2, { timeout: 30_000 });
    await expect(queue.getByRole("link", "Fiche fournisseur", { exact: false })).toHaveAttribute("href", "https://lumen.example/nl-40");
    async function anotherPendingReference(sku: string) {
      const reference = `${prefix}-${sku}`;
      const article = await apiRequest<Envelope<{ item: Product }>>(browser, "POST", "/api/products", {
        action: "create", item: { reference, designation: reference, unit: "ml", unit_price_cents: 1500 },
      });
      expect(article.status).toBe(201);
      const endpoint = "/api/catalogue/workbook-import/supplier-references";
      const input = {
        rows: [HEADERS, row({ ...base, "ID": reference, "Caractéristique": "Tube", "F1_nom": supplierName, "F1_ref": sku })],
        source_name: "bible-lumen-review-fixture.xlsx",
      };
      const preview = await apiRequest<Envelope<CostingWorkbookSupplierReferenceReport>>(browser, "POST", endpoint, { ...input, confirm: false });
      expect(preview.status).toBe(200);
      expect(preview.body.data.to_import).toBe(1);
      const imported = await apiRequest<Envelope<CostingWorkbookSupplierReferenceReport>>(browser, "POST", endpoint, {
        ...input, confirm: true, preview_token: preview.body.data.preview_token,
      });
      expect(imported.status).toBe(200);
      expect(imported.body.data.imported).toBe(1);
      const [referenceItem] = await itemsOf(article.body.data.item.id);
      expect(referenceItem).toMatchObject({ supplier_sku: sku, reference_needs_review: true, is_active: false });
      return { productId: article.body.data.item.id, id: referenceItem.id };
    }

    const removed = await anotherPendingReference("NL-42");
    await screen.getByRole("button", "Voir tous les imports", { exact: true }).tap();
    await screen.getByRole("combobox", "Fournisseur", { exact: true }).selectOption({ value: supplierId });
    await expect(queue.getByText("NL-42", { exact: true })).toBeVisible({ timeout: 30_000 });
    const validateAll = screen.getByRole("button", "Valider les 2 références", { exact: true });
    const confirmation = screen.getByRole("alertdialog", "Valider 2 références ?", { exact: true });
    await validateAll.tap();
    await expect(confirmation).toBeVisible();

    const endpoint = "/api/catalogue/supplier-references";
    const withdrawn = await apiRequest<Envelope<{ reviewed: number; skipped: number }>>(browser, "POST", endpoint, {
      action: "withdraw", ids: [removed.id],
    });
    expect(withdrawn.status).toBe(200);
    expect(withdrawn.body.data).toEqual({ reviewed: 1, skipped: 0 });
    const replacement = await anotherPendingReference("NL-43");
    expect(replacement.id).not.toBe(removed.id);
    expect((await apiRequest<Envelope<{ pagination: { totalItems: number } }>>(
      browser, "GET", `${endpoint}?supplier_id=${supplierId}`,
    )).body.data.pagination.totalItems).toBe(2);

    const staleResponse = browser.waitForResponse("**/api/catalogue/supplier-references");
    await confirmation.getByRole("button", "Valider", { exact: true }).tap();
    expect((await staleResponse).status).toBe(409);
    await expect(screen.getByText(/La liste des références à vérifier a changé/)).toBeVisible({ timeout: 30_000 });
    await expect(queue.getByText("NL-43", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(queue.getByText("NL-42", { exact: true })).toBeHidden();
    expect(await itemsOf(productId)).toMatchObject([{ reference_needs_review: true, is_active: false }]);
    expect(await itemsOf(replacement.productId)).toMatchObject([{ reference_needs_review: true, is_active: false }]);

    await validateAll.tap();
    await confirmation.getByRole("button", "Valider", { exact: true }).tap();
    await expect(screen.getByText("2 références validées.", { exact: true })).toBeVisible({ timeout: 30_000 });
    expect(await itemsOf(replacement.productId)).toMatchObject([{ supplier_sku: "NL-43", reference_needs_review: false, is_active: true }]);
    expect(await itemsOf(productId)).toMatchObject([{
      supplier_id: supplierId, supplier_sku: "NL-40", product_url: "https://lumen.example/nl-40", reference_needs_review: false, is_active: true,
    }]);

    // The new article, then its reference; the remembered name still holds for a new preview of the same workbook.
    await browser.goto("/dashboard/products/import-workbook", { waitUntil: "domcontentloaded" });
    const again = screen.getByRole("region", "Importer des articles depuis Excel", { exact: true });
    await again.getByRole("button", "Choisir un fichier Excel", { exact: true }).setInputFiles(workbookPath);
    await showWorkbookPreview(screen);
    await confirmImport(screen, again, "Importer 1 article en brouillon", 30_000);
    await expect(again.getByText("Import terminé : 1 brouillon créé.", { exact: true })).toBeVisible({ timeout: 30_000 });
    const [draft] = await cataloguePage(browser, draftRef, "draft");
    expect(draft).toMatchObject({ reference: draftRef, catalogue_status: "draft" });
    await again.getByRole("button", "Reprendre leurs références fournisseur", { exact: true }).tap();
    await expect(again.getByText("1 référence déjà enregistrée", { exact: true })).toBeVisible({ timeout: 30_000 });
    await confirmImport(screen, again, "Importer 1 référence");
    await expect(again.getByText("1 référence importée, à vérifier.", { exact: true })).toBeVisible({ timeout: 30_000 });
    expect(await itemsOf(draft.id)).toMatchObject([{ supplier_id: supplierId, supplier_sku: "NL-41", reference_needs_review: true }]);

    // Undo: the pending reference of the second import goes, then the untouched draft; the checked reference stays.
    const imports = screen.getByRole("list", "Imports récents", { exact: true });
    const undo = async (kind: "articles" | "références", text: string, outcome: RegExp) => {
      const entry = imports.getByRole("listitem").filter({ hasText: "bible-lumen.xlsx" }).filter({ hasText: text });
      await entry.getByRole("button", "Annuler l'import", { exact: true }).tap();
      await screen.getByRole("alertdialog", kind === "articles" ? "Annuler cet import d'articles ?" : "Annuler cet import de références ?", { exact: true })
        .getByRole("button", "Annuler l'import", { exact: true }).tap();
      await expect(screen.getByText(outcome)).toBeVisible({ timeout: 30_000 });
    };
    await undo("références", "1 référence à vérifier", /^Import annulé : 1 référence supprimée\./);
    expect(await itemsOf(draft.id)).toEqual([]);

    // Nine reference imports and the import just undone place the draft batch beyond the first page.
    for (let index = 0; index < 9; index += 1) {
      await anotherPendingReference(`NL-OLDER-${index}`);
    }
    await browser.goto("/dashboard/products/import-workbook", { waitUntil: "domcontentloaded" });
    const batchRequest = await apiRequest<Envelope<CatalogueImportBatchPage>>(browser, "GET", "/api/catalogue/import-batches");
    expect(batchRequest.status).toBe(200);
    expect(batchRequest.body.data.items).toHaveLength(10);
    expect(batchRequest.body.data.next_cursor).toBeTruthy();
    const olderDraft = imports.getByRole("listitem").filter({ hasText: "bible-lumen.xlsx" }).filter({ hasText: "1 article en brouillon" });
    await expect(olderDraft).toBeHidden();
    const loadOlder = screen.getByRole("button", "Afficher les imports plus anciens", { exact: true });
    await loadOlder.tap();
    await expect(olderDraft).toBeVisible({ timeout: 30_000 });
    await undo("articles", "1 article en brouillon", /^Import annulé : 1 brouillon supprimé\./);
    expect(await cataloguePage(browser, draftRef, "draft")).toEqual([]);
    expect(await itemsOf(productId)).toMatchObject([{ supplier_sku: "NL-40", reference_needs_review: false, is_active: true }]);

    await recordEvidence(army, "catalogue-workbook-review-together", {
      source: { sha256: createHash("sha256").update(bytes).digest("hex"), rows: sheetRows.length },
      productId, supplierId, rememberedName: workbookName, checkedTogether: 2, undone: { references: 1, drafts: 1 },
      olderDraft: { firstPageSize: batchRequest.body.data.items.length, reachedWithPagination: true },
      sameCountReplacement: { removedId: removed.id, newId: replacement.id, staleStatus: 409 },
    });
  },
);

// Lot 4b. Failure modes, written before the screen changed:
// - on a 1280 × 800 laptop or a 1024 × 768 tablet the pinned block and the composer leave no room for the table, or
//   the main import button scrolls away;
// - the rows the file hid in Excel are left out with no way to see them or to take one back alone; a row cannot be
//   left out by hand; the counts of the recap stop matching the rows sent once one is taken back or left out;
// - an in-app link drops the office's exclusions without a question, or the question does not let it stay.
// Nothing is confirmed: every request is a preview.
armyTest(
  "CAT08 the import screen keeps its main action and ten rows in view, lists the rows left out and asks before leaving",
  { session: "army", tags: ["critical", "catalogue"], timeout: 180_000 },
  async ({ app, screen, browser, army }) => {
    const prefix = army.runPrefix;
    // References of an office's length; nothing is imported, the token only keeps them apart from other runs.
    const token = `L${createHash("sha256").update(prefix).digest("hex").slice(0, 4).toUpperCase()}`;
    const reference = (index: number) => `${token}-${String(index).padStart(2, "0")}`;
    // A list of 24 invented articles: sheet rows 3 and 5 are hidden in Excel. Their designations are short: the rows
    // counted under the pinned block are one-line rows, and a designation at the edge of its column wraps on one
    // platform's fonts and not on another's (two lines on the CI's, one on a Mac's).
    const sheetRows: Cell[][] = [
      ["Référence", "Désignation", "Unité", "Prix HT"],
      ...Array.from({ length: 24 }, (_, index): Cell[] => [reference(index + 1), `Tube fictif DN${20 + index}`, "ml", 10 + index]),
    ];
    const sheet = XLSX.utils.aoa_to_sheet(sheetRows);
    sheet["!rows"] = sheetRows.map((_, index) => (index === 2 || index === 4 ? { hidden: true } : {}));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, "Tarif");
    const directory = path.resolve(".e2e/army/critical/artifacts/fixtures", prefix);
    await mkdir(directory, { recursive: true });
    const filename = path.join(directory, "liste-fictive.xlsx");
    await writeFile(filename, XLSX.write(book, { bookType: "xlsx", type: "buffer" }) as Buffer);

    const confirmed: boolean[] = [];
    await browser.route("**/api/catalogue/workbook-import", async (route) => {
      confirmed.push((JSON.parse(route.request.postData ?? "{}") as { confirm?: unknown }).confirm === true);
      await route.fallback();
    });

    /**
     * The block pinned under the top bar and the composer at the bottom, and how many rows of the proposed articles
     * fit whole between them once the table is scrolled under the pinned block.
     */
    const layout = () => browser.evaluate(async () => {
      let pinned = document.querySelector("[aria-label=\"Type d'import\"]")?.parentElement ?? null;
      while (pinned && getComputedStyle(pinned).position !== "sticky") pinned = pinned.parentElement;
      const composer = document.querySelector("form[aria-label='Assistant du classeur']");
      const rows = [...document.querySelectorAll("table[aria-label='Articles proposés en brouillon'] tbody tr")];
      // Where the pinned block ends once stuck under the top bar (before scrolling it still sits in the flow).
      const pinnedEnd = () => pinned ? parseFloat(getComputedStyle(pinned).top) + pinned.getBoundingClientRect().height : 60;
      // Whatever scrolls the page, the first row comes just under the pinned block, as the office scrolls to it.
      const before = rows[0]?.getBoundingClientRect().top ?? 0;
      if (rows[0] instanceof HTMLElement) {
        const header = document.querySelector("header[aria-label='MergeOne']");
        const shellStill = async () => {
          await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
          await Promise.all((header?.getAnimations() ?? []).map((animation) => animation.finished.catch(() => undefined)));
        };
        // The office comes to the table from the top of the page, scrolling down: measured at a second width from where
        // the first left the page, the row would be brought back up, and scrolling up calls the header back.
        window.scrollTo({ top: 0, behavior: "instant" });
        await shellStill();
        rows[0].style.scrollMarginTop = `${Math.ceil(pinnedEnd())}px`;
        rows[0].scrollIntoView({ block: "start", behavior: "instant" });
        // Scrolling down sends the shell's header away, and the pinned block takes its place: the row is brought
        // under the block again once the shell is still, as many times as the shell moved.
        for (let pass = 0; pass < 3; pass += 1) {
          await shellStill();
          const left = rows[0].getBoundingClientRect().top - pinnedEnd();
          if (Math.abs(left) <= 2) break;
          window.scrollBy({ top: left, behavior: "instant" });
        }
      }
      const after = rows[0]?.getBoundingClientRect().top ?? 0;
      const main = document.getElementById("dashboard-main-content");
      const pinnedBox = pinned?.getBoundingClientRect();
      const bottom = composer ? composer.getBoundingClientRect().top : window.innerHeight;
      const visible = rows.filter((row) => {
        const box = row.getBoundingClientRect();
        return box.top >= (pinnedBox?.bottom ?? 60) - 1 && box.bottom <= bottom + 1;
      }).length;
      const importButton = [...(pinned?.querySelectorAll("button") ?? [])].find((button) => /^Importer \d+ articles? en brouillon$/.test(button.textContent ?? ""));
      const importBox = importButton?.getBoundingClientRect();
      return {
        viewport: { width: window.innerWidth, height: window.innerHeight },
        pinned: pinnedBox ? { top: Math.round(pinnedBox.top), height: Math.round(pinnedBox.height) } : null,
        composerTop: Math.round(bottom),
        importButtonInView: Boolean(importBox && importBox.top >= 0 && importBox.bottom <= window.innerHeight),
        rowsInView: visible,
        // Why the table may not come under the pinned block: what scrolls, and by how much.
        scroll: {
          rowTopBefore: Math.round(before), rowTopAfter: Math.round(after), windowY: Math.round(window.scrollY),
          documentHeight: document.documentElement.scrollHeight,
          main: main ? { overflowY: getComputedStyle(main).overflowY, scrollTop: main.scrollTop, scrollHeight: main.scrollHeight, clientHeight: main.clientHeight } : null,
          htmlOverflow: getComputedStyle(document.documentElement).overflowY, bodyOverflow: getComputedStyle(document.body).overflowY,
        },
      };
    });

    /** A dialog is captured once its opening animation is over, not on its first, transparent frame. */
    const dialogShown = () => expect.poll(() => browser.evaluate(() => document.querySelector("[data-starting-style]") === null)).toBe(true);

    await browser.setViewport({ width: 1280, height: 800 });
    await app.open("/dashboard/products/import-workbook");
    const page = screen.getByRole("region", "Importer des articles depuis Excel", { exact: true });
    await expect(page.getByRole("heading", "Importer des articles depuis Excel", { exact: true })).toBeVisible({ timeout: 15_000 });
    // The file picker comes first, the recent imports under it. The tenant may have none yet when this
    // journey runs alone (the panel then says nothing); the order itself is pinned by the screen's unit test.
    await expect(page.getByRole("button", "Choisir un fichier Excel", { exact: true })).toBeVisible();
    const pickerFirst = await browser.evaluate(() => {
      const recent = document.querySelector('ul[aria-label="Imports récents"]');
      const picker = [...document.querySelectorAll("button")].find((button) => button.textContent === "Choisir un fichier Excel");
      return recent ? Boolean(picker && picker.compareDocumentPosition(recent) & Node.DOCUMENT_POSITION_FOLLOWING) : null;
    });
    expect(pickerFirst).not.toBe(false);
    const shots = [await app.screenshot("cat08-no-file-1280")];

    await page.getByRole("button", "Choisir un fichier Excel", { exact: true }).setInputFiles(filename);
    await showWorkbookPreview(screen);
    const importLabel = (count: number) => `Importer ${count} articles en brouillon`;
    await expect(page.getByRole("button", importLabel(22), { exact: true })).toBeEnabled({ timeout: 30_000 });
    await expect(page.getByText("2 lignes écartées de l'import, dont 2 masquées ou filtrées dans Excel", { exact: true })).toBeVisible();

    // The block is pinned from the width where its `lg:sticky` utility applies, read from the page's stylesheet.
    const pinnedFrom = await readWidthThreshold(browser, { selector: "lg\\:sticky" }, "min");
    const measures: Record<string, Awaited<ReturnType<typeof layout>>> = {};
    for (const [width, height] of [[1280, 800], [pinnedFrom, 768], [pinnedFrom - 1, 768], [390, 844]] as const) {
      await browser.setViewport({ width, height });
      const measure = await layout();
      measures[`${width}x${height}`] = measure;
      if (width >= pinnedFrom) {
        // Pinned from that width: the main action stays in view, and ten rows at least fit under it.
        expect(measure.pinned).not.toBeNull();
        expect(measure.importButtonInView).toBe(true);
        expect(measure.rowsInView, JSON.stringify(measure)).toBeGreaterThanOrEqual(10);
      } else {
        expect(measure.pinned).toBeNull();
      }
      shots.push(await app.screenshot(`cat08-table-${width}`));
    }

    // The rows left out, one by one.
    await browser.setViewport({ width: 1280, height: 800 });
    await page.getByRole("button", "Voir les lignes écartées", { exact: true }).tap();
    const excluded = page.getByRole("table", "Lignes écartées de l'import", { exact: true });
    await expect(excluded.getByRole("row").filter({ hasText: reference(2) }).getByText("Masquée dans Excel", { exact: true })).toBeVisible();
    shots.push(await app.screenshot("cat08-excluded-1280"));
    await excluded.getByRole("button", "Réintégrer la ligne 3", { exact: true }).tap();
    await expect(page.getByText("1 ligne écartée de l'import, dont 1 masquée ou filtrée dans Excel", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", importLabel(23), { exact: true })).toBeEnabled({ timeout: 30_000 });
    await expect(excluded.getByRole("row").filter({ hasText: reference(2) })).toBeHidden();
    await expect(excluded.getByRole("row").filter({ hasText: reference(4) })).toBeVisible();

    // One row left out by hand, from its own line: the recap counts it with the row Excel still hides.
    const proposed = page.getByRole("table", "Articles proposés en brouillon", { exact: true });
    await proposed.getByRole("row").filter({ hasText: reference(10) }).getByRole("button", "Écarter cette ligne", { exact: true }).tap();
    await expect(page.getByText("2 lignes écartées de l'import, dont 1 masquée ou filtrée dans Excel", { exact: true })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("button", importLabel(22), { exact: true })).toBeEnabled({ timeout: 30_000 });
    for (const [width, height] of [[1280, 800], [1024, 768], [390, 844]] as const) {
      await browser.setViewport({ width, height });
      await page.getByRole("button", importLabel(22), { exact: true }).tap();
      const recap = screen.getByRole("alertdialog", `${importLabel(22)} ?`, { exact: true });
      await expect(recap.getByText("2 lignes écartées, dont 1 masquée ou filtrée dans Excel", { exact: true })).toBeVisible();
      await dialogShown();
      shots.push(await app.screenshot(`cat08-recap-${width}`));
      await recap.getByRole("button", "Revenir à l'aperçu", { exact: true }).tap();
      await expect(recap).toBeHidden();
    }

    // An in-app link asks first: the office stays, then leaves.
    await browser.setViewport({ width: 1280, height: 800 });
    const products = screen.getByRole("navigation", "Fil d'Ariane", { exact: true }).getByRole("link", "Produits", { exact: true });
    const leave = screen.getByRole("alertdialog", "Quitter l'import ?", { exact: true });
    await products.tap();
    await expect(leave.getByText("Les corrections, lignes écartées et familles choisies seront perdues. Exportez les corrections pour les garder.", { exact: true }))
      .toBeVisible();
    await dialogShown();
    shots.push(await app.screenshot("cat08-leave-1280"));
    await leave.getByRole("button", "Rester", { exact: true }).tap();
    await expect(leave).toBeHidden();
    await expect(browser).toHaveURL(/\/dashboard\/products\/import-workbook(?:\?|$)/);
    await expect(page.getByText("2 lignes écartées de l'import, dont 1 masquée ou filtrée dans Excel", { exact: true })).toBeVisible();
    await products.tap();
    await leave.getByRole("button", "Quitter", { exact: true }).tap();
    await expect(browser).toHaveURL(/\/dashboard\/products(?:\?|$)/, { timeout: 30_000 });

    expect(confirmed.length).toBeGreaterThan(0);
    expect(confirmed.every((confirm) => !confirm)).toBe(true);
    expect(await cataloguePage(browser, token, "draft")).toEqual([]);
    await recordEvidence(army, "workbook-import-layout", { measures, shots, pickerFirst, previews: confirmed.length });
  },
);
