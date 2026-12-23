import { createCanvas, loadImage } from "@napi-rs/canvas";
import { degrees, PDFDocument, rgb } from "pdf-lib";
import { describe, expect, it } from "vitest";

import { renderPdfPages, type PdfPageCrop } from "@/lib/pdf/page-render-server";

// The `crops` mode of renderPdfPages: the zones and the examples of the object reading. A real process, PDF.js and
// canvas, on a fictional page. Ways it could send the wrong picture:
// - a turned page or an offset of the wrong sign shows another place; what lies outside the page's own box is shown;
// - a mask misses its edge, or is painted after the ink is counted, so an empty zone is paid for;
// - the outline covers a symbol that touches the frame, the veil reaches inside it, the code is not printed;
// - a page whose picture was left out is taken for a page without object.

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

  it("refuses a request it cannot draw", async () => {
    const crop: PdfPageCrop = { box: { x0: 0, y0: 0, x1: 100, y1: 100 }, scale: 1, frame: { x0: 10, y0: 10, x1: 90, y1: 90 } };
    const bytes = await twoSquares();
    for (const image of [
      { mode: "crops" as const, crops: [] },
      { mode: "crops" as const, crops: Array.from({ length: 9 }, () => crop) },
      { mode: "crops" as const, crops: [{ ...crop, scale: 40 }] },
      { mode: "crops" as const, crops: [{ ...crop, code: "A'B" }] },
      { mode: "crops" as const, crops: [crop], masks: [{ x0: 0, y0: 0, x1: Number.NaN, y1: 1 }] },
    ]) expect((await renderPdfPages(bytes, { pages: [1], image, limits })).status).toBe("failed");
  });
});
