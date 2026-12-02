import { readFile } from "node:fs/promises";
import { beforeAll, expect, it } from "vitest";
import { calibrationCheckOf, type CalibrationCheckInput } from "./calibration-check";
import { extractVectorPage, type VectorPageExtraction } from "./extraction";
import { vectorItemRecords, vectorPageRecord } from "./persistence";
import { readVectorPage } from "./pipeline";
import { buildTakeoffVectorPersistence } from "./worker-persistence-server";

let sheet: VectorPageExtraction;
beforeAll(async () => {
  const bytes = await readFile("docs/test-fixtures/takeoff-fictional-plans/raw/d-plan-75.pdf");
  sheet = await extractVectorPage(bytes, 1);
});
const calibration = { page: 1, denominator: 100, source: "Cote de préparation fictive", span_pt: 150 };
const location = { level: null, zone: null, source: null } as const;

it("keeps a detail at its own scale even when preparation supplied a 1/100 ruler", () => {
  const reading = readVectorPage(sheet, { calibration });
  const pipe = vectorItemRecords(reading, location).find(row => row.geometry.dn === 40);
  expect(pipe?.geometry.length_m).toBe(9.65);
  expect(pipe?.item.evidence).toContain("1/50");
  expect(vectorPageRecord(reading, location).scale.calibration?.denominator).toBe(100);
});

it("refuses two printed scales when the path around the detail is a bow tie, including with a manual ruler", () => {
  // The detail frame starts at 314 mm, 50 mm from the bottom. Keep all four vertices, but cross its sides.
  const path = sheet.paths.find(path => path.count === 5 && Math.abs(sheet.points[2 * path.start] * 25.4 / 72 - 314) < 0.1);
  if (!path) throw new Error("Missing detail frame in d-plan-75");
  const points = sheet.points.slice();
  const a = 2 * (path.start + 1), b = a + 2;
  for (const shift of [0, 1]) [points[a + shift], points[b + shift]] = [points[b + shift], points[a + shift]];
  for (const manual of [undefined, calibration]) {
    const reading = readVectorPage({ ...sheet, points }, { calibration: manual });
    expect(reading.scale.reason).toBe("ambiguous_scale");
    expect(vectorItemRecords(reading, location)).toEqual([]);
  }
});

it("withholds only the detail when its independent dimension disagrees", () => {
  const texts = sheet.texts.map(t => t.str === "4,00" ? { ...t, str: "3,00" } : t);
  const reading = readVectorPage({ ...sheet, texts });
  expect(vectorItemRecords(reading, location).map(row => row.geometry.length_m).sort()).toEqual([36.2, 43.614, 45]);
  expect(vectorPageRecord(reading, location).scale.zones?.[1]).toMatchObject({
    status: "dimension_mismatch", cotes: [{ value_m: 3, measured_m: 4, consistent: false }],
  });
});

it("withholds metres when two explicit scales cannot be assigned to views, even with a preparation ruler", () => {
  const texts = sheet.texts.map(t => t.str.includes("DÉTAIL A") ? { ...t, str: t.str.replace("DÉTAIL A", "VUE A") } : t);
  const reading = readVectorPage({ ...sheet, texts }, { calibration });
  expect(reading.scale.reason).toBe("ambiguous_scale");
  expect(vectorItemRecords(reading, location)).toEqual([]);
});

it("refuses a second dimension when its check rectangle spans an independently scaled detail", () => {
  const zones = [{ bounds_pt: null }, { bounds_pt: { x0: 100, y0: 100, x1: 200, y1: 200 } }];
  const input: CalibrationCheckInput = { calibration_line: [{ x: 20, y: 120 }, { x: 70, y: 120 }],
    check_line: [{ x: 110, y: 140 }, { x: 160, y: 140 }], zone: [{ x: 10, y: 110 }, { x: 190, y: 150 }],
    expected: "4,00", unit: "m" };
  expect(calibrationCheckOf(input, { size: [400, 400], denominator: 100, zoneRequired: true, zones })).toEqual({
    error: "Délimitez une seule échelle pour contrôler les deux cotes. La zone traverse le cadre d’un détail.",
  });
});

it("identifies both networks of a crossing whose ink is shared by the EF and ECS legend", () => {
  const groups = sheet.groups.map(g => g.color === "#d93a2b" ? { ...g, color: "#2176d2" } : g);
  const blue = groups.findIndex(g => g.color === "#2176d2");
  const piece = { group: blue, start: sheet.points.length / 2, count: 2, closed: false };
  const raw = { ...sheet, groups, paths: [...sheet.paths, piece], points: new Float32Array([...sheet.points, 850, 440, 1170, 440]) };
  const reading = readVectorPage(raw);
  expect(reading.scale.crossings?.paths).toBe(1);
  expect(reading.scale.crossings?.networks.toSorted()).toEqual(["ECS", "EF"]);
});

it("keeps the affected EF totals for review when a printed polyline crosses the detail then turns back outside", () => {
  const blue = sheet.groups.findIndex(group => group.color.toLowerCase() === "#2176d2");
  expect(blue).toBeGreaterThanOrEqual(0);
  const added = [840, 500, 930, 500, 850, 495, 820, 490];
  const raw = { ...sheet, paths: [...sheet.paths, { group: blue, start: sheet.points.length / 2, count: 4, closed: false }],
    points: new Float32Array([...sheet.points, ...added]) };
  const preliminary = readVectorPage(raw);
  const background = new Map(preliminary.groups.filter(g => !g.class && !g.candidates.length).map(g => [g.id,"fond" as const]));
  const reading = readVectorPage(raw, { correspondences: background });
  const record = vectorPageRecord(reading, location);
  expect(record.scale.crossings).toMatchObject({ paths: 1, networks: ["EF"] });
  expect(record.scale.crossings?.segments_pt).toHaveLength(3);
  const items = vectorItemRecords(reading, location);
  const stored = buildTakeoffVectorPersistence([{ document: { kind: "job_upload", job_id: "9f000000-0000-4000-8000-000000000001" },
    fileName: "PF-05.pdf", page: 1, record, items, error: null, anchors: null }], [], { arrivalPolicy: true });
  const ef = stored.items.filter(item => item.designation.startsWith("EF "));
  expect(ef.map(item => item.quantity).sort((a,b) => a-b)).toEqual([8.2, 45]);
  for (const item of ef) expect(item.metadata).toMatchObject({ quantity_source: { exploitable: false }, arrival_evidence: false });
});
