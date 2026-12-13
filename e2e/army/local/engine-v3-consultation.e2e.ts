import { randomUUID } from "node:crypto";
import { expect } from "e2e";
import { getPreparationPlanSourceVersion, type PreparationPlanFile } from "@/lib/takeoff/preparation-sources";
import { armyTest, ownEstimate, readEstimate, recordEvidence } from "../critical/fixtures";
import { acceptOnPlan, fictionalSendPlanPdf, seedItemSendAffaire, seedRetainDestination } from "../takeoff/poste-send-support";
import { querySql } from "./calculation-gate-support";
import { signUpDedicatedOwner } from "./dedicated-owner";
import { waitForAutoSave } from "../critical/wait-for-auto-save";
import { connectedApi } from "../extended/connected-support";
import { prepareV3Draft, seedLines, waitForDraftLease } from "./engine-v3-editor-support";

const title = "Tube cuivre DN 20";
const options = { session: "army", tags: ["critical", "local", "engine-v3"], timeout: 240_000 } as const;

armyTest("TI834 les deux plans alimentent les demandes séparées et une révision préserve le brouillon précédent",
  options, async ({ app, screen, browser, army }) => {
    const owner = await signUpDedicatedOwner(browser, app.baseUrl!, army.runPrefix, { tag: "TI834", uiMode: "expert" });
    // The 100 ml are the estimate quantity. Do not assign 100 m as a per-plan acceptance target.
    const seed = await seedItemSendAffaire(owner, { name: army.runPrefix + " Plomberie", labels: [title], unit: "m",
      dpgfLabels: [title], plans: [
        { name: "Rez-de-chaussee.pdf", measures: { [title]: { quantity: 30, page: 2 } }, pdf: await fictionalSendPlanPdf("RDC") },
        { name: "Etage.pdf", measures: { [title]: { quantity: 50, page: 7 } }, pdf: await fictionalSendPlanPdf("Etage") },
      ] });
    const { projectId, plans } = seed;
    (army.ownedPlanSets ??= []).push({ tenantId: owner.tenantId, projectId, planSetId: seed.planSetId });
    const item = seed.items[title];
    for (const plan of plans) await acceptOnPlan(owner, projectId, plan, [item]);
    const { version, line } = await seedRetainDestination(projectId, item, owner.tenantId, owner.userId, 100,
      { label: title, unit: "ml", pu: 1385 });
    ownEstimate(army, { projectId, versionId: version });

    // This multi-plan fixture normally uses a dummy source_version. Seal the two actual local files
    // for the freshness check, in this journey's disposable project only.
    const confirmSource = (n: number, field: "source_version" | "revision", value: string) => querySql(`
      update public.takeoff_preparations set revision=revision+1,
        draft=jsonb_set(draft,'{sources,${n},${field}}','"${value}"'),
        confirmed_snapshot=jsonb_set(jsonb_set(confirmed_snapshot,'{preparation_revision}',to_jsonb(revision+1)),
          '{preparation,sources,${n},${field}}','"${value}"')
        where project_id='${projectId}' and tenant_id='${owner.tenantId}';`)
        .catch(error => { throw new Error("Confirmation du plan " + n + " · " + error.message); });
    for (const [n, plan] of plans.entries()) {
      const [json] = await querySql(`select row_to_json(f) from public.plan_files f where id='${plan.fileId}' and tenant_id='${owner.tenantId}';`);
      const fingerprint = getPreparationPlanSourceVersion(JSON.parse(json) as PreparationPlanFile);
      await confirmSource(n, "source_version", fingerprint);
    }
    const kit = randomUUID(), valve = randomUUID();
    await querySql(`begin;
      select set_config('miaouffrage.estimate_v3_writer','${version}',true);
      insert into public.estimate_items(id,tenant_id,version_id,item_type,position,title,source_metadata)
        values ('${kit}','${owner.tenantId}','${version}','section',2,'Collecteur','{"kit_metier":true,"ouvrage_quantity":10}');
      insert into public.estimate_items(id,tenant_id,version_id,parent_id,item_type,position,title,quantity,unit_code,
        unit_price_ht_cents,tax_rate_bp,k_fo,h_mo,k_mo,fo_provision,line_nature,
        pu_ht_cents,line_total_ht_cents,line_tax_cents,line_total_ttc_cents)
        values ('${valve}','${owner.tenantId}','${version}','${kit}','line',1,'Vanne',20,'u',0,2000,1,0,1,1,'supply_only',0,0,0,0);
      select public.estimate_v3_complete_entry_for_writer('${version}',array['${line}'::uuid,'${valve}'::uuid]);
      commit;`).catch(error => { throw new Error("Préparation du kit · " + error.message); });
    await app.open(`/dashboard/estimates/${version}/edit`);
    const open = async () => {
      await waitForDraftLease({ app, screen, browser });
      await screen.getByTestId("estimate-editor-controls-button").tap();
      await screen.getByTestId("estimate-supply-consultation").tap();
    };
    const dialog = screen.getByRole("dialog", "Prix d’achat et consultations", { exact: true });
    const before = await readEstimate(browser, version);
    await open();
    await expect(dialog).toContainText("Écart -20 ml");
    const tube = dialog.getByLabel("Quantité à consulter pour " + title, { exact: true });
    await expect(tube).toHaveValue("80");
    await expect(dialog.getByLabel("Quantité à consulter pour Vanne", { exact: true })).toHaveValue("20");
    const needs = await app.screenshot("TI834-besoins");
    const sources = dialog.getByRole("article", title).getByRole("button", "Sources et conditions d’achat");
    await sources.tap();
    await expect(dialog.getByRole("link", /Rez-de-chaussee.pdf · indice A · 30 m/)).toBeVisible();
    await expect(dialog.getByRole("link", /Etage.pdf · indice A · 50 m/)).toBeVisible();
    await sources.tap();
    await dialog.getByLabel("Consulter Collecteur", { exact: true }).selectOption({ value: "kit" });
    await expect(dialog.getByLabel("Quantité à consulter pour Collecteur", { exact: true })).toHaveValue("10");
    await expect(dialog.getByLabel("Quantité à consulter pour Vanne", { exact: true })).toHaveCount(0);
    await dialog.getByLabel("Consulter Collecteur", { exact: true }).selectOption({ value: "detail" });
    await dialog.getByRole("button", "Ajouter hors catalogue", { exact: true }).tap();
    await dialog.getByLabel("Article hors catalogue", { exact: true }).fill("Raccord spécial");
    await dialog.getByLabel("Unité", { exact: true }).fill("u");
    await dialog.getByLabel("Quantité", { exact: true }).fill("3");
    await dialog.getByRole("button", "Ajouter l’article", { exact: true }).tap();
    await dialog.getByLabel("Fournisseurs séparés par un point-virgule", { exact: true }).fill("Négoce A ; Négoce B");
    await dialog.getByLabel("Réponse souhaitée", { exact: true }).fill("2099-12-20");
    await dialog.getByRole("button", /Valider les quantités et préparer/).tap();
    const preview = screen.getByTestId("supply-consultation-preview");
    await expect(preview).toContainText("80 ml");
    await expect(preview).toContainText("20 u");
    await expect(preview).toContainText("Raccord spécial");
    await dialog.getByLabel("Caractéristiques de " + title, { exact: true }).fill("PN16");
    await dialog.getByLabel("Prix HT de " + title + " chez Négoce A", { exact: true }).fill("11,92");
    await dialog.getByRole("button", "Négoce B", { exact: true }).tap();
    await expect(preview).not.toContainText(/PN16|11,92|13,85|marge|Négoce|€/);
    await dialog.getByLabel("Prix HT de " + title + " chez Négoce B", { exact: true }).fill("12,10");
    await dialog.getByLabel("Date de l’offre de Négoce B", { exact: true }).fill("2026-01-03");
    const offers = await app.screenshot("TI834-offres");
    await dialog.getByRole("button", "Vérifier la reprise de " + title + " chez Négoce B", { exact: true }).tap();
    const cost = screen.getByRole("dialog", "Coût chantier", { exact: true });
    await expect(cost.getByLabel("Coût unitaire HT (€)", { exact: true })).toHaveValue("12,10");
    await cost.getByRole("button", "Annuler", { exact: true }).tap();

    // A second local session publishes the next index and an updated, retained measurement.
    await confirmSource(1, "revision", "B");
    await querySql(`
      insert into public.takeoff_item_entries(tenant_id,project_id,item_id,plan_logical_id,quantity,unit,category,included,revision,actor_id,entered_at,command_id)
      select tenant_id,project_id,item_id,plan_logical_id,56,'m','other_drawing',true,1,actor_id,now(),command_id
      from public.takeoff_item_answer_decisions where project_id='${projectId}' and plan_logical_id='${plans[1].fileId}';`)
      .catch(error => { throw new Error("Révision de la quantité · " + error.message); });
    await dialog.getByRole("button", "Relire les sources", { exact: true }).tap();
    await expect(dialog).toContainText("80 ml → 86 ml (+6 ml)");
    await expect(dialog).toContainText("Etage.pdf · indice A → Etage.pdf · indice B");
    const revised = await app.screenshot("TI834-revision");
    await expect(preview).toContainText("80 ml");
    await dialog.getByRole("button", /^Besoins/).tap();
    await expect(tube).toHaveValue("86");
    await dialog.getByRole("button", /Confirmer la nouvelle version/).tap();
    await expect(preview).toContainText("86 ml");
    await expect(preview).toContainText("PN16");
    await expect(dialog.getByLabel("Prix HT de " + title + " chez Négoce B", { exact: true })).toHaveValue("");
    await dialog.getByRole("checkbox", /Conserver les brouillons/).check();
    await browser.reload();
    await open();
    await expect(dialog.getByRole("checkbox", /Conserver les brouillons/)).toBeChecked();
    await dialog.getByRole("button", "Brouillons et offres", { exact: true }).tap();
    await dialog.getByLabel("Historique des consultations", { exact: true }).selectOption({ value: "0" });
    await expect(preview).toContainText("80 ml");
    await expect(preview).toContainText("PN16");
    await expect(dialog.getByRole("button", "Copier le brouillon", { exact: true })).toBeDisabled();
    const after = await readEstimate(browser, version);
    expect(after.items).toEqual(before.items);
    expect(after.version.total_ht_cents).toBe(before.version.total_ht_cents);
    await recordEvidence(army, "ti834", { projectId, version, line, kit, valve, measured: [30, 50], revised: 86, estimate: 100,
      screenshots: [needs, offers, revised] });
  });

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
    await dialog.getByRole("button", /Valider les quantités et préparer/).tap();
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
