import { readFile } from "node:fs/promises";
import { beforeAll, expect, it } from "vitest";
import { calibrationCheckOf, type CalibrationCheckInput } from "./calibration-check";
import { boxContains } from "./geometry";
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

it("keeps a whole-sheet quantity available when its matching detail has an inconsistent dimension", () => {
  const detail = readVectorPage(sheet).scale.zones?.[1].bounds_pt;
  if (!detail) throw new Error("Missing detail frame on d-plan-75");
  const raw = { ...sheet,
    // Keep EU only in the overview, to check that an unrelated family can still be selected.
    paths: sheet.paths.filter(path => sheet.groups[path.group].color !== "#8c5a2e" ||
      !boxContains(detail, { x: sheet.points[path.start * 2], y: sheet.points[path.start * 2 + 1] })),
    texts: sheet.texts.filter(t => t.str !== "EU - PVC DN 40").map(t => ({ ...t,
    str: t.str === "4,00" ? "3,00" : t.str.replace("EF - cuivre DN 16", "EF - cuivre DN 22"),
  })) };
  const preliminary = readVectorPage(raw);
  const background = new Map(preliminary.groups.filter(g => !g.class && !g.candidates.length).map(g => [g.id, "fond" as const]));
  const reading = readVectorPage(raw, { correspondences: background });
  const document = { kind: "job_upload" as const, job_id: "9f000000-0000-4000-8000-000000000001" };
  const fileName = "PF-05.pdf";
  const wholeSheet = { id: "whole-sheet", designation: "EF cuivre DN 22", unit: "ml", quantity: 53.2,
    source_file_name: fileName, source_page: 1, metadata: { source_document: document }, is_excluded: false, exclusion_reason: null };
  const stored = buildTakeoffVectorPersistence([{ document, fileName, page: 1, record: vectorPageRecord(reading, location),
    items: vectorItemRecords(reading, location), error: null, anchors: null }], [wholeSheet], { arrivalPolicy: true });
  expect(stored.items.find(item => item.designation === wholeSheet.designation)).toMatchObject({
    quantity: 45, metadata: { quantity_source: { exploitable: false }, arrival_evidence: false },
  });
  expect(stored.choices.some(choice => choice.id === wholeSheet.id && choice.excluded)).toBe(false);
  expect(stored.items.find(item => item.designation === "EU PVC DN 100")?.metadata.quantity_source).toMatchObject({ exploitable: true });
});

it.each([false, true])("measures eleven pipes in a verified detail with no walls (nested diagram: %s)", nested => {
  const box = readVectorPage(sheet).scale.zones?.[1].bounds_pt;
  const cote = sheet.texts.find(t => t.str === "4,00");
  if (!box || !cote) throw new Error("Missing detail and dimension on d-plan-75");
  const start = (p: VectorPageExtraction["paths"][number], i = 0) =>
    ({ x: sheet.points[(p.start + i) * 2], y: sheet.points[(p.start + i) * 2 + 1] });
  const frame = sheet.paths.find(p => p.count === 5 && Math.abs(start(p).x - box.x0) < 0.2 && Math.abs(start(p).y - box.y1) < 0.2);
  if (!frame) throw new Error("Missing printed frame");
  const paths = sheet.paths.filter(p => p === frame || Array.from({ length: p.count }, (_, i) => start(p, i)).some(point => !boxContains(box, point)));
  const texts = sheet.texts.filter(t => !boxContains(box, t) || t.str.startsWith("DÉTAIL A"));
  const points = Array.from(sheet.points);
  const ink = (group: number, vertices: number[], closed = false) => {
    paths.push({ start: points.length / 2, count: vertices.length / 2, group, closed });
    points.push(...vertices);
  };
  const left = 945, baseline = 657, span = 1000 * 72 / (50 * 25.4);
  ink(frame.group, [left, baseline, left + span, baseline]);
  for (const x of [left, left + span]) ink(frame.group, [x - 3, baseline + 3, x + 3, baseline - 3]);
  texts.push({ ...cote, str: "1,00", x: left + (span - cote.width) / 2, y: baseline - 2 });
  const blue = sheet.groups.findIndex(g => g.color === "#2176d2");
  for (let i = 0; i < 11; i++) ink(blue, [915, 305 + 20 * i, 1115, 305 + 20 * i]);
  if (nested) {
    ink(frame.group, [925, 550, 1015, 550, 1015, 635, 925, 635, 925, 550], true);
    ink(sheet.groups.findIndex(g => g.color === "#d93a2b"), [934, 594, 1000, 594]);
  }
  const reading = readVectorPage({ ...sheet, paths, texts, points: new Float32Array(points) });
  expect(reading.scale.zones?.[1].status).toBe("verified");
  const runs = reading.networks?.runs.filter(run => run.scale_zone === 1) ?? [];
  expect(runs.filter(run => run.network === "EF")).toHaveLength(11);
  expect(reading.networks?.totals.find(t => t.scale_zone === 1 && t.network === "EF")?.length_m).toBe(38.806);
  expect(runs.some(run => run.network === "ECS")).toBe(false);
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

it("uses the reviewed frames only and rejects crossings and unretained duplicate details", () => {
  const box = readVectorPage(sheet).scale.zones?.[1].bounds_pt;
  if (!box) throw new Error("Missing detail");
  const zones = [
    { ratio: 100, include: true, bounds: { x0: 0, x1: box.x0 - 1, y0: 0, y1: sheet.height },
      reference: { from: { x: 100, y: 100 }, to: { x: 280, y: 100 }, metres: 6.35 } },
    { ratio: 50, include: true, bounds: box,
      reference: { from: { x: box.x0 + 5, y: box.y0 + 5 }, to: { x: box.x0 + 185, y: box.y0 + 5 }, metres: 3.175 } },
  ];
  const options = { sheet: { page: 1, width: sheet.width, height: sheet.height, zones }, calibration };
  const group = sheet.groups.findIndex(g => g.color === "#2176d2");
  const raw = { ...sheet, paths: [...sheet.paths, { group, start: sheet.points.length / 2, count: 2, closed: false }],
    points: new Float32Array([...sheet.points, 850, 440, 960, 440]) };
  const reading = readVectorPage(raw, options);
  expect(vectorPageRecord(reading, location).scale).toMatchObject({ status: "zoned", denominator: null, calibration: null, crossings: { paths: 1 } });
  const lengths = () => vectorItemRecords(readVectorPage(raw, options), location).map(row => row.geometry.length_m).sort();
  expect(lengths()).toEqual([45, 36.2, 43.614, 8.2, 6.55, 9.65].sort());
  zones[1].include = false;
  expect(lengths()).toEqual([45, 36.2, 43.614].sort());
  const background = new Map(reading.groups.filter(g => !g.class && !g.candidates.length).map(g => [g.id, "fond" as const]));
  // An unrelated style confined to the discarded detail must not disqualify the main measurement.
  const withUnknown = (x: number) => readVectorPage({ ...sheet,
    groups: [...sheet.groups, { layer: null, color: "#bc791f", width: 1.15, dash: null }],
    paths: [...sheet.paths, { group: sheet.groups.length, start: sheet.points.length / 2, count: 2, closed: false }],
    points: new Float32Array([...sheet.points, x, box.y0 + 25, x + 180, box.y0 + 25]) },
  { ...options, correspondences: background });
  expect(withUnknown(100).counts.to_review).toBeGreaterThan(0);
  const retained = withUnknown(box.x0 + 5);
  expect(retained.counts.to_review).toBe(0);
  const record = vectorPageRecord(retained, location);
  expect(record.scale.zones?.[2].unmeasured_networks).toBeUndefined();
  const stored = buildTakeoffVectorPersistence([{ document: { kind: "job_upload", job_id: "9f000000-0000-4000-8000-000000000001" },
    fileName: "PF-05.pdf", page: 1, record, items: vectorItemRecords(retained, location), error: null, anchors: null }], [], { arrivalPolicy: true });
  expect(stored.items.find(item => item.designation.startsWith("EF "))).toMatchObject({
    quantity: 45, metadata: { quantity_source: { exploitable: true } },
  });
  options.sheet.width += 10;
  expect(lengths()).toEqual([]);
});
