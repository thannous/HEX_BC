import { readFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, expect, it } from "vitest";

import { extractVectorPage, type VectorPageExtraction } from "./extraction";
import { vectorItemRecords, vectorPageRecord } from "./persistence";
import { readVectorPage } from "./pipeline";

let sheet: VectorPageExtraction;
let inlineOnly: VectorPageExtraction;
beforeAll(async () => {
  const file = path.resolve("docs/test-fixtures/takeoff-fictional-plans/raw/d-plan-77.pdf");
  sheet = await extractVectorPage(new Uint8Array(await readFile(file)), 1);
  // Only the location of the note limits the scope in these variants. The original legend declares its whole style outside the project.
  const neutralLegend = new Map([["EF exist.", "EF"], ["Eau froide existante", "Eau froide"]]);
  inlineOnly = { ...sheet, texts: sheet.texts.map((text) => {
    const str = neutralLegend.get(text.str);
    return str ? { ...text, str, width: text.width * str.length / text.str.length } : text;
  }) };
});

function quantities(page: VectorPageExtraction) {
  const records = vectorItemRecords(readVectorPage(page), {level:"R+6",zone:null,source:null});
  return records.filter(({geometry}) => geometry.kind === "network").map(({item, geometry}) => [item.designation, geometry.length_m]);
}

it("leaves all three new networks of d-plan-77 and no 20.8 m of explicitly retained cold water in the stored axes", () => {
  expect(quantities(sheet)).toEqual([["EF cuivre DN 22",43.1],["EU PVC DN 100",35.514],["ECS cuivre DN 16",34.9]]);
});

function withLine(coords: number[], page = inlineOnly): VectorPageExtraction {
  const group = page.groups.findIndex(g => g.color === "#90bbe9" && g.width === 1.1);
  if (group < 0) throw new Error("Missing existing pipe ink in fixture");
  return { ...page, points: new Float32Array([...page.points, ...coords]),
    paths: [...page.paths, { group, start:page.points.length/2, count:coords.length/2, closed:false }] };
}

it("keeps a disconnected unsized pipe of the very same ink when another path is explicitly retained", () => {
  const remote = withLine([100, 490, 100 + 72 / 2.54 * 4, 490]);
  expect(quantities(remote)).toContainEqual(["EF", 4]);
});

it("keeps the existing pipe when two parallel paths could carry its inline note", () => {
  const adjacent = withLine([840,575.43,840,181.42]);
  const record = vectorPageRecord(readVectorPage(adjacent), {level:"R+6",zone:null,source:null});
  expect(record.scope_review_networks).toEqual(["EF"]);
  const unknown = quantities(adjacent).find(([name]) => name === "EF");
  expect(unknown?.[1]).toBeCloseTo(34.7, 2);
});

function withNote(page: VectorPageExtraction, note: string): VectorPageExtraction {
  return { ...page, texts: page.texts.map((text) => text.str === "EF existant conservé" ? { ...text, str: note } : text) };
}

it("keeps an existing pipe that the drawing explicitly asks to replace", () => {
  expect(quantities(withNote(inlineOnly, "EF existant à remplacer"))).toContainEqual(["EF",20.8]);
});

it("leaves a replacement note that conflicts with the explicit legend for review", () => {
  const reading = readVectorPage(withNote(sheet, "EF existant à remplacer"));
  expect(reading.groups.find((group) => group.colors.includes("#90bbe9"))).toMatchObject({ class: null, legendReview: "non_project" });
  expect(reading.networks?.totals.filter((total) => total.network === "EF").map((total) => [total.dn, total.length_m])).toEqual([[22, 43.1]]);
});

it.each(["EF DN 22 existant conservé", "EF existant conservé DN 22"])("honours a retained scope note with its printed diameter: %s", note => {
  expect(quantities(withNote(inlineOnly, note))).toEqual([["EF cuivre DN 22",43.1],["EU PVC DN 100",35.514],["ECS cuivre DN 16",34.9]]);
});
