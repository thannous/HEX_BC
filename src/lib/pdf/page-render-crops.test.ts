import { createCanvas, loadImage } from "@napi-rs/canvas";
import { degrees, PDFDocument, rgb } from "pdf-lib";
import { describe, expect, it } from "vitest";

import { renderPdfPages, type PdfPageCrop } from "@/lib/pdf/page-render-server";

// The `crops` mode of renderPdfPages: the zones and the examples of the object reading. A real process, PDF.js and
// canvas, on a fictional page. Ways it could send the wrong picture:
// - a turned page or an offset of the wrong sign shows another place; what lies outside the page's own box is shown;
// - a mask misses its edge, or is painted after the ink is counted, so an empty zone is paid for;
// - the outline covers a symbol that touches the frame, the veil reaches inside it, the code is not printed;
// - a page whose picture was left out is taken for a page without object;
// - strokes drawn over a page change the pictures that have none, colour the page printed below, or are lost when they are many.

const SPAWN = { timeout: 90_000 } as const;
const limits = { timeoutMs: 60_000, maxHeapMb: 384 };

/** Page space, y down: a red square at x 100-200, y 50-150, a blue one at x 400-500, y 250-350, on a 600 x 400 page. */
async function twoSquares(rotate = 0) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([600, 400]);
  page.setRotation(degrees(rotate));
  page.drawRectangle({ x: 100, y: 250, width: 100, height: 100, color: rgb(1, 0, 0) });
  page.drawRectangle({ x: 400, y: 50, width: 100, height: 100, color: rgb(0, 0, 1) });
  return doc.save();
}

async function pictures(bytes: Uint8Array, crops: PdfPageCrop[], masks?: PdfPageCrop["box"][]) {
  const result = await renderPdfPages(bytes, { pages: [1], image: { mode: "crops", crops, masks }, limits });
  expect(result.status).toBe("complete");
  const page = result.pages[0];
  return Promise.all(page.crops!.map(async (crop) => {
    if (!crop) throw new Error(`no picture: ${page.imageIssue}`);
    const image = await loadImage(Buffer.from(crop.data, "base64"));
    const context = createCanvas(image.width, image.height).getContext("2d");
    context.drawImage(image, 0, 0);
    return { ...crop, droppedImages: page.droppedImages, at: (x: number, y: number) => [...context.getImageData(x, y, 1, 1).data.slice(0, 3)],
      dark: (x: number, y: number, w: number, h: number) => {
        const { data } = context.getImageData(x, y, w, h);
        let count = 0;
        for (let i = 0; i < data.length; i += 4) if (data[i] < 60 && data[i + 1] < 60 && data[i + 2] < 60) count += 1;
        return count;
      } };
  }));
}

const RED = [255, 0, 0], BLUE = [0, 0, 255], WHITE = [255, 255, 255], PINK = [255, 0, 200];

describe("pictures of the crops mode", () => {
  it("draws each box at its own scale, frames it from outside and veils only the margin", SPAWN, async () => {
    const [zone, example] = await pictures(await twoSquares(), [
      { box: { x0: 50, y0: 0, x1: 350, y1: 200 }, scale: 2, frame: { x0: 100, y0: 50, x1: 300, y1: 150 }, code: "K7MP" },
      { box: { x0: 380, y0: 230, x1: 520, y1: 370 }, scale: 3, frame: { x0: 395, y0: 245, x1: 505, y1: 355 } },
    ]);
    expect([zone.width, zone.height]).toEqual([600, 400]);
    // The red square touches the frame's left, top and bottom edges: not one of its pixels is covered.
    expect(zone.at(100, 100)).toEqual(RED);
    expect(zone.at(299, 299)).toEqual(RED);
    expect(zone.at(400, 200)).toEqual(WHITE);
    expect(zone.at(98, 200)).toEqual(PINK);
    expect(zone.at(501, 200)).toEqual(PINK);
    expect(zone.at(550, 380)).toEqual([224, 227, 233]);
    expect(zone.inkPixels).toBe(200 * 200);
    // The code is the only dark ink of the margin above the frame.
    expect(zone.dark(100, 0, 300, 95)).toBeGreaterThan(200);
    expect([example.width, example.height]).toEqual([420, 420]);
    expect(example.at(210, 210)).toEqual(BLUE);
    expect(example.at(10, 10)).toEqual(WHITE);
    expect(example.at(43, 210)).toEqual(PINK);
  });

  it("follows the displayed page when it is turned", SPAWN, async () => {
    // Turned a quarter clockwise, the page is 400 wide and the red square lies at x 250-350, y 100-200.
    const [zone] = await pictures(await twoSquares(90), [{ box: { x0: 200, y0: 50, x1: 400, y1: 250 }, scale: 1, frame: { x0: 240, y0: 90, x1: 360, y1: 210 } }]);
    expect(zone.at(100, 100)).toEqual(RED);
    expect(zone.at(45, 100)).toEqual(WHITE);
    expect(zone.inkPixels).toBe(100 * 100);
  });

  it("paints a mask white before counting the ink, in the frame and in the margin", SPAWN, async () => {
    const [zone] = await pictures(await twoSquares(), [{ box: { x0: 50, y0: 0, x1: 350, y1: 200 }, scale: 2, frame: { x0: 150, y0: 50, x1: 300, y1: 150 }, code: "AAAA" }],
      [{ x0: 99.7, y0: 49.7, x1: 200.2, y1: 150.2 }]);
    expect(zone.inkPixels).toBe(0);
    expect(zone.at(250, 200)).toEqual(WHITE);
    // The masked half in the margin is veiled paper, not a veiled square.
    expect(zone.at(150, 200)).toEqual([224, 227, 233]);
  });

  it("shows nothing drawn outside the page's own box", SPAWN, async () => {
    const doc = await PDFDocument.load(await twoSquares());
    doc.getPage(0).setCropBox(0, 200, 150, 200);
    // The visible page is 150 x 200: half of the red square, at x 100-150, y 50-150.
    const [zone] = await pictures(await doc.save(), [{ box: { x0: -50, y0: -50, x1: 250, y1: 250 }, scale: 1, frame: { x0: 0, y0: 0, x1: 250, y1: 200 } }]);
    expect(zone.at(190, 150)).toEqual(RED);
    expect(zone.at(220, 150)).toEqual(WHITE);
    expect(zone.inkPixels).toBe(50 * 100);
  });

  it("counts the ink of each part, down to a hairline on a much smaller picture, after the masks", SPAWN, async () => {
    const doc = await PDFDocument.load(await twoSquares());
    doc.getPage(0).drawLine({ start: { x: 320, y: 300 }, end: { x: 380, y: 300 }, thickness: 0.01, color: rgb(0.8, 0.8, 0.8) });
    const box = { x0: 0, y0: 0, x1: 600, y1: 400 };
    const [page] = await pictures(await doc.save(), [{ box, scale: 0.5, frame: box, parts: [
      { x0: 100, y0: 50, x1: 200, y1: 150 }, { x0: 300, y0: 50, x1: 400, y1: 150 }, { x0: 0, y0: 200, x1: 300, y1: 400 }, { x0: 350, y0: 200, x1: 600, y1: 400 }] }],
      [{ x0: 390, y0: 240, x1: 510, y1: 360 }]);
    expect(page.partsInk![0]).toBe(50 * 50);
    expect(page.partsInk![1]).toBeGreaterThan(20);
    expect(page.partsInk!.slice(2)).toEqual([0, 0]);
  });

  it("sees on a small picture of a large page a symbol drawn in shapes too thin to darken a pixel", SPAWN, async () => {
    const doc = await PDFDocument.create(), size = { width: 5_669, height: 2_384 }, page = doc.addPage([size.width, size.height]);
    // Strokes exported as filled shapes: a square of 23 points, its sides 0.03 point thick, in black then in light grey.
    [[500, 0], [2_500, 0.8]].forEach(([left, grey]) => [[0, 0, 23, 0.03], [0, 23, 23, 0.03], [0, 0, 0.03, 23], [23, 0, 0.03, 23]].forEach(([x, y, width, height]) => {
      page.drawRectangle({ x: left + x, y: 500 + y, width, height, color: rgb(grey, grey, grey) });
    }));
    const box = { x0: 0, y0: 0, x1: size.width, y1: size.height }, around = (x: number) => ({ x0: x - 200, y0: 1_600, x1: x + 200, y1: 2_100 });
    const [whole, own] = await pictures(await doc.save(), [{ box, scale: 3_200 / size.width, frame: box, parts: [around(500), around(2_500), around(4_500)] },
      { box: around(2_500), scale: 5, frame: around(2_500) }]);
    expect(own.inkPixels).toBeGreaterThan(100);
    expect(whole.partsInk!.map((ink) => ink > 0)).toEqual([true, true, false]);
  });

  it("says for every picture that the page lacks an embedded image", SPAWN, async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([600, 400]);
    const canvas = createCanvas(60, 60);
    canvas.getContext("2d").fillRect(0, 0, 60, 60);
    page.drawImage(await doc.embedPng(canvas.toBuffer("image/png")), { x: 100, y: 100, width: 100, height: 100 });
    const crop = { box: { x0: 0, y0: 0, x1: 100, y1: 100 }, scale: 1, frame: { x0: 10, y0: 10, x1: 90, y1: 90 } };
    const result = await renderPdfPages(await doc.save(), { pages: [1], image: { mode: "crops", crops: [crop, crop] }, limits: { ...limits, maxEmbeddedImagePixels: 1_000 } });
    expect(result.pages[0].crops).toHaveLength(2);
    expect(result.pages[0].droppedImages).toBeGreaterThan(0);
  });

  it("draws strokes and their labels over the greyed page, and the same page untouched below", SPAWN, async () => {
    const bytes = await twoSquares(), box = { x0: 50, y0: 0, x1: 350, y1: 200 }, crop: PdfPageCrop = { box, scale: 2, frame: box };
    const overlay = { strokes: [{ color: "#0057ff", widthPx: 6, lines: [{ x0: 60, y0: 100, x1: 340, y1: 100 }, { x0: 330, y0: 150, x1: 330, y1: 260 }] }],
      labels: [{ text: "88", color: "#008a2e", box: { x0: 250, y0: 20, x1: 290, y1: 40 }, to: { x: 270, y: 100 } }] };
    const [[plain], [seen, beside]] = [await pictures(bytes, [crop]), await pictures(bytes, [{ ...crop, overlay }, crop])];
    // What has no overlay is what it always was, byte for byte, whatever is drawn beside it.
    expect(beside.data).toBe(plain.data);
    expect([seen.width, seen.height]).toEqual([600, 800]);
    const grey = seen.at(200, 150);
    expect([Math.max(...grey) - Math.min(...grey), grey[0] > 120, grey[0] < 235]).toEqual([0, true, true]);
    expect([seen.at(40, 200), seen.at(200, 200), seen.at(440, 130), seen.at(400, 60), seen.at(560, 60)]).toEqual([[0, 0x57, 255], [0, 0x57, 255], [0, 0x8a, 0x2e], [0, 0x8a, 0x2e], WHITE]);
    expect(seen.dark(404, 44, 72, 32)).toBeGreaterThan(100);
    // Below its first line, which parts the two views, the page is the one printed, even under a stroke that leaves the view.
    for (const [x, y] of [[560, 60], [40, 200], [200, 150], [200, 200], [440, 130], [440, 60]]) expect(seen.at(x, 400 + y)).toEqual(plain.at(x, y));
    expect(seen.inkPixels).toBe(plain.inkPixels);
  });

  it("draws more strokes than an argument may carry", SPAWN, async () => {
    const box = { x0: 0, y0: 0, x1: 300, y1: 200 }, lines = Array.from({ length: 6_000 }, (_, at) => ({ x0: 1.123456, y0: 1 + at / 50, x1: 99.123456, y1: 1 + at / 50 }));
    const [seen] = await pictures(await twoSquares(), [{ box, scale: 1, frame: box, overlay: { strokes: [{ color: "#0057ff", widthPx: 2, lines }], labels: [] } }]);
    expect([seen.at(50, 3), seen.at(50, 118), seen.at(50, 125)]).toEqual([[0, 0x57, 255], [0, 0x57, 255], WHITE]);
  });

  it("refuses a request it cannot draw", async () => {
    const crop: PdfPageCrop = { box: { x0: 0, y0: 0, x1: 100, y1: 100 }, scale: 1, frame: { x0: 10, y0: 10, x1: 90, y1: 90 } };
    const bytes = await twoSquares();
    for (const image of [
      { mode: "crops" as const, crops: [] },
      { mode: "crops" as const, crops: Array.from({ length: 9 }, () => crop) },
      { mode: "crops" as const, crops: [{ ...crop, scale: 40 }] },
      { mode: "crops" as const, crops: [{ ...crop, scale: 20, overlay: { strokes: [], labels: [] } }] },
      { mode: "crops" as const, crops: [{ ...crop, code: "A'B" }] },
      { mode: "crops" as const, crops: [{ ...crop, parts: [{ x0: 5, y0: 5, x1: 5, y1: 9 }] }] },
      { mode: "crops" as const, crops: [crop], masks: [{ x0: 0, y0: 0, x1: Number.NaN, y1: 1 }] },
    ]) expect((await renderPdfPages(bytes, { pages: [1], image, limits })).status).toBe("failed");
  });
});
