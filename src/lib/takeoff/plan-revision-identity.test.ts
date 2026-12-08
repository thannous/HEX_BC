import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { renderPdfPages } from "@/lib/pdf/page-render-server";
import { isSameDocument } from "@/lib/takeoff/page-contributions";
import { findPlanRevisionConflicts, inferPlanLogicalReference, readPlanTitleBlock } from "@/lib/takeoff/plan-revision-identity";

function plan(id: string, name: string, title?: string) {
  return { document_id: id, document_name: `${name}.pdf`, logical_document_id: null,
    content_hash: id.repeat(64), plan_identity: title ? readPlanTitleBlock(title) : null };
}

describe("plan revisions", () => {
  it("does not assert shared identity for an isolated plan with a generic filename", () => {
    expect(inferPlanLogicalReference(plan("a", "Plan"))).toBeNull();
    expect(inferPlanLogicalReference(plan("a", "Plan", "N° de plan : P-101\nBâtiment : A"))).toBe("plan:p-101:batiment=a");
  });

  it("names each part of an inferred identity so a building and a level never collide", () => {
    const building = plan("a", "Plan", "N° de plan : P-101\nBâtiment : 1");
    const level = plan("b", "Plan", "N° de plan : P-101\nNiveau : 1");
    const [left, right] = [building, level].map((source) => inferPlanLogicalReference(source));
    expect(left).not.toBe(right);
    expect(isSameDocument({ plan_file_id: "a", content_hash: building.content_hash, file_name: "Plan.pdf", logical_document_id: left },
      { plan_file_id: "b", content_hash: level.content_hash, file_name: "Plan.pdf", logical_document_id: right })).toBe(false);
  });
  it("matches filename variants without treating a date as a revision", () => {
    const left = plan("a", "Évacuation RDC - Indice A - 2026-10-03");
    const right = plan("b", "evacuation_rdc_2026-11-04_rev-B");
    expect(findPlanRevisionConflicts([left, right], [])).toEqual([[left, right]]);
    expect(readPlanTitleBlock("")).toBeNull();
    expect(findPlanRevisionConflicts([left], [])).toEqual([]);
  });

  it("reads explicit plan references and distinguishes identical names on different buildings", () => {
    const left = plan("a", "Plan RDC", "N° de plan : P-101\nBâtiment : A\nIndice : A");
    const right = plan("b", "Plan RDC", "N° de plan : P-101\nBâtiment : B\nIndice : B");
    const next = plan("c", "Nom différent", "N° de plan : P-101\nBâtiment : A\nIndice : B");
    expect(findPlanRevisionConflicts([left, right, next], [])).toEqual([[left, next]]);
  });

  it("leaves the index unknown for an isolated raster plan with no embedded text", async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage([600, 400]);
    const png = await pdf.embedPng(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGD4DwABBAEAW9JTswAAAABJRU5ErkJggg==", "base64"));
    page.drawImage(png, { x: 0, y: 0, width: 600, height: 400 });
    const read = await renderPdfPages(await pdf.save(), { pages: [1], image: null,
      textRegion: { x0: 0.8, y0: 0.8, x1: 1, y1: 1, maxChars: 2000 } });
    expect(read.status).toBe("complete");
    const identity = readPlanTitleBlock(read.pages[0].regionText ?? "");
    expect(identity).toBeNull();
    expect(findPlanRevisionConflicts([{ ...plan("a", "Plan raster"), plan_identity: identity }], [])).toEqual([]);
  });

  it("does not read a finish description as a revision label", () => {
    expect(readPlanTitleBlock("Revêtement de sol")).toBeNull();
    expect(readPlanTitleBlock("Révision : B")?.revision).toBe("B");
  });

  // TI-783: guards that only remove wrong readings. Each test names what main read wrongly before.
  const reading = (text: string) => {
    const identity = readPlanTitleBlock(text);
    return identity && `${identity.number ?? "-"}/${identity.revision ?? "-"}/${identity.level ?? "-"}/${identity.building ?? "-"}`;
  };
  it("keeps every reading of a labelled title block that main gets right", () => {
    expect([
      "N° plan : PLB-301\nIndice : C 12 sept. 2026", "N° plan : PLB-302\nIndice : B du 03/11/2026", "N° plan : PLB-303\nIndice B - 03/11/26",
      "N° plan : PLB-304\nIndice : C Date : 20/11/2026", "N° plan : PLB-305 Indice : B", "N° plan : PLB-306 - Niveau : R+1 - Indice : C",
      "N° plan : PLB-307 / Indice : C", "N° plan : PLB-308 (RDC)\nIndice : A", "Code document : TIL-EXE-PLB-R1-NIV-0108-B01\nIndice : B",
      "N° plan : PLB-309\nBON POUR EXÉCUTION – Indice B", "N° plan : PLB-310   Indice : C C   20/11/26   EXE\nB   03/11/26",
      "N° plan : PLB 311\nBâtiment : A\nIndice : B 1 ex.",
    ].map(reading)).toEqual(["plb-301/C/-/-", "plb-302/B/-/-", "plb-303/B/-/-", "plb-304/C/-/-", "plb-305/B/-/-", "plb-306/C/r+1/-",
      "plb-307/C/-/-", "plb-308/A/-/-", "-/B/-/-", "plb-309/B/-/-", "plb-310/C/-/-", "plb 311/B/-/a"]);
  });

  it("keeps a digit index followed by its date, an index followed by a format cell, and dotted or dashed numbers", () => {
    expect(["N° plan : PLB-402\nIndice : 1   12/09/26", "N° plan : PLB-403\nIndice : 2 - 03/11/2026", "N° plan : PLB-404\nIndice 03 03/11/26",
      "N° plan : PLB-414\nIndice : 0 - 12/09/2026 - Création", "N° plan : PLB-411\nIndice B   A3",
      "N° plan : 11.01.02\nIndice : B", "N° plan : 2105-11-01\nIndice : A"].map(reading))
      .toEqual(["plb-402/1/-/-", "plb-403/2/-/-", "plb-404/03/-/-", "plb-414/0/-/-", "plb-411/B/-/-", "11.01.02/B/-/-",
        "2105-11-01/A/-/-"]);
    // A digit index, then a date whose month is written (second review).
    expect(["Indice : 2 - 12 sept. 2026", "Indice : 1 - 20 novembre 2026", "Indice : 01 - 15 janvier 2026", "Indice : 2 – 12 sept. 2026",
      "Rév. 3 - 15 mars 2026", "Rév. 2 - 03 nov. 2026", "Indice : 3 - 4 juin 2026 - DCE", "Indice 2 12 sept. 2026",
      "Indice : 2 - 12 jan. 2026", "Indice : 2 - 12 fév. 2026", "Indice : 2 - 12 sep. 2026", "Indice : 2 - 12 aoû. 2026",
      "Indice : 2 - 12 juill. 2026", "Indice : 2 - 12 jui. 2026", "Indice : 2 - 12 décemb. 2026", "Indice : 2 - 12 octob. 2026",
      "Indice : 2 - 12 mar. 2026"]
      .map((line) => reading(`N° plan : PLB-101\n${line}`)))
      .toEqual(["2", "1", "01", "2", "3", "2", "3", "2", "2", "2", "2", "2", "2", "2", "2", "2", "2"].map((index) => `plb-101/${index}/-/-`));
    // A word that merely starts like a month is no date: « 1 - 2 » stays a list (TI-787).
    expect(reading("N° plan : PLB-101\nIndice : 1 - 2 Janssen")).toBe("plb-101/-/-/-");
    // A letter is no day: « A - B jan. » stays a list.
    expect(reading("N° plan : PLB-101\nIndice : A - B jan.")).toBe("plb-101/-/-/-");
    // Affaire numbers written year first.
    expect(["N° plan : 2026-15-03\nIndice : B", "N° plan : 2024-11-05\nIndice : A", "N° plan : 2025-01-12\nIndice : A"].map(reading))
      .toEqual(["2026-15-03/B/-/-", "2024-11-05/A/-/-", "2025-01-12/A/-/-"]);
  });

  it("reads no drawing number without a digit, nor a date or a scale as one", () => {
    expect(["N° plan : ABC", "N° plan : 12/09/2026", "N° plan : 3/11/26", "N° plan : 12/09/26", "N° plan : 1/50", "Niveau : 12/09/2026"]
      .map(reading)).toEqual([null, null, null, null, null, null]);
    expect(reading("N° plan : 12/09/2026\nN° plan : PLB-101\nIndice : B")).toBe("-/B/-/-");
  });

  it("reads no value that starts with or is the next label of the title block", () => {
    expect(["N° PLAN ÉCHELLE 1/50 INDICE PLB-811 A", "N° PLAN DATE 12/09/2026 INDICE PLB-821 A", "N° PLAN LOT 11 IND. PLB-181 A",
      "N° DE PLAN NIVEAU INDICE PLB-202 R+1 B", "N° plan : PLB-101\nNiveau : Indice\nBâtiment : Lot 3"].map(reading))
      .toEqual([null, null, null, null, "plb-101/-/-/-"]);
  });

  it("reads « Ind » as the index label only where it starts a line and a colon follows", () => {
    expect(["N° plan : PLB-101\nInd : C", "N° plan : PLB-101\nIND. : C", "N° plan : PLB-101\nChauffage ind. : 2",
      "N° plan : PLB-101\nBallon ECS ind. 200 L", "N° plan : PLB-101\nLogement ind. : A", "N° plan : PLB-101\nInd C"].map(reading))
      .toEqual(["plb-101/C/-/-", "plb-101/C/-/-", "plb-101/-/-/-", "plb-101/-/-/-", "plb-101/-/-/-", "plb-101/-/-/-"]);
  });

  it("reads no index from a label followed by a list of indexes", () => {
    expect(["N° plan : PLB-801\nIndice A B C Date 12/09/26", "N° plan : PLB-801\nInd. : A | B | C", "N° plan : PLB-801\nIndice : A / B",
      "N° plan : PLB-801\nRév. : 1 2 3", "N° plan : PLB-801 Indice A B"].map(reading))
      .toEqual(["plb-801/-/-/-", "plb-801/-/-/-", "plb-801/-/-/-", "plb-801/-/-/-", "plb-801/-/-/-"]);
    // An index followed by its status is no list (third review).
    expect(["Indice : B - à vérifier", "Indice : B – à valider", "Indice : A à corriger", "Ind. : A | B | À"]
      .map((line) => reading(`N° plan : PLB-801\n${line}`)))
      .toEqual(["plb-801/B/-/-", "plb-801/B/-/-", "plb-801/A/-/-", "plb-801/-/-/-"]);
  });

  it("flags suffixed drawing numbers without a readable title block", () => {
    const left = plan("a", "P-101_A");
    const right = plan("b", "P-101_B");
    expect(findPlanRevisionConflicts([left, right], [])).toEqual([[left, right]]);
    for (const [a, b] of [["P-101 A", "P-101 B"], ["P101_A", "P101-B"], ["CVC 2.04-A", "CVC 2.04-C"]]) {
      expect(findPlanRevisionConflicts([plan("a", a), plan("b", b)], [])).toHaveLength(1);
    }
    expect(findPlanRevisionConflicts([plan("a", "P-101_A"), plan("b", "P-102_A")], [])).toEqual([]);
    expect(findPlanRevisionConflicts([plan("a", "Plan RDC A"), plan("b", "Plan RDC B")], [])).toEqual([]);
  });

  it("groups identical bytes and invalidates decisions when bytes change", () => {
    const left = plan("a", "Plan RDC rev A");
    const right = plan("b", "Plan RDC rev B");
    const decision = { left: { document_id: "a", content_hash: left.content_hash },
      right: { document_id: "b", content_hash: right.content_hash }, choice: "distinct" as const };
    expect(findPlanRevisionConflicts([left, { ...right, content_hash: left.content_hash }], [])).toEqual([]);
    expect(findPlanRevisionConflicts([left, right], [decision])).toEqual([]);
    const changed = { ...right, content_hash: "c".repeat(64) };
    expect(findPlanRevisionConflicts([left, changed], [decision])).toEqual([[left, changed]]);
  });
});
