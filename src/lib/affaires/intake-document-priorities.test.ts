import { expect, it, vi } from "vitest";
import { AFFAIRE_INTAKE_REANALYSIS_PENDING_ISSUE } from "./intake";
import { syncAffaireIntakeDocumentPriorities } from "./intake-document-priorities";

it("replaces a demoted primary without touching another batch's reservation or a newer revision", async () => {
  const row = { upload_status: "uploaded", classification_status: "classified", document_kind: "dpgf",
    document_priority: "secondary", updated_at: "2026-01-02T00:00:00Z" };
  const data = [
    { ...row, id: "1", document_kind: "commercial_quote" },
    { ...row, id: "2", issues: [AFFAIRE_INTAKE_REANALYSIS_PENDING_ISSUE] },
    { ...row, id: "3", classification_status: "processing" },
    { ...row, id: "4" },
  ];
  const select = {
    eq: vi.fn().mockReturnThis(), is: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
    range: vi.fn().mockResolvedValue({ data, count: data.length, error: null }),
  };
  const mutation = { eq: vi.fn().mockReturnThis(), error: null };
  const update = vi.fn(() => mutation);
  const supabase = { from: () => ({ select: () => select, update }) };
  await syncAffaireIntakeDocumentPriorities({ supabase: supabase as never, projectId: "fixture" });
  expect(update).toHaveBeenCalledExactlyOnceWith({ document_priority: "primary" });
  expect(mutation.eq.mock.calls).toEqual([["id", "4"], ["updated_at", row.updated_at]]);
});
