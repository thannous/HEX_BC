import { expect, it } from "vitest";
import { buildTriage, identify, type Decision } from "@/lib/affaires/dce-triage";
import { planReadingOrder } from "./dce-plan-reading";
import { presentRow } from "./dce-presentation";
import { principalPieces, type ReadingChoices } from "./dce-principales";

const lots = ["Lot 21 · Plomberie", "Lot 22 · Ventilation"];
function scenario(names: string[]) {
  const files = names.map((path, i) => ({
    path, size: 15, parts: [(path.includes("Copie") ? 0 : i).toString(16).padStart(64, "0")],
  }));
  const rows = buildTriage(files, files.map(f => identify(f.path))).rows.map(row => presentRow(row, lots));
  const values: Decision[] = files.map(() => "keep");
  const choices: ReadingChoices = { pinned: new Set(), dismissed: new Set(), read: new Set() };
  const propose = () => principalPieces(rows,
    new Map(planReadingOrder(rows, lots, values).map(row => [row.index, row.group])), lots, values, choices);
  return { choices, values, propose };
}

it("réserve une place aux plans et aux prix par lot, sans remplacer les étoiles retirées", () => {
  const { propose, choices } = scenario(["Lot 21 Plomberie/", "Lot 22 Ventilation/"].flatMap(prefix =>
    [...Array.from({ length: 30 }, (_, i) => "CCTP-zone-" + i + ".pdf"),
      "DPGF.xlsx", "Plan général.pdf", "SLD.pdf", "Notice.pdf"].map(name => prefix + name)));
  const initial = propose().items;
  expect(initial).toHaveLength(20);
  for (const lot of lots) {
    const keys = initial.filter(row => row.lots.includes(lot)).map(row => row.name);
    expect(keys).toHaveLength(10);
    expect(keys).toEqual(expect.arrayContaining(["DPGF.xlsx", "Plan général.pdf", "SLD.pdf"]));
  }
  choices.dismissed.add(initial[0].index);
  expect(propose().items).toHaveLength(19);
  choices.pinned.add(33);
  choices.pinned.add(29);
  expect(propose().items).toHaveLength(21);
  expect(propose().reasons.get(33)).toBe("Ajout manuel");
});

it("reconnaît les prescriptions en anglais et privilégie le schéma du site et du lot", () => {
  const { propose } = scenario([
    ...Array.from({ length: 14 }, (_, i) => "Bâtiment " + i + " schematic.pdf"),
    "SITE-WS SLD.pdf", "Water Services Schematic.pdf", "A-12345-P03-Water Services Particular Specification.pdf",
    "A-Water Services Particular Specification.docx",
  ].map(name => "Lot 21 Plomberie/" + name));
  expect(propose().items.slice(0, 3).map(row => row.index)).toEqual([16, 14, 15]);
  expect(propose().reasons.has(17)).toBe(false);
});

it("évite les copies, les détails et les indices en concurrence, respecte le tri et les choix explicites", () => {
  const { propose, choices, values } = scenario([
    "CCTP.pdf", "Copie CCTP.pdf", "Plan général.dwg", "Plan général.pdf", "Schéma de détail.pdf",
    "DPGF.xlsx", "BPU.pdf", "DQE.xlsx", "Synoptique_RevA.pdf", "Synoptique_RevB.pdf",
    "Lot 23 Chauffage/CCTP hors lot.pdf", "Matrice des interfaces.xlsx",
  ]);
  values.splice(5, 3, "review", "skip", "reference");
  expect(propose().items.map(row => row.index)).toEqual([0, 11, 3]);
  for (const i of [1, 4, 5, 6, 7, 9]) choices.pinned.add(i);
  expect(propose().items.map(row => row.index)).toEqual([0, 11, 3, 9, 4]);
  values[4] = "reference";
  expect(propose().reasons.has(4)).toBe(false);
  values[4] = "keep";
  expect(propose().reasons.has(4)).toBe(true);
});
