import { createCanvas, loadImage } from "@napi-rs/canvas";
import { concatTransformationMatrix, drawObject, PDFDocument, PDFName, popGraphicsState, pushGraphicsState, rgb, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";

import type { EvidenceImagePlan } from "@/lib/takeoff/vectors/group-evidence-images";
import { GROUP_EVIDENCE_IMAGES } from "@/lib/takeoff/vectors/group-evidence-images";
import {
  groupEvidenceRenderPlan, renderShares, startGroupEvidenceRender, startGroupEvidenceRenders, type GroupImageEvent,
} from "@/lib/takeoff/vectors/group-evidence-render-server";

// Ways the images of the v2 group questions (TI-704,
// group-evidence-render-server.ts: one killable child, real PDF.js and
// @napi-rs/canvas) could mislead the model or cost the page, written before
// the code. Fictional PDFs built here.
// - panel A is not the real plan where the group lies (another window, its
//   texts missing), B does not redraw the group in its true colour, C and D do
//   not frame the window of the panel before, a caption is missing;
// - a legend block is drawn without its texts;
// - the page is analysed again for every group: each window costs a whole
//   drawing of the page (2.8 s a group on the heaviest development page);
// - a raster above maxEmbeddedImagePixels stops the drawing, and what is
//   painted after it (texts, strokes) is lost (TI-715);
// - a window over the page's edge shows what the file draws past it (a title block cropped off the sheet);
// - no canvas module, a JPEG over budget, a child past its deadline or bytes
//   that are not a PDF throw (or hang) instead of returning the reason.
// TI-704 latency (the page under 15 s):
// - an image held back until the page's last one is drawn (its call waits);
// - a window two groups share drawn twice, or drawn once but no longer pixel
//   for pixel what it was (the model is sensitive to a sub-pixel shift);
// - a page split between processes giving other images, an image under
//   another group's index, or the groups of one window in two processes;
// - more drawing processes than a server holds, or than the machine has room
//   for in local mode; a server's drawing beside its extraction.

const SPAWN = { timeout: 90_000 } as const;
/** A page drawn in one session, as the worker draws it. */
const renderGroupEvidence = (bytes: Uint8Array, evidence: EvidenceImagePlan, options?: Parameters<typeof startGroupEvidenceRender>[2]) =>
  startGroupEvidenceRender(bytes, evidence.page, options).draw(evidence);
const P = GROUP_EVIDENCE_IMAGES.panelPx, C = GROUP_EVIDENCE_IMAGES.captionPx;

async function pixels(data: string) {
  const image = await loadImage(Buffer.from(data, "base64"));
  const canvas = createCanvas(image.width, image.height);
  const context = canvas.getContext("2d");
  context.drawImage(image, 0, 0);
  /** Pixels of the box whose colour `test` accepts, as a share of the box. */
  const share = (box: { x0: number; y0: number; x1: number; y1: number }, test: (r: number, g: number, b: number) => boolean) => {
    const { data: values } = context.getImageData(box.x0, box.y0, box.x1 - box.x0, box.y1 - box.y0);
    let hits = 0;
    for (let index = 0; index < values.length; index += 4) if (test(values[index], values[index + 1], values[index + 2])) hits += 1;
    return hits / (values.length / 4);
  };
  return { width: image.width, height: image.height, share };
}

const dark = (r: number, g: number, b: number) => r < 90 && g < 90 && b < 90;
const red = (r: number, g: number, b: number) => r > 180 && g < 90 && b < 90;
/** The frame's magenta, through the JPEG's subsampled chroma on a 1.5 px line. */
const magenta = (r: number, g: number, b: number) => r > 150 && b > 150 && g < 140;

/** An A3 landscape plan: a red pipe at y 400 (page space, y down) from x 300 to 900, its label above it, a legend text far left. */
async function plan() {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([1190.55, 841.89]);
  const flip = (y: number) => 841.89 - y;
  page.drawLine({ start: { x: 300, y: flip(400) }, end: { x: 900, y: flip(400) }, thickness: 2, color: rgb(1, 0, 0) });
  page.drawText("XYZ DN 25", { x: 500, y: flip(380), size: 12, font, color: rgb(0, 0, 0) });
  page.drawText("LEGENDE FICTIVE", { x: 40, y: flip(80), size: 14, font, color: rgb(0, 0, 0) });
  return doc.save();
}

/** The plan of one group (the red pipe, A's window on it) and one legend block (the legend text). */
function evidencePlan(): EvidenceImagePlan {
  return {
    page: 1,
    legends: [{ box: { x0: 30, y0: 55, x1: 230, y1: 90 }, scale: 5 }],
    groups: [{ alias: "groupe_01", detail: { x0: 520, y0: 320, x1: 680, y1: 480 }, context: { x0: 200, y0: 0, x1: 1000, y1: 800 },
      paths: [{ color: "#ff0000", width: 2, outline: false, points: [300, 400, 900, 400] }], points: { drawn: 2, total: 2 } }],
  };
}

describe("images of the v2 group questions (group-evidence-render-server.ts)", () => {
  it("draws A the real plan over the group's window, B the group in its colour, C and D framed, and the legend with its texts", SPAWN, async () => {
    const result = await renderGroupEvidence(await plan(), evidencePlan());
    expect(result.issue).toBeNull();
    expect(result.dropped_images).toBe(0);
    const [image] = result.groups;
    expect([image?.width, image?.height]).toEqual([2 * P, 2 * P]);
    const sheet = await pixels(image!.data);
    // A: the pipe (y 400, the window from 320) and its label (y 380 to 368) in the real plan, at 3.06 px/pt.
    const scale = (P - C) / GROUP_EVIDENCE_IMAGES.detailPt;
    const pipeY = Math.round(C + (400 - 320) * scale);
    expect(sheet.share({ x0: 20, y0: pipeY - 4, x1: P - 20, y1: pipeY + 4 }, red)).toBeGreaterThan(0.3);
    expect(sheet.share({ x0: 0, y0: C + Math.round((366 - 320) * scale), x1: P, y1: C + Math.round((381 - 320) * scale) }, dark)).toBeGreaterThan(0.02);
    // Every caption printed.
    for (const [x, y] of [[0, 0], [P, 0], [0, P], [P, P]]) expect(sheet.share({ x0: x + 4, y0: y + 4, x1: x + 260, y1: y + C - 4 }, dark)).toBeGreaterThan(0.02);
    // B: the faded view, the group redrawn in its red over it.
    expect(sheet.share({ x0: P + 20, y0: pipeY - 3, x1: 2 * P - 20, y1: pipeY + 3 }, red)).toBeGreaterThan(0.5);
    // C and D: the window of the panel before, framed in magenta.
    expect(sheet.share({ x0: 0, y0: P + C, x1: P, y1: 2 * P }, magenta)).toBeGreaterThan(0.001);
    expect(sheet.share({ x0: P, y0: P + C, x1: 2 * P, y1: 2 * P }, magenta)).toBeGreaterThan(0.0005);
    // The legend block at 5 px/pt with its text.
    const [legend] = result.legends;
    expect([legend?.width, legend?.height]).toEqual([1000, 175]);
    expect((await pixels(legend!.data)).share({ x0: 0, y0: 0, x1: 1000, y1: 175 }, dark)).toBeGreaterThan(0.03);
    expect(result.render_ms.page).not.toBeNull();
    expect(result.render_ms.groups[0]).not.toBeNull();
  });

  it("shows nothing of what the sheet was cropped of, and all of what it kept", SPAWN, async () => {
    const doc = await PDFDocument.load(await plan()), page = doc.getPage(0);
    // The sheet keeps y 100 to 700 and x 100 to 1000 of the drawing; a name stands past each of its edges.
    page.setCropBox(100, 141.89, 900, 600);
    for (const [x, y] of [[560, 80], [560, 720], [25, 400], [1010, 400]]) page.drawText("CLIENT", { x, y: 841.89 - y, size: 20 });
    const cropped = await doc.save(), views = [["top", 420, -40], ["bottom", 420, 560], ["left", -80, 220], ["right", 820, 220]] as const;
    const { issue, groups } = await renderGroupEvidence(cropped, { page: 1, legends: [], groups: views.map(([alias, x0, y0]) => ({ alias, detail: { x0, y0, x1: x0 + 160, y1: y0 + 160 },
      context: { x0: x0 - 320, y0: y0 - 320, x1: x0 + 480, y1: y0 + 480 }, paths: [], points: { drawn: 0, total: 0 } })) });
    expect(issue).toBeNull();
    // Black, faded in C; never the frame of A drawn there, whose magenta has no green.
    const ink = (r: number, g: number, b: number) => Math.max(r, g, b) < 215 && g > Math.min(r, b) - 20;
    for (const [index, [alias, x0, y0]] of views.entries()) {
      const { share } = await pixels(groups[index]!.data);
      // A and C: their window, and the scale it is drawn at. A panel is a little wider than its window, centred on it.
      for (const [row, from, side] of [[0, { x: x0, y: y0 }, GROUP_EVIDENCE_IMAGES.detailPt], [P, { x: x0 - 320, y: y0 - 320 }, GROUP_EVIDENCE_IMAGES.contextPt]] as const) {
        const scale = (P - C) / side, left = from.x + (side - P / scale) / 2;
        const at = (x: number, y: number) => ({ x: Math.min(P - 4, Math.max(4, Math.round((x - left) * scale))), y: row + Math.min(P - 4, Math.max(C + 2, Math.round(C + (y - from.y) * scale))) });
        const past = { top: [at(-1e4, -1e4), at(1e4, -2)], bottom: [at(-1e4, 602), at(1e4, 1e4)], left: [at(-1e4, -1e4), at(-2, 1e4)], right: [at(902, -1e4), at(1e4, 1e4)] }[alias];
        expect([alias, row, share({ x0: past[0].x, y0: past[0].y, x1: past[1].x, y1: past[1].y }, ink)]).toEqual([alias, row, 0]);
      }
      // C of each view holds the pipe, at y 300 of the sheet.
      expect(share({ x0: 4, y0: P + C + 2, x1: P - 4, y1: 2 * P - 4 }, (red, green, blue) => red > 215 && Math.max(green, blue) < 240)).toBeGreaterThan(0.0005);
    }
  });

  it("analyses a heavy page once: each window drawn costs a fraction of the page", SPAWN, async () => {
    // 150 000 strokes over the whole page; six groups asked.
    const doc = await PDFDocument.create();
    const page = doc.addPage([1190.55, 841.89]);
    const strokes = Array.from({ length: 150_000 }, (_, index) => `${(index * 7) % 1190} ${(index * 13) % 841} m ${((index * 7) % 1190) + 3} ${(index * 13) % 841} l S`).join("\n");
    page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.flateStream(`0 0 1 RG\n${strokes}`)));
    const groups = Array.from({ length: 6 }, (_, index) => ({ alias: `groupe_0${index + 1}`, detail: { x0: 100 * index, y0: 100, x1: 100 * index + 160, y1: 260 },
      context: { x0: 0, y0: 0, x1: 800, y1: 800 }, paths: [{ color: "#ff0000", width: 1, outline: false, points: [100 * index, 180, 100 * index + 160, 180] }],
      points: { drawn: 2, total: 2 } }));
    const result = await renderGroupEvidence(await doc.save(), { page: 1, legends: [], groups });
    expect(result.issue).toBeNull();
    const pageMs = result.render_ms.page as number;
    const windows = result.render_ms.groups as number[];
    expect(windows).toHaveLength(6);
    // A window holds about 2 % of the page's strokes: drawing it again in full would cost about the page.
    // The median: one window can wait on the scheduler of a busy machine for longer than its drawing takes.
    expect([...windows].sort((a, b) => a - b)[3]).toBeLessThan(pageMs / 2);
  });

  it("renders the pipe after a dense field of short strokes under a fixed heap limit", SPAWN, async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([1190.55, 841.89]);
    const strokes = Array.from({ length: 120_000 }, (_, i) => {
      const x = (7 * i) % 1190, y = (13 * i) % 180;
      return `${x} ${y} m ${x + 3} ${y} l S`;
    });
    strokes.push("1 0 0 RG 2 w 300 441.89 m 900 441.89 l S");
    page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.flateStream(strokes.join("\n"))));
    const { groups } = evidencePlan();
    const result = await renderGroupEvidence(await doc.save(), { page: 1, legends: [], groups }, { maxHeapMb: 82 });
    expect(result.issue).toBeNull();
    const sheet = await pixels(result.groups[0]!.data);
    // The last stroke is at page y=400 in panel A, independent of the many strokes outside this window.
    const y = Math.round(C + (400 - groups[0].detail.y0) * (P - C) / GROUP_EVIDENCE_IMAGES.detailPt);
    expect(sheet.share({ x0: 20, y0: y - 4, x1: P - 20, y1: y + 4 }, red)).toBeGreaterThan(0.3);
  });

  it("draws a file that saves its state and sets its pen again before every stroke, as CAD does, in the memory of a small process", SPAWN, async () => {
    const doc = await PDFDocument.create(), page = doc.addPage([1190.55, 841.89]);
    const strokes = Array.from({ length: 60_000 }, (_, i) => {
      const x = (7 * i) % 1190, y = (13 * i) % 180;
      return `q 1 J 1 j 10 M [3 2] 0 d 0.5 w 0 0 1 RG ${x} ${y} m ${x + 3} ${y} l S Q`;
    });
    strokes.push("1 0 0 RG 2 w 300 441.89 m 900 441.89 l S");
    page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.flateStream(strokes.join("\n"))));
    const { groups } = evidencePlan(), result = await renderGroupEvidence(await doc.save(), { page: 1, legends: [], groups }, { maxHeapMb: 60 });
    expect(result.issue).toBeNull();
    const y = Math.round(C + (400 - groups[0].detail.y0) * (P - C) / GROUP_EVIDENCE_IMAGES.detailPt);
    expect((await pixels(result.groups[0]!.data)).share({ x0: 20, y0: y - 4, x1: P - 20, y1: y + 4 }, red)).toBeGreaterThan(0.3);
  });

  it("leaves nothing out of a window that the page draws there, whatever moves, widens, cuts or hides it", SPAWN, async () => {
    const doc = await PDFDocument.create(), page = doc.addPage([1190.55, 841.89]);
    const form = (content: string, extra: Record<string, unknown> = {}) => doc.context.register(doc.context.stream(content, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 200, 200], ...extra } as never));
    page.node.setXObject(PDFName.of("Moved"), form("1 0 0 RG 8 w 0 20 m 60 20 l S", { Matrix: [1, 0, 0, 1, 300, 400] }));
    const mask = form("1 g 0 0 90 200 re f", { Group: { S: "Transparency", CS: "DeviceGray" } });
    page.node.setExtGState(PDFName.of("Wide"), doc.context.obj({ LW: 60 }));
    page.node.setExtGState(PDFName.of("Hidden"), doc.context.obj({ SMask: { S: "Luminosity", G: mask } }));
    page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream([
      // In a form of its own origin, then under a scale, then so wide that its axis is out of the window, then cut by a clip and by a mask.
      "/Moved Do", "q 4 0 0 4 0 0 cm 0 1 0 RG 2 w 75 90 m 90 90 l S Q", "q 0 0 1 RG /Wide gs 300 320 m 360 320 l S Q",
      "q 370 400 20 60 re W n 1 0 1 RG 60 w 300 430 m 440 430 l S Q", "q 1 0 0 1 300 200 cm /Hidden gs 0 g 0 0 160 100 re f Q",
    ].join("\n"))));
    const at = (x0: number, y0: number) => ({ alias: "g", detail: { x0, y0, x1: x0 + 160, y1: y0 + 160 }, context: { x0: x0 - 320, y0: y0 - 320, x1: x0 + 480, y1: y0 + 480 }, paths: [], points: { drawn: 0, total: 0 } });
    // The window from x 300, y 350 to 510 of the sheet (491.89 to 331.89 of the file), then the one below it.
    const { issue, groups } = await renderGroupEvidence(await doc.save(), { page: 1, legends: [], groups: [at(300, 350), at(300, 520)] });
    expect(issue).toBeNull();
    const [first, second] = await Promise.all(groups.map((image) => pixels(image!.data))), scale = (P - C) / 160;
    const spot = (sheet: typeof first, x: number, y: number, top: number, color: (r: number, g: number, b: number) => boolean) => {
      const px = Math.round((x - 300) * scale + (P - 160 * scale) / 2), py = Math.round(C + (841.89 - y - top) * scale);
      return sheet.share({ x0: px - 3, y0: py - 3, x1: px + 3, y1: py + 3 }, color) > 0.9;
    };
    const green = (r: number, g: number, b: number) => g > 180 && r < 90 && b < 90, blue = (r: number, g: number, b: number) => b > 180 && r < 90 && g < 90, white = (r: number, g: number, b: number) => Math.min(r, g, b) > 230;
    expect({ moved: spot(first, 330, 420, 350, red), scaled: spot(first, 330, 360, 350, green), wide: spot(first, 330, 345, 350, blue), clipped: spot(first, 380, 430, 350, (r, g, b) => r > 180 && b > 180 && g < 90),
      beside: spot(first, 420, 430, 350, white), shown: spot(second, 340, 250, 520, dark), hidden: spot(second, 430, 250, 520, white) })
      .toEqual({ moved: true, scaled: true, wide: true, clipped: true, beside: true, shown: true, hidden: true });
  });

  it("draws the close view as large as the group asks, and says its size", SPAWN, async () => {
    const [near] = evidencePlan().groups, close = { ...near, detail: { x0: 560, y0: 360, x1: 640, y1: 440 }, context: { x0: 400, y0: 200, x1: 800, y1: 600 } };
    const { issue, groups } = await renderGroupEvidence(await plan(), { page: 1, legends: [], groups: [close] });
    expect(issue).toBeNull();
    const { share } = await pixels(groups[0]!.data), scale = (P - C) / 80, y = C + 40 * scale;
    // The pipe is 2 pt wide: 12 pixels at this size, 6 at the usual one.
    expect(share({ x0: 20, y0: Math.round(y - 5), x1: P - 20, y1: Math.round(y + 5) }, red)).toBeGreaterThan(0.95);
    expect(share({ x0: P + 20, y0: Math.round(y - 5), x1: 2 * P - 20, y1: Math.round(y + 5) }, red)).toBeGreaterThan(0.95);
  });

  it("starts the page's analysis before its plan: ready once the child has the PDF, drawn later, or cancelled unused", SPAWN, async () => {
    const bytes = await plan();
    const session = startGroupEvidenceRender(bytes, 1);
    await session.ready;
    // The caller computes its evidence here; the child is analysing the page meanwhile.
    const drawn = await session.draw(evidencePlan());
    expect(drawn.issue).toBeNull();
    expect(drawn.groups[0]?.width).toBe(2 * P);
    // A plan sent twice is drawn once.
    expect(await session.draw(evidencePlan())).toBe(drawn);
    const unused = startGroupEvidenceRender(bytes, 1);
    await unused.ready;
    unused.cancel();
    expect(await unused.draw(evidencePlan())).toMatchObject({ groups: [null], legends: [null] });
  });

  it("reports when the overview and its windows had to be drawn without annotations", SPAWN, async () => {
    const doc = await PDFDocument.load(await plan());
    const broken = doc.context.register(doc.context.stream("BT 10 10 Td (X) Tj ET", {
      Type: "XObject", Subtype: "Form", BBox: [0, 0, 100, 100],
    }));
    const annotation = doc.context.register(doc.context.obj({
      Type: "Annot", Subtype: "Square", Rect: [400, 250, 500, 350], AP: { N: broken },
    }));
    doc.getPage(0).node.set(PDFName.of("Annots"), doc.context.obj([annotation]));
    const images = await renderGroupEvidence(await doc.save(), evidencePlan());
    expect(images).toMatchObject({ issue: null, dropped_images: 0, annotations_omitted: true });
    expect(images.groups[0]?.width).toBe(2 * P);
  });

  it("keeps what a page paints after a raster above the bound, and counts that raster", SPAWN, async () => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([1190.55, 841.89]);
    const side = 4000;
    const raster = doc.context.register(doc.context.flateStream(new Uint8Array((side / 8) * side).fill(0xff), {
      Type: "XObject", Subtype: "Image", Width: side, Height: side, ColorSpace: "DeviceGray", BitsPerComponent: 1,
    }));
    page.node.setXObject(PDFName.of("Im0"), raster);
    page.pushOperators(pushGraphicsState(), concatTransformationMatrix(100, 0, 0, 100, 450, 250), drawObject("Im0"), popGraphicsState());
    page.drawText("LEGENDE FICTIVE", { x: 40, y: 841.89 - 80, size: 14, font, color: rgb(0, 0, 0) });
    const result = await renderGroupEvidence(await doc.save(), { page: 1, legends: [{ box: { x0: 30, y0: 55, x1: 230, y1: 90 }, scale: 5 }], groups: [] });
    expect(result.issue).toBeNull();
    expect(result.dropped_images).toBe(1);
    expect((await pixels(result.legends[0]!.data)).share({ x0: 0, y0: 0, x1: 1000, y1: 175 }, dark)).toBeGreaterThan(0.03);
  });

  it("returns the reason instead of throwing: no canvas, a JPEG over budget, a child past its deadline, bytes that are no PDF", SPAWN, async () => {
    const bytes = await plan();
    await expect(renderGroupEvidence(bytes, evidencePlan(), { canvasPath: null })).resolves.toMatchObject({ groups: [null], legends: [null], issue: "canvas_unavailable" });
    await expect(renderGroupEvidence(bytes, evidencePlan(), { maxBytes: 200 })).resolves.toMatchObject({ groups: [null], issue: "too_large" });
    await expect(renderGroupEvidence(bytes, evidencePlan(), { timeoutMs: 1 })).resolves.toMatchObject({ groups: [null], legends: [null], issue: "timeout" });
    await expect(renderGroupEvidence(new Uint8Array([1, 2, 3, 4]), evidencePlan())).resolves.toMatchObject({ groups: [null], issue: "render_failed" });
  });
});

/** A group of `evidencePlan`'s page: A's window at x0 (C's around it), its pipe in `color`. */
function group(alias: string, x0: number, color = "#ff0000"): EvidenceImagePlan["groups"][number] {
  return { alias, detail: { x0, y0: 320, x1: x0 + 160, y1: 480 }, context: { x0: x0 - 320, y0: 0, x1: x0 + 480, y1: 800 },
    paths: [{ color, width: 2, outline: false, points: [300, 400, 900, 400] }], points: { drawn: 2, total: 2 } };
}

describe("images of a page as they are drawn (group-evidence-render-server.ts, TI-704 latency)", () => {
  it("hands each image over as soon as it is drawn, before the drawing ends, the same as in the result", SPAWN, async () => {
    const session = startGroupEvidenceRender(await plan(), 1);
    const events: Array<GroupImageEvent & { ended: boolean; at: number }> = [];
    let ended = false;
    const drawn = session.draw({ legends: evidencePlan().legends, groups: [group("groupe_01", 520), group("groupe_02", 300), group("groupe_03", 700)] },
      (event) => events.push({ ...event, ended, at: performance.now() }));
    void drawn.then(() => { ended = true; });
    const result = await drawn;
    expect(result.issue).toBeNull();
    expect(events.map((event) => [event.kind, event.index, event.ended])).toEqual([["legends", 0, false], ["groups", 0, false], ["groups", 1, false],
      ["groups", 2, false]]);
    expect(events.map((event) => event.image.data)).toEqual([result.legends[0]?.data, ...result.groups.map((image) => image?.data)]);
    // Each as drawn, never all at the end: two groups' windows are drawn between the first group's image and the last's.
    expect(events[3].at - events[1].at).toBeGreaterThanOrEqual(Math.min(result.render_ms.groups[1] ?? 0, result.render_ms.groups[2] ?? 0));
  });

  it("draws the windows two groups share once, pixel for pixel the image each gets alone", SPAWN, async () => {
    const bytes = await plan();
    const shared = [group("groupe_01", 520), group("groupe_02", 520, "#0000ff"), group("groupe_03", 300)];
    const together = await renderGroupEvidence(bytes, { page: 1, legends: [], groups: shared });
    expect(together.issue).toBeNull();
    // groupe_02 reuses A's and C's windows of groupe_01.
    expect(together.reused_windows).toBe(2);
    const alone = await renderGroupEvidence(bytes, { page: 1, legends: [], groups: [shared[1]] });
    expect(alone.reused_windows).toBe(0);
    expect(together.groups[1]?.data).toBe(alone.groups[0]?.data);
    expect(together.groups[0]?.data).not.toBe(together.groups[1]?.data);
  });

  it("splits a page between processes, each window in one, with the images of one process under their own indexes", SPAWN, async () => {
    const bytes = await plan();
    const groups = [group("groupe_01", 520), group("groupe_02", 300), group("groupe_03", 520, "#0000ff"), group("groupe_04", 700)];
    const full = { legends: evidencePlan().legends, groups };
    const one = await startGroupEvidenceRender(bytes, 1).draw(full);
    const events: GroupImageEvent[] = [];
    const split = startGroupEvidenceRenders(bytes, 1, { sessions: 2 });
    await split.ready;
    const two = await split.draw(full, (event) => events.push(event));
    expect(two.issue).toBeNull();
    expect(two.legends.map((image) => image?.data)).toEqual(one.legends.map((image) => image?.data));
    expect(two.groups.map((image) => image?.data)).toEqual(one.groups.map((image) => image?.data));
    expect(events.filter((event) => event.kind === "groups").map((event) => event.index).sort()).toEqual([0, 1, 2, 3]);
    expect(two.reused_windows).toBe(2);
    // Cancelled before its plan: no image drawn.
    const unused = startGroupEvidenceRenders(bytes, 1, { sessions: 2 });
    unused.cancel();
    expect(await unused.draw(full)).toMatchObject({ groups: [null, null, null, null] });
  });

  it("gives the groups of one window to one process, the others to the least busy, in the plan's order", () => {
    const at = (x0: number) => group("g", x0);
    // Six groups, two windows shared: each window in one process (a window drawn costs more than one reused), the load
    // balanced; the legends counted on the first, which draws them.
    expect(renderShares([at(100), at(300), at(100), at(500), at(700), at(300)], 2)).toEqual([0, 1, 0, 1, 0, 1]);
    expect(renderShares([at(100), at(300), at(500)], 3, 2)).toEqual([1, 2, 0]);
    expect(renderShares([at(100), at(300)], 1)).toEqual([0, 0]);
  });

  it("draws with one process after the extraction on a server, with up to 3 beside it in local mode as the machine allows", () => {
    const GiB = 2 ** 30;
    expect(groupEvidenceRenderPlan("server", { cores: 18, memoryBytes: 64 * GiB })).toEqual({ sessions: 1, withExtraction: false });
    expect(groupEvidenceRenderPlan("local", { cores: 18, memoryBytes: 64 * GiB })).toEqual({ sessions: 3, withExtraction: true });
    // A process per 8 GiB: 16 GiB beside a development server and a browser hold two (some 5 GB with the extraction).
    expect(groupEvidenceRenderPlan("local", { cores: 18, memoryBytes: 16 * GiB }).sessions).toBe(2);
    expect(groupEvidenceRenderPlan("local", { cores: 18, memoryBytes: 8 * GiB }).sessions).toBe(1);
    expect(groupEvidenceRenderPlan("local", { cores: 3, memoryBytes: 64 * GiB }).sessions).toBe(1);
  });
});
