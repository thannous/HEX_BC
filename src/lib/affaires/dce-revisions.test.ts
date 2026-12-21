import { describe, expect, it } from "vitest";
import { pdfHeading } from "./dce-heading";
import { readIssue } from "./dce-plan-stamp";
import { applyRevisionAdvice, conflictingRetention, selectRevision } from "./dce-revision-selection";
import { buildTriage, identify, prioritizeCopies, propose, type Decision } from "./dce-triage";
import { restoreSelection } from "./dce-workspace";

const code = "FR-ABC01-BAT2-L1-ARC-DR-P-81023";
const lots = ["Lot 21 · Plomberie"];
const pdf = (revision: string, date: string, ref = code) => {
  const corner = "Drawing Title:\n" + revision + "\n" + ref + "\n03/01/2025\nWS4";
  return pdfHeading([{ page: 1, regionText: corner, text: corner + "\nREV   DATE   Description\n" + revision + "   " + date + "   Projet",
    textTruncated: false, image: null, imageIssue: null, droppedImages: 0, renderMs: 1, failed: false }], 1)!;
};
const older = pdf("P09", "04/02/2025"), recent = pdf("P10", "15/03/2025");
const source = (name: string, id: number, heading?: typeof recent) => {
  const path = "Lot 21 Plomberie/" + name;
  return { file: { path, size: 23, parts: [String(id).padStart(64,"0")] }, signal: { ...identify(path), heading } };
};
const a = source("initial/" + code + "_P09_Layout.pdf", 1, older);
const b = source("nouvel envoi/" + code + "_Layout.pdf", 2, recent);
function build(...items: ReturnType<typeof source>[]) {
  return buildTriage(items.map(x => x.file), items.map(x => x.signal), lots).rows;
}
function triage(decisions: Decision[], confirmed: number[] = []) {
  return { lots, decisions, confirmed };
}

describe("Indices des plans du DCE", () => {
  it("compare les indices numériques par date de révision, même sur des dépôts séparés et sans suffixe", () => {
    expect(older).toMatchObject({ number: code, revision: "P09", issueDate: "2025-02-04", datedIndex: true });
    const dwg = source(code + "_P08_Layout.dwg", 3);
    const rows = build(b, dwg, a);
    expect(rows.map(r => propose(r,lots)[0])).toEqual(["keep","review","reference"]);
    expect(rows[2].match).toMatchObject({ latest: 0, members: [0,1,2], kind: "previous" });
    expect(rows.map(r => propose(r,["Lot 40"])[0])).toEqual(["reference","reference","reference"]);
  });
  it("réserve le déclassement automatique aux preuves concordantes", () => {
    for (const mismatch of [{ issueDate: undefined },{ issueDate: "2024-01-01" },{ revision: "C10" },
      { phase: "EXE" },{ singleSheet: false },{ revision: "P09" },{ conflict: true },{ datedIndex: false }]) {
      const rows = build(a,source("plan.pdf",2,{ ...recent, ...mismatch }));
      expect(rows.map(r => propose(r,lots)[0])).toEqual(["review","review"]);
    }
    const contradiction = source(code + "_P08_Layout.pdf",3, recent);
    expect(build(a,contradiction)[0].match?.kind).toBe("check");
    expect(readIssue("Date : 01/01/2025", "Zone A 02/02/2026", "A")).toMatchObject({ datedIndex: false });
    expect(readIssue("", "INDICE DATE\nC 31/02/2025", "C").issueDate).toBeUndefined();
    expect(readIssue("", "INDICE DATE\nB 12/04/2025\nB 14/04/2025", "B").issueDate).toBeUndefined();
  });
  it("distingue les périmètres et ne déduit pas une priorité entre émetteurs", () => {
    const ref = code.replace("ARC", "MEC").replace("ABC01","ABC1");
    const same = build(a,source(ref + ".pdf",2,pdf("P01","17/04/2026",ref)));
    expect(same.map(r => r.match?.kind)).toEqual(["check","check"]);
    const other = ref.replace("L1","L3");
    const rows = build(a,source(other + ".pdf",2,pdf("P01","17/04/2026",other)));
    expect(rows.map(r => r.match?.kind)).toEqual(["distinct","distinct"]);
    expect(conflictingRetention(rows, ["keep","review"],["keep","keep"])).toBe(false);
    expect(build(source("A/Plan_RevA.pdf",1),source("B/Plan_RevB.pdf",2))[0].match).toBeUndefined();
    expect(build(source("Plan_RevA.pdf",1),source("Plan_RevB.pdf",2))[0].match?.kind).toBe("check");
  });
  it("contrôle le changement d’émetteur même en présence des anciennes révisions", () => {
    const ref = code.replace("ARC", "MEC");
    const other = source(ref + ".pdf",3,pdf("P01","17/04/2026",ref));
    const rows = build(a,b,other,source(ref + ".dwg",4));
    expect(rows.map(r => propose(r,lots)[0])).toEqual(["review","review","review","review"]);
    expect(rows.every(r => r.match?.members.length === 4)).toBe(true);
    expect(conflictingRetention(rows, ["review","keep","review","review"],["review","keep","keep","review"])).toBe(true);
    const outside = ref.replace("BAT2", "BAT3");
    const separate = source(outside + ".pdf",5,pdf("P01","17/04/2026",outside));
    expect(build(a,b,separate).map(r => r.match?.kind)).toEqual(["previous","current","distinct"]);
    expect(build(separate,b,other,a).map(r => r.match?.kind)).toEqual(["distinct","check","check","check"]);
  });
  it("compare les révisions d’un même bâtiment quand un autre reprend le numéro court", () => {
    const plan = (building: string, id: number, header: typeof recent) =>
      source(building + "/PL123_" + header.revision + ".pdf",id,
        { ...header, number: "PL123", building, level: "RDC", discipline: "Plomberie" });
    const rows = build(plan("A",1,older),plan("B",2,older),plan("A",3,recent));
    expect(rows.map(r => r.match?.kind)).toEqual(["previous","distinct","current"]);
    expect(rows[0].match?.members).toEqual([0,2]);
    expect(rows.map(r => propose(r,lots)[0])).toEqual(["reference","keep","keep"]);
    expect(selectRevision(rows,triage(["review","keep","keep"]),0)?.decisions).toEqual(["keep","keep","reference"]);
  });
  it("ne retire pas le seul plan retenu et ne déplace aucune pièce confirmée", () => {
    const rows = build(a,b);
    const update = (values: Decision[], locked: number[]) =>
      applyRevisionAdvice(rows,triage(values,locked),new Set()).decisions;
    expect(update(["keep","keep"],[])).toEqual(["reference","keep"]);
    expect(update(["keep","keep"],[0])).toEqual(["keep","review"]);
    expect(update(["keep","skip"],[1])).toEqual(["review","skip"]);
    expect(update(["reference","skip"],[1])).toEqual(["review","skip"]);
    expect(applyRevisionAdvice(rows,triage(["keep","keep"]),new Set([0])).decisions).toEqual(["keep","review"]);
    expect(restoreSelection({ id:"d", files:[a.file,b.file], signals:[a.signal,b.signal],
      choice:{ lots, decisions:["keep","keep"], operation:"x",receipt:"r",done:[],finished:true } })?.confirmed).toEqual([]);
  });
  it("redirige les liens sur la copie choisie et protège aussi un choix de groupe", () => {
    const original = build(a,b,source("copie.pdf",1,older));
    const saved = triage(["skip","review","keep"],[2]);
    const rows = prioritizeCopies(original,lots,saved.decisions,new Set(saved.confirmed));
    expect(rows[1].match?.members).toEqual([2,1]);
    expect(rows[2].match?.kind).toBe("previous");
    expect(conflictingRetention(rows,saved.decisions,["skip","keep","keep"])).toBe(true);
    expect(selectRevision(rows,saved,1)).toEqual(triage(["skip","keep","reference"],[1,2]));
    expect(original[0].copy).toBeUndefined();
    expect(saved.decisions).toEqual(["skip","review","keep"]);
  });
});
