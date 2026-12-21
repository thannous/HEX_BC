import { expect, it } from "vitest";
import { buildTriage, identify, type Decision } from "@/lib/affaires/dce-triage";
import { presentRow } from "./dce-presentation";
import { formatLines, formatLinks } from "./dce-format-links";

function files(...paths: string[]) {
  const sources = paths.map((path, i) => ({ path, size: 12, parts: [String(i).repeat(64)] }));
  return buildTriage(sources, paths.map(path => identify(path))).rows.map(row => presentRow(row, ["Lot 17"]));
}

it("rapproche les formats même sous deux dossiers frères et garde l’indice complet", () => {
  const inventory = files("Ventilation/DWG/Réseau_RevB.dwg", "Ventilation/PDF/RESEAU-RevB.pdf");
  const links = formatLinks(inventory);
  expect(links).toEqual([{ pdf: 1, source: 0, index: "B", uncertain: false }]);
  const lines = formatLines(inventory, links, ["keep", "keep"]);
  expect(lines).toHaveLength(1);
  expect(lines[0].primary).toBe(inventory[1]);
  expect(lines[0].other).toBe(inventory[0]);
});

it.each([
  ["CCTP.docx", "CCTP.pdf"],
  ["Cahier des charges - source.doc", "Cahier des charges - impression.pdf"],
  ["Projet Ventilation - source.pdf", "Projet Ventilation - version imprimée.pdf"],
  ["BPU.xlsx", "BPU - print.pdf"],
  ["Lot 17/Projet technique - Cahier des clauses techniques.docx",
    "Lot 17/Projet technique - 1018-P03-Cahier des clauses techniques.pdf"],
])("présente un lien à vérifier pour %s et %s sans preuve d’indice commune", (source, print) => {
  expect(formatLinks(files(source, print))).toMatchObject([{ source: 0, pdf: 1, uncertain: true }]);
});

it.each([
  ["Plan_RevB.pdf", "Plan_RevC.dwg"],
  ["Zone 1/Plan.pdf", "Zone 2/Plan.dwg"],
  ["Plan niveau -1.pdf", "Plan niveau 1.dwg"],
  ["Plan_R-1_RevB.pdf", "Plan_R_1_RevB.dwg"],
  ["CCTP_2025-01-03.pdf", "CCTP_2025-02-03.docx"],
  ["CCTP_RevA.pdf", "CCTP_RevB.docx"],
  ["Source.pdf", "Source.pdf"],
  ["Bâtiment A/Plans/Etage 1/Lot 17/CCTP.pdf", "Bâtiment B/Plans/Etage 1/Lot 17/CCTP.docx"],
  ["Zone A/Plans/Niveau 0/Lot 17/Plan général de ventilation_RevB.pdf",
    "Zone A bis/Plans/Niveau 0/Lot 17/Plan général de ventilation_RevB.dwg"],
  ["Livraison/Plans/Niveau 0/Lot 17/Plan général de ventilation_RevB.pdf",
    "Livraison Zone A/Plans/Niveau 0/Lot 17/Plan général de ventilation_RevB.dwg"],
])("laisse à part %s et %s", (a, b) => expect(formatLinks(files(a,b))).toEqual([]));

it("distingue deux couples de même nom par zone et accepte un emballage d’import", () => {
  const rows = files("Zone 1/Plan_RevB.pdf", "Zone 2/Plan_RevB.dwg", "Zone 2/Plan_RevB.pdf", "Zone 1/Plan_RevB.dwg");
  expect(formatLinks(rows)).toMatchObject([{ pdf: 2, source: 1 }, { pdf: 0, source: 3 }]);
  const path = "/Plans/Niveau 0/Lot 17/Plan général de ventilation_RevB";
  expect(formatLinks(files("Livraison" + path + ".pdf", "Livraison Projet" + path + ".dwg"))).toHaveLength(1);
});

it("distingue les conflits d’indices, les décisions et les résultats de recherche", () => {
  const rows = files("Schéma P01.pdf", "Schéma P01.dwg");
  const links = formatLinks(rows);
  expect(links).toHaveLength(1);
  const values: Decision[] = ["keep", "keep"];
  expect(formatLines([rows[1]], links, values)).toEqual([{ primary: rows[1] }]);
  expect(formatLines(rows, links, ["keep", "reference"])).toHaveLength(2);
  expect(formatLines(rows, links, ["review", "review"])).toHaveLength(2);
  rows[0].heading = { source: "Cartouche", revision: "P02" };
  expect(formatLinks(rows)).toEqual([]);
  rows[0].heading = { source: "Cartouche", revision: "P01", level: "0" };
  rows[1].heading = { source: "En-tête", level: "1" };
  expect(formatLinks(rows)).toEqual([]);
  rows[1].heading = undefined;
  rows[0].revision = true;
  expect(formatLinks(rows)).toEqual([]);
});

it("ne choisit pas entre deux sources et ne rapproche pas les doublons exacts", () => {
  const rows = files("Plan.pdf", "Plan.dwg", "DWG/Plan.dwg");
  expect(formatLinks(rows)).toEqual([]);
  rows[2].copy = 1;
  expect(formatLinks(rows)).toMatchObject([{ pdf: 0, source: 1 }]);
  rows[1].copy = 0;
  expect(formatLinks(rows)).toEqual([]);
});
