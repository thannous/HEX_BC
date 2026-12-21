import { expect } from "e2e";

import { apiRequest, armyTest, readEstimate, recordEvidence } from "../critical/fixtures";
import { waitForAutoSave } from "../critical/wait-for-auto-save";
import { importDpgf, manualMeasurement, uploadPiece } from "./engine-v3-before-send-support";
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
    await screen.getByTestId("estimate-page-toolbar-more-actions-button").click({ timeout: 30_000 });
    await screen.getByRole("menuitem", "Revue de fin d’étude", { exact: true }).click();
    const review = screen.getByRole("dialog", "Revue de fin d’étude", { exact: true });
    await review.getByRole("button", "Prix de vente", { exact: true }).click({ timeout: 55_000 });
    await review.getByRole("button", "Comparer les prix de vente", { exact: true }).click();
    await expect(review).toContainText("Aucune référence acceptée strictement identique", { timeout: 30_000 });
    await expect(review).not.toContainText("Médiane");
    await app.screenshot("v3e25-historique-vide");
    await review.getByRole("button", "Fermer la revue", { exact: true }).click();
    await check(30);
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
    const documentId = native ? await uploadPiece(ui, draft, "cctp", "CCTP-B.pdf", [
      "Hors lot : robinetterie de jardin.", "Le titulaire devra prevoir un disconnecteur.",
    ]) : undefined;
    await openV3Editor(ui, army, draft, "v3e26");
    await waitForDraftLease(ui);
    await showStandardColumns(ui);
    const exact = { exact: true } as const;
    const gate = screen.getByRole("dialog", "Vérification avant envoi", exact);
    const launch = gate.getByRole("button", "Revue de fin d’étude", exact);
    const review = screen.getByRole("dialog", "Revue de fin d’étude", exact);
    const status = async () => {
      const { version, items } = await readEstimate(browser, versionId);
      return [version.status, Number(version.total_ht_cents), Number(items.find(i => i.id === target.id)?.pu_ht_cents), version.updated_at];
    };
    const openReview = async () => {
      await screen.getByTestId("estimate-page-toolbar-more-actions-button").click();
      await screen.getByRole("menuitem", "Options avancées d’envoi…", { exact: true }).click({ timeout: 30_000 });
      await expect(gate).toBeVisible({ timeout: 30_000 });
      await launch.click({ timeout: 30_000 });
      await expect(review).toBeVisible({ timeout: 30_000 });
      await expect(gate).toBeHidden();
    };
    const initial = await status();
    expect(initial.slice(0, 3)).toEqual(["draft", 39800, 2400]);
    await openReview();
    if (!native) {
      await expect(review.getByRole("button", "Contrôles", exact)).toBeVisible({ timeout: 55_000 });
      await review.getByRole("button", "Fermer la revue", exact).click();
      expect(await status()).toEqual(initial);
      await recordEvidence(army, "v3e26-review-without-agent", { unchanged: true, reviewOff: false });
      return;
    }
    await review.getByRole("button", "Contrôles", exact).click({ timeout: 55_000 });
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

armyTest("V3E27 le chiffreur choisit la DPGF, distingue les impacts et retrouve les décisions sur un brouillon inchangé",
  options, async ({ app, screen, browser, army }) => {
    const ui: Ui = { app, screen, browser };
    const draft = await prepareV3Draft(ui, army, "V3E27", { uiMode: "expert", withHistory: false });
    const { projectId, versionId } = draft;
    const tube = (title: string, pu: number) => supply(title, 1, 500, { imposed_pu_ht_cents: pu });
    await seedLines(ui, army, draft, "v3e27", [
      ...Array.from({ length: 26 }, (_, i) => supply("Attente " + (i + 1), 0, 0)),
      supply("Clapet à chiffrer", 3, 0), supply("Vanne à chiffrer", 5, 0),
      supply("Robinet mural", 10, 500, { imposed_pu_ht_cents: 1000 }),
      supply("Purge fictive", 2, 500), supply("Purge fictive", 2, 500),
      tube("Tube Cu DN: 25 mm", 1000), tube("Tube cuivre DN32", 1490), tube("Tube Cu DN40", 2235),
    ]);
    const native = process.env.E2E_ARMY_NATIVE_WEBMCP === "1";
    const item = native && await manualMeasurement(ui, draft);
    const chosen = native && await importDpgf(ui, draft, "B", 12);
    if (native) {
      await importDpgf(ui, draft, "A", 99); // The latest import must never win by default.
      await uploadPiece(ui, draft, "cctp", "CCTP-C.pdf",
        ["Hors lot : robinetterie de jardin.", "Le titulaire devra prevoir un disconnecteur."]);
    }
    await openV3Editor(ui, army, draft, "v3e27");
    await waitForDraftLease(ui);
    const snapshot = async () => {
      const { version, items } = await readEstimate(browser, versionId);
      return { status: version.status, revision: version.updated_at, total: version.total_ht_cents,
        lines: items.map(i => [i.id, i.quantity, i.pu_ht_cents, i.pricing_status]).sort() };
    };
    const before = await snapshot();
    expect(before.status).toBe("draft");
    const exact = { exact: true } as const;
    await screen.getByTestId("estimate-page-toolbar-more-actions-button").click({ timeout: 30_000 });
    await screen.getByRole("menuitem", "Revue de fin d’étude", exact).click();
    const review = screen.getByRole("dialog", "Revue de fin d’étude", exact);
    const obtain = review.getByRole("button", /^PU à obtenir/);
    await expect(obtain).toContainText("28", { timeout: 55_000 });
    await obtain.click();
    await expect(review.getByRole("button", /CSV · 28 lignes à tarifer/)).toBeVisible();
    await app.screenshot("v3e27-liste-prix");
    await review.getByRole("button", "Comparatif A/B", exact).click();
    await expect(review).toContainText("Aucun plan confirmé à jour");
    await review.getByRole("button", /^Avant remise/).click();
    await expect(review).toContainText("Avant remise · version complète");
    await expect(review).toContainText("28 PU d’achat à obtenir");
    await app.screenshot("v3e27-avant-remise");
    if (!chosen || !item) {
      await review.getByRole("button", "Fermer la revue", exact).click();
      expect(await snapshot()).toEqual(before);
      await recordEvidence(army, "v3e27-review-without-agent", { unchanged: true, reviewOff: false });
      return;
    }
    await review.getByRole("button", "Contrôles", exact).click();
    const cards = review.getByRole("article");
    const zero = review.getByRole("button", /Sans prix à quantité nulle/);
    const estimated = review.getByRole("button", /Écarts chiffrés/);
    const refresh = review.getByRole("button", "Actualiser la revue", exact);
    const wait = { timeout: 55_000 };
    await expect(review).toContainText("DPGF non contrôlée", wait);
    await expect(review).toContainText("2 paires de DN comparées");
    await expect(cards.first()).toContainText("à chiffrer");
    await expect(cards.first()).toContainText("Impact inconnu");
    await expect(review.getByRole("button", /Quantifiées sans prix/)).toContainText("2");
    await expect(zero).toContainText("26");
    await expect(cards.filter({ hasText: "Attente 1" })).toHaveCount(0);
    await expect(cards.filter({ hasText: "Doublon possible" })).toHaveCount(1);
    const coverage = review.getByRole("button", /Pièces, indices et contrôles réalisés/);
    await coverage.click();
    await expect(review).toContainText(/Non lus ou incomplets.*DPGF-A.pdf/);
    await coverage.click();
    await review.getByLabel("DPGF contractuelle de référence").selectOption({ value: chosen.id });
    await review.getByRole("button", "Comparer cette DPGF", exact).click();
    await expect(review).toContainText("DPGF comparée · DPGF-B.pdf", wait);
    await expect(cards.filter({ hasText: "Poste à retrouver" }).filter({ hasText: "disconnecteur" })).toHaveCount(1);
    await expect(review.getByText(/Exclusion · Hors lot/)).toBeVisible();
    await expect(review).toContainText(/Plus grand écart estimé · 30,00/);
    await expect(review).toContainText("Revue partielle");
    const overview = await app.screenshot("v3e27-priorites");
    await estimated.click();
    await expect(cards).toHaveCount(3);
    const measured = cards.filter({ hasText: "Quantité 13 u" });
    await expect(measured).toContainText("30,00");
    await expect(measured.getByRole("link", "Voir le métré")).toHaveAttribute("href", new RegExp(item));
    const compared = cards.filter({ hasText: "Quantité 12 u" });
    await expect(compared).toContainText("20,00");
    await expect(compared.getByRole("link", "Voir la page 1")).toHaveAttribute("href",
      `/api/affaires/${projectId}/intake/files/${chosen.documentId}/preview#page=1`);
    await expect(compared.getByRole("button", /Voir la ligne .*Robinet mural/)).toBeVisible();
    await compared.getByRole("button", "À revoir", exact).click();
    await expect(cards.filter({ hasText: "Hausse inhabituelle" })).toContainText("+50 %");
    await expect(review).not.toContainText("+49 %");
    await coverage.click();
    await expect(review).toContainText("référence choisie");
    await expect(review).toContainText(/Écartés du contrôle.*DPGF-A.pdf/);
    await coverage.click();
    await zero.click();
    await review.getByRole("button", /Afficher la suite · \d+ sur 26/).click(wait);
    await expect(cards).toHaveCount(26, wait);
    await cards.last().getByRole("button", "À revoir", exact).click();
    await estimated.click();
    await refresh.click();
    await expect(refresh).toBeEnabled(wait);
    await zero.click();
    await expect(cards.last().getByRole("button", "Retirer la décision", exact)).toBeVisible(wait);
    const decisions = review.getByRole("button", /Copier les décisions/);
    await expect(decisions).toContainText("(2)");
    await chosen.invalidate();
    await refresh.click();
    await expect(review).toContainText(/DPGF non contrôlée · DPGF-B.pdf.*non validée/, wait);
    await expect(cards.filter({ hasText: /Quantité (12|99) u/ })).toHaveCount(0);
    // Only the DPGF finding loses its decision. The independent zero-quantity finding survives,
    // even beyond the first page. Confirm the remaining decision on the actual row below.
    await expect(decisions).toContainText("(1)");
    await expect(review.getByText("Revue partielle", exact)).toBeVisible();
    const incomplete = await app.screenshot("v3e27-reference-incomplete");
    await zero.click();
    await review.getByRole("button", /Afficher la suite · \d+ sur 26/).click(wait);
    await expect(cards).toHaveCount(26, wait);
    await expect(cards.last().getByRole("button", "Retirer la décision", exact)).toBeVisible(wait);
    await review.getByRole("button", "Fermer la revue", exact).click();
    await expect(review).toBeHidden();
    expect(await snapshot()).toEqual(before);
    await recordEvidence(army, "v3e27-coverage", { versionId, overview, incomplete, unpriced: 2, grouped: 26,
      prices: { pairs: 2, threshold: 50 }, reference: chosen.documentId, impactCents: [3000, 2000, 745],
      unchanged: true, decisionRechecked: true, noFallback: true });
  });
