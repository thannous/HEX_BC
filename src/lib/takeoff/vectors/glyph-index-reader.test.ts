// Ways the browser's reading of a font embedded without its character table (glyph-index-reader.ts) could give a text
// characters the page does not print, or cost the viewer more than it can afford, each checked below on fictional PDFs
// (glyph-index-text.test-fixtures.ts) read by pdf.js's legacy build, as Node needs:
// 1. a page read otherwise than the server reads it (extractVectorPage): the same PDFs give the same texts;
// 2. a font still loading taken for no font, or a font never resolved decoded on guesses;
// 3. a font that must stay unread (unknown order, no file, codes that are not its glyphs, a file past the limits)
//    decoded;
// 4. annex texts that are not the viewer's mixed into the viewer's;
// 5. an annex task opened for a page without glyph indices, opened again for each page, left open, or retried on a
//    source that cannot be opened, a page that outlasts its time or a font never resolved; a page pdf.js cannot read
//    that stops the reading of the next ones;
// 6. a glyph filed under the wrong font when a saved state, a form or an ExtGState changes the font;
// 7. a font decided on from the start of an operator list pdf.js cut short without a word (issue #1675).
import { PDFDocument, PDFName, PDFNumber, StandardFonts, type PDFObject } from "pdf-lib";
import type { PDFPageProxy } from "pdfjs-dist";
import { describe, expect, it, vi } from "vitest";

import { extractVectorPage } from "@/lib/takeoff/vectors/extraction";
import {
  createGlyphIndexReader, type GlyphIndexPage, type GlyphIndexReader, type GlyphIndexTask,
} from "@/lib/takeoff/vectors/glyph-index-reader";
import { readFontShows } from "@/lib/takeoff/vectors/glyph-index-shows.mjs";
import { GLYPH_INDEX_FONT_LIMITS } from "@/lib/takeoff/vectors/glyph-index-text";
import {
  contoursFor, glyphOf, glyphs, registerGlyphIndexFont, showGlyphs, type GlyphIndexPdfFont,
} from "@/lib/takeoff/vectors/glyph-index-text.test-fixtures";

const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
const SPAWN = { timeout: 90_000, concurrent: true } as const;

const LINES = ["ECHELLE 1/100ème", "14.02 m²", "Lot 3 : sanitaires"];
const DRAWN = contoursFor(LINES.join(""), 241);
const CODED = LINES.map(glyphs);
const ARIAL = { name: "ABCDEF+ArialMT", contours: DRAWN };

type Page = { font?: GlyphIndexPdfFont & { name: string }; lines?: readonly string[]; plain?: readonly string[]; second?: string };

/** A PDF whose pages show their lines in a font coded by glyph index (F1), and their plain lines in Helvetica (F2); `second` precedes the second line. */
async function pdfOf(pages: readonly Page[]) {
  const doc = await PDFDocument.create();
  const helvetica = await doc.embedFont(StandardFonts.Helvetica);
  for (const { font, lines = LINES, plain = [], second = "" } of pages) {
    const page = doc.addPage([400, 300]);
    const fonts: Record<string, PDFObject> = { F2: helvetica.ref };
    if (font) fonts.F1 = registerGlyphIndexFont(doc, font.name, font);
    page.node.set(PDFName.of("Resources"), doc.context.obj({ Font: doc.context.obj(fonts) }));
    const content = [
      ...(font ? lines.map((line, index) => `${index === 1 ? second : ""} BT /F1 10 Tf 100 ${50 + 30 * index} Td ${showGlyphs(line)} ET`) : []),
      ...plain.map((line, index) => `BT /F2 10 Tf 20 ${280 - 20 * index} Td (${line}) Tj ET`),
    ];
    page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream(content.join("\n"))));
  }
  return doc.save();
}

/** The texts of a page as the viewer's task reads them: the text content's items that carry a str. */
async function shownTexts(bytes: Uint8Array, pageNumber: number) {
  const task = pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: true, verbosity: 0 });
  try {
    const page = await (await task.promise).getPage(pageNumber);
    return (await page.getTextContent()).items.flatMap((item) => ("str" in item ? [item.str] : []));
  } finally {
    await task.destroy();
  }
}

type Log = { opened: number; destroyed: number; calls: string[] };

/** What the annex task does: the pages it reads, through `adapt` when a test changes what pdf.js gives. */
function annex(bytes: Uint8Array, log: Log, adapt: (page: PDFPageProxy) => Partial<GlyphIndexPage> = () => ({})) {
  return (): GlyphIndexTask => {
    log.opened += 1;
    const task = pdfjs.getDocument({ data: bytes.slice(), useSystemFonts: true, fontExtraProperties: true, stopAtErrors: true, verbosity: 0 });
    return {
      promise: task.promise.then((document) => ({
        getPage: async (pageNumber: number) => {
          const page = await document.getPage(pageNumber);
          return {
            getTextContent: () => { log.calls.push(`text ${pageNumber}`); return page.getTextContent(); },
            getOperatorList: (params) => { log.calls.push(`operators ${pageNumber}`); return page.getOperatorList(params); },
            cleanup: () => page.cleanup(),
            commonObjs: page.commonObjs,
            ...adapt(page),
          } satisfies GlyphIndexPage;
        },
        cleanup: () => document.cleanup(),
      })),
      destroy: async () => {
        log.destroyed += 1;
        await task.destroy();
      },
    };
  };
}

const newLog = (): Log => ({ opened: 0, destroyed: 0, calls: [] });

/** The page's fonts as pdf.js gives them, each file padded with zeros to `size` bytes. */
const padded = (size: number) => (page: PDFPageProxy) => ({
  commonObjs: {
    get: (name: string, callback: (font: unknown) => void) => page.commonObjs.get(name, (font: { data: Uint8Array; name: string; composite: boolean; type: string; widths: unknown; defaultWidth: number }) => {
      const data = new Uint8Array(size);
      data.set(font.data);
      callback({ name: font.name, composite: font.composite, type: font.type, widths: font.widths, defaultWidth: font.defaultWidth, data });
    }),
  },
});

/** The page's texts after the browser's reading, those that print something (the server's texts). */
async function browserTexts(bytes: Uint8Array, pageNumber: number, reader: GlyphIndexReader) {
  const shown = await shownTexts(bytes, pageNumber);
  return ((await reader.read(pageNumber, shown)) ?? shown).filter((str) => str.trim());
}

const reader = (bytes: Uint8Array, log: Log, options: { adapt?: (page: PDFPageProxy) => Partial<GlyphIndexPage>; idleMs?: number; fontMs?: number; closed?: () => boolean } = {}) =>
  createGlyphIndexReader(pdfjs, annex(bytes, log, options.adapt), options.closed ?? (() => false), { idleMs: options.idleMs ?? 20, fontMs: options.fontMs });

/** The ExtGState page of extraction.test.ts: X proves nothing, Y's code 20 draws glyph 19; each replaces the other through gs. */
async function extGStatePdf() {
  const doc = await PDFDocument.create();
  const ascii = Array.from({ length: 94 }, (_, index) => String.fromCharCode(33 + index)).join("");
  const moved: Record<number, number> = { [glyphOf("1")]: glyphOf("0"), [glyphOf("2")]: glyphOf("1") };
  for (let cid = 0; cid < 256; cid += 1) moved[cid] ??= 1;
  const empty0 = (contours: number[]) => contours.map((count, glyph) => (glyph === 0 ? 0 : count));
  const x = registerGlyphIndexFont(doc, "ABCDEF+ArialMT", { contours: empty0(contoursFor("01", 242)), widths: false });
  const y = registerGlyphIndexFont(doc, "GHIJKL+ArialMT", { contours: empty0(contoursFor(ascii, 242)), cidToGid: moved, widths: false });
  const state = (set: PDFObject) => doc.context.obj({ Type: "ExtGState", Font: [set, PDFNumber.of(10)] });
  const page = doc.addPage([400, 300]);
  page.node.set(PDFName.of("Resources"), doc.context.obj({ Font: doc.context.obj({ FX: x, FY: y }), ExtGState: doc.context.obj({ GX: state(x), GY: state(y) }) }));
  page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream(
    "BT /FY 10 Tf /GX gs 50 200 Td <0014> Tj ET\nBT /FX 10 Tf /GY gs 50 100 Td <0014> Tj ET")));
  return doc.save();
}

describe("the browser's reading of a font embedded without its character table", () => {
  const withOne = DRAWN.map((count, glyph) => (glyph === glyphOf("1") ? 2 : count));
  it.each([
    { label: "a font whose file proves its order", page: { font: ARIAL, plain: ["Plan RDC"] }, expected: [...LINES, "Plan RDC"] },
    { label: "a font of unknown order", page: { font: { ...ARIAL, name: "ABCDEF+Georgia" } }, expected: CODED },
    { label: "a font without file", page: { font: { ...ARIAL, contours: null } }, expected: CODED },
    { label: "a file whose « 1 » is drawn with two contours", page: { font: { ...ARIAL, contours: withOne } }, expected: CODED },
    { label: "a CIDToGIDMap that draws « 1 » with the glyph of « 3 »", page: { font: { ...ARIAL, cidToGid: { [glyphOf("1")]: glyphOf("3") } } }, expected: CODED },
    { label: "a ToUnicode that maps « E » alone", page: { font: { ...ARIAL, toUnicode: { [glyphOf("E")]: "E" } } },
      expected: CODED.map((line) => line.replaceAll(String.fromCharCode(glyphOf("E")), "E")) },
    { label: "a font that declares « 1 » wider than « 0 »", page: { font: { ...ARIAL, widths: [3, [278], 17, [278], 18, [278], 20, [600], 80, [833], 240, [333]] } },
      expected: CODED },
  ])("reads $label as the server does", SPAWN, async ({ page, expected }) => {
    const bytes = await pdfOf([page]);
    const server = (await extractVectorPage(bytes, 1)).texts.map((text) => text.str);
    expect(server).toEqual(expected);
    expect(await browserTexts(bytes, 1, reader(bytes, newLog()))).toEqual(server);
  });

  it("files each glyph under the font an ExtGState sets, as the server does", SPAWN, async () => {
    const bytes = await extGStatePdf();
    const server = (await extractVectorPage(bytes, 1)).texts.map((text) => text.str);
    expect(server).toEqual(["\u0014", "\u0014"]);
    expect(await browserTexts(bytes, 1, reader(bytes, newLog()))).toEqual(server);
  });

  it("leaves a font as read when pdf.js stops before its last texts, that the server reads whole", SPAWN, async () => {
    // pdf.js ends the operator list at a layer the page does not declare, and still gives every text.
    const bytes = await pdfOf([{ font: ARIAL, second: "/OC /Absent BDC EMC" }]);
    expect(await browserTexts(bytes, 1, reader(bytes, newLog()))).toEqual(CODED);
    expect((await extractVectorPage(bytes, 1)).texts.map((text) => text.str)).toEqual(LINES);
  });

  it("opens one annex task for the pages of a document that hold glyph indices, and closes it once idle", async () => {
    const level = { ...ARIAL, contours: contoursFor("Niveau 0 : 12.50 m" + LINES.join(""), 241) };
    const bytes = await pdfOf([{ font: ARIAL }, { plain: ["Coupe A-A", "ECHELLE 1/50"] }, { font: level, lines: ["Niveau 0 : 12.50 m"] }]);
    const log = newLog();
    const read = reader(bytes, log, { idleMs: 30 });

    expect(await browserTexts(bytes, 1, read)).toEqual(LINES);
    expect(await browserTexts(bytes, 2, read)).toEqual(["Coupe A-A", "ECHELLE 1/50"]);
    expect(await browserTexts(bytes, 3, read)).toEqual(["Niveau 0 : 12.50 m"]);
    expect(log).toEqual({ opened: 1, destroyed: 0, calls: ["text 1", "operators 1", "text 3", "operators 3"] });

    await vi.waitFor(() => expect(log.destroyed).toBe(1));
    // Read again later: a new annex task.
    expect(await browserTexts(bytes, 3, read)).toEqual(["Niveau 0 : 12.50 m"]);
    expect(log.opened).toBe(2);
    read.close();
    expect(log.destroyed).toBe(2);
  });

  it("waits for a font the browser is still loading", async () => {
    const bytes = await pdfOf([{ font: ARIAL }]);
    const slow = (page: PDFPageProxy) => ({
      commonObjs: { get: (name: string, callback: (font: unknown) => void) => page.commonObjs.get(name, (font: unknown) => setTimeout(() => callback(font), 40)) },
    });
    expect(await browserTexts(bytes, 1, reader(bytes, newLog(), { adapt: slow, fontMs: 1_000 }))).toEqual(LINES);
  });

  it("leaves the texts of a font never resolved as read, and the rest of the document without waiting again", async () => {
    const bytes = await pdfOf([{ font: ARIAL }, { font: ARIAL }]);
    const log = newLog();
    const read = reader(bytes, log, { adapt: () => ({ commonObjs: { get: () => undefined } }), fontMs: 30 });
    expect(await browserTexts(bytes, 1, read)).toEqual(CODED);
    expect(await browserTexts(bytes, 2, read)).toEqual(CODED);
    expect(log).toEqual({ opened: 1, destroyed: 1, calls: ["text 1", "operators 1"] });
  });

  it("leaves a page pdf.js cannot read as read, and reads the next ones", async () => {
    const bytes = await pdfOf([{ font: ARIAL }, { font: ARIAL }]);
    const log = newLog();
    const broken = (page: PDFPageProxy) => (page.pageNumber === 1 ? { getOperatorList: () => Promise.reject(new Error("FormatError")) } : {});
    const read = reader(bytes, log, { adapt: broken });
    expect(await browserTexts(bytes, 1, read)).toEqual(CODED);
    expect(await browserTexts(bytes, 2, read)).toEqual(LINES);
    expect(log.opened).toBe(1);
    read.close();
  });

  it("closes the annex task as soon as the viewer's document is found closed", async () => {
    const bytes = await pdfOf([{ font: ARIAL }]);
    const log = newLog();
    let closed = false;
    const read = reader(bytes, log, { idleMs: 60_000, closed: () => closed, adapt: () => { closed = true; return {}; } });
    expect(await browserTexts(bytes, 1, read)).toEqual(LINES);
    expect(log).toEqual({ opened: 1, destroyed: 1, calls: ["text 1", "operators 1"] });
  });

  it("leaves the texts of a font whose file is past the limit as read", async () => {
    const bytes = await pdfOf([{ font: ARIAL }]);
    expect(await browserTexts(bytes, 1, reader(bytes, newLog(), { adapt: padded(GLYPH_INDEX_FONT_LIMITS.maxFontBytes) }))).toEqual(LINES);
    expect(await browserTexts(bytes, 1, reader(bytes, newLog(), { adapt: padded(GLYPH_INDEX_FONT_LIMITS.maxFontBytes + 1) }))).toEqual(CODED);
  });

  it("leaves the texts of the fonts past the page's total of font files as read", async () => {
    // Four fonts of one page, each file padded to the limit of one: the first three fill the page's total.
    const level = "Niveau 0 : 12.50 m";
    const lines = [...LINES, level];
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 300]);
    const fonts = Object.fromEntries(lines.map((_, index) =>
      [`F${index + 1}`, registerGlyphIndexFont(doc, "ABCDEF+ArialMT", { contours: contoursFor(lines.join(""), 241) })]));
    page.node.set(PDFName.of("Resources"), doc.context.obj({ Font: doc.context.obj(fonts) }));
    page.node.set(PDFName.of("Contents"), doc.context.register(doc.context.stream(
      lines.map((line, index) => `BT /F${index + 1} 10 Tf 100 ${50 + 30 * index} Td ${showGlyphs(line)} ET`).join("\n"))));
    const bytes = await doc.save();
    expect(GLYPH_INDEX_FONT_LIMITS.maxFontsBytes).toBe(3 * GLYPH_INDEX_FONT_LIMITS.maxFontBytes);
    expect(await browserTexts(bytes, 1, reader(bytes, newLog(), { adapt: padded(GLYPH_INDEX_FONT_LIMITS.maxFontBytes) })))
      .toEqual([...LINES, glyphs(level)]);
  });

  it("leaves a page as read when the annex texts are not the viewer's", async () => {
    const bytes = await pdfOf([{ font: ARIAL }]);
    const shown = await shownTexts(bytes, 1);
    const read = reader(bytes, newLog());
    expect(await read.read(1, shown.map((str, index) => (index === 0 ? str.slice(1) : str)))).toBeNull();
    expect(await read.read(1, [...shown, glyphs("12")])).toBeNull();
    expect((await read.read(1, shown))?.filter((str) => str.trim())).toEqual(LINES);
    read.close();
  });

  it("opens nothing for a page without glyph indices or a document already closed", async () => {
    const bytes = await pdfOf([{ font: ARIAL }]);
    const log = newLog();
    expect(await reader(bytes, log).read(1, ["Plan RDC", "ECHELLE 1/100"])).toBeNull();
    expect(await reader(bytes, log, { closed: () => true }).read(1, await shownTexts(bytes, 1))).toBeNull();
    expect(log.opened).toBe(0);
  });

  it("leaves the rest of the document as read when its source cannot be opened or a page outlasts its time", async () => {
    const shown = CODED;
    for (const promise of [Promise.reject(new Error("403")), new Promise<never>(() => undefined)]) {
      promise.catch(() => undefined);
      let opened = 0, destroyed = 0;
      const read = createGlyphIndexReader(pdfjs, () => {
        opened += 1;
        return { promise, destroy: async () => { destroyed += 1; } };
      }, () => false, { pageMs: 30 });
      expect(await read.read(1, shown)).toBeNull();
      expect(await read.read(2, shown)).toBeNull();
      expect({ opened, destroyed }).toEqual({ opened: 1, destroyed: 1 });
    }
  });
});

describe("readFontShows", () => {
  const OPS = { save: 1, restore: 2, paintFormXObjectBegin: 3, paintFormXObjectEnd: 4, beginGroup: 5, endGroup: 6, setFont: 7, setGState: 8, showText: 9 };
  const glyph = (code: number, fontChar = String.fromCharCode(code), unicode = String.fromCharCode(code)) => ({ originalCharCode: code, fontChar, unicode });

  it("files each glyph under the font of its state, restored with the state that set it", () => {
    const ops: [number, unknown[]][] = [
      [OPS.setFont, ["A", 10]],
      [OPS.save, []], [OPS.setFont, ["B", 10]], [OPS.showText, [[glyph(20)]]], [OPS.restore, []],
      [OPS.showText, [[glyph(21), -120]]],
      [OPS.paintFormXObjectBegin, [null, null]], [OPS.setGState, [[["LW", 2], ["Font", ["C", 8]]]]], [OPS.showText, [[glyph(22)]]], [OPS.paintFormXObjectEnd, []],
      [OPS.beginGroup, [{}]], [OPS.setFont, ["B", 10]], [OPS.endGroup, []],
      [OPS.showText, [[glyph(23, "\uE017")]]],
      // A restore without save keeps the font.
      [OPS.restore, []], [OPS.showText, [[glyph(19)]]],
    ];
    const shows = readFontShows(ops.map(([fn]) => fn), ops.map(([, args]) => args), OPS);
    expect(Object.fromEntries(shows)).toEqual({
      A: { draws: { 19: 19, 21: 21, 23: 0xe017 }, codeAsText: true },
      B: { draws: { 20: 20 }, codeAsText: true },
      C: { draws: { 22: 22 }, codeAsText: true },
    });
  });

  it("marks a code drawn by two characters, and a font whose glyph came with another character", () => {
    const ops: [number, unknown[]][] = [
      [OPS.setFont, ["A", 10]], [OPS.showText, [[glyph(20), glyph(20, "x"), glyph(300, "y")]]],
      [OPS.setFont, ["B", 10]], [OPS.showText, [[glyph(20), glyph(21, "\u0015", "E")]]],
    ];
    const shows = readFontShows(ops.map(([fn]) => fn), ops.map(([, args]) => args), OPS);
    expect(shows.get("A")).toEqual({ draws: { 20: -1 }, codeAsText: true });
    expect(shows.get("B")).toEqual({ draws: { 20: 20 }, codeAsText: false });
  });
});
