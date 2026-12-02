import { readFile } from "node:fs/promises";
import path from "node:path";
import { beforeAll, expect, it } from "vitest";

import { extractVectorPage, type VectorPageExtraction } from "./extraction";
import { vectorItemRecords, vectorPageRecord } from "./persistence";
import { readVectorPage } from "./pipeline";

let sheet: VectorPageExtraction;
beforeAll(async () => {
  const file = path.resolve("docs/test-fixtures/takeoff-fictional-plans/raw/d-plan-77.pdf");
  sheet = await extractVectorPage(new Uint8Array(await readFile(file)), 1);
});

function quantities(page: VectorPageExtraction) {
  const records = vectorItemRecords(readVectorPage(page), {level:"R+6",zone:null,source:null});
  return records.filter(({geometry}) => geometry.kind === "network").map(({item, geometry}) => [item.designation, geometry.length_m]);
}

it("leaves all three new networks of d-plan-77 and no 20.8 m of explicitly retained cold water in the stored axes", () => {
  expect(quantities(sheet)).toEqual([["EF cuivre DN 22",43.1],["EU PVC DN 100",35.514],["ECS cuivre DN 16",34.9]]);
});

function withLine(coords: number[], page = sheet): VectorPageExtraction {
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

it("keeps an existing pipe that the drawing explicitly asks to replace", () => {
  const replaced = { ...sheet, texts:sheet.texts.map(t => t.str === "EF existant conservé" ? {...t, str:"EF existant à remplacer"} : t) };
  expect(quantities(replaced)).toContainEqual(["EF",20.8]);
});

it.each(["EF DN 22 existant conservé", "EF existant conservé DN 22"])("honours a retained scope note with its printed diameter: %s", note => {
  const sized = { ...sheet, texts: sheet.texts.map(t => t.str === "EF existant conservé" ? { ...t, str: note } : t) };
  expect(quantities(sized)).toEqual([["EF cuivre DN 22",43.1],["EU PVC DN 100",35.514],["ECS cuivre DN 16",34.9]]);
});
