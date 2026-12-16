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
    await recordEvidence(army, "ti834b", { version: draft.versionId, line: line.id, purchaseCents: 1210, previousCents: 1500 });
  });
