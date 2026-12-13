import { describe, expect, it, vi } from "vitest";

import * as vocabulary from "@/lib/takeoff/vectors/vocabulary";
import { preparePlanSearch, releasePlanSearchGrid, compactSearchText, indexPlanSheet, isReadableSheet, searchPlanSheet, searchPlanSheets } from "@/lib/takeoff/plan-search";
import type { VectorText } from "@/lib/takeoff/vectors/extraction";

// Fictional sheets: a plumbing plan of 1 000 × 700 points, texts upright (angle 0), y the baseline from the top.
const SIZE = { width: 1000, height: 700 };
const text = (str: string, x: number, y: number, width = str.length * 5, height = 8, angle = 0): VectorText => ({ str, x, y, width, height, angle });
const sheet = (id: string, texts: VectorText[]) => indexPlanSheet(id, texts, SIZE);

describe("compactSearchText", () => {
  it("ignores case, accents, spaces and punctuation", () => {
    expect(compactSearchText("CS-ÉSC  B1")).toBe("csescb1");
    expect(compactSearchText("Réseau eau froide")).toBe(compactSearchText("RESEAU EAU-FROIDE"));
    expect(compactSearchText("ﬁltre Ø 32")).toBe("filtreø32");
    expect(compactSearchText("∅32")).toBe(compactSearchText("ø 32"));
  });
});

describe("searchPlanSheet", () => {
  it("uses the PDF glyph bounds for horizontal, turned, cropped and reversed runs", () => {
    const texts = [text("EF", -8, 3), text("EU", 3, 5, 5, 1, Math.PI / 2),
      text("DN", 17.25, 30, -10), text("50", 19, 41, 12, 0.02)];
    const { pieces } = sheet("s", texts);
    expect(pieces).toHaveLength(texts.length);
    expect(pieces.map(({ box: { x0, y0, x1, y1 } }) => [x0, y0, x1, y1])).toEqual([
      [-8, -5, 2, 3], [3, 5, 4, 10], [7.25, 22, 17.25, 30], [19, 40.98, 31, 41],
    ]);
  });

  it("finds neighbouring runs across grid boundaries after leaving and reopening a sheet", () => {
    for (const x of [-24 * 16384, 0, 24 * 16384]) {
      const index = sheet("s", [text("DN", x - 10, 4), text("40", x, 4), text("0", x + 10, 4)]);
      const hits = searchPlanSheet(index, "DN400");
      expect(hits).toHaveLength(1);
      expect(searchPlanSheet(index, "DN40")).toEqual([]);
      releasePlanSearchGrid(index);
      expect(searchPlanSheet(index, "DN400")).toEqual(hits);
      expect(searchPlanSheet(index, "DN40")).toEqual([]);
    }
  });

  it("does not turn a scanned DN120 into DN20 by jumping a digit or dropping an uncertain suffix", () => {
    const words = [text("DN", 0, 40, 12, 10), text("1", 13, 40, 5, 10), text("20", 19, 40, 10, 10)];
    const scan = { ...sheet("scan", words), uncertain: new Set<number>() };
    expect(searchPlanSheet(scan, "DN120")).toHaveLength(1);
    expect(searchPlanSheet(scan, "DN20")).toEqual([]);
    scan.uncertain.add(1);
    expect(searchPlanSheet(scan, "DN120")).toEqual([]);
    expect(searchPlanSheet(scan, "DN20")).toEqual([]);
    const clipped = { ...sheet("scan", [text("DN20", 0, 40, 20, 10), text("illisible", 21, 40, 5, 10)]), uncertain: new Set([1]) };
    expect(searchPlanSheet(clipped, "DN20")).toEqual([]);
    const otherRow = { ...sheet("scan", [words[0], text("1", 13, 54, 5, 10), words[2]]), uncertain: new Set([1]) };
    expect(searchPlanSheet(otherRow, "DN20")).toHaveLength(1);
  });

  it("finds a text whatever its case and accents", () => {
    const index = sheet("s1", [text("Chaufferie : évacuation EU", 100, 100), text("Colonne EF-Arr", 400, 300)]);
    expect(searchPlanSheet(index, "EVACUATION").map((hit) => hit.text)).toEqual(["Chaufferie : évacuation EU"]);
    expect(searchPlanSheet(index, "ef arr").map((hit) => hit.text)).toEqual(["Colonne EF-Arr"]);
    expect(searchPlanSheet(index, "éf-ÀRR")).toHaveLength(1);
  });

  it("checks the last possible start and a second occurrence at a run boundary", () => {
    const index = sheet("s", [
      text("ABCAB", 0, 40), text("AB", 25, 40),
      text("ABCABAB", 10, 70), text("AB", 45, 70),
    ]);
    const result = searchPlanSheet(index, "ABAB");
    expect(result.map(hit => [hit.id, hit.text])).toEqual([["s:0+1", "ABCAB AB"], ["s:2", "ABCABAB"]]);
    expect(result[0].box).toEqual({ x0: 0, y0: 32, x1: 35, y1: 40 });
  });

  it("finds a tag the PDF cut into pieces on one line", () => {
    const index = sheet("s1", [text("CS-ESC", 200, 200, 30), text("B1", 234, 200, 10), text("B1", 800, 600, 10)]);
    const hits = searchPlanSheet(index, "CS-ESC B1");
    expect(hits).toHaveLength(1);
    expect(hits[0].text).toBe("CS-ESC B1");
    expect(hits[0].box.x0).toBeCloseTo(200);
    expect(hits[0].box.x1).toBeCloseTo(244);
  });

  it("finds a tag stacked on two lines, and a tag cut inside a word", () => {
    const stacked = sheet("s1", [text("CS-ESC", 200, 200, 30), text("B1", 205, 210, 10)]);
    expect(searchPlanSheet(stacked, "cs-esc b1").map((hit) => hit.text)).toEqual(["CS-ESC B1"]);
    const cut = sheet("s2", [text("CS-E", 200, 200, 20), text("SC", 221, 200, 10), text(" B1", 232, 200, 10)]);
    expect(searchPlanSheet(cut, "CS-ESC B1").map((hit) => hit.text)).toEqual(["CS-E SC B1"]);
  });

  it("joins pieces only in reading order: along the line, or on the line under, rotated labels along their angle", () => {
    // The sheet shows « B1 CS-ESC » on one line, « B1 » above « CS-ESC » stacked: neither is the tag « CS-ESC B1 ».
    const reversed = sheet("s1", [text("B1", 100, 200, 10), text("CS-ESC", 114, 200, 30)]);
    expect(searchPlanSheet(reversed, "CS-ESC B1")).toEqual([]);
    expect(searchPlanSheet(reversed, "B1 CS-ESC").map((hit) => hit.text)).toEqual(["B1 CS-ESC"]);
    const above = sheet("s2", [text("B1", 205, 190, 10), text("CS-ESC", 200, 200, 30)]);
    expect(searchPlanSheet(above, "CS-ESC B1")).toEqual([]);
    // Read upwards (angle −90°), « CS-ESC » then « B1 » goes on towards the top of the sheet, its next line to the right.
    const up = -Math.PI / 2;
    const rotated = sheet("s3", [text("CS-ESC", 300, 300, 30, 8, up), text("B1", 300, 266, 10, 8, up)]);
    expect(searchPlanSheet(rotated, "CS-ESC B1").map((hit) => hit.text)).toEqual(["CS-ESC B1"]);
    const rotatedStack = sheet("s4", [text("CS-ESC", 300, 300, 30, 8, up), text("B1", 310, 295, 10, 8, up)]);
    expect(searchPlanSheet(rotatedStack, "CS-ESC B1").map((hit) => hit.text)).toEqual(["CS-ESC B1"]);
    const rotatedReversed = sheet("s5", [text("B1", 300, 300, 10, 8, up), text("CS-ESC", 300, 286, 30, 8, up)]);
    expect(searchPlanSheet(rotatedReversed, "CS-ESC B1")).toEqual([]);
  });

  it("does not join pieces far apart or of very different heights", () => {
    const far = sheet("s1", [text("CS-ESC", 200, 200, 30), text("B1", 300, 200, 10)]);
    expect(searchPlanSheet(far, "CS-ESC B1")).toEqual([]);
    const title = sheet("s2", [text("CS-ESC", 200, 200, 30), text("B1", 232, 230, 40, 40)]);
    expect(searchPlanSheet(title, "CS-ESC B1")).toEqual([]);
  });

  it("never cuts a number", () => {
    const index = sheet("s1", [text("PVC DN 400", 100, 100), text("Cuivre DN 40", 100, 200), text("CS-ESC B12", 100, 300), text("CS-ESC B1", 100, 400)]);
    expect(searchPlanSheet(index, "DN 40").map((hit) => hit.text)).toEqual(["Cuivre DN 40"]);
    expect(searchPlanSheet(index, "CS-ESC B1").map((hit) => hit.text)).toEqual(["CS-ESC B1"]);
  });

  it("never cuts a number the PDF wrote in two glued runs of one line", () => {
    // « DN 400 » as « DN 40 » then « 0 », « B12 » as « B1 » then « 2 », « 125 » as « 1 » then « 25 »: one word each.
    const index = sheet("s1", [text("DN 40", 100, 100, 25), text("0", 125, 100, 5),
      text("CS-ESC", 100, 200, 30), text("B1", 134, 200, 10), text("2", 144, 200, 5),
      text("Ø 1", 100, 300, 15), text("25", 115, 300, 10),
      // Elsewhere, a number that ends its word: found.
      text("DN 40", 400, 400, 25), text("EU", 440, 400, 10)]);
    expect(searchPlanSheet(index, "DN 40").map((hit) => hit.box.x0)).toEqual([400]);
    expect(searchPlanSheet(index, "DN 400").map((hit) => hit.text)).toEqual(["DN 40 0"]);
    expect(searchPlanSheet(index, "CS-ESC B1")).toEqual([]);
    expect(searchPlanSheet(index, "CS-ESC B12").map((hit) => hit.text)).toEqual(["CS-ESC B1 2"]);
    expect(searchPlanSheet(index, "25")).toEqual([]);
    // A run on another line, or apart on the line, goes on with nothing.
    const apart = sheet("s2", [text("DN 40", 100, 100, 25), text("0", 135, 100, 5), text("0", 100, 140, 5)]);
    expect(searchPlanSheet(apart, "DN 40")).toHaveLength(1);
  });

  it("lists hits in reading order and ignores a query shorter than two letters or digits", () => {
    const index = sheet("s1", [text("EF", 600, 300), text("EF", 100, 300), text("EF", 300, 100)]);
    expect(searchPlanSheet(index, "ef").map((hit) => [hit.box.x0, hit.box.y1])).toEqual([[300, 100], [100, 300], [600, 300]]);
    expect(searchPlanSheet(index, "e")).toEqual([]);
    expect(searchPlanSheet(index, " - ")).toEqual([]);
  });

  it("gives the hit's box normalised to the sheet", () => {
    const [hit] = searchPlanSheet(sheet("s1", [text("EU", 500, 350, 10, 7)]), "eu");
    expect(hit.planBox).toEqual({ x0: 0.5, y0: 343 / 700, x1: 0.51, y1: 0.5 });
  });

  it("marks a hit in the legend and in the title block", () => {
    const index = sheet("s1", [
      text("LÉGENDE", 50, 40), text("EF", 50, 60), text("ECS", 50, 72), text("EU", 50, 84), text("Eau froide EF-Arr", 90, 60),
      text("EF-Arr", 400, 300),
      text("Échelle", 820, 620), text("Indice", 820, 640), text("Date", 900, 620), text("Plan R+1 EF-Arr", 860, 660),
    ]);
    expect(searchPlanSheet(index, "EF-Arr").map((hit) => [hit.text, hit.zone])).toEqual([
      ["Eau froide EF-Arr", "légende"], ["EF-Arr", null], ["Plan R+1 EF-Arr", "cartouche"],
    ]);
  });

  it("does not take a column of one network's tags for a legend", () => {
    const index = sheet("s1", [text("EF", 400, 100), text("EF", 400, 120), text("EF", 400, 140)]);
    expect(searchPlanSheet(index, "EF").every((hit) => hit.zone === null)).toBe(true);
  });

  it("finds rotated text", () => {
    const index = sheet("s1", [text("EF-Arr", 300, 300, 30, 8, -Math.PI / 2)]);
    const [hit] = searchPlanSheet(index, "ef arr");
    expect(hit.box.x0).toBeCloseTo(292);
    expect(hit.box.y0).toBeCloseTo(270);
  });
});

describe("searchPlanSheets", () => {
  const sheets = [
    { id: "a", name: "PLB-01 Sous-sol", level: "R-1" },
    { id: "b", name: "PLB-02 RDC", level: "RDC" },
    { id: "c", name: "Scan chaufferie", level: null },
    { id: "d", name: "PLB-03 R+1", level: null },
  ];
  const indexes = new Map([
    ["a", sheet("a", [text("EF-Arr", 100, 100), text("EF-Arr", 100, 300)])],
    ["b", sheet("b", [text("ECS", 100, 100)])],
    ["c", sheet("c", [])],
    ["d", sheet("d", [text("EF", 100, 100), text("Arr", 112, 100, 15)])],
  ]);

  it("searches only newly published sheets and replaces OCR when the exact layer arrives", () => {
    const search = preparePlanSearch("ef-Arr");
    const a = indexes.get("a")!;
    let reads = 0;
    const tracked = { ...a, get pieces() { reads++; return a.pieces; } };
    const published = new Map([["a", tracked]]);
    const scans = new Map([["d", sheet("d", [text("ef-arr", 14, 14)])]]);
    const first = search(sheets, published, scans);
    expect(first.map(g => [g.sheet.id, g.scan])).toEqual([["a", undefined], ["d", true]]);
    const before = reads;
    expect(before).toBeGreaterThan(0);

    const full = new Map(indexes).set("a", tracked);
    expect(search(sheets, full, scans)).toEqual(searchPlanSheets(sheets, indexes, "ef-arr"));
    expect(reads).toBe(before);
    full.set("a", sheet("a", [text("EU", 0, 0)]));
    expect(search(sheets, full).map(g => g.sheet.id)).toEqual(["d"]);
    expect(preparePlanSearch("EU")(sheets, full).map(g => g.sheet.id)).toEqual(["a"]);
  });

  it("skips a column of repeated network codes without masking a real legend", () => {
    const readCode = vi.spyOn(vocabulary, "networkOfLegendCode");
    try {
      const pairs = Array.from({ length: 240 }, (_, i) => text(i % 2 ? "EF" : "ECS", 60, i * 2, 5, 2));
      const labels = ["EF", "ECS", "EU"].map((str, i) => text(str, 300 + 4 * i, 100 + i * 12));
      const index = sheet("s", [...pairs, ...labels]);
      expect(readCode.mock.calls.length).toBeLessThanOrEqual(pairs.length + labels.length);
      expect(index.zones.map(z => z.kind)).toEqual(["légende"]);
      expect(searchPlanSheet(index, "EU")[0].zone).toBe("légende");
      expect(searchPlanSheet(index, "EF")[0].zone).toBeNull();
    } finally {
      readCode.mockRestore();
    }
  });

  it("groups the hits by sheet, in the sheets' order, only the sheets with a hit", () => {
    const groups = searchPlanSheets(sheets, indexes, "ef-arr");
    expect(groups.map((group) => [group.sheet.name, group.sheet.level, group.hits.length])).toEqual([
      ["PLB-01 Sous-sol", "R-1", 2], ["PLB-03 R+1", null, 1],
    ]);
    expect(new Set(groups.flatMap((group) => group.hits.map((hit) => hit.id))).size).toBe(3);
  });

  it("knows a sheet without a text layer", () => {
    expect(isReadableSheet(indexes.get("c")!)).toBe(false);
    expect(isReadableSheet(indexes.get("b")!)).toBe(true);
  });

  it("leaves out a sheet not indexed yet", () => {
    expect(searchPlanSheets(sheets, new Map([["b", indexes.get("b")!]]), "ef-arr")).toEqual([]);
  });
});
