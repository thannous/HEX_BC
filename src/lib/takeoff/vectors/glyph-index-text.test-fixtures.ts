// A fictional font for the tests of glyph-index-text.ts: what a PDF holds of a font coded by glyph index, a minimal
// TrueType file whose glyphs are triangles (one per contour), and the PDF font that embeds it (the server's and the
// browser's readings read the same PDFs). No glyph of a real font is copied.
import { PDFString, type PDFDocument, type PDFRef } from "pdf-lib";

import type { GlyphIndexFont } from "@/lib/takeoff/vectors/glyph-index-text";

/** Glyph indices of the characters the tests print outside ASCII, in the order of the Windows core fonts. */
export const TAIL: Record<string, number> = { "à": 106, "é": 112, "è": 113, "°": 131, "Ø": 145, "…": 171, "À": 172, "’": 182, "²": 240 };

/** The glyph index of a character in that order. */
export function glyphOf(char: string) {
  return TAIL[char] ?? char.charCodeAt(0) - 29;
}

/** A text as pdfjs returns it for a font coded by glyph index: each glyph index as a character. */
export function glyphs(text: string) {
  return [...text].map((char) => String.fromCharCode(glyphOf(char))).join("");
}

const TWO = "!#0469:;=?@ADOPQRabdeijopq";
/** The contours every listed font draws for a character (written apart from the module's own table). */
function contoursOf(char: string) {
  if (char === " ") return 0;
  if (char === "%") return 5;
  if (char === "8" || char === "B") return 3;
  return TWO.includes(char) ? 2 : 1;
}

/** The contours of a font file that draws these characters where the order puts them, and nothing else. */
export function contoursFor(text: string, length = 242) {
  const contours: number[] = Array.from({ length }, (_, glyph) => (glyph === 0 ? 2 : 0));
  for (const char of text) contours[glyphOf(char)] = contoursOf(char);
  return contours;
}

/** Characters enough to prove the order of a font file in most tests. */
export const PROOF = "0123456789 ,.:/ELMNTabcdeilmnoprstuv";

/** What pdfjs shows for a font coded by glyph index: each code under 256 draws the glyph of its number. */
export function ownGlyphs() {
  const drawsCode: Record<string, number> = {};
  for (let code = 0; code < 256; code += 1) drawsCode[code] = code;
  return drawsCode;
}

/** Arial's advance widths for the glyphs the tests use (every other glyph takes the digits' width), and its file. */
export function arial(name = "BESKXO+ArialMT", widths: Record<string, number> = {}, drawn = ""): GlyphIndexFont {
  const all: Record<string, number> = {};
  for (let glyph = 3; glyph <= 240; glyph += 1) all[glyph] = 556;
  return {
    name, cidTrueType: true, widths: { ...all, 3: 278, 15: 278, 17: 278, 76: 222, 79: 222, 48: 833, 58: 944, 80: 833, ...widths },
    contours: contoursFor(PROOF + drawn), drawsCode: ownGlyphs(), codeAsText: true,
  };
}

/**
 * A TrueType file with `contours[glyph]` triangles for each glyph (0: an empty glyph, a negative count: a composite
 * glyph header only), without cmap nor glyph names; `shortLoca` writes its offsets in the short format.
 */
export function buildTrueType(contours: readonly number[], { shortLoca = false } = {}) {
  const outlines = contours.map((count) => {
    if (!count) return new Uint8Array(0);
    if (count < 0) {
      const composite = new Uint8Array(12);
      new DataView(composite.buffer).setInt16(0, count);
      return composite;
    }
    const size = 10 + 2 * count + 2 + 3 * count + 12 * count;
    const bytes = new Uint8Array(size + ((4 - (size % 4)) % 4)), view = new DataView(bytes.buffer);
    view.setInt16(0, count);
    view.setInt16(6, 100 * count + 60);
    view.setInt16(8, 500);
    let at = 10;
    for (let contour = 0; contour < count; contour += 1, at += 2) view.setUint16(at, 3 * contour + 2);
    at += 2;
    for (let point = 0; point < 3 * count; point += 1) bytes[at++] = 0x01;
    const xs: number[] = [], ys: number[] = [];
    let px = 0, py = 0;
    for (let contour = 0; contour < count; contour += 1) {
      for (const [x, y] of [[100 * contour, 0], [100 * contour + 60, 0], [100 * contour + 30, 500]] as const) {
        xs.push(x - px);
        ys.push(y - py);
        px = x;
        py = y;
      }
    }
    for (const value of [...xs, ...ys]) {
      view.setInt16(at, value);
      at += 2;
    }
    return bytes;
  });
  const glyf = new Uint8Array(outlines.reduce((sum, outline) => sum + outline.length, 0));
  const step = shortLoca ? 2 : 4;
  const loca = new Uint8Array(step * (contours.length + 1)), locaView = new DataView(loca.buffer);
  const setOffset = (glyph: number, at: number) => (shortLoca ? locaView.setUint16(2 * glyph, at / 2) : locaView.setUint32(4 * glyph, at));
  let offset = 0;
  outlines.forEach((outline, glyph) => {
    setOffset(glyph, offset);
    glyf.set(outline, offset);
    offset += outline.length;
  });
  setOffset(contours.length, offset);
  const head = new Uint8Array(54), headView = new DataView(head.buffer);
  headView.setUint32(0, 0x00010000);
  headView.setUint32(12, 0x5f0f3cf5);
  headView.setUint16(18, 1000);
  headView.setInt16(40, 400);
  headView.setInt16(42, 500);
  headView.setInt16(50, shortLoca ? 0 : 1);
  const hhea = new Uint8Array(36), hheaView = new DataView(hhea.buffer);
  hheaView.setUint32(0, 0x00010000);
  hheaView.setInt16(4, 800);
  hheaView.setInt16(6, -200);
  hheaView.setUint16(34, contours.length);
  const maxp = new Uint8Array(32), maxpView = new DataView(maxp.buffer);
  maxpView.setUint32(0, 0x00010000);
  maxpView.setUint16(4, contours.length);
  const hmtx = new Uint8Array(4 * contours.length), hmtxView = new DataView(hmtx.buffer);
  for (let glyph = 0; glyph < contours.length; glyph += 1) hmtxView.setUint16(4 * glyph, 556);
  const tables = Object.entries({ glyf, head, hhea, hmtx, loca, maxp });
  const directory = new Uint8Array(12 + 16 * tables.length), directoryView = new DataView(directory.buffer);
  directoryView.setUint32(0, 0x00010000);
  directoryView.setUint16(4, tables.length);
  const parts: Uint8Array[] = [];
  let position = directory.length;
  tables.forEach(([tag, data], index) => {
    const entry = 12 + 16 * index;
    for (let k = 0; k < 4; k += 1) directory[entry + k] = tag.charCodeAt(k);
    directoryView.setUint32(entry + 8, position);
    directoryView.setUint32(entry + 12, data.length);
    const padded = new Uint8Array(data.length + ((4 - (data.length % 4)) % 4));
    padded.set(data);
    parts.push(padded);
    position += padded.length;
  });
  const file = new Uint8Array(position);
  file.set(directory);
  let at = directory.length;
  for (const part of parts) {
    file.set(part, at);
    at += part.length;
  }
  return file;
}

/** Where a table of a TrueType file starts. */
export function tableOffset(file: Uint8Array, tag: string) {
  const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
  for (let index = 0; index < view.getUint16(4); index += 1) {
    const entry = 12 + 16 * index;
    if (String.fromCharCode(...file.subarray(entry, entry + 4)) === tag) return view.getUint32(entry + 8);
  }
  throw new Error(`no ${tag} table`);
}

/** A TrueType file holding only a cmap: format 4 from `four`, format 12 from `twelve` (character → glyph). */
export function buildCmapFile(four: Record<number, number>, twelve?: Record<number, number>) {
  const subtables: Uint8Array[] = [];
  const chars = Object.keys(four).map(Number).sort((a, b) => a - b);
  // One segment per character, then the closing 0xFFFF segment.
  const segments = chars.length + 1;
  const format4 = new Uint8Array(16 + 8 * segments), v4 = new DataView(format4.buffer);
  v4.setUint16(0, 4);
  v4.setUint16(2, format4.length);
  v4.setUint16(6, 2 * segments);
  [...chars, 0xffff].forEach((char, segment) => {
    v4.setUint16(14 + 2 * segment, char);
    v4.setUint16(16 + 2 * segments + 2 * segment, char);
    v4.setInt16(16 + 4 * segments + 2 * segment, char === 0xffff ? 1 : ((four[char]! - char) << 16) >> 16);
  });
  subtables.push(format4);
  if (twelve) {
    const groups = Object.entries(twelve).map(([char, glyph]) => [Number(char), glyph] as const);
    const format12 = new Uint8Array(16 + 12 * groups.length), v12 = new DataView(format12.buffer);
    v12.setUint16(0, 12);
    v12.setUint32(4, format12.length);
    v12.setUint32(12, groups.length);
    groups.forEach(([char, glyph], index) => {
      v12.setUint32(16 + 12 * index, char);
      v12.setUint32(20 + 12 * index, char);
      v12.setUint32(24 + 12 * index, glyph);
    });
    subtables.push(format12);
  }
  const header = 4 + 8 * subtables.length;
  const cmap = new Uint8Array(header + subtables.reduce((sum, table) => sum + table.length, 0)), vc = new DataView(cmap.buffer);
  vc.setUint16(2, subtables.length);
  let at = header;
  subtables.forEach((table, index) => {
    vc.setUint16(4 + 8 * index, 3);
    vc.setUint16(6 + 8 * index, index === 0 ? 1 : 10);
    vc.setUint32(8 + 8 * index, at);
    cmap.set(table, at);
    at += table.length;
  });
  const file = new Uint8Array(12 + 16 + cmap.length), vf = new DataView(file.buffer);
  vf.setUint32(0, 0x00010000);
  vf.setUint16(4, 1);
  file.set([0x63, 0x6d, 0x61, 0x70], 12);
  vf.setUint32(20, 28);
  vf.setUint32(24, cmap.length);
  file.set(cmap, 28);
  return file;
}

/** A CIDToGIDMap stream: each CID to the glyph of its number, but those `moved` sends elsewhere. */
export function cidToGidStream(moved: Record<number, number>) {
  const map = new Uint8Array(2 * 256);
  for (let cid = 0; cid < 256; cid += 1) {
    const glyph = moved[cid] ?? cid;
    map[2 * cid] = glyph >> 8;
    map[2 * cid + 1] = glyph & 0xff;
  }
  return map;
}

/** A ToUnicode CMap that maps these codes alone. */
export function toUnicodeCMap(chars: Record<number, string>) {
  const hex = (value: number) => value.toString(16).padStart(4, "0");
  const lines = Object.entries(chars).map(([code, char]) => `<${hex(Number(code))}> <${hex(char.charCodeAt(0))}>`);
  return "/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /Partial def /CMapType 2 def\n"
    + "1 begincodespacerange <0000> <FFFF> endcodespacerange\n"
    + `${lines.length} beginbfchar\n${lines.join("\n")}\nendbfchar\n`
    + "endcmap CMapName currentdict /CMap defineresource pop end end";
}

/** How a fictional font coded by glyph index is embedded. */
export type GlyphIndexPdfFont = {
  /** Its file's glyphs (contoursFor), or null for a font without file. */
  contours: readonly number[] | null;
  cidToGid?: Record<number, number>;
  /** A ToUnicode that maps these codes alone. */
  toUnicode?: Record<number, string>;
  /**
   * Declares Arial's widths of the space, « . », « / », « m » and « ² » (true by default), every other glyph at 556;
   * an array is written as the font's W instead.
   */
  widths?: boolean | (number | number[])[];
};

/**
 * Registers a Type0 font coded by glyph index (Identity-H) over a CID TrueType font whose file has neither cmap nor
 * glyph names, without ToUnicode unless `toUnicode` maps some codes.
 */
export function registerGlyphIndexFont(doc: PDFDocument, name: string, { contours, cidToGid, toUnicode, widths = true }: GlyphIndexPdfFont): PDFRef {
  const context = doc.context;
  const file = contours ? buildTrueType(contours) : null;
  const descriptor = context.register(context.obj({ Type: "FontDescriptor", FontName: name, Flags: 32,
    FontBBox: [-665, -325, 2000, 1006], ItalicAngle: 0, Ascent: 905, Descent: -212, CapHeight: 716, StemV: 80,
    ...(file ? { FontFile2: context.register(context.flateStream(file, { Length1: file.length })) } : {}) }));
  const descendant = context.register(context.obj({ Type: "Font", Subtype: "CIDFontType2", BaseFont: name,
    CIDSystemInfo: { Registry: PDFString.of("Adobe"), Ordering: PDFString.of("Identity"), Supplement: 0 },
    FontDescriptor: descriptor, DW: 556,
    ...(widths ? { W: widths === true ? [3, [278], 17, [278], 18, [278], 80, [833], 240, [333]] : widths } : {}),
    CIDToGIDMap: cidToGid ? context.register(context.flateStream(cidToGidStream(cidToGid))) : "Identity" }));
  return context.register(context.obj({ Type: "Font", Subtype: "Type0", BaseFont: name, Encoding: "Identity-H",
    DescendantFonts: [descendant], ...(toUnicode ? { ToUnicode: context.register(context.flateStream(toUnicodeCMap(toUnicode))) } : {}) }));
}

/** The operator that shows a line in a font coded by glyph index: each character as its glyph's code. */
export function showGlyphs(line: string) {
  return `<${[...line].map((char) => glyphOf(char).toString(16).padStart(4, "0")).join("")}> Tj`;
}
