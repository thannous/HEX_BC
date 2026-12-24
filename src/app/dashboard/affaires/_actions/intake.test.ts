import { beforeEach, describe, expect, it, vi } from "vitest";
import { revalidatePath } from "next/cache";
import { ApiError, conflict, forbidden, internalError } from "@/lib/http/api-error";
import { BRIEF_REVIEW_SECTIONS } from "@/lib/affaires/intake";
import { TAKEOFF_PAYMENT_SETTINGS_CHANGED } from "@/lib/takeoff/payment-choice";
import { CLASSIFICATION_BATCH_SIZE } from "@/lib/affaires/document-triage";

const classifyOne = vi.hoisted(() => vi.fn());
vi.mock("@/lib/affaires/intake-document-edits-server", () => ({ reclassifyAffaireDocument: classifyOne }));

const briefServer = vi.hoisted(() => ({ confirmAffaireBrief: vi.fn(), readAffaireBriefChoices: vi.fn(),
  updateAffaireBrief: vi.fn(), resolveAffaireBriefPlanGap: vi.fn() }));
vi.mock("@/lib/affaires/intake-brief-server", () => briefServer);

const deleteIntakeDocumentCopyMock = vi.hoisted(() => vi.fn());
const refreshAffaireIntakeFromActiveDocumentsMock = vi.hoisted(() => vi.fn());
const syncAffaireIntakeDocumentPrioritiesMock = vi.hoisted(() => vi.fn());

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
}));

vi.mock("@/lib/affaires/intake-document-store", () => ({
  deleteIntakeDocumentCopy: deleteIntakeDocumentCopyMock,
}));

vi.mock("@/lib/affaires/access-server", () => ({
  requireAffaireAccess: vi.fn(async () => ({
    context: { supabase: "owner-client", userId: "user-1" },
    project: { id: PROJECT_ID },
  })),
}));

vi.mock("@/lib/affaires/intake-derived-state-server", () => ({
  refreshAffaireIntakeFromActiveDocuments: refreshAffaireIntakeFromActiveDocumentsMock,
}));
vi.mock("@/lib/affaires/intake-document-priorities", () => ({
  syncAffaireIntakeDocumentPriorities: syncAffaireIntakeDocumentPrioritiesMock,
}));

import { confirmAffaireBrief, deleteAffaireIntakeDocument, readAffaireBriefChoices, reclassifyAffaireDocuments } from "@/app/dashboard/affaires/_actions/intake";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const DOCUMENT_ID = "22222222-2222-4222-8222-222222222222";

// The store runs the refresh between the verified removal and the tombstone.
function deletingWith(removed: { uploadId: string; wasUploaded: boolean }) {
  deleteIntakeDocumentCopyMock.mockImplementation(async (_access, documentId, refresh) => {
    await refresh(removed);
    return { documentId, deleted: true };
  });
}

describe("deleteAffaireIntakeDocument", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("refreshes the register, synced plans and brief after removing an uploaded piece, without waiting on Drive", async () => {
    deletingWith({ uploadId: "upload-1", wasUploaded: true });

    await deleteAffaireIntakeDocument({ projectId: PROJECT_ID, documentId: DOCUMENT_ID });

    expect(syncAffaireIntakeDocumentPrioritiesMock).toHaveBeenCalledExactlyOnceWith({ supabase: "owner-client", projectId: PROJECT_ID });
    expect(refreshAffaireIntakeFromActiveDocumentsMock).toHaveBeenCalledExactlyOnceWith({
      supabase: "owner-client", project: { id: PROJECT_ID }, uploadId: "upload-1", actorUserId: "user-1", readDrive: false,
    });
  });

  it("restores a principal for the released piece's kind when the deletion is interrupted", async () => {
    deleteIntakeDocumentCopyMock.mockRejectedValue(new Error("Fichier retiré du stockage ; actualisation du dossier interrompue. Reprenez la suppression."));

    await expect(deleteAffaireIntakeDocument({ projectId: PROJECT_ID, documentId: DOCUMENT_ID })).rejects.toThrow("Reprenez la suppression");

    expect(syncAffaireIntakeDocumentPrioritiesMock).toHaveBeenCalledExactlyOnceWith({ supabase: "owner-client", projectId: PROJECT_ID });
    expect(refreshAffaireIntakeFromActiveDocumentsMock).not.toHaveBeenCalled();
  });

  it("leaves the brief and register alone after removing a rejected piece", async () => {
    deletingWith({ uploadId: "upload-1", wasUploaded: false });

    await deleteAffaireIntakeDocument({ projectId: PROJECT_ID, documentId: DOCUMENT_ID });

    expect(syncAffaireIntakeDocumentPrioritiesMock).toHaveBeenCalledOnce();
    expect(refreshAffaireIntakeFromActiveDocumentsMock).not.toHaveBeenCalled();
  });
});

describe("reclassifyAffaireDocuments", () => {
  const first = { documentId: DOCUMENT_ID, category: "plans" as const, drawingKind: "coupe" as const };
  const last = { documentId: "33333333-3333-4333-8333-333333333333", category: "commercial_quote" as const };
  beforeEach(() => {
    vi.clearAllMocks();
    classifyOne.mockReset().mockResolvedValue({ ok: true });
  });

  it("uses the same guarded writes in order and revalidates once, even with partial failures", async () => {
    const second = { documentId: "44444444-4444-4444-8444-444444444444", category: "cctp" as const };
    const third = { documentId: "55555555-5555-4555-8555-555555555555", category: "dpgf" as const };
    const documents = [first, second, third, last];
    const gate = Promise.withResolvers<void>();
    classifyOne.mockReturnValueOnce(gate.promise)
      .mockRejectedValueOnce(conflict("Le document a changé."))
      .mockRejectedValueOnce(internalError("Détail serveur privé."));
    const saving = reclassifyAffaireDocuments({ projectId: PROJECT_ID, documents });
    expect(classifyOne).toHaveBeenCalledOnce();
    expect(revalidatePath).not.toHaveBeenCalled();
    gate.resolve();
    const results = await saving;
    expect(classifyOne.mock.calls.map(([input]) => input)).toEqual(documents.map(doc => ({ ...doc, projectId: PROJECT_ID })));
    expect(results).toEqual([
      { documentId: first.documentId, error: null },
      { documentId: second.documentId, error: "Le document a changé." },
      { documentId: third.documentId, error: "Validation non confirmée. Vérifiez le dossier avant de réessayer." },
      { documentId: last.documentId, error: null },
    ]);
    expect(revalidatePath).toHaveBeenCalledTimes(2);
    expect(revalidatePath).toHaveBeenCalledWith("/dashboard/affaires");
    expect(revalidatePath).toHaveBeenCalledWith(`/dashboard/affaires/${PROJECT_ID}`);
  });

  it("does not invalidate the project or disclose internal details after a denied selection", async () => {
    classifyOne.mockRejectedValue(forbidden("Accès refusé.", { private: true }));
    const documents = [first, last];
    const results = await reclassifyAffaireDocuments({ projectId: PROJECT_ID, documents });
    expect(results).toEqual(documents.map(({ documentId }) => ({ documentId, error: "Accès refusé." })));
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it("rejects malformed, mixed-project, unresolved, duplicate or unbounded batches before writing", async () => {
    const oversized = Array.from({ length: CLASSIFICATION_BATCH_SIZE + 1 }, (_, index) =>
      ({ ...last, documentId: `12345678-2222-4333-8111-${String(index).padStart(12, "0")}` }));
    for (const documents of [
      [], [first, { ...last, documentId: "x" }], [first, { ...last, projectId: DOCUMENT_ID }],
      [first, { ...last, category: "a_classer" as const }], [first, { ...last, drawingKind: "coupe" as const }],
      [first, { ...last, documentId: first.documentId }], oversized,
    ]) {
      await expect(reclassifyAffaireDocuments({ projectId: PROJECT_ID, documents })).rejects.toThrow();
    }
    await expect(reclassifyAffaireDocuments({ projectId: "x", documents: [first] })).rejects.toThrow();
    expect(classifyOne).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

// In production React masks the text of an error an action throws: only an answered refusal is read by the member.
describe("the brief's refusals", () => {
  const gestures = [
    ["confirmation", briefServer.confirmAffaireBrief, () => confirmAffaireBrief({ projectId: PROJECT_ID, plans: [], payerNotice: null,
      reviewedSections: [...BRIEF_REVIEW_SECTIONS], expectedUpdatedAt: "2026-12-04T10:00:00.000Z" })],
    ["plan choices", briefServer.readAffaireBriefChoices, () => readAffaireBriefChoices({ projectId: PROJECT_ID })],
  ] as const;
  beforeEach(() => { vi.clearAllMocks(); });

  it.each(gestures)("answers an expected refusal of the %s with its own text", async (_name, server, run) => {
    server.mockRejectedValueOnce(conflict("Le brief a changé. Actualisez avant de le confirmer."));
    expect(await run()).toEqual({ ok: false, message: "Le brief a changé. Actualisez avant de le confirmer." });
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it.each(gestures)("still asks to reload the payment settings of the %s", async (_name, server, run) => {
    server.mockRejectedValueOnce(new ApiError({ status: 409, code: TAKEOFF_PAYMENT_SETTINGS_CHANGED, message: "Les réglages ont changé." }));
    expect(await run()).toMatchObject({ ok: false, code: TAKEOFF_PAYMENT_SETTINGS_CHANGED, message: "Les réglages ont changé.", reloadSettings: true });
  });

  it.each(gestures)("still throws an unexpected failure of the %s", async (_name, server, run) => {
    const failure = internalError("Base indisponible.");
    server.mockRejectedValueOnce(failure);
    await expect(run()).rejects.toBe(failure);
  });
});
