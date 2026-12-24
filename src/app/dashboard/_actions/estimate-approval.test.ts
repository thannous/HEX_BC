import { afterEach, expect, it, vi } from "vitest";
import { badRequest, forbidden, internalError, unauthorized } from "@/lib/http/api-error";
import { mapSupabaseError } from "@/lib/http/api-response";
import {
  approveEstimateDirectlyAction, decideEstimateApprovalAction, submitEstimateForReviewAction,
  updateEstimateReviewCorrectionItemStatusAction,
} from "./estimate-approval";

const actions = vi.hoisted(() => ({ direct: vi.fn(), submit: vi.fn(), correction: vi.fn(), refresh: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: actions.refresh }));
vi.mock("@/lib/estimates/approval-workflow-server", () => ({
  approveEstimateDirectly: actions.direct, submitEstimateApproval: actions.submit,
}));
vi.mock("@/lib/estimates/approval-review-server", () => ({ updateEstimateReviewCorrectionItemStatus: actions.correction }));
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

const versionId = request.versionId;
const every = [
  ["la validation directe", actions.direct, () => approveEstimateDirectlyAction(request)],
  ["la soumission", actions.submit, () => submitEstimateForReviewAction({ versionId, projectId: "p", ruleIds: [] })],
  ["la décision", actions.submit, () => decideEstimateApprovalAction({ versionId, projectId: "p", decision: "approved", comments: [] })],
  ["le suivi d’une correction", actions.correction,
    () => updateEstimateReviewCorrectionItemStatusAction({ versionId, projectId: "p", itemId: "i", status: "corrected" })],
] as const;

it.each(every)("rend le motif d’un refus attendu, sans rien actualiser : %s", async (_name, server, run) => {
  for (const refusal of [
    badRequest("Tous les items de correction doivent être traités avant la resoumission."),
    badRequest("Des blocants restent à lever avant la soumission.", { blockers: ["ligne"] }),
    forbidden("Action réservée au propriétaire du chiffrage."),
  ]) {
    server.mockRejectedValueOnce(refusal);
    await expect(run()).resolves.toEqual({ refusal: refusal.message });
  }
  server.mockRejectedValueOnce(unauthorized());
  await expect(run()).resolves.toEqual({ refusal: "Session expirée. Reconnectez-vous." });
  expect(actions.refresh).not.toHaveBeenCalled();
});

it.each(every)("laisse remonter une panne : %s", async (_name, server, run) => {
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  for (const failure of [
    new Error("connect ECONNREFUSED"),
    internalError("Lecture impossible."),
    mapSupabaseError({ code: "57014", message: "canceling statement" }, "Impossible d'enregistrer la décision."),
  ]) {
    server.mockRejectedValueOnce(failure);
    await expect(run()).rejects.toBe(failure);
  }
  log.mockRestore();
});

it("enregistre une décision et une correction, puis actualise", async () => {
  actions.submit.mockResolvedValueOnce({ decision: "approved" });
  await expect(every[2][2]()).resolves.toEqual({ decision: "approved" });
  actions.correction.mockResolvedValueOnce({ itemId: "i" });
  await expect(every[3][2]()).resolves.toEqual({ itemId: "i" });
  expect(actions.refresh).toHaveBeenCalledWith("/dashboard/approvals");
});
