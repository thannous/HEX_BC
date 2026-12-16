import { describe, expect, it } from "vitest";
import { fixtureAnswer, fixtureItemTable, fixturePoste, fixtureReading } from "./item-table.test-fixtures";
import { compareDimension, sheetDimensions } from "./sheet-dimension";

function length(quantity: number, page: number) {
  const answer = fixtureAnswer("measured", quantity, { quantity: { quantity, unit: "m" } });
  const obs = answer.observations[0];
  Object.assign(obs, { page, unit: "m", row: { ...obs.row!, unit: "m" } });
  return answer;
}

function example() {
  const floor = length(12, 7);
  const ground = length(13, 2);
  const line = fixtureItemTable({
    items: [fixturePoste(1, "Gaine", { expectedUnit: "m", referenceQuantity: 100 })],
    readings: [fixtureReading(1, "plan-rdc", ground), fixtureReading(1, "plan-r1", floor)],
  }).page.lines[0];
  return { line, floor, ground };
}

describe("cote du tronçon sur la feuille", () => {
  it("compare les cotes à chaque contribution brute sans confondre mesure et quantité à retenir", () => {
    const { line } = example();
    line.retained = { source: "entered", quantity: 100, unit: "m", partial: false };
    const sheets = sheetDimensions(line);
    expect(line.observed?.quantity).toBe(25);
    expect(sheets).toHaveLength(2);
    expect(compareDimension(sheets.find(d => d.page === 7)!, 14, "m")).toEqual({
      mesureFeuille: 12, unite: "m", coteLue: 14, uniteLue: "m", ecartCote: 2, constat: "ecart",
    });
    const rdc = sheets.find(d => d.page === 2)!;
    expect(compareDimension(rdc, 13000, "mm")).toMatchObject({ ecartCote: 0, constat: "concordance" });
    expect(compareDimension(rdc, 1299.5, "cm")).toMatchObject({ ecartCote: -0.005, constat: "ecart" });
    expect(compareDimension(rdc, 13, "ml").ecartCote).toBe(0);
    expect(compareDimension(rdc, 0.013, "km").ecartCote).toBe(0);
    expect(compareDimension({ ...rdc, quantity: 8001000, unit: "mm" }, 8.001, "km").ecartCote).toBe(0);
    expect(compareDimension({ ...rdc, quantity: 1, unit: "km" }, 1000000.001, "mm").ecartCote).toBe(0.000000001);
  });

  it("ne répartit pas les cotes entre plusieurs tronçons, même si les deux plans ont le même numéro de page", () => {
    const { line } = example();
    const [a, b] = line.readings.map(r => r.answer!);
    a.observations[0].page = b.observations[0].page;
    expect(sheetDimensions(line)).toHaveLength(2);
    a.observations.push({ ...a.observations[0], role: "candidate" }, { ...a.observations[0], role: "alternative" });
    expect(sheetDimensions(line).map(d => d.answerId)).toEqual([b.answerId]);
    a.observations.splice(1);
    a.observations.push({ ...a.observations[0], row: { ...a.observations[0].row!, isExcluded: true } });
    expect(sheetDimensions(line).map(d => d.answerId)).toEqual([b.answerId]);
    b.observations[0].row!.isExcluded = true;
    expect(sheetDimensions(line)).toEqual([]);
  });

  it("refuse les postes tranchés, partiels, sans écart ou avec des unités incompatibles", () => {
    const { line } = example();
    expect(sheetDimensions({ ...line, decision: "accepted" })).toEqual([]);
    expect(sheetDimensions({ ...line, gap: null })).toEqual([]);
    expect(sheetDimensions({ ...line, gap: { ...line.gap!, requiresReview: false } })).toEqual([]);
    expect(sheetDimensions({ ...line, observed: { ...line.observed!, partial: true } })).toEqual([]);
    expect(sheetDimensions({ ...line, gap: { ...line.gap!, unit: "cm" } })).toEqual([]);
    expect(sheetDimensions({ ...line, reasons: ["unit_conflict"] })).toEqual([]);
    for (const expectedUnit of ["m²", "u", "ft", "m³", null]) expect(sheetDimensions({ ...line, expectedUnit })).toEqual([]);
  });

  it("écarte toute contribution illisible, sans page ou incertaine", () => {
    const { line } = example();
    const [a, b] = line.readings.map(r => r.answer!);
    a.unreadablePages = [a.observations[0].page!];
    b.observations[0].page = null;
    expect(sheetDimensions(line)).toEqual([]);
    a.unreadablePages = [];
    a.outcome = "uncertain";
    expect(sheetDimensions(line)).toEqual([]);
  });
});
