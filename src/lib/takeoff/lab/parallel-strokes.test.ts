import { describe, expect, it } from "vitest";
import type { VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { MM_PER_POINT } from "@/lib/takeoff/vectors/geometry";
import { buildPageModel } from "@/lib/takeoff/vectors/page-model";
import { pairedStrokeHints } from "./parallel-strokes";

function drawing() {
  const page: VectorPageExtraction = {
    page: 1, pages: 1, width: 800, height: 600, userUnit: 1, rotate: 0, layers: [],
    groups: [{ layer: null, color: "#1177cc", width: 0.5, dash: null }],
    paths: [], points: new Float32Array(),
    texts: [
      { str: "Échelle 1/50", x: 650, y: 580, height: 8, width: 60, angle: 0 },
      { str: "EU - PVC DN 50", x: 180, y: 95, height: 8, width: 68, angle: 0 },
    ],
    counts: { operators: 0, strokePaths: 0, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
  function add(x0: number, x1: number, y: number) {
    page.paths.push({ group: 0, start: page.points.length / 2, count: 2, closed: false });
    page.points = new Float32Array([...page.points, x0, y, x1, y]);
  }
  for (const y of [100, 175]) {
    add(100, 300, y);
    add(300, 100, y + 1 / MM_PER_POINT);
  }
  return { page, add, hints: () => pairedStrokeHints(buildPageModel(page), []) };
}

function route(diameter = 50, label = "EU - PVC DN 50") {
  const { page, hints } = drawing();
  page.paths = [];
  page.points = new Float32Array();
  page.groups.push({ ...page.groups[0], width: 0.6 });
  page.texts[1] = { ...page.texts[1], str: label, x: 45 };
  const half = diameter / (100 * MM_PER_POINT);
  function stroke(x0: number, y0: number, x1: number, y1: number, group = 0) {
    page.paths.push({ group, start: page.points.length / 2, count: 2, closed: false });
    page.points = new Float32Array([...page.points, x0, y0, x1, y1]);
  }
  function tube(x0: number, y0: number, x1: number, y1: number, group = 0, radius = half) {
    const h = Math.hypot(x1 - x0, y1 - y0);
    const dx = (y1 - y0) * radius / h, dy = (x0 - x1) * radius / h;
    stroke(x0 + dx, y0 + dy, x1 + dx, y1 + dy, group);
    stroke(x1 - dx, y1 - dy, x0 - dx, y0 - dy, group);
  }
  tube(20, 100, 300, 100);
  return { page, hints, half, tube, stroke };
}

describe("paper stroke hints", () => {
  it("counts a redrawn pair only once and keeps only paper units and the nearby size", () => {
    const { hints, add } = drawing();
    add(300, 100, 100);
    expect(hints()).toEqual([{ color: "#1177cc", nearby_size: "DN 50", pairs: 2, paper_mm: 141.11, x_pct: 25, y_pct: 16.9 }]);
  });

  it("preserves printed sizes and measures proximity to the same axis in either drawing order", () => {
    const { hints, page } = drawing();
    page.texts[1].str = "EU - PVC Ø 50";
    expect(hints()).toMatchObject([{ nearby_size: "Ø 50" }]);
    page.texts[1].y = 40;
    const before = hints();
    page.paths.reverse();
    expect(hints()).toEqual(before);
    page.texts[1].y = 95;
    page.texts.push({ ...page.texts[1], str: "EU - PVC DN 50", y: 120 });
    expect(hints()).toEqual([]);
  });

  it("keeps a raster page unmeasured, but can signal separate strokes on a drawing over an image", () => {
    const { page, hints } = drawing();
    page.counts.imageCoverage = 1;
    expect(hints()).toEqual([]);
    for (let i = 0; i < 40; i++) page.texts.push({
      str: "Bureau", x: i % 2 ? 200 : 550, y: 125 + 10 * i, width: 28, height: 6, angle: 0,
    });
    expect(hints()).toMatchObject([{ pairs: 2, nearby_size: "DN 50" }]);
  });

  it("excludes legend crossings and rejects lonely strokes, ambiguous neighbours and remote marks", () => {
    const { page, hints, add } = drawing();
    expect(pairedStrokeHints(buildPageModel(page), [{ x0: 140, y0: 90, x1: 170, y1: 110 }])).toEqual([]);
    page.texts[1].y = 540;
    expect(hints()).toEqual([]);
    page.texts[1].y = 95;
    add(100, 300, 101);
    expect(hints()).toEqual([]);
  });

  it("does not use a hidden layer, a different diameter, or multiple scales", () => {
    const { page, hints } = drawing();
    page.layers.push({ id: "invisible", name: "calque", visible: false });
    expect(hints()).toEqual([]);
    page.layers = [];
    page.texts[1].str = "EU - PVC DN 40";
    expect(hints()).toEqual([]);
    page.texts[1].str = "EU - PVC DN 50";
    page.texts.push({ ...page.texts[0], str: "Échelle 1/100", x: 15 });
    expect(hints()).toEqual([]);
  });

  it("uses only visible text centres for sizes and scale, after checking the raw text budget", () => {
    const { hints, tube, page } = route();
    for (let i = 1; i < page.points.length; i += 2) page.points[i] -= 90;
    tube(300, 10, 550, 10);
    page.texts[1].y = -1;
    expect(hints()).toEqual([]);
    page.texts[1].y = 2; // The baseline is on the page, the centre is still outside.
    expect(hints()).toEqual([]);
    page.texts[1].y = 8;
    expect(hints()).toMatchObject([{ pairs: 2, linked_pairs: 1 }]);
    page.texts[0].x = 780;
    expect(hints()).toEqual([]);
    for (let i = 0; i < 30_000; i++) page.texts.push(page.texts[0]);
    expect(hints()).toBeNull();
  });

  it("links only the next unmarked pair, in either extraction order, without measuring the joint", () => {
    const { hints, tube, page } = route();
    tube(481, 100, 301, 100);
    tube(481, 100, 481, 300);
    const before = hints();
    expect(before).toMatchObject([{ pairs: 2, linked_pairs: 1, nearby_size: "DN 50", paper_mm: 162.28 }]);
    page.paths.reverse();
    expect(hints()).toEqual(before);
  });

  it("follows a drawn elbow only with ink leaving both rails at both ends", () => {
    const { hints, tube, stroke, half, page } = route();
    tube(304, 104, 304, 380);
    expect(hints()).toEqual([]);
    stroke(300, 100 + half, 304 - half, 104);
    expect(hints()).toEqual([]);
    stroke(300, 100 - half, 303.8, 100.2);
    stroke(303.8, 100.2, 304 + half, 104);
    expect(hints()).toMatchObject([{ nearby_size: "DN 50", pairs: 2, linked_pairs: 1, paper_mm: 196.14 }]);
    expect(pairedStrokeHints(buildPageModel(page), [{ x0: 301, y0: 101, x1: 302, y1: 102 }])).toEqual([]);
  });

  it("rejects four disconnected stubs pointing into a bend", () => {
    const { hints, tube, stroke, half, page } = route();
    tube(304, 104, 304, 380);
    for (const offset of [-half, half]) {
      stroke(300, 100 + offset, 300.2, 100 + offset);
      stroke(304 + offset, 104, 304 + offset, 103.8);
    }
    expect(hints()).toEqual([]);
    page.paths.reverse();
    expect(hints()).toEqual([]);
  });

  it("stops at a tee or crossing between the source mark and its joint", () => {
    for (const tee of [false, true]) {
      const { hints, tube, half } = route();
      tube(300, 100, 550, 100);
      expect(hints()).toMatchObject([{ pairs: 2, linked_pairs: 1 }]);
      tube(240, tee ? 100 + half : 30, 240, 350, 1);
      expect(hints()).toEqual([]);
    }
  });

  it("reports an exhausted guide budget instead of dropping the linked pair", () => {
    const { hints, tube, page, stroke } = route();
    tube(300, 100, 550, 100);
    expect(hints()).toMatchObject([{ pairs: 2, linked_pairs: 1 }]);
    page.groups.push({ ...page.groups[0], color: "#000000" });
    stroke(600, 400, 610, 400, 2);
    const guide = page.paths.at(-1)!;
    for (let i = 0; i < 30_000; i++) page.paths.push({ ...guide });
    expect(hints()).toBeNull();
  });

  it("counts repeated searches through dense cells inside a bend against the page budget", () => {
    const { hints, tube, page, stroke, half } = route();
    tube(304, 104, 304, 380);
    for (const offset of [-half, half]) {
      const steps = offset < 0 ? 120 : 60;
      const step = (4 - offset) / steps;
      for (let i = 0; i < steps; i++) {
        stroke(300 + i * step, 100 + offset + i * step, 300 + (i + 1) * step, 100 + offset + (i + 1) * step);
      }
    }
    expect(hints()).toMatchObject([{ pairs: 2, linked_pairs: 1 }]);
    for (const y of [99, 103]) {
      stroke(301, y, 301.1, y, 1);
      const chord = page.paths.at(-1)!;
      for (let i = 0; i < 12_000; i++) page.paths.push({ ...chord });
    }
    expect(hints()).toBeNull();
  });

  it("rejects a crossing through the joint, a tee, another pen of the same colour and a reducer", () => {
    for (const shape of ["cross", "tee", "body", "face", "pen", "bore", "offset", "blank", "single"]) {
      const { hints, tube, stroke, half } = route();
      tube(shape === "blank" ? 350 : 300, shape === "offset" ? 101 : 100, 550, shape === "offset" ? 101 : 100,
        shape === "pen" ? 1 : 0, shape === "bore" ? half * 1.2 : half);
      if (shape === "cross") tube(300, 30, 300, 350, 1);
      if (shape === "tee") tube(300, 100, 300, 350);
      if (shape === "body") tube(440, 30, 440, 350);
      if (shape === "face") tube(440, 100 + half, 440, 350, 1);
      if (shape === "single") stroke(300, 50, 300, 150);
      expect(hints(), shape).toEqual([]);
    }
  });

  it("allows a centre stroke that stops at the bend, with no extra paper length", () => {
    const { hints, tube, stroke } = route();
    tube(300, 100, 300, 320);
    stroke(280, 100, 300, 100, 1);
    stroke(300, 100, 300, 125, 1);
    expect(hints()).toMatchObject([{ pairs: 2, linked_pairs: 1, paper_mm: 176.39 }]);
  });

  it("leaves a gap between incompatible sources without choosing a side", () => {
    const { hints, tube, page } = route();
    tube(300, 100, 480, 100);
    tube(480, 100, 780, 100);
    page.texts.push({ ...page.texts[1], str: "EV - PVC DN 50", x: 680 });
    expect(hints()).toMatchObject([{ pairs: 2 }]);
    page.paths.reverse();
    expect(hints()).toMatchObject([{ pairs: 2 }]);
    page.texts[2].str = "EU - PVC DN 50";
    expect(hints()).toMatchObject([{ pairs: 3, linked_pairs: 1 }]);
  });

  it("does not carry a nearby size past contradictory marks, including a bare size", () => {
    for (const str of ["EU - PVC DN 40", "DN 40", "EV - PVC DN 50", "EU - PVC Ø 50"]) {
      const { hints, tube, page } = route();
      tube(300, 100, 580, 100);
      page.texts.push({ ...page.texts[1], str, x: 480 });
      expect(hints()?.some(g => g.linked_pairs), str).toBe(false);
    }
  });

  it("keeps the printed nominal size when an unambiguous series confirms the drawn outer diameter", () => {
    const { hints, tube, page, stroke } = route(76.1, "CS - Acier galva DN 65");
    tube(300, 100, 300, 355);
    page.texts[1].y = 55;
    expect(hints()).toEqual([]);
    page.groups.push({ ...page.groups[0], color: "#000000" });
    stroke(79, 56, 79, 100, 2);
    expect(hints()).toMatchObject([{ nearby_size: "DN 65", pairs: 2, linked_pairs: 1 }]);
    for (const str of ["CS - DN 65", "CS - Acier Ø 65", "CS - PVC DN 65", "CS - Acier DN 80"]) {
      page.texts[1].str = str;
      expect(hints(), str).toEqual([]);
    }
  });

  it("accepts a nominal size printed along the tube and rejects an ambiguous series", () => {
    const iron = route(110, "EP - Fonte DN 100");
    iron.tube(300, 100, 300, 355);
    expect(iron.hints()).toMatchObject([{ nearby_size: "DN 100", pairs: 2, linked_pairs: 1 }]);
    iron.page.texts.push({ ...iron.page.texts[1], str: "EP - Fonte DN 125", x: 170 });
    expect(iron.hints()).toEqual([]);
    const copper = route(18, "EF - Cuivre DN 15");
    copper.tube(300, 100, 300, 355);
    expect(copper.hints()).toEqual([]);
  });
});
