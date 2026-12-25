import { createCanvas, loadImage } from "@napi-rs/canvas";
import { concatTransformationMatrix, drawObject, PDFDocument, PDFName, rgb } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";

import type { ClaudePart } from "@/lib/ai/access/claude-api";
import { boundClaudeRequest, CLAUDE_IMAGE, claudeImageTokens } from "@/lib/ai/access/claude-pricing";
import type { PdfPageCrop } from "@/lib/pdf/page-render-server";
import { counted, m, page, type Stroke } from "./check.test-utils";
import { drawCheck, planCheck, type CheckPlan } from "./check-request-server";
import type { CountedLine } from "./pieces";
import { DRAWING_CHECK } from "./reader";

// The request that checks a drawing, on invented sheets. Ways to pay too much, to ask what cannot be answered or to say too much:
// - a request without a question a member could be asked; a picture Claude would reduce or refuse, a price below what is sent;
// - a number asked and shown nowhere, listed on a picture that does not show it, written over another or outside its picture;
// - a sheet full of numbers shown too small to be read, or on more pictures than announced;
// - what a line is called, or where its strokes come from in the plan's file, sent; two numbers that touch in one colour.

const SIZE: [number, number] = [1191, 842];
const plan = (lines: CountedLine[], size = SIZE) => planCheck({ page: 1, reading: page(undefined, size), lines });
function planned(lines: CountedLine[], size?: [number, number]): CheckPlan {
  const check = plan(lines, size);
  if (typeof check === "string") throw new Error(`Expected a request: ${check}`);
  return check;
}
const texts = (parts: ReadonlyArray<{ type: string; text?: string }>) => parts.flatMap(({ text }) => text ?? []);
const facts = (parts: ReadonlyArray<{ type: string; text?: string }>) => (JSON.parse(/^<faits>\n(.*)\n<\/faits>\n/.exec(texts(parts).at(-1)!)![1]) as { numeros: Array<Record<string, unknown>> }).numeros;
const width = (box: PdfPageCrop["box"]) => box.x1 - box.x0;

/** A grid of short pipes, far enough apart to have a number each. */
const grid = (columns: number, rows: number, step: number, length: number, [x, y] = [30, 30]): Stroke[] =>
  Array.from({ length: columns * rows }, (_, at) => [x + step * (at % columns), y + step * Math.floor(at / columns), x + step * (at % columns) + length, y + step * Math.floor(at / columns)]);

describe("what is asked", () => {
  it("tells of each number its network, its length and where it is seen, and nothing else of its line", () => {
    const { parts, pieces, views } = planned([counted("0f3c-ligne", "HW", [[100, 100, 300, 100], [100, 103, 300, 103]], { groups: ["calque secret"], sub_network: "Nom du projet" }), counted("autre", "EU", [[900, 700, 1000, 700]])]);
    expect(facts(parts)).toEqual([{ n: 1, reseau: "HW", longueur_m: m(400), longe_m: m(200), vues: [1] }, { n: 2, reseau: "EU", longueur_m: m(100), vues: [2] }]);
    expect(pieces.map(({ n }) => n)).toEqual([1, 2]);
    expect(texts(parts).slice(0, -1)).toEqual(["La feuille entière.", "Vue 1 : numéros 1.", "Vue 2 : numéros 2."]);
    expect(texts(parts).at(-1)).toMatch(/\n\nDonne ton avis sur ces 2 numéros\.$/);
    expect(texts(planned([counted("a", "EF", [[100, 100, 300, 100]])]).parts).at(-1)).toMatch(/\n\nDonne ton avis sur ce numéro\.$/);
    expect(views.map(({ numbers }) => numbers)).toEqual([[], [1], [2]]);
    expect(JSON.stringify(parts)).not.toMatch(/0f3c|secret|projet/);
  });

  it("asks nothing when no line without a size is long enough for a question", () => {
    expect(plan([])).toBe("nothing");
    expect(plan([counted("sized", "EF", [[100, 100, 900, 100]], { dn: 20 }), counted("short", "EF", [[100, 200, 140, 200]])])).toBe("nothing");
    // Short pieces of one line make a question together, those of a shorter line do not.
    const asked = planned([counted("a", "EF", grid(4, 1, 60, 30)), counted("b", "EU", [[100, 300, 140, 300]])]);
    expect(asked.pieces.map(({ network }) => network)).toEqual(["EF", "EF", "EF", "EF"]);
    expect(DRAWING_CHECK.minDoubt_m).toBe(1);
  });

});

describe("where it is shown", () => {
  const cases: Array<[string, CheckPlan]> = [["a dense corner", planned([counted("a", "EF", grid(12, 10, 32, 22))])], ["a whole A0 sheet", planned([counted("a", "EF", grid(20, 10, 160, 60))], [3370, 2384])],
    ["a strip", planned([counted("a", "EF", grid(20, 1, 160, 60))], [3370, 300])], ["one pipe at the edge", planned([counted("a", "EF", [[2, 2, 2, 120]])])]];

  it.each(cases)("writes every number of %s, on its pictures, clear of the others", (_, { views, pieces }) => {
    expect(views.length).toBeLessThanOrEqual(1 + DRAWING_CHECK.maxPlaces);
    expect(new Set(views.flatMap(({ numbers }) => numbers))).toEqual(new Set(pieces.map(({ n }) => n)));
    for (const { box, scale, numbers, overlay: { labels, strokes } } of views) {
      expect([...new Set(labels.map(({ text }) => Number(text)))].sort((a, b) => a - b)).toEqual(numbers);
      const inside = ({ x0, y0, x1, y1 }: PdfPageCrop["box"]) => x0 >= box.x0 && y0 >= box.y0 && x1 <= box.x1 && y1 <= box.y1;
      expect(labels.filter((label) => !inside(label.box) || !inside({ x0: label.to.x, y0: label.to.y, x1: label.to.x, y1: label.to.y }))).toEqual([]);
      labels.forEach(({ box: a }, index) => labels.slice(index + 1).forEach(({ box: b }) => expect(a.x1 < b.x0 || b.x1 < a.x0 || a.y1 < b.y0 || b.y1 < a.y0).toBe(true)));
      // As large as the text of a plan is printed.
      if (labels.length) expect((labels[0].box.y1 - labels[0].box.y0) * scale).toBeCloseTo(28);
      // A stroke has the colour of its number.
      for (const { text, color, to } of labels) expect(strokes.find((stroke) => stroke.color === color && stroke.lines.some((line) => Math.min(line.x0, line.x1) - 0.1 <= to.x && Math.max(line.x0, line.x1) + 0.1 >= to.x
        && Math.min(line.y0, line.y1) - 0.1 <= to.y && Math.max(line.y0, line.y1) + 0.1 >= to.y)), text).toBeDefined();
    }
  });

  it("comes as close as the places allow", () => {
    const closest = (check: CheckPlan) => Math.min(...check.views.slice(1).map(({ scale }) => scale));
    expect(closest(cases[0][1])).toBeGreaterThan(3.9);
    expect(closest(cases[1][1])).toBeGreaterThan(1.5);
    expect(closest(cases[1][1])).toBeLessThan(3);
    // A place smaller than a picture is shown with what surrounds it, inside the sheet.
    const [, near] = cases[3][1].views;
    expect([near.box.x0, near.box.y0]).toEqual([0, 0]);
    expect(width(near.box)).toBeGreaterThan(300);
  });

  it("gives another colour to the number beside", () => {
    const { views: [, near] } = planned([counted("a", "EF", [[100, 100, 300, 100]]), ...(["ECS", "EU", "EV", "EP", "GAZ", "RECS"] as const).map((network, at) => counted(network, network, [[100, 105 + 5 * at, 290 - at, 105 + 5 * at]]))]);
    expect(new Set(near.overlay.strokes.map(({ color }) => color)).size).toBe(7);
  });

  it.each<[string, Stroke, x: number, y: number]>([["touches", [120, 98, 180, 98], 100, 106], ["crosses", [200, 20, 200, 130], 204, 30]])("in a crowd that has all the colours, gives a number another one than the number it %s", (_, last, x, y) => {
    const crowd = (["ECS", "EU", "EV", "EP", "GAZ", "RECS", "EFA"] as const).map((network, at) => counted(network, network, [[x, y + 4 * at, x + 190 - at, y + 4 * at]]));
    const { views: [, { overlay: { strokes } }], pieces } = planned([counted("a", "EF", [[100, 100, 300, 100]]), ...crowd, counted("last", "EU", [last])]);
    expect(pieces).toHaveLength(9);
    const colorOf = ([x0, y0]: Stroke) => strokes.find(({ lines }) => lines.some((line) => Math.abs(line.x0 - x0) < 0.1 && Math.abs(line.y0 - y0) < 0.1))!.color;
    expect(new Set(strokes.map(({ color }) => color)).size).toBe(8);
    expect(colorOf(last)).not.toBe(colorOf([100, 100, 300, 100]));
  });

  it("sends what Claude reads whole, and at most twenty pictures", () => {
    for (const [, { parts }] of cases) {
      const pictures = parts.flatMap((part) => (part.type === "image" ? [part] : []));
      expect(pictures.length).toBeLessThanOrEqual(20);
      for (const picture of pictures) {
        expect(Math.max(picture.width, picture.height)).toBeLessThanOrEqual(CLAUDE_IMAGE.maxEdgePx);
        expect(claudeImageTokens(picture)).toBeLessThanOrEqual(CLAUDE_IMAGE.maxTokens);
      }
    }
  });
});

const SPAWN = { timeout: 90_000 } as const;

describe("what is drawn", () => {
  let bytes: Uint8Array, check: CheckPlan, drawn: ClaudePart[];
  beforeAll(async () => {
    const doc = await PDFDocument.create(), sheet = doc.addPage(SIZE);
    doc.setTitle("Titre jamais envoyé");
    sheet.drawLine({ start: { x: 100, y: 742 }, end: { x: 300, y: 742 }, thickness: 1, color: rgb(1, 0, 0) });
    sheet.drawRectangle({ x: 150, y: 600, width: 60, height: 60, color: rgb(0, 1, 0) });
    bytes = await doc.save();
    check = planned([counted("a", "EF", [[100, 100, 300, 100]])]);
    const parts = await drawCheck(bytes, check);
    if (!parts) throw new Error("Expected pictures.");
    drawn = parts;
  }, SPAWN.timeout);

  it("fills every picture planned, never larger, and costs no more than was announced", () => {
    expect(drawn.map(({ type }) => type)).toEqual(["text", "image", "text", "image", "text"]);
    drawn.forEach((part, index) => {
      const expected = check.parts[index];
      if (part.type === "text" || expected.type === "text") return expect(part).toEqual(expected);
      expect([expected.width - part.width, expected.height - part.height]).toEqual([expect.toBeOneOf([0, 1]), expect.toBeOneOf([0, 1, 2])]);
    });
    expect(boundClaudeRequest({ ...check.request, parts: drawn })).toBeLessThanOrEqual(check.boundNanoUsd);
    expect(check.expectedNanoUsd).toBeLessThan(check.boundNanoUsd);
    expect(JSON.stringify([check.request, texts(drawn)])).not.toContain("jamais envoyé");
  });

  it("shows the counted stroke in its number's colour above, and the plan as printed below", async () => {
    const part = drawn[3], { scale, box, overlay } = check.views[1];
    if (part.type !== "image") throw new Error("Expected a picture.");
    const image = await loadImage(Buffer.from(part.data, "base64")), context = createCanvas(image.width, image.height).getContext("2d");
    context.drawImage(image, 0, 0);
    const at = (x: number, y: number, below: boolean) => [...context.getImageData(Math.round((x - box.x0) * scale), Math.round((y - box.y0) * scale) + (below ? image.height / 2 : 0), 1, 1).data.slice(0, 3)];
    const [stroke] = overlay.strokes;
    expect(at(120, 100, false)).toEqual(stroke.color.match(/\d+/g)!.map(Number));
    expect(at(120, 100, true)).toEqual([255, 0, 0]);
    expect(at(180, 212, true)).toEqual([0, 255, 0]);
    const [r, g, b] = at(180, 212, false);
    expect([r === g && g === b, r < 250]).toEqual([true, true]);
  });

  it("gives nothing to send when the sheet cannot be drawn whole, or not at all", SPAWN, async () => {
    const pdf = await PDFDocument.load(bytes), sheet = pdf.getPage(0), side = 6_400;
    sheet.node.setXObject(PDFName.of("Fond"), pdf.context.register(pdf.context.flateStream(new Uint8Array((side / 8) * side).fill(0xff), {
      Type: "XObject", Subtype: "Image", Width: side, Height: side, ColorSpace: "DeviceGray", BitsPerComponent: 1 })));
    sheet.pushOperators(concatTransformationMatrix(50, 0, 0, 50, 900, 100), drawObject("Fond"));
    await expect(drawCheck(await pdf.save(), check)).resolves.toBeNull();
    await expect(drawCheck(new Uint8Array([1, 2, 3]), check)).resolves.toBeNull();
    await expect(drawCheck(bytes, { ...check, page: 2 })).resolves.toBeNull();
  });
});
