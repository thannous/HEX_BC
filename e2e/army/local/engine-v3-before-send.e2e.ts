import { expect } from "e2e";
import { PDFDocument } from "pdf-lib";

import { apiRequest, armyTest, readEstimate, recordEvidence } from "../critical/fixtures";
import { waitForAutoSave } from "../critical/wait-for-auto-save";
import { querySql } from "./calculation-gate-support";
import {
  fillCell, openV3Editor, prepareV3Draft, seedLines, showStandardColumns, waitForDraftLease, type Envelope, type Ui,
} from "./engine-v3-editor-support";

const options = { session: "army", tags: ["critical", "local", "engine-v3"], timeout: 240_000 } as const;

const supply = (title: string, quantity: number, prCents: number, extra: Record<string, unknown> = {}) => ({
  line_nature: "supply_only", title, unit_code: "u", pricing_status: "priced", quantity, unit_price_ht_cents: prCents, tax_rate_bp: 2000,
  k_fo: 1, h_mo_per_unit: 0, h_mo_majoration: 1, k_mo: 1, source_provider: "manual", ...extra,
});

armyTest("V3E25 le prix de référence validé pour 800 m reste consultatif à 30 m, après modification et rechargement",
  options, async ({ app, screen, browser, army }) => {
    const ui: Ui = { app, screen, browser };
    const draft = await prepareV3Draft(ui, army, "V3E25", { uiMode: "expert", withHistory: false });
    const [line] = await seedLines(ui, army, draft, "v3e25", [supply(`${army.runPrefix} conduite`, 30, 0, { unit_code: "ml" })]);
    army.ownedPriceLookupProjects = [draft.projectId];
    const designation = `${army.runPrefix} inox V25`;
    const product = await apiRequest<Envelope<{ item: { id: string } }>>(browser, "POST", "/api/products", {
      action: "create", item: { designation, reference: `${army.runPrefix}-V25`, unit: "m", unit_price_cents: 0 },
    });
    expect(product.status).toBe(201);
    const productId = product.body.data.item.id;
    const proposal = await apiRequest<Envelope<{ proposal: { fingerprint: string } }>>(browser, "GET",
      `/api/catalogue/reference-price?product_id=${productId}&quantity=800&transport_mode=excluded`);
    expect(proposal.status).toBe(200);
    const validation = await apiRequest(browser, "POST", "/api/catalogue/reference-price", {
      action: "validate", product_id: productId, quantity: 800, transport_mode: "excluded", manual_price_cents: 1250,
      fingerprint: proposal.body.data.proposal.fingerprint, justification: "Prix négocié sur un lot fictif de 800 mètres",
    });
    expect(validation.status).toBe(200);
    await openV3Editor(ui, army, draft, "v3e25");
    await waitForDraftLease(ui);
    await screen.getByRole("button", `Plus d'actions pour ${line.title}`, { exact: true }).tap();
    await screen.getByRole("menuitem", "Associer ou remplacer l’article", { exact: true }).tap();
    await screen.getByLabel("Rechercher dans le catalogue", { exact: true }).fill(designation);
    const message = "Prix à vérifier pour 30 ml. Référence validée pour 800 m.";
    const choice = browser.locator('[role="dialog"] button').filter({ hasText: designation });
    await expect(choice).toContainText(message);
    await choice.tap();
    const row = browser.locator(`[data-estimate-item-id="${line.id}"]`);
    const warning = row.getByText(message, { exact: true });
    await expect(warning).toBeVisible();
    const check = async (quantity: number) => {
      const current = await waitForAutoSave(ui, draft.versionId,
        state => state.items.some(item => item.id === line.id && item.product_id === productId && Number(item.quantity) === quantity), army, { flush: true });
      const saved = current.items.find(item => item.id === line.id)!;
      expect([Number(saved.unit_price_ht_cents), saved.selected_supplier_price_id, saved.unit_code]).toEqual([1250, null, "ml"]);
    };
    await check(30);
    await browser.reload();
    await expect(warning).toBeVisible({ timeout: 30_000 });
    await waitForDraftLease(ui);
    for (const quantity of [800, 801, 30]) {
      await fillCell(ui, `Quantité pour ${designation}`, String(quantity));
      await check(quantity);
      if (quantity === 30) await expect(warning).toBeVisible();
      else await expect(row).not.toContainText("Référence validée pour");
    }
    await recordEvidence(army, "v3e25-volume", { versionId: draft.versionId, lineId: line.id, productId, priceCents: 1250, basis: 800 });
  });

armyTest("V3E26 la revue du brouillon retrouve le CCTP et une baisse du PU par DN sans modifier ni envoyer le devis",
  options, async ({ app, screen, browser, army }) => {
    const ui: Ui = { app, screen, browser };
    const draft = await prepareV3Draft(ui, army, "V3E26", { uiMode: "expert", withHistory: false });
    const { projectId, versionId } = draft;
    const tube = (dn: number, price: number) => supply("Conduite acier DN" + dn, 4, 1000, { unit_code: "ml", imposed_pu_ht_cents: price });
    const [target] = await seedLines(ui, army, draft, "v3e26", [tube(40, 2400), tube(25, 3200),
      supply("Raccord acier DN30", 2, 100, { imposed_pu_ht_cents: 500 }), tube(32, 4100)]);
    const native = process.env.E2E_ARMY_NATIVE_WEBMCP === "1";
    let documentId: string | undefined;
    if (native) {
      const pdf = await PDFDocument.create();
      pdf.addPage().drawText("Hors lot : robinetterie de jardin.");
      pdf.addPage().drawText("Le titulaire devra prevoir un disconnecteur.");
      documentId = await browser.evaluate(async ({ id, bytes }) => {
        const body = new FormData();
        body.append("files", new Blob([new Uint8Array(bytes)], { type: "application/pdf" }), "CCTP-B.pdf");
        const response = await fetch(`/api/affaires/${id}/intake/files`, { method: "POST", body });
        if (response.status !== 201) throw new Error("Dépôt du CCTP fictif refusé.");
        return (await response.json()).data.files[0].documentId as string;
      }, { id: projectId, bytes: Array.from(await pdf.save()) });
      if (![projectId, documentId, draft.owner.userId, draft.owner.tenantId].every(id => /^[a-f0-9-]{36}$/.test(id)))
        throw new Error("Identifiants de la pièce fictive invalides.");
      // Local fixture only, as the worker classifying incoming pieces is disabled in this suite.
      const assigned = await querySql("update public.affaire_intake_documents set document_kind='cctp', classification_status='classified'," +
        " confidence=1, issues=ARRAY[]::text[], classification_source='manual', classified_at=now(), manually_overridden_at=now()" +
        " where id='" + documentId + "' and project_id='" + projectId + "' and tenant_id='" + draft.owner.tenantId +
        "' and created_by='" + draft.owner.userId + "' and upload_status='uploaded' returning id;");
      expect(assigned).toContain(documentId);
    }
    await openV3Editor(ui, army, draft, "v3e26");
    await waitForDraftLease(ui);
    await showStandardColumns(ui);
    const exact = { exact: true } as const;
    const gate = screen.getByRole("dialog", "Vérification avant envoi", exact);
    const launch = gate.getByRole("button", "Revoir le chiffrage avec l’IA", exact);
    const review = screen.getByRole("dialog", "Revue avant envoi", exact);
    const status = async () => {
      const { version, items } = await readEstimate(browser, versionId);
      return [version.status, Number(version.total_ht_cents), Number(items.find(i => i.id === target.id)?.pu_ht_cents), version.updated_at];
    };
    const openReview = async () => {
      await screen.getByTestId("estimate-page-toolbar-send-button").click({ timeout: 30_000 });
      await expect(gate).toBeVisible({ timeout: 30_000 });
      if (native) {
        await launch.click({ timeout: 30_000 });
        await expect(review).toBeVisible({ timeout: 30_000 });
        await expect(gate).toBeHidden();
      }
    };
    const initial = await status();
    expect(initial.slice(0, 3)).toEqual(["draft", 39800, 2400]);
    await openReview();
    if (!native) {
      await expect(launch).toHaveCount(0);
      await gate.getByRole("button", "Fermer", exact).click();
      expect(await status()).toEqual(initial);
      await recordEvidence(army, "v3e26-review-disabled", { unchanged: true, reviewOff: true });
      return;
    }
    const drop = review.getByRole("article").filter({ hasText: "Baisse du PU HT" });
    await expect(drop).toContainText("−41,5 %", { timeout: 55_000 });
    await expect(drop).toContainText(/DN 25.*32,00.*DN 32.*41,00.*DN 40.*24,00/);
    await expect(drop).not.toContainText("Raccord");
    const missing = review.getByRole("article").filter({ hasText: "Poste à retrouver" }).filter({ hasText: "disconnecteur" });
    await expect(missing.getByRole("link", "Voir la page 2", exact)).toHaveAttribute("href",
      `/api/affaires/${projectId}/intake/files/${documentId}/preview#page=2`);
    await expect(review.getByText(/Exclusion · Hors lot/)).toBeVisible();
    await expect(review.getByText("Revue partielle", exact)).toBeVisible();
    const screenshot = await app.screenshot("v3e26-review");
    await drop.getByRole("button", "Justifier une exception", exact).click();
    await drop.getByLabel("Motif de l’exception", exact).fill("Vérifier le conditionnement");
    await drop.getByRole("button", "Retenir le motif", exact).click();
    await expect(drop).toContainText("Exception · Vérifier le conditionnement");
    await missing.getByRole("button", "À revoir", exact).click();
    await expect(review.getByRole("button", "Copier les décisions (2)", exact)).toBeVisible();
    expect(await status()).toEqual(initial);
    await drop.getByRole("button", /Voir la ligne .*Conduite acier DN40/).click();
    await expect(review).toBeHidden();
    await fillCell(ui, "Prix de vente unitaire HT pour " + target.title, "45");
    await waitForAutoSave(ui, versionId, s => s.items.some(i => i.id === target.id && Number(i.pu_ht_cents) === 4500), army, { flush: true });
    const corrected = await status();
    expect(corrected.slice(0, 3)).toEqual(["draft", 48200, 4500]);
    await openReview();
    await expect(review.getByRole("alert")).toContainText("devis a changé");
    await review.getByRole("button", "Actualiser la revue", exact).click();
    await expect(missing).toBeVisible({ timeout: 55_000 });
    await expect(drop).toHaveCount(0);
    await expect(review).not.toContainText("Vérifier le conditionnement");
    await review.getByRole("button", "Fermer la revue", exact).click();
    await expect(review).toBeHidden();
    expect(await status()).toEqual(corrected);
    await recordEvidence(army, "v3e26-before-send", { versionId, screenshot, cctp: { page: 2, missing: true, excluded: true },
      initial, corrected, unchangedByReview: true, decrease: "−41,5 %", stale: true, correctedAfterRelaunch: true });
  });
