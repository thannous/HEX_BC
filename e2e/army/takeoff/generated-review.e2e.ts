import { randomUUID } from "node:crypto";

import { expect } from "e2e";

import { armyTest, createEstimateViaWizard, createLineViaApi, readEstimate, recordEvidence } from "../critical/fixtures";
import { resumeDialog, totals, type Scenario } from "../local/generated-ouvrage-recovery-support";
import { localTakeoffFixture } from "./fixtures";
import { seedGeneratedReviewPrerequisites } from "./generated-prerequisites";
import { localClient } from "./native-ui";

// The same prerequisite records as the existing generated-components campaign
// replace the live provider prerequisite of the old browser specs. Decisions,
// insertion and snapshots still go through the real interface and server.
for (const mode of ["reject", "fallback", "provenance"] as const) {
  armyTest(`GEN01 ${mode} retains human review and actual generated-work provenance`, {
    session: "army", tags: ["critical", "generated", "local"], timeout: 180_000,
  }, async ({ app, screen, browser, army }) => {
    const ui = { app, screen, browser, army };
    const ids = await createEstimateViaWizard(ui, { projectName: army.projectName, title: `ARMY generated ${mode}` }, army);
    const line = await createLineViaApi(browser, ids.versionId, `${army.runPrefix} manual target`);
    const fixture = await localTakeoffFixture(army, ids);
    const { userId } = await localClient();
    const preferredRole = await fixture.client.from("labor_roles")
      .select("id, user_id, tenant_id, hourly_rate_cents, position, is_active")
      .eq("tenant_id", fixture.tenantId).eq("user_id", userId).eq("is_active", true)
      .order("position", { ascending: true }).order("id", { ascending: true }).limit(1).single();
    if (preferredRole.error) throw new Error("Cannot read the preferred owned GEN labor-role prerequisite.");
    await recordEvidence(army, "generated-labor-basis", { ...ids, preferredRole: preferredRole.data,
      expectedHourlyRateCents: 4000, selectionOrder: ["position ASC", "id ASC"] });
    expect(preferredRole.data.hourly_rate_cents).toBe(4000);
    const candidateId = randomUUID(), draftId = randomUUID(), subdetailId = randomUUID();
    const designation = `${army.runPrefix} generated ceiling`;
    const components = ["material", "labor"].map((costType, index) => ({
      componentId: randomUUID(), fragmentId: randomUUID(), sourceLinkId: randomUUID(),
      designation: `${army.runPrefix} ${costType}`, costType, quantity: 1, unit: index ? "h" : "u", unitCostHtCents: 4000,
    }));
    const prepared = { label: mode, ...ids, sectionId: line.parent_id,
      draftId, candidateId, subdetailId, designation, components };
    await recordEvidence(army, "generated-prerequisites", { ...prepared, userId, tenantId: fixture.tenantId, laborRole: preferredRole.data,
      boundary: "Synthetic unreviewed proposals; decisions and application still require the actual user interface." });
    await seedGeneratedReviewPrerequisites({ army, ids, userId, scenario: prepared });
    const scenario: Scenario = { label: mode, ...ids, sectionId: line.parent_id!, draftId, candidates: [{
      candidateId, subdetailId, componentId: components[0].componentId, fragmentId: components[0].fragmentId,
      designation, componentDesignation: components[0].designation, unitCostHtCents: 4000,
    }] };
    await browser.reload();
    await resumeDialog(ui, scenario);
    const card = screen.getByTestId(`candidate-card-${candidateId}`);
    const before = await readEstimate(browser, ids.versionId);
    if (mode === "reject") {
      await card.getByRole("button", "Rejeter", { exact: true }).tap();
      await expect(screen.getByText(/Toutes les propositions ont été écartées/i)).toBeVisible();
      await expect(screen.getByRole("button", "Insérer les ouvrages sélectionnés", { exact: true })).toHaveCount(0);
      const draft = await fixture.client.from("estimate_generated_ouvrage_drafts").select("status").eq("id", draftId).single();
      expect(draft.error).toBe(null);
      expect(draft.data?.status).toBe("discarded");
      const rejected = await readEstimate(browser, ids.versionId);
      expect(rejected.items).toEqual(before.items);
      expect(totals(rejected.version)).toEqual(totals(before.version));
      await recordEvidence(army, "generated-discard", { ids, draftId, candidateId, draftStatus: draft.data?.status, unchangedItems: true });
      return;
    }
    if (mode === "fallback") {
      await card.getByRole("button", "Modifier", { exact: true }).tap();
      await screen.getByTestId("edit-lot").first().selectOption({ value: "" });
      await card.getByRole("button", /^Valider(?: la ligne)?$/i).tap();
    }
    await card.getByRole("button", "Valider le sous-détail", { exact: true }).tap();
    const editor = browser.locator(`[data-testid="candidate-card-${candidateId}"] section`);
    await expect(editor.getByText("Sous-détail composé", { exact: true })).toBeVisible();
    for (const component of components) await expect(editor.getByRole("button", new RegExp(component.designation))).toBeVisible();
    await editor.getByRole("button", "Valider le sous-détail", { exact: true }).tap();
    await card.getByRole("checkbox", `Sélectionner ${designation}`, { exact: true }).check();
    await screen.getByRole("button", "Insérer les ouvrages sélectionnés", { exact: true }).tap();
    await expect(screen.getByRole("dialog", "Générer des ouvrages", { exact: true })).toBeHidden();
    const after = await readEstimate(browser, ids.versionId);
    const lines = after.items.filter(item => item.item_type === "line");
    const inserted = lines.find(item => item.title === designation);
    await recordEvidence(army, `generated-${mode}-insertion-observed`, { ids, draftId, candidateId, lines, totals: totals(after.version) });
    expect(lines).toHaveLength(2);
    if (!inserted) throw new Error("Missing generated line after insertion.");
    // The wizard sets both sale coefficients to 1 and VAT to 20%. The manual line is €10,
    // the generated line is €40 of materials plus one hour at €40.
    expect(lines.find(item => item.id === line.id)).toMatchObject({
      pu_ht_cents: 1000, line_total_ht_cents: 1000, line_tax_cents: 200, line_total_ttc_cents: 1200,
    });
    expect(totals(after.version)).toEqual([9000, 1800, 10800]);
    // The API can fall back to the application payload if the snapshot loses its mapping.
    const snapshot = await fixture.client.from("estimate_generated_ouvrage_work_snapshots")
      .select("id, estimate_item_id, summary, metadata, components")
      .eq("tenant_id", fixture.tenantId).eq("target_version_id", ids.versionId)
      .eq("draft_id", draftId).eq("parent_work_id", candidateId).single();
    if (snapshot.error) throw new Error("Cannot read the generated-work snapshot with the ordinary account.");
    const mapping = {
      mode: "legacy_labor_allocated", hMo: 1, laborRoleId: preferredRole.data.id, laborRoleHourlyRateCents: 4000,
      unitPriceHtCents: 8000, nonLaborDsCents: 4000, laborDsCents: 4000, totalDsCents: 8000,
    };
    const summary = { componentCount: 2, dsCents: 8000, indicativeTargetPriceCents: 8000 };
    expect(snapshot.data).toMatchObject({
      estimate_item_id: inserted.id, summary, metadata: { estimate_item_mapping: mapping },
      components: components.map(({ componentId, costType }) => ({ componentId, costType, unitCostHtCents: 4000, dsCents: 4000 })),
    });
    expect(inserted).toMatchObject({
      source_provider: "generated_ouvrage", quantity: 1, h_mo: 1, labor_role_id: preferredRole.data.id,
      unit_price_ht_cents: 8000, pu_ht_cents: 8000, line_total_ht_cents: 8000, line_tax_cents: 1600, line_total_ttc_cents: 9600,
      source_metadata: { kind: "generated_ouvrage", snapshot_id: snapshot.data.id, draft_id: draftId, candidate_id: candidateId,
        subdetail_summary: summary, estimate_item_mapping: mapping },
    });
    if (mode === "fallback") {
      const fallback = after.items.find(item => item.id === inserted.parent_id);
      expect([fallback?.item_type, fallback?.title]).toEqual(["section", "À classer"]);
      expect(fallback?.source_provider).toBe("generated_ouvrage");
    } else {
      const expectInsertedProvenance = async (viewport: "desktop" | "mobile") => {
        await expect(screen.getByRole("grid", "Lignes de devis", { exact: true })).toBeVisible();
        const row = browser.locator(`[data-estimate-item-id="${inserted.id}"]`);
        await expect(row).toHaveCount(1);
        await row.getByTestId("estimate-line-more-trigger").tap();
        const menu = browser.locator(".estimate-line-more__menu");
        await expect(menu).toHaveCount(1);
        await expect(menu).toBeVisible();
        const provenance = menu.getByRole("button", "Afficher la provenance IA", { exact: true });
        await expect(provenance).toBeVisible();
        await recordEvidence(army, `generated-provenance-${viewport}`, { ...ids, itemId: inserted.id,
          button: "Afficher la provenance IA", visibleAfterReload: true });
      };
      await browser.reload();
      await expectInsertedProvenance("desktop");
      await browser.setViewport({ width: 390, height: 844 });
      await browser.reload();
      await screen.getByTestId("estimate-mobile-display-button").tap();
      const displayOptions = screen.getByRole("dialog", "Options d’affichage", { exact: true });
      await expect(displayOptions).toBeVisible();
      await displayOptions.getByRole("button", "Tableau complet Contrôle détaillé", { exact: true }).tap();
      await expect(displayOptions).toBeHidden();
      await expectInsertedProvenance("mobile");
    }
    await recordEvidence(army, `generated-${mode}`, { ids, draftId, candidateId, inserted, snapshot: snapshot.data, totals: totals(after.version) });
  });
}
