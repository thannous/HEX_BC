import { PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";

import { extractVectorPage, type VectorGroupKey, type VectorPageExtraction, type VectorPath } from "@/lib/takeoff/vectors/extraction";
import { groupId } from "@/lib/takeoff/vectors/page-model";
import { readVectorPage } from "@/lib/takeoff/vectors/pipeline";
import { AIR_NETWORK_CODES } from "@/lib/takeoff/trade-keys";
import {
  correspondenceMetres, penAtPoint, previewUserCorrespondence, USER_CORRESPONDENCE_NETWORKS, USER_CORRESPONDENCE_SENTENCES,
} from "@/lib/takeoff/vectors/user-correspondence";
import { userCorrespondenceCommandSchema } from "@/lib/takeoff/vectors/user-correspondence-contracts";

// A fictional A3 page without legend nor labels: two pipes in blue, one in red, walls in black. Lengths read at 1/50,
// where 283.46 pt of sheet are 5 m on site. Nothing here comes from a real plan.

const BLUE = "#0000ff";
const RED = "#e00000";
const BLACK = "#000000";

type Stroke = { color: string; width?: number; points: readonly number[] };

function page(strokes: readonly Stroke[], imageCoverage = 0): VectorPageExtraction {
  const groups: VectorGroupKey[] = [];
  const paths: VectorPath[] = [];
  const coordinates: number[] = [];
  for (const { color, points, width = 0.7 } of strokes) {
    let group = groups.findIndex((key) => key.color === color && key.width === width);
    if (group < 0) group = groups.push({ layer: null, color, width, dash: null }) - 1;
    paths.push({ group, start: coordinates.length / 2, count: points.length / 2, closed: false });
    coordinates.push(...points);
  }
  return {
    page: 1, pages: 1, width: 1190.55, height: 841.89, userUnit: 1, rotate: 0, layers: [],
    groups, texts: [], paths, points: Float32Array.from(coordinates),
    counts: { operators: 0, strokePaths: paths.length, fillPaths: 0, clipPaths: 0, images: 0, imageCoverage },
    timings: { operators_ms: 0, walk_ms: 0, text_ms: 0, total_ms: 0 },
    memory: { max_rss_kb: 0, heap_used_mb: 0 },
  };
}

const SHEET: Stroke[] = [
  // Walls of a room.
  { color: BLACK, width: 1.5, points: [100, 100, 900, 100, 900, 700, 100, 700, 100, 100] },
  // Two blue pipes: 283.46 pt and 141.73 pt (5 m and 2,5 m at 1/50).
  { color: BLUE, points: [200, 300, 483.46, 300] },
  { color: BLUE, points: [600, 200, 600, 341.73] },
  // One red pipe: 283.46 pt.
  { color: RED, points: [200, 500, 483.46, 500] },
];

const BLUE_ID = groupId({ layer: null, color: BLUE, width: 0.7, dash: null });
const RED_ID = groupId({ layer: null, color: RED, width: 0.7, dash: null });

describe("previewUserCorrespondence", () => {
  it("reads the page again with the pen tapped as the network and gives the length the reading measures", () => {
    const extraction = page(SHEET);
    const result = previewUserCorrespondence(extraction, {
      kept: new Map(), network: "EF", target: { point: { x: 300, y: 301.5 }, tolerancePt: 4 },
    });
    expect(result.kind).toBe("preview");
    if (result.kind !== "preview") return;
    expect(result.pen).toMatchObject({ group_id: BLUE_ID, colors: [BLUE] });
    expect(result.previous).toBeNull();
    // The reading with the same correspondence measures the same length.
    const reading = readVectorPage(extraction, { correspondences: new Map([[BLUE_ID, "EF"]]), correspondenceSource: "user" });
    const measured = (reading.networks?.runs ?? []).filter((run) => run.network === "EF").reduce((sum, run) => sum + run.length_pt, 0);
    expect(result.network_pt).toBeCloseTo(measured, 1);
    expect(result.added_pt).toBe(result.network_pt);
    expect(correspondenceMetres(result.network_pt, 50)).toBeCloseTo(7.5, 1);
    // The runs are drawn back in [0, 1] of the page, red never among them.
    expect(result.segments.length).toBeGreaterThan(0);
    // The scale's checks read every run the length counts (PR review), and the band share the page's size.
    expect(result.runs_pt.reduce((sum, [x0, y0, x1, y1]) => sum + Math.hypot(x1 - x0, y1 - y0), 0)).toBeCloseTo(result.network_pt, 1);
    expect(result.page_size_pt).toEqual([1190.55, 841.89]);
    for (const segment of result.segments) for (const value of segment) expect(value).toBeGreaterThanOrEqual(0);
    expect(result.segments.some(([, y0, , y1]) => Math.abs(y0 - 500 / 841.89) < 1e-3 && Math.abs(y1 - 500 / 841.89) < 1e-3)).toBe(false);
  });

  it("only touches the pen said: the red pipe stays out of the blue network, and a kept pen of another network stays its own", () => {
    const extraction = page(SHEET);
    const result = previewUserCorrespondence(extraction, {
      kept: new Map([[BLUE_ID, "EF"]]), network: "ECS", target: { groupId: RED_ID },
    });
    expect(result.kind).toBe("preview");
    if (result.kind !== "preview") return;
    expect(correspondenceMetres(result.network_pt, 50)).toBeCloseTo(5, 1);
    expect(result.added_pt).toBe(result.network_pt);
  });

  it("gives the same length to a kept pen shown again by its id", () => {
    const extraction = page(SHEET);
    const tapped = previewUserCorrespondence(extraction, { kept: new Map(), network: "EF", target: { groupId: BLUE_ID } });
    const again = previewUserCorrespondence(extraction, { kept: new Map([[BLUE_ID, "EF"]]), network: "EF", target: { groupId: BLUE_ID } });
    expect(again).toEqual(tapped);
  });

  it("says when no stroke lies under the tap", () => {
    const extraction = page(SHEET);
    const nothing = previewUserCorrespondence(extraction, { kept: new Map(), network: "EF", target: { point: { x: 1000, y: 800 }, tolerancePt: 4 } });
    expect(nothing).toEqual({ kind: "refused", message: USER_CORRESPONDENCE_SENTENCES.nothing });
  });

  it("refuses the background, a lost pen and a raster page", () => {
    const extraction = page(SHEET);
    expect(previewUserCorrespondence(extraction, { kept: new Map(), network: "EF", target: { point: { x: 100, y: 400 }, tolerancePt: 4 } }))
      .toEqual({ kind: "refused", message: USER_CORRESPONDENCE_SENTENCES.background });
    expect(previewUserCorrespondence(extraction, { kept: new Map(), network: "EF", target: { groupId: "c:#123456|w:1|d:" } }))
      .toEqual({ kind: "refused", message: USER_CORRESPONDENCE_SENTENCES.unknownPen });
    expect(previewUserCorrespondence(page(SHEET, 0.95), { kept: new Map(), network: "EF", target: { groupId: BLUE_ID } }))
      .toEqual({ kind: "refused", message: USER_CORRESPONDENCE_SENTENCES.raster });
  });

  it("picks the coloured pen over the wall it runs along", () => {
    const extraction = page([...SHEET, { color: BLUE, points: [150, 102, 400, 102] }]);
    expect(penAtPoint(extraction, { x: 300, y: 101 }, 4)?.id).toBe(BLUE_ID);
  });

  it("reads a fictional PDF drawn without legend nor labels: the blue pen tapped gives the blue pipes' length", async () => {
    const pdf = await PDFDocument.create();
    const sheet = pdf.addPage([1190.55, 841.89]);
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    // A title block whose scale the reading may read, and no legend, no pipe label.
    sheet.drawText("PLAN FICTIF NIVEAU R+1 - ECHELLE 1/50", { x: 800, y: 40, font, size: 10 });
    const draw = (color: ReturnType<typeof rgb>, thickness: number, [x0, y0, x1, y1]: readonly number[]) =>
      sheet.drawLine({ start: { x: x0!, y: 841.89 - y0! }, end: { x: x1!, y: 841.89 - y1! }, thickness, color });
    for (const [x0, y0, x1, y1] of [[100, 100, 900, 100], [900, 100, 900, 700], [900, 700, 100, 700], [100, 700, 100, 100]]) {
      draw(rgb(0, 0, 0), 1.5, [x0!, y0!, x1!, y1!]);
    }
    draw(rgb(0, 0, 1), 0.7, [200, 300, 483.46, 300]);
    draw(rgb(0, 0, 1), 0.7, [600, 200, 600, 341.73]);
    draw(rgb(0.88, 0, 0), 0.7, [200, 500, 483.46, 500]);
    const extraction = await extractVectorPage(await pdf.save(), 1);
    const before = readVectorPage(extraction);
    expect((before.networks?.runs ?? []).length).toBe(0);
    const result = previewUserCorrespondence(extraction, {
      kept: new Map(), network: "EF", target: { point: { x: 340, y: 300.5 }, tolerancePt: 4 },
    });
    expect(result.kind).toBe("preview");
    if (result.kind !== "preview") return;
    expect(result.pen.colors).toEqual(["#0000ff"]);
    expect(correspondenceMetres(result.network_pt, 50)).toBeCloseTo(7.5, 1);
  });
});

// Air ducts, lot 1: the air codes joined the networks after the table's check was written (pipes only). A member is not
// offered an air network for a pen, and the command naming one is refused before the database would.
describe("the networks a member may say of a pen", () => {
  it("are the pipes' only: no air duct's network is offered nor accepted", () => {
    expect(USER_CORRESPONDENCE_NETWORKS.filter((code) => (AIR_NETWORK_CODES as readonly string[]).includes(code))).toEqual([]);
    expect(USER_CORRESPONDENCE_NETWORKS).toContain("EF");
    const preview = (network: string) => userCorrespondenceCommandSchema.safeParse({ action: "preview", network, point: { x: 0.5, y: 0.5 } }).success;
    expect(preview("EF")).toBe(true);
    expect(preview("AS")).toBe(false);
  });
});
