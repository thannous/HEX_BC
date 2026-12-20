import { describe, expect, it } from "vitest";
import type { VectorPageExtraction } from "@/lib/takeoff/vectors/extraction";
import { prepareVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { labPageHints } from "./page-hints";
import { printedLevel, readFlowPoints } from "./flow-points";

function drawing() {
  const page: VectorPageExtraction = {
    page: 1, pages: 1, width: 800, height: 600, userUnit: 1, rotate: 0, layers: [],
    groups: ["#000000", "#0066ff", "#ff8080"].map(color => ({ layer: null, color, width: 0.3, dash: null })),
    paths: [], points: new Float32Array(), texts: [],
    counts: { operators: 0, strokePaths: 0, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage: 0 },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 }, memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
  function path(group: number, ...points: number[]) {
    page.paths.push({ group, start: page.points.length / 2, count: points.length / 2, closed: false });
    page.points = new Float32Array([...page.points, ...points]);
  }
  function text(str: string, x: number, y: number) {
    page.texts.push({ str, x, y: y + 3, angle: 0, height: 6, width: 3 * str.length });
  }
  function arrow(x: number, y: number, above = true, inbound = true) {
    const sign = above ? -1 : 1;
    const ex = x + 15, ey = y + sign * 15, bx = inbound ? ex + 4 : ex, by = inbound ? ey + sign * 4 : ey;
    const tx = inbound ? ex : ex + 4, ty = inbound ? ey : ey + sign * 4;
    path(0, ex, ey, x, y);
    path(0, bx - 1, by + sign, tx, ty, bx + 1, by - sign);
    path(0, bx - 1, by + sign, bx, by);
    path(0, bx + 1, by - sign, bx, by);
  }
  function terminal(x: number, y: number, group = 1) {
    for (let i = 0; i < 12; i++) {
      const t = i * Math.PI / 6, u = (i + 1) * Math.PI / 6;
      path(group, x + 4 * Math.cos(t), y + 4 * Math.sin(t), x + 4 * Math.cos(u), y + 4 * Math.sin(u));
    }
  }
  for (const [i, str] of ["venant du haut", "allant vers le haut", "venant du bas", "allant vers le bas"].entries()) {
    const y = 40 + i * 40;
    text("Fluide " + str, 110, y);
    arrow(80, y + (i < 2 ? 7.5 : -7.5), i < 2, i % 2 === 0);
    terminal(80, y + (i < 2 ? 7.5 : -7.5));
  }
  return { page, text, path, arrow, terminal, read: () => readFlowPoints(page, []) };
}

describe("flow points", () => {
  it("checks the legend, ignores its own symbols and keeps the neighbouring label separate", () => {
    const { page, text, arrow, terminal, read } = drawing();
    text("EU - PVC DN 50", 410, 290);
    arrow(400, 300);
    terminal(400, 300);
    const point = { direction: "arrivee_haute", color: "#0066ff", x_pct: 50, y_pct: 50, nearby_network: "EU", nearby_size: "DN 50" };
    expect(read()).toEqual({ level: null, status: "read", points: [point] });
    page.paths.reverse();
    expect(read().points).toEqual([point]);
    expect(readFlowPoints(page, [{ x0: 390, x1: 410, y0: 290, y1: 310 }]).points).toEqual([]);
    text("EF - PVC DN 20", 410, 310);
    expect(read().points[0]).toMatchObject({ nearby_network: null, nearby_size: null });
    terminal(400, 300, 2);
    expect(read().points).toEqual([]);
  });

  it("accepts an overprinted legend shaft but not a second distinct symbol beside the same caption", () => {
    const { arrow, terminal, read, path } = drawing();
    arrow(400, 300);
    terminal(400, 300);
    path(0, 80, 47.5, 95, 32.5);
    expect(read()).toMatchObject({ status: "read", points: [{ direction: "arrivee_haute" }] });
    arrow(86, 47.5);
    expect(read()).toMatchObject({ status: "no_legend", points: [] });
  });

  it("counts a through symbol once, even with repeated shafts, and rejects contradictory arrows", () => {
    const { arrow, terminal, read } = drawing();
    arrow(400, 300);
    arrow(400, 300);
    arrow(400, 300, false, false);
    terminal(400, 300);
    arrow(480, 300, false);
    arrow(480, 300, true, false);
    terminal(480, 300);
    expect(read().points.map(p => p.direction)).toEqual(["traversee_descendante", "traversee_montante"]);
    arrow(400, 300, false, true);
    expect(read().points.map(p => p.direction)).toEqual(["traversee_montante"]);
  });

  it("refuses a bare grille, a leader, an open head and an unconfirmed legend", () => {
    const { page, arrow, terminal, read, path } = drawing();
    arrow(400, 300);
    for (let i = -3; i <= 3; i++) path(1, 396, 300 + i, 404, 300 + i);
    arrow(500, 300);
    terminal(600, 300);
    arrow(600, 300);
    page.paths.pop();
    expect(read()).toMatchObject({ status: "read", points: [] });
    terminal(500, 300);
    page.texts[0].str = "Fluide allant vers le haut";
    expect(read()).toMatchObject({ status: "no_legend", points: [] });
  });

  it("separates departures from arrivals and stops on hidden geometry, image-only pages or excessive work", () => {
    const { page, arrow, terminal, read } = drawing();
    arrow(400, 300, true, false);
    terminal(400, 300);
    arrow(500, 300, false);
    terminal(500, 300);
    expect(read().points.map(p => p.direction)).toEqual(["depart_haut", "arrivee_basse"]);
    expect(readFlowPoints(page, Array(201).fill({ x0: 0, x1: 1, y0: 0, y1: 1 })).status).toBe("limit");
    page.layers.push({ id: "x", name: "", visible: false });
    expect(read().status).toBe("unsupported");
    expect(readFlowPoints({ ...page, layers: [], paths: [] }, []).status).toBe("unsupported");
  });

  it("rejects a semicircle at a leader and a fifth caption contradicting a valid legend", () => {
    const { page, text, arrow, terminal, read } = drawing();
    arrow(400, 300);
    terminal(400, 300);
    page.paths.splice(-6);
    expect(read()).toMatchObject({ status: "read", points: [] });
    text("Fluide venant du haut", 110, 250);
    arrow(80, 257.5, true, false);
    expect(read().status).toBe("no_legend");
  });

  it("ignores off-sheet elevations and those in an excluded detail", () => {
    const { page, text, read } = drawing();
    text("Niveau brut NGF SS 1 : -2,750 m", 300, 625);
    expect(read().level).toBeNull();
    text("Niveau brut NGF SS 2 : -5,750 m", 300, 525);
    expect(read().level?.label).toBe("SS2");
    expect(readFlowPoints(page, [{ x0: 200, x1: 490, y0: 480, y1: 560 }]).level).toBeNull();
  });

  it("keeps a labelled drawing over an image distinct from an image with a few stray marks", () => {
    const { page, text, arrow, terminal } = drawing();
    page.counts.imageCoverage = 1;
    arrow(400, 300);
    terminal(400, 300);
    const hints = () => {
      const { model, reading } = prepareVectorPage(page);
      expect(reading.mode).toBe("raster");
      return labPageHints(model, reading).flow;
    };
    expect(hints()).toEqual({ status: "unsupported", points: [], level: null });
    for (let i = 0; i < 10; i++) {
      for (const x of [180, 510]) for (const y of [145, 325]) text("Trame", x, y + 15 * i);
    }
    expect(hints()).toMatchObject({ status: "read", vector_overlay: true, points: [{ direction: "arrivee_haute" }] });
    text("Niveau brut NGF SS 1 : -2,750 m", 300, 525);
    page.texts[0].str = "Sans indication";
    expect(hints()).toMatchObject({ status: "no_legend", vector_overlay: true, level: { label: "SS1" }, points: [] });
    const { model, reading } = prepareVectorPage(page);
    const boxes = Array(201).fill({ x0: 0, x1: 1, y0: 0, y1: 1 });
    const limited = labPageHints(model, { ...reading, legend: { ...reading.legend, boxes } });
    expect(limited.flow).toMatchObject({ status: "limit", vector_overlay: true, points: [] });
  });

  it("reads only explicit elevations in a single datum and finish without inferring any height", () => {
    const { page, text, read } = drawing();
    text("Niveau brut NGF SS 1 : -2,750 m", 300, 510);
    text("HSP 3,00 m", 300, 525);
    expect(read().level).toEqual({ label: "SS1", altitude_m: -2.75, finish: "brut", datum: "NGF" });
    text("Niveau fini NGF SS 1 : -2,750 m", 300, 545);
    expect(printedLevel(page.texts)).toBeNull();
    page.texts.pop();
    text("Niveau brut NGF SS 1 : -2,650 m", 300, 550);
    expect(read().level).toBeNull();
  });
});
