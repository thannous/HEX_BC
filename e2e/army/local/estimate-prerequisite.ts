import { expect } from "e2e";
import {
  apiRequest, createEstimateViaWizard, ownEstimate, readEstimate, recordEvidence,
  type ApiEnvelope, type ArmyState, type OwnedEstimate,
} from "../critical/fixtures";

// Only repeated setup on a private stack. The nominal journey in each
// file keeps the complete wizard and verifies arrival in the editor.
export async function prepareEstimate(
  ui: Parameters<typeof createEstimateViaWizard>[0],
  input: { projectName: string; title: string },
  army: ArmyState,
): Promise<OwnedEstimate> {
  if (!process.env.E2E_ARMY_LOCAL_DB_URL || process.env.E2E_ARMY_BLOCK_WORKERS !== "1") {
    return createEstimateViaWizard(ui, input, army);
  }
  const { projectName, title } = input;
  if (!projectName.startsWith(`${army.runPrefix}-`)) throw new Error("Expected a project owned by this test");
  await ui.browser.goto("/api/health", { waitUntil: "domcontentloaded" });
  const created = await apiRequest<ApiEnvelope<{ project: { id: string }; version: { id: string } }>>(
    ui.browser, "POST", "/api/estimates", {
      project: { name: projectName },
      version: {
        title, expected_calc_engine_version: 3, validite_jours: 30,
        date_devis: new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Paris" }).format(new Date()),
        tax_rate_bp: 2000, rounding_mode: "none", sale_coefficient_fo: 1, sale_coefficient_mo: 1,
      },
    },
  );
  expect([created.status, created.body.ok]).toEqual([201, true]);
  const ids = { projectId: created.body.data.project.id, versionId: created.body.data.version.id };
  ownEstimate(army, ids);
  const snapshot = await readEstimate(ui.browser, ids.versionId);
  expect(snapshot.project).toMatchObject({ name: projectName, id: ids.projectId });
  expect(snapshot.version.title).toBe(title);
  expect(snapshot.items).toEqual([]);
  await recordEvidence(army, "creation-api", { ...ids, projectName, title, status: created.status });
  return ids;
}
