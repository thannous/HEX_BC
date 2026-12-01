import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { expect } from "e2e";

import { apiRequest, armyTest, ownEstimate, readEstimate, recordEvidence, type ArmyVersion } from "../critical/fixtures";
import { ownedEstimateContext } from "../local/calculation-gate-support";
import { seedV2Lines } from "../local/engine-v3-creators-support";
import { assertOwnedLocalBackend, switchToExpertMode } from "../local/engine-v3-editor-support";
import { setTenantCalcPolicy } from "../local/engine-v3-persistence-support";

type Created = { ok: boolean; data: { project: { id: string }; version: ArmyVersion } };
type MarginReceipt = { schemaVersion: "dogfood-margin-v3-1"; projectId: string; versionId: string; runPrefix: string; backendOrigin: string };
const receiptPath = path.resolve(".e2e/army/performance/fixtures/empty-margin.json");

function ownedOrigin() {
  assertOwnedLocalBackend();
  if (process.env.E2E_DOGFOOD_OWNED_STACK !== "1") throw new Error("This margin regression requires the explicitly owned disposable stack.");
  return new URL(process.env.NEXT_PUBLIC_SUPABASE_URL!).origin;
}

// Correction-focused E2E for review P2: calling the API-only margin facade from
// the hub drops its standalone engine-3 notice when no analysis is calculable.
// The imported large-draft benchmark cannot expose this empty-v3 branch.
// HFS02/V3C14's existing contract: a priced historical version keeps the hub
// active; only Expert mode mounts its margin card. A completely new affaire
// intentionally keeps the upload/manual start and shows no analysis card.
armyTest("dogfood remaining margin: an empty v3 keeps its exact notice and historical inputs",
  { session: "army", tags: ["performance", "remaining-performance"], platforms: ["web"], timeout: 180_000 },
  async ({ app, browser, screen, army }) => {
    const backendOrigin = ownedOrigin();
    await app.open("/dashboard/affaires");
    const projectName = `${army.runPrefix} empty margin`;
    const anchor = await apiRequest<Created>(browser, "POST", "/api/estimates", {
      project: { name: projectName }, version: { title: `${army.runPrefix} margin anchor`, margin_multiplier: 1,
        margin_mode: "fixed", discount_bp: 0, tax_rate_bp: 2000, rounding_mode: "none", max_section_depth: 1 },
    });
    expect([anchor.status, anchor.body.ok]).toEqual([201, true]);
    const projectId = anchor.body.data.project.id;
    ownEstimate(army, { projectId, versionId: anchor.body.data.version.id });
    const ui = { app, browser, screen };
    await seedV2Lines(ui, anchor.body.data.version.id, [{ title: `${army.runPrefix} historical priced line`, description: "u",
      line_nature: "supply_only", quantity: 1, unit_price_ht_cents: 1000, tax_rate_bp: 2000,
      k_fo: 1, h_mo: 0, h_mo_majoration: 1, k_mo: 1 }]);
    const historical = await readEstimate(browser, anchor.body.data.version.id);
    expect(historical.items.filter((item) => item.item_type === "line").map((item) =>
      [item.quantity, item.unit_price_ht_cents, item.line_total_ht_cents])).toEqual([[1, 1000, 1000]]);
    const owner = await ownedEstimateContext(projectId);
    let created: { status: number; body: Created } | null = null;
    try {
      await setTenantCalcPolicy(owner, { engine: 3, fo: "1.30", mo: "1.20", reason: `${army.runPrefix} empty margin regression` });
      created = await apiRequest<Created>(browser, "POST", "/api/estimates", { project_id: projectId,
        version: { title: `${army.runPrefix} empty v3`, expected_calc_engine_version: 3, margin_multiplier: 1,
          margin_mode: "fixed", discount_bp: 0, tax_rate_bp: 2000, rounding_mode: "none", max_section_depth: 1 },
      });
    } finally {
      await setTenantCalcPolicy(owner, { engine: 2, fo: "1.30", mo: "1.20", reason: `${army.runPrefix} empty margin regression end` });
    }
    expect([created?.status, created?.body.ok, created?.body.data.version.calc_engine_version]).toEqual([201, true, 3]);
    const version = created!.body.data.version;
    ownEstimate(army, { projectId, versionId: version.id });
    const before = await readEstimate(browser, version.id);
    const values = { engine: before.version.calc_engine_version, status: before.version.status,
      lines: before.items.filter((item) => item.item_type === "line").length,
      totals: [before.version.total_ht_cents, before.version.total_tax_cents, before.version.total_ttc_cents] };
    expect(values).toEqual({ engine: 3, status: "draft", lines: 0, totals: [0, 0, 0] });
    await switchToExpertMode(ui);
    // The summary and the margin card are in « Chiffrage »: the member opens it, as this link does.
    await app.open(`/dashboard/affaires/${projectId}?view=estimate`);
    await expect(screen.getByRole("heading", projectName, { exact: true })).toBeVisible();
    await expect(screen.getByRole("heading", "Résumé financier", { exact: true })).toBeVisible();
    const notice = `Marge indisponible pour V${Number(version.version_number)} : aucun déboursé calculable.`;
    await expect(screen.getByTestId("margin-evolution-v3-notice")).toHaveText(notice);
    await expect(browser.locator("#financial")).toContainText(/0,00\s*€/);
    const after = await readEstimate(browser, version.id);
    expect([after.version.calc_engine_version, after.version.status, after.items.filter((item) => item.item_type === "line").length,
      after.version.total_ht_cents, after.version.total_tax_cents, after.version.total_ttc_cents]).toEqual([3, "draft", 0, 0, 0, 0]);
    const historicalAfter = await readEstimate(browser, anchor.body.data.version.id);
    expect(historicalAfter.items).toEqual(historical.items);
    await recordEvidence(army, "empty-margin-v3-notice", { projectId, versionId: version.id, notice, values,
      allowedReadSideEffects: "owned approval projection and audit; exact money and line count retained" });
    const receipt: MarginReceipt = { schemaVersion: "dogfood-margin-v3-1", projectId, versionId: version.id, runPrefix: army.runPrefix, backendOrigin };
    await mkdir(path.dirname(receiptPath), { recursive: true });
    await writeFile(receiptPath, JSON.stringify(receipt, null, 2) + "\n");
  });
