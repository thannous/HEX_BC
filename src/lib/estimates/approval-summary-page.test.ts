import { expect, it, vi } from "vitest";

import { readApprovalSummaryForPage } from "./approval-summary-page";
import { getEstimateApprovalSummary } from "./approval-summary-server";

vi.mock("./approval-summary-server", () => ({ getEstimateApprovalSummary: vi.fn() }));

it.each([false, true])("sends line and lot choices only to an active decision composer (canDecide %s)", async (canDecide) => {
  const commentTargets = {
    project: { scopeType: "project", scopeId: null, label: "École" },
    lots: [{ scopeType: "lot", scopeId: "lot", label: "1 - Électricité" }],
    lines: [{ scopeType: "line", scopeId: "line", label: "1.1 - Éclairage" }],
    approvalRules: [{ scopeType: "approval_rule", scopeId: "rule", label: "Seuil" }],
    hypotheses: [],
    exceptions: [],
  };
  const full = { permissions: { canDecide }, commentTargets, reviewHistory: [{ commentCount: 2 }] };
  const saved = structuredClone(full);
  vi.mocked(getEstimateApprovalSummary).mockResolvedValueOnce(full as never);

  const page = await readApprovalSummaryForPage("version");
  expect(page).toEqual(canDecide ? saved : {
    ...saved, commentTargets: { ...saved.commentTargets, lots: [], lines: [] },
  });
  // The request-level value can also be used by the API or another reader.
  expect(full).toEqual(saved);
});
