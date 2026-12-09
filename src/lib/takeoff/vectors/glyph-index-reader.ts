import type { PDFPageProxy } from "pdfjs-dist";

import {
  decodeGlyphIndexTexts, GLYPH_INDEX_FONT_LIMITS, glyphIndexFont, holdsControl, type GlyphIndexText,
} from "@/lib/takeoff/vectors/glyph-index-text";

// The texts of a font embedded without its character table, read in the browser (plan-pdf-client.ts): « Lire les
// échelles », the plan search and the sheet previews see the characters the server's vector reading gives them.
//
// The viewer's pdfjs task drops each font file once the font is loaded; keeping them (fontExtraProperties) in every
// open document would hold every font file in memory. So only a page whose texts hold a control character (glyph
// indices returned as characters) is read again, in an annex task opened on the viewer's own bytes with
// fontExtraProperties and stopAtErrors, as the server opens it: its text content and operator list give the records
// the server's child script gives (extraction.ts), and decodeGlyphIndexTexts decides on them with the same guards
// (glyph-index-text.ts).
// - The annex texts must be the viewer's, one for one, or the page stays as read. As on the server, only the texts that
//   print something are decided on, on their first MAX_TEXT characters, and a font is one whose texts hold a control
//   character there.
// - pdfjs sends a font to the page's thread with the operator list (the text content loads it in the worker only):
//   the fonts are resolved after that list, through commonObjs' callback (its get without one throws while the browser
//   loads the font), within FONT_MS.
// - Cost: one annex task per document, opened at its first such page and read page after page; emptied after each
//   (cleanup drops its fonts and their font faces), closed IDLE_MS after its last page or as soon as the document is
//   found closed. Each such page costs its text content and its operator list once more; the other pages nothing. A
//   font file past GLYPH_INDEX_FONT_LIMITS stays unread. A page pdfjs cannot read stays as read; an annex that cannot
//   open, a page that outlasts PAGE_MS or a font still unresolved after FONT_MS leaves the rest of the document as read.

const IDLE_MS = 5_000;
const PAGE_MS = 20_000;
const FONT_MS = 5_000;
/** The characters of a text the server keeps (extraction.ts). */
const MAX_TEXT = 500;

/** A font of the page pdfjs did not give within FONT_MS: the document is left as read rather than waited for again. */
class UnresolvedFont extends Error {}

/** What this module uses of pdf.js: the modern build the viewer loads, or the legacy one a test in Node passes. */
export type GlyphIndexPdfJs = {
  OPS: Record<"save" | "restore" | "paintFormXObjectBegin" | "paintFormXObjectEnd" | "beginGroup" | "endGroup" | "setFont" | "setGState" | "showText", number>;
  AnnotationMode: { DISABLE: number };
};

/** A page of the annex task. */
export type GlyphIndexPage = Pick<PDFPageProxy, "getTextContent" | "getOperatorList" | "cleanup"> & {
  commonObjs: { get(name: string, callback: (data: unknown) => void): unknown };
};

/** The annex task, opened on the viewer's bytes with fontExtraProperties. */
export type GlyphIndexTask = {
  promise: Promise<{ getPage(page: number): Promise<GlyphIndexPage>; cleanup(): Promise<void> }>;
  destroy(): Promise<void>;
};

export type GlyphIndexReader = {
  /**
   * The texts of a page as the viewer read them (the text content's items that carry a str, in order), those of a font
   * coded by glyph index given back their characters; null when the page stays as read.
   */
  read(page: number, shown: readonly string[]): Promise<string[] | null>;
  /** Closes the annex task now. */
  close(): void;
};

type Shows = { draws: Record<string, number>; codeAsText: boolean };

/**
 * For each font, what the text operators show in it, as the server's child script reads them: for each code under 256,
 * the character of the font file pdfjs draws (-1 when one code draws two), and whether every glyph came with its own
 * code as its character. The font is followed through Tf, an ExtGState's Font and the saved states (q/Q, forms, groups).
 */
export function readFontShows(fnArray: ArrayLike<number>, argsArray: ArrayLike<unknown>, OPS: GlyphIndexPdfJs["OPS"]) {
  const shows = new Map<string, Shows>();
  const stack: (string | null)[] = [];
  let font: string | null = null;
  for (let index = 0; index < fnArray.length; index += 1) {
    const fn = fnArray[index], args = argsArray[index];
    const first = Array.isArray(args) ? args[0] : undefined;
    switch (fn) {
      case OPS.save: case OPS.paintFormXObjectBegin: case OPS.beginGroup: stack.push(font); break;
      case OPS.restore: case OPS.paintFormXObjectEnd: case OPS.endGroup: if (stack.length) font = stack.pop()!; break;
      case OPS.setFont: font = typeof first === "string" ? first : null; break;
      case OPS.setGState:
        if (!Array.isArray(first)) break;
        for (const entry of first) {
          if (!Array.isArray(entry)) continue;
          const [key, value] = entry;
          if (key === "Font" && Array.isArray(value)) font = typeof value[0] === "string" ? value[0] : null;
        }
        break;
      case OPS.showText: {
        if (!font || !Array.isArray(first)) break;
        let seen = shows.get(font);
        if (!seen) shows.set(font, seen = { draws: {}, codeAsText: true });
        for (const glyph of first) {
          if (!glyph || typeof glyph !== "object") continue;
          const { originalCharCode: code, unicode, fontChar } = glyph as { originalCharCode?: unknown; unicode?: unknown; fontChar?: unknown };
          if (typeof code !== "number" || unicode !== String.fromCharCode(code)) {
            seen.codeAsText = false;
            continue;
          }
          if (code >= 256) continue;
          const drawn = typeof fontChar === "string" ? fontChar.codePointAt(0) ?? -1 : -1;
          seen.draws[code] = seen.draws[code] === undefined || seen.draws[code] === drawn ? drawn : -1;
        }
        break;
      }
    }
  }
  return shows;
}

type PdfFont = { name?: unknown; composite?: unknown; type?: unknown; data?: unknown; widths?: unknown; defaultWidth?: unknown };

/** A font of the page once pdfjs has loaded it, or null when pdfjs gave no font; UnresolvedFont past `ms`. */
function resolveFont(objs: GlyphIndexPage["commonObjs"], name: string, ms: number) {
  return new Promise<PdfFont | null>((resolve, reject) => {
    const timer = setTimeout(() => reject(new UnresolvedFont(name)), ms);
    const done = (font: unknown) => {
      clearTimeout(timer);
      resolve(typeof font === "object" && font !== null ? font : null);
    };
    try {
      objs.get(name, done);
    } catch {
      done(null);
    }
  });
}

/**
 * The texts of a page of the annex task, decoded as the server decodes them; null when the annex texts are not the
 * viewer's or none is decoded.
 */
export async function decodeGlyphIndexPage(pdfjs: GlyphIndexPdfJs, page: GlyphIndexPage, shown: readonly string[], fontMs = FONT_MS) {
  const content = await page.getTextContent();
  const items = content.items.flatMap((item) => ("str" in item ? [item] : []));
  if (items.length !== shown.length || items.some((item, index) => item.str !== shown[index])) return null;
  // The server's texts: those that print something, cut to MAX_TEXT. Its fonts: those with a control character in one of
  // them, numbered in the order of that text.
  const kept = items.flatMap((item, index) => (item.str.trim()
    ? [{ index, str: item.str.slice(0, MAX_TEXT), fontName: typeof item.fontName === "string" ? item.fontName : null }] : []));
  const coded = new Map<string, number>();
  for (const { str, fontName } of kept) if (fontName && !coded.has(fontName) && holdsControl(str)) coded.set(fontName, coded.size);
  if (coded.size === 0) return null;
  const texts: GlyphIndexText[] = kept.map(({ str, fontName }) => {
    const font = fontName === null ? undefined : coded.get(fontName);
    return font === undefined ? { str } : { str, font };
  });

  const list = await page.getOperatorList({ annotationMode: pdfjs.AnnotationMode.DISABLE });
  const shows = readFontShows(list.fnArray, list.argsArray, pdfjs.OPS);
  const names = [...coded.keys()];
  const loaded = await Promise.all(names.map((name) => resolveFont(page.commonObjs, name, fontMs)));
  let fontBytes = 0;
  const fonts = loaded.map((font, index) => {
    const widths: Record<string, number> = {};
    const declared = font?.widths && typeof font.widths === "object" ? (font.widths as Record<number, unknown>) : null;
    for (const text of texts) {
      if (text.font !== index) continue;
      for (let position = 0; position < text.str.length; position += 1) {
        const code = text.str.charCodeAt(position);
        const width = declared && typeof declared[code] === "number" ? declared[code] : font?.defaultWidth;
        if (typeof width === "number" && Number.isFinite(width)) widths[code] = width;
      }
    }
    const cidTrueType = font !== null && font.composite === true && font.type === "CIDFontType2";
    const data = cidTrueType && font.data instanceof Uint8Array && font.data.length <= GLYPH_INDEX_FONT_LIMITS.maxFontBytes
      && fontBytes + font.data.length <= GLYPH_INDEX_FONT_LIMITS.maxFontsBytes ? font.data : null;
    if (data) fontBytes += data.length;
    const seen = shows.get(names[index]!) ?? { draws: {}, codeAsText: false };
    return glyphIndexFont({ name: String(font?.name || "").slice(0, 200), cidTrueType, widths, ...seen, file: data });
  });
  const decoded = decodeGlyphIndexTexts(texts, fonts);
  if (decoded.every((text, index) => text === texts[index])) return null;
  const out = [...shown];
  kept.forEach(({ index }, position) => {
    if (decoded[position] !== texts[position]) out[index] = decoded[position]!.str;
  });
  return out;
}

function withDeadline<T>(ms: number, work: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("deadline")), ms); });
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
}

/**
 * Reads the pages of one document whose texts hold glyph indices: `open` opens the annex task on its source, `closed`
 * tells whether the viewer's document was closed.
 */
export function createGlyphIndexReader(pdfjs: GlyphIndexPdfJs, open: () => GlyphIndexTask, closed: () => boolean,
  timing: { idleMs?: number; pageMs?: number; fontMs?: number } = {}): GlyphIndexReader {
  const { idleMs = IDLE_MS, pageMs = PAGE_MS, fontMs = FONT_MS } = timing;
  let annex: GlyphIndexTask | null = null;
  let givenUp = false;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let queue: Promise<unknown> = Promise.resolve();

  const close = () => {
    clearTimeout(idle);
    const task = annex;
    annex = null;
    void task?.destroy().catch(() => undefined);
  };

  async function readPage(pageNumber: number, shown: readonly string[]) {
    clearTimeout(idle);
    if (givenUp || closed()) {
      close();
      return null;
    }
    let decoded: string[] | null = null;
    try {
      const task = annex ??= open();
      decoded = await withDeadline(pageMs, (async () => {
        const document = await task.promise;
        let page: GlyphIndexPage | undefined;
        let texts: string[] | null = null;
        try {
          page = await document.getPage(pageNumber);
          texts = await decodeGlyphIndexPage(pdfjs, page, shown, fontMs);
        } catch (error) {
          // A page pdfjs cannot read (stopAtErrors) stays as read; the next ones are still read.
          if (error instanceof UnresolvedFont) throw error;
        } finally {
          page?.cleanup();
        }
        // Drops the page's fonts (their files, the browser's font faces) before the next page; a task that cannot is
        // closed, and the next page opens another.
        await document.cleanup().catch(close);
        return texts;
      })());
    } catch {
      givenUp = true;
    }
    if (givenUp || closed()) close();
    else idle = setTimeout(close, idleMs);
    return decoded;
  }

  return {
    read(page, shown) {
      if (givenUp || !shown.some(holdsControl)) return Promise.resolve(null);
      const run = queue.then(() => readPage(page, shown));
      queue = run.catch(() => undefined);
      return run;
    },
    close,
  };
}
