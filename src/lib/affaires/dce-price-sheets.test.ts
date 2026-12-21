import { expect, it } from "vitest";
import { applyTriageAdvice } from "./dce-selection";
import { buildTriage, identify, propose } from "./dce-triage";
import { studyWorkbook } from "./workbook-analysis";
import type { SampleSheet } from "./dce-workbook";

const lots = ["Lot 12A · Électricité"];
function tab(name: string, value = "Postes", state: SampleSheet["state"] = "read"): SampleSheet {
  return { name, state, truncated: false, uncached: false,
    rows: value ? [{ number: 7, cells: { D: value } }] : [] };
}
function ledger(path: string, sheet: SampleSheet, mode: "active" | "receipt" = "active") {
  const study = studyWorkbook([tab("Lot 12"), tab("Lot 30"), sheet]);
  const signal = { ...identify(path), study };
  return buildTriage([{ path, size: 12, parts: ["a"] }], [signal], lots, mode).rows[0];
}

it.each(["DPGF.xlsx", "Offre-BOQ.xlsx", "D.Q.E.xls", "BPU.xlsx", "Bill of Quantities.xlsx", "TCE/BOQ.xlsx", "DPGF TCE.xlsx"])(
  "propose %s pour le seul onglet dédié au lot retenu, même si la source cite une cellule",
  path => {
    const row = ledger(path, tab("Lot_12a", "Lot 12a Électricité"));
    expect(row.priceSheets.at(-1)).toEqual({ name: "Lot_12a", sheet: 2, lot: lots[0] });
    expect(propose(row, lots)).toEqual(["keep", "Cadre de prix · Onglet « Lot_12a »", "Pièces des lots sélectionnés"]);
    expect(propose(row, ["Électricité"])[0]).toBe("review");
    expect(propose(row, ["Lot 120"])[0]).toBe("review");
  },
);

it("distingue la citation du récapitulatif de l’onglet dédié et accepte les anciens relevés", () => {
  const path = "Cadre.xlsx";
  const study = studyWorkbook([tab("Garde", "Lot 12A Électricité"), tab("Lot 30"), tab("Lot 12A")]);
  const signal = { ...identify(path), study, heading: { title: "D.P.G.F.", source: "Feuille" as const } };
  const row = () => buildTriage([{ path, size: 12, parts: ["a"] }], [signal], lots).rows[0];
  const citation = study.lots[0];
  expect(citation.source).toBe("Garde · D7");
  expect(row().priceSheets.find(t => t.lot === lots[0])).toMatchObject({ name: "Lot 12A", sheet: 2 });
  delete citation.tabs;
  expect(propose(row(), lots)[0]).toBe("review");
  citation.source = "Lot 12A · D7";
  citation.sheet = 2;
  expect(propose(row(), lots)[0]).toBe("keep");
});

it("ne déduit aucune affectation d’une citation, d’un onglet masqué, vide, partagé ou d’un autre type de pièce", () => {
  for (const sheet of [
    tab("Autre", "Lot 12A"), tab("Lot 12A", "Postes", "hidden"), tab("Lot 12A", ""),
    tab("Lot 12A et Lot 30"), tab("Lot 12A + 30"), tab("Hors lot 12A"),
    tab("Lot 12A à 30"), tab("DPGF hors lot 12A"), tab("Lot 12A-30"),
    tab("Lot 30", "Lot 12A Électricité"),
  ]) {
    expect(propose(ledger("DPGF.xlsx", sheet), lots)[0]).toBe("review");
  }
  const sheet = tab("Lot 12a");
  for (const path of ["DPGF/Planning.xlsx", "Registre.xlsx", "Additif BOQ.xlsx", "TCE/Additif BOQ.xlsx"]) {
    expect(propose(ledger(path, sheet), lots)[0]).toBe("review");
  }
  const row = ledger("BOQ.xlsx", sheet);
  expect(propose(ledger("BOQ.xlsm", sheet), lots)[0]).toBe("reference");
  expect(propose({ ...row, revision: true }, lots)[0]).toBe("review");
  expect(propose({ ...row, copy: 0 }, lots)[0]).toBe("skip");
});

it("actualise une proposition existante sans valider le classeur ni modifier les décisions protégées", () => {
  const row = ledger("BOQ.xlsx", tab("Lot 12A"));
  const old = { lots, decisions: ["review" as const], confirmed: [] };
  const draft = applyTriageAdvice([row], old, new Set());
  expect(draft).toEqual({ ...old, decisions: ["keep"] });
  expect(old.decisions).toEqual(["review"]);
  expect(applyTriageAdvice([row], old, new Set([0]))).toBe(old);
  for (const decision of ["skip", "reference", "review"] as const) {
    const manual = { lots, decisions: [decision], confirmed: [0] };
    expect(applyTriageAdvice([row], manual, new Set())).toBe(manual);
  }
  expect(propose(ledger("BOQ.xlsx", tab("Lot 12A"), "receipt"), lots)[0]).toBe("review");
});
