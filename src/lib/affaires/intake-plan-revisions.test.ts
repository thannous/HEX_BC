import { describe, expect, it } from "vitest";

import { readIndexedPlanFilename } from "@/lib/takeoff/plan-revision-identity";
import { normalizeAffaireIntakeExtractedMetadata } from "./intake";
import { intakePlanRevisionNotices } from "./intake-plan-revisions";

function drawing(id: number, revision: string, level: string | null = "rdc", hash: string | null = String(id), building: string | null = null) {
  return {
    id: String(id), created_at: `2026-12-01T00:00:0${id}Z`, file_name: `plan-${id}.pdf`,
    document_kind: "plans", upload_status: "uploaded", storage_path: `/fiction/${id}.pdf`,
    deletion_token: null, drive_file_id: null, content_sha256: hash,
    extracted_metadata: { planRevisionProof: { source: "title_block" as const,
      identity: { number: "vp-125", building, level, discipline: null, revision } } },
  };
}

describe("Indices des plans du dossier", () => {
  it("sépare une révision, un réexport, une copie exacte et un autre niveau", () => {
    const notices = intakePlanRevisionNotices([drawing(6, "A"), drawing(5, "B", "r+1"), drawing(4, "B", "rdc", "3"),
      drawing(2, "B"), drawing(1, "A"), drawing(3, "B")]);
    expect(Object.fromEntries(notices)).toEqual({
      2: { kind: "new_revision", previousDocumentId: "1", previousName: "plan-1.pdf", previousRevision: "A", currentRevision: "B" },
      3: { kind: "probable_reexport", previousDocumentId: "2", previousName: "plan-2.pdf", previousRevision: "B", currentRevision: "B" },
      6: { kind: "probable_reexport", previousDocumentId: "1", previousName: "plan-1.pdf", previousRevision: "A", currentRevision: "A" },
    });
  });

  it("n'affirme pas un réexport pour une ancienne pièce sans empreinte ou une feuille ambiguë", () => {
    const notices = intakePlanRevisionNotices([drawing(1, "A", "rdc", null), drawing(2, "A"),
      drawing(3, "B", "r+1"), drawing(4, "C", null)]);
    expect(notices.size).toBe(0);
  });

  it("reconnaît les références structurées sans prendre un devis pour un plan", () => {
    expect(readIndexedPlanFilename("EX-BAT10-TECH1-RDC-VAN-CV-P-15500-C02.pdf"))
      .toMatchObject({ number: "ex-bat10-tech1-rdc-van-cv-p-15500", revision: "C02" });
    expect(readIndexedPlanFilename("VP-125_A.pdf")).toMatchObject({ number: "vp-125", revision: "A" });
    expect(readIndexedPlanFilename("DPGF-125-indice-A.pdf")).toBeNull();
  });

  it("rapproche les numéros compacts et distingue un bâtiment, un niveau et un document à classer", () => {
    const initial = drawing(1, "A", null, "1", "batiment");
    const otherScope = drawing(2, "B");
    const compact = { ...drawing(3, "B"), document_kind: "a_classer", file_name: "VP125_B.pdf", extracted_metadata: {} };
    const unclassified = { ...drawing(4, "C"), document_kind: "a_classer", file_name: "VP-125_C.pdf", extracted_metadata: {} };
    expect(intakePlanRevisionNotices([initial, otherScope, compact, unclassified]).size).toBe(0);
    expect(intakePlanRevisionNotices([initial, compact]).get("3"))
      .toMatchObject({ kind: "new_revision", previousRevision: "A", currentRevision: "B" });
  });

  it("garde un numéro sans niveau ambigu après plusieurs dépôts non situés", () => {
    const notices = intakePlanRevisionNotices([drawing(1, "A", "rdc"), drawing(2, "A", "r+1"),
      drawing(3, "B", null), drawing(4, "B", null)]);
    expect(notices.size).toBe(0);
  });

  it("écarte une correspondance exacte sur le niveau si deux bâtiments restent possibles", () => {
    const notices = intakePlanRevisionNotices([drawing(1, "A", "rdc", "1", "est"), drawing(2, "A", "rdc", "2", "ouest"),
      drawing(3, "A"), drawing(4, "B")]);
    expect(notices.has("4")).toBe(false);
  });

  it("montre le réexport de deux plans classés dont l’indice est lu dans le nom", () => {
    const named = (id: number) => ({ ...drawing(id, "B"), file_name: `VP-125_B.pdf`, extracted_metadata: {} });
    expect(intakePlanRevisionNotices([drawing(1, "A"), named(2), named(3)]).get("3"))
      .toMatchObject({ kind: "probable_reexport", previousRevision: "B", currentRevision: "B", inferredFromName: true });
  });

  it("compare deux cartouches complets malgré des versions partielles et un réexport supposé par son nom", () => {
    const previous = drawing(3, "A", "rdc", "3", "batiment");
    const filename = { ...drawing(4, "B"), document_kind: "a_classer", file_name: "VP125_B.pdf", extracted_metadata: {} };
    const current = drawing(5, "B", "rdc", "5", "batiment");
    const notices = intakePlanRevisionNotices([drawing(1, "A", null, "1", "batiment"), drawing(2, "A"), previous, filename, current]);
    expect(notices.get("5")).toMatchObject({ kind: "new_revision", previousName: previous.file_name, previousRevision: "A" });
    expect(intakePlanRevisionNotices([drawing(1, "A"), filename, drawing(5, "B")]).get("5"))
      .toMatchObject({ kind: "new_revision", previousName: "plan-1.pdf", previousRevision: "A" });
  });

  it("signale un indice lu dans le nom même si le numéro vient du cartouche", () => {
    const current = drawing(2, "B");
    const extracted_metadata = normalizeAffaireIntakeExtractedMetadata({
      planRevisionProof: { ...current.extracted_metadata.planRevisionProof, indexSource: "filename" },
    });
    expect(intakePlanRevisionNotices([drawing(1, "A"), { ...current, extracted_metadata }]).get("2"))
      .toMatchObject({ kind: "new_revision", currentRevision: "B", inferredFromName: true });
  });
});
