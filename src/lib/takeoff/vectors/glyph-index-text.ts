// Texts of a font embedded without its character table (extraction.ts).
//
// A CAD export may embed a TrueType font as a CID font coded by glyph index (Identity-H), without ToUnicode and
// with a font file whose cmap and glyph names are stripped. Nothing in the PDF then says which character a code
// prints: pdfjs returns the glyph indices as characters (« 1/100ème » comes as control characters followed by
// « qPH »), and the scale of the title block, the printed surfaces and the labels of the page are lost to the
// vector reading.
//
// The evidence left is the font itself. The Windows core fonts keep one glyph order (glyph 3 is the space, then
// ASCII in order, then the accented letters), and a subset that keeps its font's glyph indices keeps that order. A
// quantity read from a plan is priced, so a wrong character is worse than an unread text: the characters are given
// back only when the font file embedded in the PDF shows that its glyphs are where the order says.
// - The font is a CID TrueType font and its texts hold control characters (a font read with its own table never
//   prints one).
// - The codes are the glyphs drawn: in the page's text operators, every glyph of the font came with its own code as
//   its character (no ToUnicode, even partial, no encoding gave it another), and every code shown draws the glyph of
//   that number in the font file pdfjs loaded (the space, which pdfjs leaves out of that file's cmap, may not move
//   to another glyph). A CIDToGIDMap that moves a code, or a CMap whose codes are not the glyphs, fails here.
// - Its name is one of the fonts whose order was read from the font files (lists below), in one spelling only.
// - Its font file is read: glyphs 1 to 3 are empty (null, carriage return, space), and every glyph it draws from 4
//   to 97 has the number of contours of the character the order puts there (« 8 » and « B » three, « 0 », « A »
//   and « e » two, « 1 », « L » and « n » one…), for at least MIN_SHAPES glyphs and both of one and of several
//   contours. A subset renumbered by its producer (codes 1, 2, 3… in order of first use) cannot hold: its first
//   glyphs are drawn, or drawn otherwise.
// - Every code of every text of the font on the page is in the range known for that font and names a glyph the file
//   draws: one code outside and no text of the font is touched (never half a text).
// - The widths the PDF declares do not contradict it: digits of one width, no narrower than the space, the comma,
//   the point, « i » or « l », no wider than « m », « M » or « W ».
// Glyphs 98 to 240 (accented letters, « ² ») have no shape checked: they rest on the font's name and on the proof
// its file gives for the glyphs before them.
//
// What pdfjs changes before this module (measured on pdfjs-dist 6): glyphs 9 to 13 and 160 (& ' ( ) * and æ) come as
// U+0020, as glyph 32 (=) does, and stay a space; glyph 173 (Ã) is dropped; glyph 181 (‘) comes as U+03BC, outside
// every range, so a font that prints it is left as read. A text decoded never gains a character the font file does not
// draw at that place; it may lose a space.

// The server's extraction process (extraction-child/texts.mjs) and the browser's annex reading (glyph-index-reader.ts) gather the same
// records from pdfjs and hand them to glyphIndexFont, then to decodeGlyphIndexTexts: one decision for both.

/** The characters of a text the extraction keeps: the server's process and the browser's annex reading cut there. */
export const GLYPH_INDEX_TEXT_MAX = 500;

/** One text as the extraction reads it, with the font it is set in. */
export type GlyphIndexText = { str: string; font?: number };

/** The font files read to prove a glyph order: one larger, or one past the page's total, leaves its texts as read. */
export const GLYPH_INDEX_FONT_LIMITS = { maxFontBytes: 8 * 1024 * 1024, maxFontsBytes: 24 * 1024 * 1024 } as const;

/** What the PDF holds of a font whose texts hold control characters. */
export type GlyphIndexFont = {
  /** The PDF's font name, subset tag included (« BESKXO+ArialMT »). */
  name: string;
  /** A CID font whose file is TrueType (pdfjs: composite, CIDFontType2). */
  cidTrueType: boolean;
  /** Advance widths by code, in thousandths of the em, for the codes the page uses. */
  widths: Record<string, number>;
  /** Contours of each glyph of the embedded font file (readGlyphContours), or null when it has none to read. */
  contours: readonly number[] | null;
  /** For each code under 256 the text operators show, the glyph of the font file it draws, -1 when unknown (readDrawnGlyphs). */
  drawsCode: Record<string, number>;
  /** Whether every glyph the text operators show in this font came with its own code as its character. */
  codeAsText: boolean;
};

/** What a page's reading gathers of such a font, before its file is read. */
export type GlyphIndexFontRead = Omit<GlyphIndexFont, "contours" | "drawsCode"> & {
  /** For each code under 256 the text operators show, the character of the font file pdfjs draws it with (-1: unknown). */
  draws: Record<string, number>;
  /** The embedded font file as pdfjs kept it, or null when it has none or exceeds GLYPH_INDEX_FONT_LIMITS. */
  file: Uint8Array | null;
};

/** The record decodeGlyphIndexTexts decides on, its file read. */
export function glyphIndexFont({ file, draws, ...font }: GlyphIndexFontRead): GlyphIndexFont {
  return { ...font, contours: file && readGlyphContours(file), drawsCode: file ? readDrawnGlyphs(file, draws) : {} };
}

const SPACE_GLYPH = 3;
const ASCII_LAST = 97;
/** Glyphs 98 to 154 of the Windows core fonts, in order (read from Arial's cmap). */
const TAIL_98 = "ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏";
/** Glyph 155 has no character in these fonts. */
const UNMAPPED = 155;
/** Glyphs 156 to 171. */
const TAIL_156 = "∫ªºΩæø¿¡¬√ƒ≈∆«»…";
/** Glyphs 172 to 240, the same only in the fonts of FULL_ORDER. */
const TAIL_172 = "ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ‡∙‚„‰ÂÊÁËÈÍÎÏÌÓÔÒÚÛÙıˆ˜ˉ˘˙˚¸˝˛ˇŁłŠšŽž¦ÐðÝýÞþ−×¹²";
const COMMON_LAST = 171;
const FULL_LAST = 240;

// Fonts whose glyphs 3 to 240 are Arial's, and those that leave its order after glyph 171 (their italic or bold
// italic at glyph 194, Arial Black and Arial Narrow Bold at 172). Arial Unicode MS and Arial Rounded follow
// another order and are not listed.
const FULL_ORDER = new Set([
  "arial", "arial-bold", "arial-italic", "arial-bolditalic", "arialnarrow", "arialnarrow-italic", "arialnarrow-bolditalic",
  "couriernew", "couriernew-bold", "tahoma", "tahoma-bold", "timesnewroman", "timesnewroman-bold",
  "verdana", "verdana-bold", "verdana-italic", "verdana-bolditalic",
]);
const COMMON_ORDER = new Set([
  "arial-black", "arialnarrow-bold", "couriernew-italic", "couriernew-bolditalic", "timesnewroman-italic", "timesnewroman-bolditalic",
]);

/**
 * « BESKXO+Arial-BoldMT », « Arial,Bold » and « ArialMT,Bold » name one font: « arial-bold ». A name in more than
 * two parts (« Arial-BoldMT,Italic ») names a face this module cannot tell: null.
 */
function fontKey(name: string) {
  const parts = name.replace(/^[A-Z]{6}\+/, "").toLowerCase().replace(/\s+/g, "").split(/[-,]/);
  if (parts.length > 2) return null;
  const [family = "", style = ""] = parts.map((part) => part.replace(/mt$/, "").replace(/ps$/, ""));
  return style ? `${family}-${style}` : family;
}

/** The last glyph whose character is known for the font named, or null when its order is not. */
function knownRange(name: string) {
  const key = fontKey(name);
  if (key === null) return null;
  return FULL_ORDER.has(key) ? FULL_LAST : COMMON_ORDER.has(key) ? COMMON_LAST : null;
}

/** The character of a glyph from 3 to 240, or null for the glyph that has none. */
function character(glyph: number) {
  if (glyph <= ASCII_LAST) return String.fromCharCode(glyph + 29);
  if (glyph < UNMAPPED) return TAIL_98[glyph - 98]!;
  if (glyph === UNMAPPED) return null;
  return glyph <= COMMON_LAST ? TAIL_156[glyph - 156]! : TAIL_172[glyph - 172]!;
}

/** A control character no text prints: the mark of glyph indices returned as characters. */
export function holdsControl(str: string) {
  for (let position = 0; position < str.length; position += 1) {
    const code = str.charCodeAt(position);
    if (code < 32 && (code < 9 || code > 13)) return true;
  }
  return false;
}

const SPACE = 0x20;
const DIGITS = [19, 28] as const;
/** Glyphs no wider than a digit in these fonts (space, comma, point, i, l), and those no narrower (M, W, m). */
const NARROW = [3, 15, 17, 76, 79];
const WIDE = [48, 58, 80];

/** No declared width contradicts the order: digits of one width, the narrow glyphs no wider, the wide ones no narrower. */
function widthsAgree(codes: ReadonlySet<number>, widths: Record<string, number>) {
  const width = (glyph: number) => widths[String(glyph)];
  const digits = [...codes].filter((code) => code >= DIGITS[0] && code <= DIGITS[1]).map(width);
  const digit = digits[0];
  if (digits.length === 0) return true;
  if (digit === undefined || !(digit > 0) || digits.some((value) => value !== digit)) return false;
  const used = (glyphs: number[]) => glyphs.filter((glyph) => codes.has(glyph)).map(width);
  return used(NARROW).every((value) => value !== undefined && value > 0 && value <= digit)
    && used(WIDE).every((value) => value !== undefined && value >= digit);
}

// The contours of the ASCII characters that every listed font draws alike (read from their font files). The double
// quote, « $ », « & », « ) », « > », the backslash, « ] », « g » and « } » vary from one font to another and prove nothing.
const SHAPES = new Map<number, number>();
for (const [count, characters] of [
  [1, "'(*+,-./12357<CEFGHIJKLMNSTUVWXYZ[^_`cfhklmnrstuvwxyz{|~"], [2, "!#0469:;=?@ADOPQRabdeijopq"], [3, "8B"], [5, "%"],
] as const) {
  for (const char of characters) SHAPES.set(char.charCodeAt(0) - 29, count);
}
/** Drawn glyphs of known shape the font file must hold before it proves its order. */
const MIN_SHAPES = 12;

/**
 * Whether the embedded font file keeps its font's glyph order: its first three glyphs after .notdef are empty, and
 * every glyph it draws from 4 to 97 has the contours of the character the order puts there.
 */
function fileKeepsOrder(contours: readonly number[] | null): contours is readonly number[] {
  if (!contours || contours.length <= SPACE_GLYPH) return false;
  if (contours[1] !== 0 || contours[2] !== 0 || contours[SPACE_GLYPH] !== 0) return false;
  let simple = 0, several = 0;
  for (const [glyph, count] of SHAPES) {
    const drawn = contours[glyph];
    if (drawn === undefined || drawn === 0) continue;
    if (drawn !== count) return false;
    if (count === 1) simple += 1;
    else several += 1;
  }
  return simple + several >= MIN_SHAPES && simple > 0 && several > 0;
}

/**
 * The number of contours of each glyph of a TrueType file (0 for an empty glyph, -1 for a composite one), or null
 * when its tables cannot be read. Only the first glyphs matter here: the reading stops at 512.
 */
export function readGlyphContours(file: Uint8Array): number[] | null {
  try {
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
    const tables = new Map<string, number>();
    const count = view.getUint16(4);
    for (let index = 0; index < count; index += 1) {
      const entry = 12 + index * 16;
      tables.set(String.fromCharCode(view.getUint8(entry), view.getUint8(entry + 1), view.getUint8(entry + 2), view.getUint8(entry + 3)),
        view.getUint32(entry + 8));
    }
    const head = tables.get("head"), maxp = tables.get("maxp"), loca = tables.get("loca"), glyf = tables.get("glyf");
    if (head === undefined || maxp === undefined || loca === undefined || glyf === undefined) return null;
    const long = view.getInt16(head + 50) === 1;
    const glyphs = Math.min(view.getUint16(maxp + 4), 512);
    const offset = (glyph: number) => long ? view.getUint32(loca + glyph * 4) : view.getUint16(loca + glyph * 2) * 2;
    const contours: number[] = [];
    for (let glyph = 0; glyph < glyphs; glyph += 1) {
      const start = offset(glyph), end = offset(glyph + 1);
      if (end < start) return null;
      // A glyph shorter than its header draws nothing.
      contours.push(end - start < 10 ? 0 : Math.max(view.getInt16(glyf + start), -1));
    }
    return contours;
  } catch {
    return null;
  }
}

/**
 * For each code, the glyph of a TrueType file that the character `draws[code]` names in its cmap (formats 4 and 12),
 * or -1 when the file does not say, or its subtables disagree. pdfjs writes that cmap when it loads the font, from
 * the codes to the characters it draws them with: the glyph found is the one the page shows for the code.
 */
export function readDrawnGlyphs(file: Uint8Array, draws: Readonly<Record<string, number>>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const code of Object.keys(draws)) out[code] = -1;
  try {
    const view = new DataView(file.buffer, file.byteOffset, file.byteLength);
    let cmap: number | undefined;
    for (let index = 0, count = view.getUint16(4); index < count; index += 1) {
      const entry = 12 + index * 16;
      if (view.getUint32(entry) === 0x636d6170) cmap = view.getUint32(entry + 8);
    }
    if (cmap === undefined) return out;
    const lookups: ((char: number) => number | undefined)[] = [];
    for (let index = 0, count = view.getUint16(cmap + 2); index < count && index < 16; index += 1) {
      const table = cmap + view.getUint32(cmap + 8 + 8 * index);
      const format = view.getUint16(table);
      if (format === 4) {
        const segments = view.getUint16(table + 6) / 2;
        lookups.push((char) => {
          for (let segment = 0; segment < segments; segment += 1) {
            if (char > view.getUint16(table + 14 + 2 * segment)) continue;
            const start = view.getUint16(table + 16 + 2 * segments + 2 * segment);
            if (char < start) return undefined;
            const delta = view.getInt16(table + 16 + 4 * segments + 2 * segment);
            const rangeAt = table + 16 + 6 * segments + 2 * segment, range = view.getUint16(rangeAt);
            if (range === 0) return (char + delta) & 0xffff;
            const glyph = view.getUint16(rangeAt + range + 2 * (char - start));
            return glyph === 0 ? 0 : (glyph + delta) & 0xffff;
          }
          return undefined;
        });
      } else if (format === 12) {
        const groups = Math.min(view.getUint32(table + 12), 65536);
        lookups.push((char) => {
          for (let group = 0; group < groups; group += 1) {
            const at = table + 16 + 12 * group;
            if (char >= view.getUint32(at) && char <= view.getUint32(at + 4)) return view.getUint32(at + 8) + char - view.getUint32(at);
          }
          return undefined;
        });
      }
    }
    for (const [code, char] of Object.entries(draws)) {
      if (char < 0) continue;
      const found = new Set(lookups.map((lookup) => lookup(char)).filter((glyph) => glyph !== undefined));
      if (found.size === 1) out[code] = [...found][0]!;
    }
    return out;
  } catch {
    return out;
  }
}

/**
 * The texts of the page, those of a font coded by glyph index given back their characters when the font's name, its
 * file, its codes and its widths all say which they are; every other text is returned as it was read.
 */
export function decodeGlyphIndexTexts<T extends GlyphIndexText>(texts: readonly T[], fonts: readonly GlyphIndexFont[]): T[] {
  const decoded = new Set<number>();
  fonts.forEach((font, index) => {
    const last = font.cidTrueType && font.codeAsText ? knownRange(font.name) : null;
    if (last === null || !fileKeepsOrder(font.contours)) return;
    const drawn = font.contours;
    const own = texts.filter((text) => text.font === index);
    if (!own.some((text) => holdsControl(text.str))) return;
    const codes = new Set<number>();
    for (const text of own) {
      for (let position = 0; position < text.str.length; position += 1) {
        const code = text.str.charCodeAt(position);
        if (code === SPACE) continue;
        if (code < SPACE_GLYPH || code > last || character(code) === null) return;
        // The code draws the glyph of its number, and a code other than the space names a glyph the file draws. pdfjs
        // keeps the space out of its cmap (an empty glyph): unknown there, it is still refused if it draws another glyph.
        const draws = font.drawsCode[String(code)];
        if (code === SPACE_GLYPH ? draws !== code && draws !== -1 : draws !== code || !drawn[code]) return;
        codes.add(code);
      }
    }
    if (widthsAgree(codes, font.widths)) decoded.add(index);
  });
  if (decoded.size === 0) return [...texts];
  return texts.map((text) => text.font !== undefined && decoded.has(text.font)
    ? { ...text, str: Array.from(text.str, (char) => char === " " ? char : character(char.charCodeAt(0))!).join("") }
    : text);
}
