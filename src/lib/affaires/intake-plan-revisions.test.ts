import { describe, expect, it } from "vitest";

import { readIndexedPlanFilename } from "@/lib/takeoff/plan-revision-identity";
import { normalizeAffaireIntakeExtractedMetadata } from "./intake";
import { intakePlanRevisionHistory } from "./intake-plan-revisions";

const noticesFor = (documents: Parameters<typeof intakePlanRevisionHistory>[0]) => intakePlanRevisionHistory(documents).notices;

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
  it("écarte la nomenclature renommée comme un plan sans contredire un classement ou un cartouche", () => {
    const initial = drawing(1, "A");
    const file = { ...drawing(2, "B"), document_kind: "a_classer", file_name: "VP-125_B.pdf" };
    const name = { source: "filename" as const, identity: readIndexedPlanFilename(file.file_name)! };
    const schedule = { ...file, extracted_metadata: { coverHint: "nomenclature" as const, planRevisionProof: name } };
    expect(noticesFor([initial, { ...file, extracted_metadata: { planRevisionProof: name } }]).get("2"))
      .toMatchObject({ kind: "new_revision", inferredFromName: true });
    const guarded = intakePlanRevisionHistory([initial, schedule]);
    expect(guarded.notices.size).toBe(0);
    expect(guarded.earlierCopies.size).toBe(0);
    expect(noticesFor([initial, { ...schedule, document_kind: "plans" }]).get("2"))
      .toMatchObject({ kind: "new_revision", inferredFromName: true });
    expect(noticesFor([initial, { ...file, extracted_metadata: { ...file.extracted_metadata, coverHint: "cctp" } }]).get("2"))
      .toMatchObject({ kind: "new_revision", previousDocumentId: "1" });
  });

  it("compare les PDF Dalux scannés par feuille et dossier, même si seul le numéro de version est connu", () => {
    const scan = (id: number, version: string, folder: string, index?: string) => ({
      ...drawing(id, "X"), extracted_metadata: { planOrigin: { source: "dalux_box" as const, importId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        relativePath: folder + "/scan.pdf", sheetNumber: "P-1", daluxVersion: version, declaredRevision: index } },
    });
    const three=intakePlanRevisionHistory([scan(1,"1","A"),scan(2,"2","A"),scan(3,"3","A")]);
    expect([...three.earlierCopies.get("3")!]).toEqual([["2","version 2"],["1","version 1"]]);
    const history = intakePlanRevisionHistory([scan(1,"4","Ouest"),scan(2,"5","Est"),scan(3,"6","Ouest"),
      scan(4,"8","Nord","B"),scan(5,"9","Nord","C")]);
    expect(history.notices.get("3")).toMatchObject({kind:"dalux_version",previousDocumentId:"1",previousRevision:"4",currentRevision:"6"});
    expect(history.notices.get("5")).toMatchObject({kind:"new_revision",previousRevision:"B",currentRevision:"C",dalux:{currentVersion:"9"}});
    expect(history.notices.has("2")).toBe(false);
    expect([...history.earlierCopies.get("3")!]).toEqual([["1","version 4"]]);
    expect([...history.earlierCopies.get("5")!]).toEqual([["4","B"]]);
  });
  it("does not restore a scope-ambiguous re-export from Dalux metadata",()=>{
    const docs=[drawing(1,"A","rdc"),drawing(2,"A",null),drawing(3,"B","r+1")].map((doc,i)=>({...doc,
      extracted_metadata:{...doc.extracted_metadata,planOrigin:{source:"dalux_box" as const,importId:"aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        relativePath:"Plans/VP125.pdf",sheetNumber:"VP-125",daluxVersion:String(i+1)}}}));
    expect([...(intakePlanRevisionHistory(docs).earlierCopies.get("3")??[])]).toEqual([]);
  });
  it("sépare une révision, un réexport, une copie exacte et un autre niveau", () => {
    const notices = noticesFor([drawing(6, "A"), drawing(5, "B", "r+1"), drawing(4, "B", "rdc", "3"),
      drawing(2, "B"), drawing(1, "A"), drawing(3, "B")]);
    expect(Object.fromEntries(notices)).toEqual({
      2: { kind: "new_revision", previousDocumentId: "1", previousName: "plan-1.pdf", previousRevision: "A", currentRevision: "B" },
      3: { kind: "probable_reexport", previousDocumentId: "2", previousName: "plan-2.pdf", previousRevision: "B", currentRevision: "B" },
      6: { kind: "probable_reexport", previousDocumentId: "1", previousName: "plan-1.pdf", previousRevision: "A", currentRevision: "A" },
    });
  });

  it("distingue deux feuilles dont le chemin Dalux a été réutilisé", () => {
    const sheet = (id: number, number: string) => {
      const doc = drawing(id, String(id));
      return { ...doc, extracted_metadata: { planOrigin: { source: "dalux_box" as const, importId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        relativePath: "Dossier/scan.pdf", daluxVersion: String(id) }, planRevisionProof: { ...doc.extracted_metadata.planRevisionProof,
        identity: { ...doc.extracted_metadata.planRevisionProof.identity, number } } } };
    };
    expect(noticesFor([sheet(1,"P-100"), sheet(2,"P-200")]).size).toBe(0);
  });

  it("garde les métrés de deux dossiers homonymes dans leurs bâtiments", () => {
    const sheet = (id: number, index: string, folder: string) => {
      const doc = drawing(id, index);
      return { ...doc, extracted_metadata: { ...doc.extracted_metadata, planOrigin: { source: "dalux_box" as const,
        importId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", relativePath: folder + "/P-100.pdf", distinctByFolder: true as const } } };
    };
    const history = intakePlanRevisionHistory([sheet(1,"A","Nord"), sheet(2,"A","Sud"), sheet(3,"B","Nord")]);
    expect(history.notices.get("3")?.previousDocumentId).toBe("1");
    expect([...history.earlierCopies.get("3")!]).toEqual([["1","A"]]);
  });

  it("n'affirme pas un réexport pour une ancienne pièce sans empreinte ou une feuille ambiguë", () => {
    const notices = noticesFor([drawing(1, "A", "rdc", null), drawing(2, "A"),
      drawing(3, "B", "r+1"), drawing(4, "C", null)]);
    expect(notices.size).toBe(0);
  });

  it("arrête l’historique à un autre niveau même après une copie sans niveau", () => {
    const history = intakePlanRevisionHistory([drawing(1, "A", "rdc", null), drawing(2, "A", null), drawing(3, "B", "r+1")]);
    expect(history.notices.get("3")).toMatchObject({ kind: "new_revision", previousDocumentId: "2" });
    expect([...(history.earlierCopies.get("3") ?? [])]).toEqual([]);
  });

  it("arrête l’historique quand les documents n’ont aucune précision de périmètre en commun", () => {
    const history = intakePlanRevisionHistory([drawing(1, "A", "r+1", null), drawing(2, "A", null),
      drawing(3, "B", null, "3", "est")]);
    expect(history.notices.get("3")).toMatchObject({ kind: "new_revision", previousDocumentId: "2" });
    expect([...(history.earlierCopies.get("3") ?? [])]).toEqual([]);
  });

  it("écarte une ancienne copie sans niveau quand elle pourrait alimenter deux étages distincts", () => {
    const history = intakePlanRevisionHistory([drawing(1, "A", null, null), drawing(2, "A", null),
      drawing(3, "B", "rdc"), drawing(4, "B", "r+1")]);
    expect(history.notices.get("3")).toMatchObject({ kind: "new_revision", previousDocumentId: "2" });
    expect(history.notices.get("4")).toMatchObject({ kind: "new_revision", previousDocumentId: "2" });
    expect([...(history.earlierCopies.get("3") ?? [])]).toEqual([]);
    expect([...(history.earlierCopies.get("4") ?? [])]).toEqual([]);
  });

  it("retrouve un ancien plan situé même si un réexport intermédiaire est ambigu", () => {
    const history = intakePlanRevisionHistory([drawing(1, "A", "rdc", null), drawing(2, "A", null),
      drawing(3, "B", "rdc"), drawing(4, "B", "r+1")]);
    expect(history.notices.get("3")).toMatchObject({ kind: "new_revision" });
    expect([...(history.earlierCopies.get("3") ?? [])]).toEqual([["1", "A"]]);
    expect(history.earlierCopies.has("4")).toBe(false);
  });

  it("retrouve la preuve du périmètre exact malgré des pièces ne précisant que le niveau ou le bâtiment", () => {
    const history = intakePlanRevisionHistory([drawing(1, "A", "rdc", null, "est"), drawing(2, "A", "rdc"),
      drawing(3, "A", null, "3", "est"), drawing(4, "B", "rdc", "4", "est")]);
    expect(history.notices.get("4")).toMatchObject({ kind: "new_revision", previousDocumentId: "1" });
    expect(history.earlierCopies.get("4")?.get("1")).toBe("A");
  });

  it("retrouve un plan par un réexport qui identifie son niveau et son bâtiment", () => {
    const history = intakePlanRevisionHistory([drawing(1, "A", "rdc"), drawing(2, "A", "rdc", "2", "est"),
      drawing(3, "B", null, "3", "est")]);
    expect(history.notices.get("3")).toMatchObject({ kind: "new_revision", previousDocumentId: "2" });
    expect([...(history.earlierCopies.get("3") ?? [])]).toEqual([["2", "A"], ["1", "A"]]);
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
    expect(noticesFor([initial, otherScope, compact, unclassified]).size).toBe(0);
    expect(noticesFor([initial, compact]).get("3"))
      .toMatchObject({ kind: "new_revision", previousRevision: "A", currentRevision: "B" });
  });

  it("garde un numéro sans niveau ambigu après plusieurs dépôts non situés", () => {
    const notices = noticesFor([drawing(1, "A", "rdc"), drawing(2, "A", "r+1"),
      drawing(3, "B", null), drawing(4, "B", null)]);
    expect(notices.size).toBe(0);
  });

  it("écarte une correspondance exacte sur le niveau si deux bâtiments restent possibles", () => {
    const notices = noticesFor([drawing(1, "A", "rdc", "1", "est"), drawing(2, "A", "rdc", "2", "ouest"),
      drawing(3, "A"), drawing(4, "B")]);
    expect(notices.has("4")).toBe(false);
  });

  it("montre le réexport de deux plans classés dont l’indice est lu dans le nom", () => {
    const named = (id: number) => ({ ...drawing(id, "B"), file_name: `VP-125_B.pdf`, extracted_metadata: {} });
    expect(noticesFor([drawing(1, "A"), named(2), named(3)]).get("3"))
      .toMatchObject({ kind: "probable_reexport", previousRevision: "B", currentRevision: "B", inferredFromName: true });
  });

  it("compare deux cartouches complets malgré des versions partielles et un réexport supposé par son nom", () => {
    const previous = drawing(3, "A", "rdc", "3", "batiment");
    const filename = { ...drawing(4, "B"), document_kind: "a_classer", file_name: "VP125_B.pdf", extracted_metadata: {} };
    const current = drawing(5, "B", "rdc", "5", "batiment");
    const notices = noticesFor([drawing(1, "A", null, "1", "batiment"), drawing(2, "A"), previous, filename, current]);
    expect(notices.get("5")).toMatchObject({ kind: "new_revision", previousName: previous.file_name, previousRevision: "A" });
    expect(noticesFor([drawing(1, "A"), filename, drawing(5, "B")]).get("5"))
      .toMatchObject({ kind: "new_revision", previousName: "plan-1.pdf", previousRevision: "A" });
  });

  it("signale un indice lu dans le nom même si le numéro vient du cartouche", () => {
    const current = drawing(2, "B");
    const extracted_metadata = normalizeAffaireIntakeExtractedMetadata({
      planRevisionProof: { ...current.extracted_metadata.planRevisionProof, indexSource: "filename" },
    });
    expect(noticesFor([drawing(1, "A"), { ...current, extracted_metadata }]).get("2"))
      .toMatchObject({ kind: "new_revision", currentRevision: "B", inferredFromName: true });
  });
});
