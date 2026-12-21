import { describe, expect, it } from "vitest";
import { pdfHeading } from "./dce-heading";
import { AFFAIRE_INTAKE_ALLOWED_EXTENSIONS } from "./intake";
import { applyRevisionAdvice, selectRevision } from "./dce-revision-selection";
import { buildTriage, identify, propose } from "./dce-triage";

const lots = ["Lot 12 · Électricité"];
function piece(path: string, index?: string, date?: string, title = "Plan d’éclairage") {
  const corner = ["N° plan : EL-125", "Bâtiment : Est", "Niveau : RDC", "Discipline : Électricité",
    "Titre : " + title, "Indice : " + index].join("\n");
  const heading = index ? pdfHeading([{ page: 1, regionText: corner,
    text: corner + "\nINDICE DATE VISA\n" + index + " " + date + " Validation",
    textTruncated: false, image: null, imageIssue: null, droppedImages: 0, renderMs: 1, failed: false }], 1) : undefined;
  const full = "Lot 12 Électricité/" + path;
  return { path: full, signal: { ...identify(full), heading } };
}

function compare(...items: ReturnType<typeof piece>[]) {
  const files = items.map(({path}, i) => ({ path, size: 12, parts: [String(i).padStart(64,"0")] }));
  return buildTriage(files,items.map(x=>x.signal),lots).rows;
}

describe("Prétri sans convention de nommage imposée", () => {
  it.each(AFFAIRE_INTAKE_ALLOWED_EXTENSIONS)("compare deux versions nommées en .%s sans lot ni discipline connus", ext => {
    const files = ["01","02"].map(rev => ({
      path: "Bibliothèque/Fonds/Relevé version " + rev + "." + ext, size: 15, parts:[rev.repeat(32)],
    }));
    const { rows } = buildTriage(files,files.map(file => identify(file.path)));
    expect(rows.map(r => r.match?.kind)).toEqual(["check","check"]);
    expect(rows.map(r => propose(r,[])[0])).toEqual(["review","review"]);
  });

  it.each([
    ["EL-125_A.pdf", "EL125_B.pdf", "A", "B"],
    ["EL-125 indice 09.pdf", "EL-125 ind. 10.pdf", "09", "10"],
    ["Envoi/Plan général RevA.pdf", "Mise à jour/Plan général RevB.pdf", "A", "B"],
  ])("confronte les cartouches français de %s et %s aux lignes datées", (a,b,old,current) => {
    const rows = compare(piece(b,current,"22/06/2026"),piece(a,old,"01/03/2026"));
    expect(rows.map(r => r.match?.kind)).toEqual(["current","previous"]);
    expect(rows.map(r => propose(r,lots)[0])).toEqual(["keep","reference"]);
  });

  it.each([
    ["Envoi/EL-125_A.pdf", "Nouvelle diffusion/EL125_B.pdf"],
    ["Fond de plan_RevA.dxf", "Fond de plan_RevB.dxf"],
    ["Contrat/CCTP Révision A.docx", "Contrat/CCTP Révision B.docx"],
    ["Quantités/DPGF_V1.xlsx", "Quantités/DPGF_V2.xlsx"],
    ["Finitions version 01.csv", "Finitions version 02.csv"],
    ["Façade_Ind.A.ifc", "Façade_Ind.B.ifc"],
    ["Structure V2.rvt", "Structure V3.rvt"],
    ["image_Indice A.png", "image_Indice B.png"],
    ["Plan R01.dwg","Plan R02.dwg"],
    ["Plan_RevAA.pdf","Plan_RevAB.pdf"],
    ["Plan_P1.pdf","Plan_P2.pdf"],
  ])("soumet %s et %s à vérification sans décider sur leur nom", (a,b) => {
    const rows = compare(piece(a),piece(b));
    expect(rows.map(r=>r.match?.kind)).toEqual(["check","check"]);
    expect(rows.map(r=>propose(r,lots)[0])).toEqual(["review","review"]);
    expect(applyRevisionAdvice(rows,{lots,decisions:["keep","keep"],confirmed:[0]},new Set()).decisions)
      .toEqual(["keep","review"]);
  });

  it.each([
    ["P01-niveau.pdf", "P02-niveau.pdf"],
    ["Zone_A.pdf", "Zone_B.pdf"],
    ["RDC/Plan_RevA.pdf", "Combles/Plan_RevB.pdf"],
    ["CCTP_V1.docx", "CCTP_V2.pdf"],
    ["Plan de masse V1.ifc", "Plan de masse V2.rvt"],
    ["Relevé_20250101.pdf","Relevé_20250301.pdf"],
    ["Coupe 01.pdf","Coupe 02.pdf"],
    ["Plan.pdf","Plan Coupe.pdf"],
  ])("laisse %s et %s indépendants", (a,b) => {
    const rows = compare(piece(a),piece(b));
    expect(rows.every(r=>!r.match && !r.revision)).toBe(true);
  });

  it("permet de confirmer deux pièces distinctes en cas de doute, sans conserver un indice remplacé", () => {
    const draft = { lots, decisions: ["keep","review"] as ("keep" | "review")[], confirmed: [] };
    const ambiguous = compare(piece("Liste_V1.xlsx"),piece("Liste_V2.xlsx"));
    const distinct = selectRevision(ambiguous,draft,1,"also")!;
    expect(distinct).toEqual({ lots, decisions:["keep","keep"], confirmed:[0,1] });
    expect(applyRevisionAdvice(ambiguous,distinct,new Set())).toEqual(distinct);
    const dated = compare(piece("EL-125_B.pdf","B","01/03/2026"),piece("EL-125_A.pdf","A","01/01/2026"));
    expect(selectRevision(dated,draft,1,"also")).toBeUndefined();
  });

  it("ne classe pas deux plans de titres ou d’indices contradictoires comme un remplacement", () => {
    const initial = piece("EL-125_A.pdf","A","01/02/2026");
    for (const other of [piece("EL-125_B.pdf","B","01/03/2026","Plan de câblage"),
      piece("EL-125_C.pdf","B","01/03/2026"),piece("EL-125_B.pdf","B"),
      piece("EL-125_A_RevB.pdf","B","01/03/2026")]) {
      expect(compare(initial,other).map(r=>r.match?.kind)).toEqual(["check","check"]);
    }
  });

  it("retrouve le même nom indexé quand un seul cartouche est lisible, dans les deux sens", () => {
    const marked = piece("Plan_RevA.pdf","A","01/03/2026");
    const scan = piece("Plan_RevB.pdf");
    for (const pair of [[marked,scan],[scan,marked],[marked,piece("Plan.pdf")]]) {
      expect(compare(...pair).map(r=>r.match?.kind)).toEqual(["check","check"]);
    }
  });

  it.each([
    ["Zone Nord.pdf","Zone Sud.pdf"],
    ["Zone A/EL-125_A.pdf","Zone B/EL-125_B.pdf"],
    ["Envoi/scan1.pdf","Mise à jour/final.pdf"],
  ])("exige une vérification pour %s et %s même si les titres sont identiques", (a,b) => {
    const rows = compare(piece(a,"A","02/01/2026"),piece(b,"B","04/03/2026"));
    expect(rows.map(r=>r.match?.kind)).toEqual(["check","check"]);
  });
});
