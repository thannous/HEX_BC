import { afterEach, expect, it, vi } from "vitest";
import { detectPassages } from "./detect-passages";
import type { VectorPageExtraction } from "../vectors/extraction";
import type { Riser } from "../vectors/tubes/risers";

// The circles themselves are read in read-tubes.test.ts, on pages drawn at their true width.
const page = vi.hoisted(() => ({ risers: [] as Riser[] }));
vi.mock("../vectors/pipeline", () => ({ readPageRisers: () => page.risers }));
afterEach(() => {
  page.risers = [];
});

const frame = { a: 1, b: 0, tx: 10, ty: 20 };
function sheet(paths: number[][], label = "", x = 117, y = 116, color = "#000000"): VectorPageExtraction {
  let start = 0;
  return {
    page: 1,
    pages: 1,
    width: 400,
    height: 300,
    userUnit: 1,
    rotate: 0,
    layers: [],
    groups: [{ color, layer: null, width: 0.4, dash: null }],
    paths: paths.map((p) => {
      const path = { group: 0, start, count: p.length / 2, closed: false };
      start += path.count;
      return path;
    }),
    points: new Float32Array(paths.flat()),
    texts: label ? [{ str: label, x, y, width: label.length * 3, height: 6, angle: 0 }] : [],
    counts: {
      operators: paths.length,
      strokePaths: paths.length,
      fillPaths: 0,
      clipPaths: 0,
      images: 0,
      imageCoverage: 0,
    },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 },
    memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
}
const arrow = [
  [100, 100, 114, 114],
  [105, 101, 100, 100, 101, 105],
];
it.each([
  ["EU.3 PVC Ø100", "EU", "3", "Ø100"],
  ["CS B1", "CS", "B1", null],
  ["VP2", "VP", "2", null],
  ["EV", "EV", null, null],
  ["EP DN 80", "EP", null, "DN 80"],
  ["CS.AB1", "CS", "AB1", null],
  ["EU.A1B2", "EU", "A1B2", null],
  ["EU.123456", "EU", "123456", null],
  ["EU.A", "EU", "A", null],
  ["EU PVC", "EU", null, null],
  ["EU-EV", "EU", null, null],
])("lit %s sur une flèche même magenta", (label, nature, number, diameter) => {
  expect(detectPassages(sheet(arrow, label!, 117, 116, "#ff00ff"), frame)).toMatchObject([
    {
      kind: "arrow",
      nature,
      number,
      diameter,
      point: { x: 100, y: 100 },
      framePoint: { x: 110, y: 120 },
    },
  ]);
});
it("conserve un symbole sans libellé et distingue une conduite qui croise la flèche", () => {
  expect(detectPassages(sheet(arrow), frame)[0]).toMatchObject({
    nature: "?",
    warning: "Sans libellé",
  });
  expect(detectPassages(sheet([...arrow, [55, 100, 155, 100]], "EU Ø100", 101, 102), frame)[0]).toMatchObject({
    nature: "?",
    warning: "Libellé possible de conduite horizontale",
  });
});
it("signale un libellé du côté de la pointe et montre son autre extrémité", () => {
  expect(detectPassages(sheet(arrow, "EV", 90, 100), frame)[0]).toMatchObject({
    nature: "EV",
    warning: "Sens de la flèche à vérifier",
    point: { x: 114, y: 114 },
  });
});
it("un cercle fermé et deux diamètres forment un passage sans flèche", () => {
  const ring = Array.from({ length: 25 }, (_, i) => [
    120 + 2 * Math.cos((i * Math.PI) / 12),
    120 + 2 * Math.sin((i * Math.PI) / 12),
  ]).flat();
  expect(detectPassages(sheet([ring, [116, 120, 124, 120], [120, 116, 120, 124]]), frame)).toMatchObject([
    { kind: "ring", nature: "?", point: { x: 120, y: 120 } },
  ]);
});

it("reconnaît la pointe triangulaire quand la tige s’arrête au milieu de sa base", () => {
  const pdf = sheet(
    [
      [100, 100, 106, 102, 102, 106, 100, 100],
      [104, 104, 144, 144],
    ],
    "EU.7",
    146,
    144,
  );
  pdf.paths[0].closed = true;
  pdf.texts[0].angle = Math.PI / 4;
  expect(detectPassages(pdf, frame)).toMatchObject([{ nature: "EU", number: "7", point: { x: 100, y: 100 } }]);
});

it("lit un libellé sur deux lignes comme un seul libellé", () => {
  const pdf = sheet(arrow, "EU.3", 117, 116);
  pdf.texts.push({ str: "PVC Ø100", x: 117, y: 123, width: 24, height: 6, angle: 0 });
  expect(detectPassages(pdf, frame)).toMatchObject([
    { nature: "EU", number: "3", material: "PVC", diameter: "Ø100", warning: null },
  ]);
});

it("lit un code réseau métier et les extensions alphanumériques de la rubrique", () => {
  expect(detectPassages(sheet(arrow, "RECS.2"), frame)[0]).toMatchObject({ nature: "RECS", number: "2" });
  expect(detectPassages(sheet(arrow, "NX5.3"), frame, ["NX5"])[0]).toMatchObject({ nature: "NX5", number: "3" });
});

it("propose les cercles étiquetés de la feuille à la place de ses symboles sans numéro", () => {
  const riser = { x: 200, y: 80, fluid: "EU/EV", network: "EUV", dn: 100, notation: "DN", material: "fonte", outer: 110, up: true, down: false } as const;
  page.risers = [riser, { ...riser, x: 240, up: false }];
  const passages = detectPassages(sheet(arrow, "EU Ø100"), frame);
  expect(passages).toEqual([
    {
      kind: "circle", up: true, down: false, point: { x: 200, y: 80 }, framePoint: { x: 210, y: 100 },
      label: null, nature: "EUEV", number: null, diameter: "DN 100", material: "FONTE", warning: null,
    },
  ]);
  expect(detectPassages(sheet(arrow, "EU.3 PVC Ø100"), frame)).toMatchObject([{ kind: "circle" }, { kind: "arrow", number: "3" }]);
  page.risers = [{ ...riser, x: 105, y: 105 }];
  expect(detectPassages(sheet(arrow, "EU.3 PVC Ø100"), frame)).toMatchObject([{ kind: "circle" }]);
  page.risers = [{ ...riser, up: false }];
  expect(detectPassages(sheet(arrow, "EU.3 PVC Ø100"), frame)).toMatchObject([{ kind: "arrow" }]);
});
