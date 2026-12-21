import { expect, it } from "vitest";
import { buildTriage, identify, type Decision } from "@/lib/affaires/dce-triage";
import { studyWorkbook } from "@/lib/affaires/workbook-analysis";
import { adviseReading } from "./dce-study-advice";
import { planReadingOrder } from "./dce-plan-reading";
import { presentRow } from "./dce-presentation";
import { documentNature, principalPieces, type ReadingChoices } from "./dce-principales";

const lots = ["Lot 21 · Plomberie", "Lot 22 · Ventilation"];

it.each([
  ["C.C.T.P. ventilation.docx", "CCTP"],
  ["Heating Particular Specification.pdf", "CCTP"],
  ["Pump Technical Specifications.pdf", "Prescriptions"],
  ["D.P.G.F. lots.xlsx", "DPGF"],
  ["Bill of quantities.pdf", "BOQ"],
  ["BPU.csv", "BPU"],
  ["Détail quantitatif estimatif.xls", "DQE"],
  ["Plan général.dwg", "Plan d’ensemble"],
  ["Plan niveau 1 zone B.pdf", "Plan"],
  ["Synoptique électrique.pdf", "Synoptique"],
  ["Coupe de détail.dwg", "Détail / coupe"],
  ["Annexe.pdf", "Autre"],
])("affiche la nature de %s indépendamment des principales", (path, nature) => {
  const [row] = buildTriage([{ path, size: 12, parts: ["a"] }], [identify(path)]).rows;
  expect(documentNature(presentRow(row, lots))).toBe(nature);
});

it.each(["Lot 22", "Lot 21 Options"])("signale aussi les quantités ambiguës du deuxième onglet %s", second => {
  const path = "Prix BOQ.xlsx";
  const study = studyWorkbook(["Lot 21", second, "Lot 30"].map((name, i) => ({
    name, state: "read", truncated: false, uncached: false,
    rows: [
      { number: 1, cells: { A: "Description", B: "Qty", C: i ? "Quantité entreprise" : "Unité" } },
      { number: 2, cells: { A: "Matériel", B: "2", C: "3" } },
    ],
  })));
  const [row] = buildTriage([{ path, size: 100, parts: ["a"] }], [{ ...identify(path), study }], lots).rows;
  const view = (selected: string[]) => adviseReading([presentRow(row, selected)], [], ["keep"])[0];
  if (second === "Lot 22") {
    expect(view([lots[0]]).advice?.role).toBe("cross_check");
    expect(view([lots[1]]).selectedSheets[0].sheet).toBe(1);
  }
  expect(view(lots).selectedSheets.map(t => t.sheet)).toEqual([0, 1]);
  expect(view(lots).advice?.role).toBe("review");
  const choices: ReadingChoices = { favorites: new Set(), pinned: new Set(), dismissed: new Set(), read: new Set() };
  const main = principalPieces([view(lots)], new Map(), lots, ["keep"], choices);
  expect(main.reasons.get(0)).toBe("Cadre de prix · Onglets « Lot 21 », « " + second + " »");
  expect(main.items).toHaveLength(1);
});

function scenario(names: string[]) {
  const files = names.map((path, i) => ({
    path, size: 15, parts: [(path.includes("Copie") ? 0 : i).toString(16).padStart(64, "0")],
  }));
  const rows = buildTriage(files, files.map(f => identify(f.path))).rows.map(row => presentRow(row, lots));
  const values: Decision[] = files.map(() => "keep");
  const choices: ReadingChoices = { favorites: new Set(), pinned: new Set(), dismissed: new Set(), read: new Set() };
  const propose = () => principalPieces(rows,
    new Map(planReadingOrder(rows, lots, values).map(row => [row.index, row.group])), lots, values, choices);
  return { choices, values, propose };
}

it("inclut toutes les essentielles sans plafond par lot et respecte les retraits manuels", () => {
  const { propose, choices } = scenario(["Lot 21 Plomberie/", "Lot 22 Ventilation/"].flatMap(prefix =>
    [...Array.from({ length: 30 }, (_, i) => "CCTP-zone-" + i + ".pdf"),
      "DPGF.xlsx", "Plan général.pdf", "SLD.pdf", "Notice.pdf"].map(name => prefix + name)));
  const initial = propose().items;
  expect(initial).toHaveLength(66);
  for (const lot of lots) {
    const keys = initial.filter(row => row.lots.includes(lot)).map(row => row.name);
    expect(keys).toHaveLength(33);
    expect(keys).toEqual(expect.arrayContaining(["DPGF.xlsx", "Plan général.pdf", "SLD.pdf"]));
  }
  choices.dismissed.add(initial[0].index);
  expect(propose().items).toHaveLength(65);
  choices.pinned.add(33);
  choices.pinned.add(29);
  expect(propose().items).toHaveLength(66);
  expect(propose().reasons.get(33)).toBe("Ajout manuel");
});

it("reconnaît les prescriptions en anglais et privilégie le schéma du site et du lot", () => {
  const { propose } = scenario([
    ...Array.from({ length: 14 }, (_, i) => "Bâtiment " + i + " schematic.pdf"),
    "SITE-WS SLD.pdf", "Water Services Schematic.pdf", "A-12345-P03-Water Services Particular Specification.pdf",
    "A-Water Services Particular Specification.docx",
  ].map(name => "Lot 21 Plomberie/" + name));
  expect(propose().items.slice(0, 4).map(row => row.index)).toEqual([16, 17, 14, 15]);
  expect(propose().reasons.has(17)).toBe(true);
});

it("laisse les parties du plan dans les retenues, sauf ajout manuel, et conserve les plans complets", () => {
  const { propose, choices } = scenario([
    "Level 02 Water Services Layout Sheet 4 of 8.pdf", "Plan de distribution niveau 02 zone A.pdf",
    "Level 02 Water Services Layout.pdf", "Plan plomberie niveau 01.pdf", "Coupe de détail réseaux.pdf",
  ].map(name => "Lot 21 Plomberie/" + name));
  expect([...propose().reasons.keys()].sort()).toEqual([2, 3]);
  choices.pinned.add(0);
  expect([...propose().reasons.keys()].sort()).toEqual([0, 2, 3]);
});

it("évite les copies, les détails et les indices en concurrence, respecte le tri et les choix explicites", () => {
  const { propose, choices, values } = scenario([
    "CCTP.pdf", "Copie CCTP.pdf", "Plan général.dwg", "Plan général.pdf", "Schéma de détail.pdf",
    "DPGF.xlsx", "BPU.pdf", "DQE.xlsx", "Synoptique_RevA.pdf", "Synoptique_RevB.pdf",
    "Lot 23 Chauffage/CCTP hors lot.pdf", "Matrice des interfaces.xlsx",
  ]);
  values.splice(5, 3, "review", "skip", "reference");
  expect(propose().items.map(row => row.index)).toEqual([0, 11, 3, 2]);
  for (const i of [1, 4, 5, 6, 7, 9]) choices.pinned.add(i);
  expect(propose().items.map(row => row.index)).toEqual([0, 11, 3, 2, 9, 4]);
  values[4] = "reference";
  expect(propose().reasons.has(4)).toBe(false);
  values[4] = "keep";
  expect(propose().reasons.has(4)).toBe(true);
});

it("privilégie un titre précis, garde les noms utiles et rend les repères du cartouche cherchables", () => {
  const files = ["A.pdf", "B.pdf", "CCTP.pdf", "Synoptique.pdf", "Plan général.pdf", "C.pdf", "D.pdf"]
    .map((path, i) => ({ path, size: 12, parts: [String(i).repeat(64)] }));
  const titles = ["Synoptique plomberie", "D.P.G.F.", "Plomberie", "Réseaux sanitaires", "Détail de fixation",
    "Plan de distribution eau froide niveau 02", "B.P.U."];
  const signals = files.map((f, i) => ({ ...identify(f.path), heading: {
    title: titles[i], number: "PLB-10" + i, page: 1, source: "Cartouche" as const,
  } }));
  const rows = buildTriage(files, signals).rows.map(row => presentRow(row, lots));
  const values: Decision[] = rows.map(() => "keep");
  const plans = new Map(planReadingOrder(rows, lots, values).map(row => [row.index, row.group]));
  const choices = { pinned: new Set<number>(), dismissed: new Set<number>(), read: new Set<number>(), favorites: new Set([4]) };
  const ranked = principalPieces(rows, plans, lots, values, choices);
  expect([...ranked.reasons.keys()].sort()).toEqual([0, 1, 2, 3, 5, 6]);
  expect(rows[0].title).toBe("Synoptique plomberie");
  expect(rows[0].search).toContain("plb-100");
  expect(rows[0].search).toContain("a.pdf");
});
