import { randomUUID } from "node:crypto";
import { expect } from "e2e";
import { getPreparationPlanSourceVersion, type PreparationPlanFile } from "@/lib/takeoff/preparation-sources";
import { armyTest, ownEstimate, readEstimate, recordEvidence } from "../critical/fixtures";
import { acceptOnPlan, fictionalSendPlanPdf, seedItemSendAffaire, seedRetainDestination } from "./poste-send-support";
import { querySql } from "../local/calculation-gate-support";
import { signUpDedicatedOwner } from "../local/dedicated-owner";
import { waitForDraftLease } from "../local/engine-v3-editor-support";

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
    await dialog.getByRole("button", /Revoir la sélection/).tap();
    await dialog.getByRole("button", /Valider les quantités et préparer/).tap();
    const preview = screen.getByTestId("supply-consultation-preview");
    await expect(preview).toContainText("80 ml");
    await expect(preview).toContainText("20 u");
    await expect(preview).toContainText("Raccord spécial");
    await dialog.getByLabel("Caractéristiques de " + title, { exact: true }).fill("PN16");
    await dialog.getByRole("button", "Réponses et comparaison", { exact: true }).tap();
    await dialog.getByLabel("Prix HT de " + title + " chez Négoce A", { exact: true }).fill("11,92");
    await dialog.getByRole("button", "Brouillons", { exact: true }).tap();
    await dialog.getByRole("button", "Négoce B", { exact: true }).tap();
    await expect(preview).not.toContainText(/PN16|11,92|13,85|marge|Négoce|€/);
    await dialog.getByRole("button", "Réponses et comparaison", { exact: true }).tap();
    await dialog.getByLabel("Prix HT de " + title + " chez Négoce B", { exact: true }).fill("12,10");
    await dialog.getByRole("button", "Détails de l’offre de Négoce B").tap();
    await dialog.getByLabel("Date de l’offre de Négoce B", { exact: true }).fill("2026-01-03");
    const offers = await app.screenshot("TI834-offres");
    await dialog.getByRole("button", "Vérifier la reprise de " + title + " chez Négoce B", { exact: true }).tap();
    const cost = screen.getByRole("dialog", "Coût chantier", { exact: true });
    await expect(cost.getByLabel("Coût unitaire HT (€)", { exact: true })).toHaveValue("12,10");
    await cost.getByRole("button", "Annuler", { exact: true }).tap();

    // A second local session publishes the next index and an updated, retained measurement.
    await dialog.getByRole("button", "Brouillons", { exact: true }).tap();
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
    await dialog.getByRole("button", /Revoir la sélection/).tap();
    await dialog.getByRole("button", /Confirmer la nouvelle version/).tap();
    await expect(preview).toContainText("86 ml");
    await expect(preview).toContainText("PN16");
    await dialog.getByRole("button", "Réponses et comparaison", { exact: true }).tap();
    await expect(dialog.getByLabel("Prix HT de " + title + " chez Négoce B", { exact: true })).toHaveValue("");
    await dialog.getByRole("checkbox", /Garder brouillons et offres/).check();
    await expect(dialog).toContainText("Consultation enregistrée sur votre compte.");
    // Simulate a second device with the same authenticated user and no consultation cache.
    await browser.evaluate(() => {
      for (const store of [localStorage, sessionStorage]) {
        for (const key of Object.keys(store)) if (key.startsWith("estimate-consultation/v1/")) store.removeItem(key);
      }
      return true;
    });
    await browser.reload();
    await open();
    await expect(dialog.getByRole("checkbox", /Garder brouillons et offres/)).not.toBeChecked();
    await dialog.getByRole("button", "Brouillons", { exact: true }).tap();
    await dialog.getByLabel("Historique des consultations", { exact: true }).selectOption({ value: "0" });
    await expect(preview).toContainText("80 ml");
    await expect(preview).toContainText("PN16");
    await expect(dialog.getByRole("button", "Copier le brouillon", { exact: true })).toBeDisabled();
    await dialog.getByRole("button", "Réponses et comparaison", { exact: true }).tap();
    await expect(dialog.getByLabel("Prix HT de " + title + " chez Négoce B", { exact: true })).toHaveValue("12,10");
    const after = await readEstimate(browser, version);
    expect(after.items).toEqual(before.items);
    expect(after.version.total_ht_cents).toBe(before.version.total_ht_cents);
    await recordEvidence(army, "ti834", { projectId, version, line, kit, valve, measured: [30, 50], revised: 86, estimate: 100,
      screenshots: [needs, offers, revised] });
  });
