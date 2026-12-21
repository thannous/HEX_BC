import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { PDFDocument } from "pdf-lib";
import { expect } from "e2e";
import { armyTest, readEstimate, recordEvidence } from "../critical/fixtures";
import { querySql } from "./calculation-gate-support";
import { waitForAutoSave } from "../critical/wait-for-auto-save";
import { connectedApi } from "../extended/connected-support";
import { prepareV3Draft, seedLines, waitForDraftLease } from "./engine-v3-editor-support";

const options = { session: "army", tags: ["critical", "local", "engine-v3"], timeout: 240_000 } as const;

armyTest("TI834B la confirmation seule reprend l’offre sur une ligne déjà tarifée, sans modifier le catalogue",
  options, async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser, army };
    const draft = await prepareV3Draft(ui, army, "TI834B", { uiMode: "expert", withHistory: false });
    const designation = army.runPrefix + " Vanne cuivre DN 20";
    const product = (await connectedApi<{ item: { id: string } }>(ui, "POST", "/api/products", {
      action: "create", item: { designation, product_type: "Vanne", unit: "u", unit_price_cents: 1500 },
    })).item;
    const supplier = (await connectedApi<{ item: { id: string } }>(ui, "POST", "/api/suppliers", {
      action: "create", item: { name: army.runPrefix + " Comptoir", is_active: true },
    })).item;
    const today = new Date().toISOString().slice(0, 10);
    const offer = (await connectedApi<{ item: { id: string } }>(ui, "POST", "/api/prices", {
      action: "create", item: { supplier_id: supplier.id, product_id: product.id, unit: "u", min_quantity: 1,
        unit_price_cents: 1500, currency: "EUR", valid_from: today },
    })).item;
    const [line] = await seedLines(ui, army, draft, "ti834b", [{
      unit_code: "u", pricing_status: "priced", line_nature: "supply_only", k_fo: 1, k_mo: 1, tax_rate_bp: 2000,
      title: designation, quantity: 10, unit_price_ht_cents: 1500, h_mo_per_unit: 0,
      product_id: product.id, selected_supplier_price_id: offer.id,
    }]);
    const catalogue = () => querySql(`select jsonb_build_array(to_jsonb(p),to_jsonb(s)) from public.products p
      join public.supplier_pricebook s on p.id=s.product_id where p.id='${product.id}' and s.id='${offer.id}' and p.tenant_id='${draft.owner.tenantId}';`);
    const before = await catalogue();
    expect(before).toHaveLength(1);
    await app.open(`/dashboard/estimates/${draft.versionId}/edit`);
    await waitForDraftLease(ui);
    await screen.getByTestId("estimate-editor-controls-button").tap();
    await screen.getByTestId("estimate-supply-consultation").tap();
    const dialog = screen.getByRole("dialog", "Prix d’achat et consultations", { exact: true });
    await expect(dialog).toContainText("Conditions compatibles");
    await dialog.getByLabel("Inclure " + designation, { exact: true }).check();
    await dialog.getByLabel("Fournisseurs séparés par un point-virgule", { exact: true }).fill("Négoce C");
    await dialog.getByLabel("Réponse souhaitée", { exact: true }).fill("2099-12-20");
    await dialog.getByRole("button", /Revoir la sélection/).tap();
    await dialog.getByRole("button", /Valider les quantités et préparer/).tap();
    await dialog.getByRole("button", "Réponses et comparaison").tap();
    await dialog.getByLabel("Prix HT de " + designation + " chez Négoce C", { exact: true }).fill("12,10");
    await dialog.getByRole("button", "Détails de l’offre de Négoce C").tap();
    await dialog.getByLabel("Date de l’offre de Négoce C", { exact: true }).fill(today);
    await dialog.getByRole("button", /Vérifier la reprise/).tap();
    const confirm = screen.getByRole("button", "Enregistrer le coût chantier", { exact: true });
    await expect(confirm).toBeVisible();
    expect((await readEstimate(browser, draft.versionId)).items.find(i => i.id === line.id)).toMatchObject({
      unit_price_ht_cents: 1500, selected_supplier_price_id: offer.id });
    await confirm.tap();
    await expect(dialog).not.toBeVisible();
    const saved = await waitForAutoSave(ui, draft.versionId, state => state.items.some(i =>
      i.id === line.id && i.unit_price_ht_cents === 1210), army, { flush: true });
    expect(saved.items.find(i => i.id === line.id)).toMatchObject({ quantity: 10, selected_supplier_price_id: null,
      unit_price_ht_cents: 1210, fo_price_origin: { kind: "site", site: { supplier: "Négoce C", offer_date: today } } });
    expect(await catalogue()).toEqual(before);
    // Open the same private request from the affaire. A revision gets a fresh response,
    // keeps the previous one, and may replace the site cost only on explicit approval.
    await app.open(`/dashboard/affaires/${draft.projectId}/demandes-materiel?consultations=1`);
    const workspace = screen.getByRole("region", "Consultations fournisseurs", { exact: true });
    await expect(workspace.getByRole("button", "Réviser la demande")).toBeVisible({ timeout: 60_000 });
    const sidebar = screen.getByRole("navigation", "Navigation de l'affaire", { exact: true });
    const steps = sidebar.getByRole("navigation", "Étapes de la consultation");
    const compact = workspace.getByRole("navigation", "Étapes de la consultation");
    await expect(steps.getByRole("button")).toHaveCount(5);
    await steps.getByRole("button", "Réponses et comparaison").tap();
    await expect(steps.getByRole("button", "Réponses et comparaison")).toHaveAttribute("aria-current", "step");
    await expect(workspace.getByRole("region", "Prix par fournisseur")).toBeVisible();
    await app.screenshot("consultations-menu-lateral");
    await steps.getByRole("button", "Kits et prix").tap();
    await expect(workspace.getByLabel("Offre à examiner")).toBeVisible();
    await steps.getByRole("button", /^Besoins/).tap();
    await expect(workspace.getByRole("heading", "Besoins de la consultation")).toBeVisible();
    await screen.getByRole("button", "Colonnes de gauche").tap();
    await compact.getByRole("button", /^Préparation/).tap();
    await expect(workspace.getByRole("heading", "Préparation de la demande")).toBeVisible();
    await screen.getByRole("button", "Colonnes de gauche").tap();
    await expect(steps.getByRole("button", /^Préparation/)).toHaveAttribute("aria-current", "step");
    await browser.setViewport({ width: 390, height: 844 });
    await expect(compact.getByRole("button")).toHaveCount(5);
    await compact.getByRole("button", "Brouillons").tap();
    await expect(compact.getByRole("button", "Brouillons")).toHaveAttribute("aria-current", "step");
    await expect(workspace.getByLabel("Objet du mail")).toBeVisible();
    await app.screenshot("consultations-menu-mobile");
    await browser.setViewport({ width: 1280, height: 900 });
    await expect(steps.getByRole("button", "Brouillons")).toHaveAttribute("aria-current", "step");
    await workspace.getByRole("button", "Réviser la demande").tap();
    await workspace.getByRole("button", "Choisir les fournisseurs").tap();
    await workspace.getByLabel("Nom de la consultation").fill("Robinetterie");
    await workspace.getByRole("button", /Confirmer la nouvelle version/).tap();
    await workspace.getByLabel("Adresse du fournisseur").fill("offres@example.test");
    await workspace.getByLabel("Objet du mail").fill("Demande de prix - Robinetterie");
    await expect(workspace).toContainText("Consultation enregistrée sur votre compte.");
    await browser.reload();
    await expect(workspace.getByLabel("Objet du mail")).toHaveValue("Demande de prix - Robinetterie", { timeout: 60_000 });
    await steps.getByRole("button", "Réponses et comparaison", { exact: true }).tap();
    await workspace.getByRole("button", "Importer une réponse de Négoce C").tap();
    await screen.getByRole("menuitem", "Devis PDF").tap();
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText("[A001] Vanne DN20 PU HT 11,40", { x: 50, y: 720, size: 12 });
    pdf.addPage([840, 595]).drawText("Conditions de livraison", { x: 50, y: 500, size: 12 });
    pdf.addPage().drawText("Annexe", { x: 50, y: 720, size: 12 });
    const pathToOffer = path.resolve(".e2e/army/critical/artifacts", "offre-fictive.pdf");
    await mkdir(path.dirname(pathToOffer), { recursive: true });
    const bytes = await pdf.save();
    await writeFile(pathToOffer, bytes);
    army.ownedQuote = { versionId: draft.versionId, projectId: draft.projectId, tenantId: draft.owner.tenantId,
      userId: draft.owner.userId, hash: createHash("sha256").update(bytes).digest("hex") };
    await workspace.getByLabel(/Devis PDF avec texte/).setInputFiles(pathToOffer);
    await workspace.getByRole("button", /Vanne DN20 PU HT/).tap({ timeout: 30_000 });
    await expect(workspace.getByLabel(/PU net HT/)).toHaveValue("11,40");
    await workspace.getByRole("button", "Enregistrer ce devis de Négoce C").tap();
    await expect(workspace).toContainText("Devis enregistré.", { timeout: 30_000 });
    await expect(workspace.getByRole("button", "Ajouter cet article au comparatif")).toBeDisabled();
    await workspace.getByRole("button", "Importer une réponse de Négoce C").tap();
    await screen.getByRole("menuitem", "Coller du texte").tap();
    await workspace.getByLabel("Texte du devis ou du mail").fill("[A001] Vanne DN20 PU HT 11,40");
    await workspace.getByRole("button", "Lire le texte").tap();
    await expect(workspace).toContainText("Réponse collée");
    await workspace.getByRole("button", /Vanne DN20 PU HT/).tap();
    await workspace.getByRole("checkbox", /J’ai vérifié l’article/).check();
    await workspace.getByRole("button", "Ajouter cet article au comparatif").tap();
    await workspace.getByRole("button", "Détails de l’offre de Négoce C").tap();
    await workspace.getByLabel("Date de l’offre de Négoce C", { exact: true }).fill(today);
    await expect(workspace).toContainText("Consultation enregistrée sur votre compte.");
    await browser.reload();
    await steps.getByRole("button", "Réponses et comparaison", { exact: true }).tap({ timeout: 60_000 });
    const comparison = workspace.getByRole("region", "Prix par fournisseur");
    await comparison.getByRole("button", /Ouvrir le devis de Négoce C/).tap();
    const viewer = screen.getByRole("dialog", /offre-fictive\.pdf/);
    await expect(viewer.getByRole("img", /offre-fictive\.pdf.*page 1/)).toBeVisible({ timeout: 30_000 });
    const sheet = (n: number) => browser.evaluate((number) => {
      const frame = document.querySelector('[aria-label="Aperçu PDF"]')!;
      const box = frame.getBoundingClientRect();
      const page = frame.querySelector('canvas[role="img"][aria-label$="page ' + number + '"]')!.getBoundingClientRect();
      const x = box.left + frame.clientWidth * 0.4, y = box.top + frame.clientHeight * 0.4;
      return { x, y, width: page.width, fromTop: page.top - box.top,
        u: (x - page.left) / page.width, v: (y - page.top) / page.height };
    }, n);
    await expect(viewer.getByRole("img", /offre-fictive\.pdf.*page 2/)).toBeVisible({ timeout: 15_000 });
    const second = await sheet(2);
    await browser.mouse.move(second.x, second.y);
    await browser.mouse.wheel(0, Math.round(second.fromTop - 16));
    await expect(viewer.getByText("2 / 3", { exact: true })).toBeVisible();
    const positioned = await sheet(2);
    expect(positioned.width).toBe(second.width);
    const wheelZoom = async (delta: number) => {
      await browser.keyboard.down("Control");
      try { await browser.mouse.wheel(0, delta); }
      finally { await browser.keyboard.up("Control"); }
    };
    await wheelZoom(-350);
    await expect.poll(async () => (await sheet(2)).width).toBeGreaterThan(positioned.width);
    const zoomed = await sheet(2);
    expect(zoomed.u).toBeCloseTo(positioned.u, 2);
    expect(zoomed.v).toBeCloseTo(positioned.v, 2);
    await wheelZoom(350);
    await expect.poll(async () => (await sheet(2)).width).toBeCloseTo(positioned.width, 0);
    await browser.mouse.wheel(0, -Math.round(second.fromTop));
    await expect(viewer.getByText("1 / 3", { exact: true })).toBeVisible();
    await viewer.getByRole("button", "Page PDF suivante", { exact: true }).tap();
    await expect(viewer.getByText("2 / 3", { exact: true })).toBeVisible();
    await viewer.getByRole("button", "Fermer", { exact: true }).tap();
    await steps.getByRole("button", "Kits et prix", { exact: true }).tap();
    await workspace.getByRole("button", /Ouvrir le chiffrage pour valider/).tap();
    await expect(dialog).toContainText("Prix manuel conservé", { timeout: 60_000 });
    await dialog.getByRole("checkbox", /Prix manuel conservé/).check();
    await dialog.getByRole("button", /Intégrer au chiffrage/).tap();
    expect((await readEstimate(browser, draft.versionId)).items.find(i => i.id === line.id)?.unit_price_ht_cents).toBe(1210);
    await dialog.getByRole("button", "Confirmer la reprise").tap();
    await expect(dialog).not.toBeVisible();
    const revised = await waitForAutoSave(ui, draft.versionId, state => state.items.some(i =>
      i.id === line.id && i.unit_price_ht_cents === 1140), army, { flush: true });
    expect(revised.items.find(i => i.id === line.id)).toMatchObject({ quantity: 10, selected_supplier_price_id: null,
      unit_price_ht_cents: 1140, fo_price_origin: { kind: "site", site: {
        supplier: "Négoce C", document: "A001 · Réponse collée · L1 · " + designation } } });
    expect(await catalogue()).toEqual(before);
    await recordEvidence(army, "ti834b", { version: draft.versionId, line: line.id, purchaseCents: 1210, previousCents: 1500 });
  });
