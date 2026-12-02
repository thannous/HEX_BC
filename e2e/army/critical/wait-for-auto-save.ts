import { expect } from "e2e";

import {
  apiRequest, recordEvidence, saveEditorNowIfPending,
  type ApiEnvelope, type ArmyEstimate, type ArmyItem, type ArmyState, type ArmyUi, type ArmyVersion,
} from "./fixtures";

export async function waitForAutoSave(
  { screen, browser }: Pick<ArmyUi, "screen" | "browser">,
  versionId: string,
  predicate: (snapshot: ArmyEstimate) => boolean,
  army?: ArmyState,
  // flush: save with Ctrl+S instead of sitting through the debounce, when the automatic save is not the subject.
  { flush = false }: { flush?: boolean } = {}
): Promise<ArmyEstimate> {
  // The current editor deliberately debounces automatic saves for 60 seconds.
  const deadline = Date.now() + 90_000;
  let conflicts = 0;
  const readDuringSave = async () => {
    const response = await apiRequest<ApiEnvelope<{ version: ArmyVersion; items: ArmyItem[] }>>(browser, "GET", `/api/estimates/${versionId}`);
    // A consistent-read guard deliberately refuses a GET spanning a save.
    // Only that named concurrency result is pending; all other errors fail.
    if (response.status === 409 && response.body.error?.code === "VERSION_CONFLICT") {
      conflicts += 1;
      if (army) await recordEvidence(army, `save-read-conflict-${versionId}-${conflicts}`, { versionId, status: response.status, error: response.body.error });
      return null;
    }
    if (army && response.status !== 200) await recordEvidence(army, `save-read-error-${versionId}`, { versionId, response });
    expect(response.status).toBe(200);
    expect(response.body.ok).toBe(true);
    const { version, items } = response.body.data;
    return { project: version.estimate_projects, version, items };
  };
  let snapshot = await readDuringSave();
  // An explicit save often commits between the first two reads. Back off to the usual cadence for slow saves.
  let readInterval = 100;
  while ((!snapshot || !predicate(snapshot)) && Date.now() < deadline) {
    if (flush) await saveEditorNowIfPending({ screen, browser });
    await new Promise((resolve) => setTimeout(resolve, flush ? 500 : readInterval));
    readInterval = Math.min(readInterval * 2, 1500);
    const current = await readDuringSave();
    if (current) snapshot = current;
  }
  if (!snapshot) throw new Error("No consistent estimate snapshot was available before the save deadline.");
  if (army) await recordEvidence(army, `save-observed-${versionId}`, {
    predicateMatched: predicate(snapshot),
    versionId, consistentReadConflicts: conflicts, totals: [snapshot.version.total_ht_cents, snapshot.version.total_tax_cents, snapshot.version.total_ttc_cents],
    lines: snapshot.items.filter((item) => item.item_type === "line").map((item) => ({
      id: item.id, title: item.title, quantity: item.quantity, price: item.unit_price_ht_cents,
      ht: item.line_total_ht_cents, tax: item.line_tax_cents, ttc: item.line_total_ttc_cents,
    })),
  });
  expect(predicate(snapshot)).toBe(true);
  // A separate API read can observe the commit before the editor receives its
  // acknowledgement. Require both persisted values and the actual UI state.
  const syncStatus = screen.getByTestId("estimate-page-toolbar-autosave-status");
  if (army) await recordEvidence(army, `save-ui-before-${versionId}`, {
    versionId, status: await syncStatus.textContent(),
  });
  await expect(syncStatus).toHaveText(/^(Sauvegardé|À jour)$/);
  if (army) await recordEvidence(army, `save-ui-after-${versionId}`, {
    versionId, status: await syncStatus.textContent(),
  });
  await expect(screen.getByRole("heading", "Éditer le chiffrage", { exact: true })).toBeVisible();
  return snapshot;
}
