import { createCanvas } from "@napi-rs/canvas";
import { describe, expect, it } from "vitest";

import { combinePrintedViews, pointedView, printedFrames, printedViews, type PrintedViews } from "./printed-scale-views";

const plan = { x0: 20, y0: 20, x1: 230, y1: 200 };
const detail = { x0: 300, y0: 20, x1: 510, y1: 200 };
const label = (str: string, x: number, y = 55) => ({ str, x, y, width: 110, height: 12, angle: 0 });
const words = [label("PLAN RDC", 40), label("Échelle 1/100", 40, 100), label("Détail A", 330)];
const ratio = label("ECHELLE 1/50", 330, 100);
const pts = [{ x: 340, y: 120 }, { x: 480, y: 140 }];

describe("printed views", () => {
  it.each([1, 1.4, 2])("pairs the printed ink with the title and ratio at zoom %s", zoom => {
    const size = { width: 600, height: 250 };
    const canvas = createCanvas(size.width * zoom, size.height * zoom);
    const context = canvas.getContext("2d");
    context.scale(zoom, zoom);
    context.fillStyle = "#fff";
    context.fillRect(0, 0, size.width, size.height);
    context.lineWidth = 2;
    for (const rect of [plan, detail]) context.strokeRect(rect.x0, rect.y0, rect.x1 - rect.x0, rect.y1 - rect.y0);
    const frames = printedFrames(context.getImageData(0, 0, canvas.width, canvas.height), size);
    const reading: PrintedViews = { views: printedViews(frames, [...words, ratio]) };
    expect(reading.views.map(({ title, ratio }) => [title, ratio])).toEqual([["PLAN RDC", 100], ["Détail A", 50]]);
    expect(pointedView(reading, pts)).toMatchObject({ ratio: 50, mention: { x0: 330, y1: 100 } });
    expect(pointedView(reading, [pts[0], { x: 130, y: 150 }])).toBeNull();
    expect(pointedView(reading, [{ x: 255, y: 120 }, { x: 265, y: 120 }])).toBeNull();
    // A cut frame does not offer a ratio.
    context.clearRect(285, 89, 36, 45);
    expect(printedFrames(context.getImageData(0, 0, canvas.width, canvas.height), size)).toHaveLength(1);
  });

  it.each([
    ["absent", []], ["ambiguous", [ratio, label("Échelle 1:20", 330, 178)]],
    ["unreadable", [label("Echelle 1/5O", 330, 95)]],
    ["clipped", [{ ...ratio, clipped: true }]],
    ["outside", [{ ...ratio, y: 340 }]],
    ["partial", [{ ...ratio, x: 299 }]],
    ["weak recognition", [{ ...ratio, confidence: 0.63 }]],
    ["folio", [label("Page 1/50", 330, 95)]],
    ["two titles", [ratio, label("Détail B", 330, 85)]],
  ] as const)("does not borrow the neighbouring scale when %s", (_, extra) => {
    const reading: PrintedViews = { views: printedViews([plan, detail], [...words, ...extra]) };
    expect(reading.views[0].ratio).toBe(100);
    expect(pointedView(reading, pts)?.ratio ?? null).toBeNull();
  });

  it("does not promote a title or a ratio to the enclosing border, nor reuse a previous index", () => {
    const frames = [plan, detail, { x0: 2, y0: 2, x1: 545, y1: 245 }];
    const a: PrintedViews = { views: printedViews(frames, [...words, ratio]) };
    const b: PrintedViews = { views: printedViews(frames, [...words, { ...ratio, x: 235, width: 52 }]) };
    expect(pointedView(a, pts)?.ratio).toBe(50);
    expect(pointedView(b, pts)?.ratio).toBeNull();
    expect(pointedView(a, pts)?.ratio).toBe(50);
    expect(pointedView(b, [pts[0], { x: 300, y: 145 }])).toBeNull();
    expect(printedViews([plan, { ...detail, x0: 220 }], [...words, ratio])).toEqual([]);
  });

  it("uses OCR for a missing ratio on a hybrid scan but never to resolve a contradiction", () => {
    const frames = [plan, detail];
    const ocr = printedViews(frames, [...words, ratio]);
    const read = (pdf: typeof words) => pointedView(combinePrintedViews(printedViews(frames, pdf), pdf, ocr), pts);
    expect(read([])).toMatchObject({ ratio: 50, ocr: true });
    expect(read([ratio])).toBeNull();
    expect(read([label("Détail A", 330), label("Détail B", 330, 120)])).toBeNull();
    expect(read(words)).toMatchObject({ ratio: 50, ocr: true });
    const conflict = label("Échelle 1/20", 330, 160);
    expect(read([...words, conflict])?.ratio).toBeNull();
    expect(read([...words, conflict, ratio])?.ratio).toBeNull();
    expect(read([...words, label("Échelle 1/?", 330, 95)])?.ratio).toBeNull();
  });
});
