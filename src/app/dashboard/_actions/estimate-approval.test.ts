import { afterEach, expect, it, vi } from "vitest";
import { badRequest } from "@/lib/http/api-error";
import { approveEstimateDirectlyAction, submitEstimateForReviewAction } from "./estimate-approval";

const actions = vi.hoisted(() => ({ direct: vi.fn(), submit: vi.fn(), refresh: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: actions.refresh }));
vi.mock("@/lib/estimates/approval-workflow-server", () => ({
  approveEstimateDirectly: actions.direct, submitEstimateApproval: actions.submit,
}));
vi.mock("@/lib/estimates/approval-review-server", () => ({}));
afterEach(() => vi.clearAllMocks());
const request = { versionId: "a3250000-0000-4000-8000-000000000111", expectedKey: "a".repeat(64) };

it("transmet le refus de TVA sans exposer les détails internes", async () => {
  const error = badRequest("détail privé", { item_ids: ["secret"] }, "ESTIMATE_V3_TAX_RATE_NOT_ALLOWED");
  actions.direct.mockRejectedValueOnce(error);
  actions.submit.mockRejectedValueOnce(error);
  const direct = await approveEstimateDirectlyAction(request);
  const submit = await submitEstimateForReviewAction({ versionId: request.versionId, projectId: "p", ruleIds: [] });
  expect(direct).toEqual({ refusal: expect.stringContaining("TVA non autorisée") });
  expect(JSON.stringify(direct)).not.toMatch(/secret|privé/);
  expect(submit).toEqual(direct);
  expect(actions.refresh).not.toHaveBeenCalled();
});

it("ne convertit pas une erreur inconnue en succès ou en diagnostic de TVA", async () => {
  actions.direct.mockRejectedValueOnce(new Error("indisponible"));
  await expect(approveEstimateDirectlyAction(request)).rejects.toThrow("indisponible");
});

it("actualise aussi la synthèse en cas de succès", async () => {
  actions.direct.mockResolvedValueOnce({ projectId: "p" });
  await approveEstimateDirectlyAction(request);
  expect(actions.refresh).toHaveBeenCalledWith(`/dashboard/estimates/${request.versionId}/synthese`);
});
