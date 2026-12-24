import { readFontShows, showsEveryText } from "../glyph-index-shows.mjs";
import { round2 } from "./boxes.mjs";
import { INK_MARK, PATTERN } from "./content.mjs";
import { Misnumbered, Name, PdfString, Ref } from "./pdf-file.mjs";

// The texts of a page stay pdf.js's: their cutting, their spaces and their characters are what the labels were tuned on
// (PDFium's differ on one public page in twenty). So do the colours that are neither grey nor RGB: PDFium converts CMYK
// or Lab otherwise, and stored readings name a group by its colour. pdf.js reads neither on the page itself, whose
// drawing is what it is slow on, but on the same document followed by an update: one page, with the content it is given.

/** The colour a text is filled with, when it is plain. */
const inkOf = (ink) => (ink?.hex && ink.hex !== PATTERN ? ink.hex : undefined);

const vividness = (color) => {
  const parts = color ? [1, 3, 5].map((at) => parseInt(color.slice(at, at + 2), 16)) : [0];
  return Math.max(...parts) - Math.min(...parts) + (color ? 1 : 0);
};

/**
 * A text cut only by a mark of colour is one text for pdf.js without it: `text` joins `last` as pdf.js would have, with a
 * space where the gap is one. Of two colours it keeps the more vivid: a name in the colour of its pipe, its size in black.
 */
function goesOn(last, text, textMax) {
  if (!last || last.angle !== text.angle || last.height !== text.height) return false;
  const cos = Math.cos(last.angle), sin = Math.sin(last.angle), x = text.x - last.x, y = text.y - last.y;
  const gap = x * cos + y * sin - last.width, size = last.height;
  if (Math.abs(y * cos - x * sin) > 0.25 * size || gap < -0.2 * size || gap > 0.6 * size) return false;
  const space = gap > 0.102 * size && !last.str.endsWith(" ") && !text.str.startsWith(" ") ? " " : "";
  if (last.str.length + space.length + text.str.length > textMax) return false;
  last.str += space + text.str;
  last.width = round2(last.width + gap + text.width);
  if (vividness(text.color) > vividness(last.color)) last.color = text.color;
  return true;
}

const HEX_ESCAPED = /[^!-~]|[#()<>[\]{}/%]/g;
const escape = (char) => `#${char.charCodeAt(0).toString(16).padStart(2, "0")}`;

function write(value) {
  if (value instanceof Name) return `/${value.name.replace(HEX_ESCAPED, escape)}`;
  if (value instanceof PdfString) return `<${Buffer.from(value.value, "latin1").toString("hex")}>`;
  if (value instanceof Ref) return `${value.num} ${value.gen} R`;
  if (value instanceof Map) return `<<${[...value].map(([key, held]) => `${write(new Name(key))} ${write(held)}`).join("\n")}>>`;
  if (Array.isArray(value)) return `[${value.map(write).join(" ")}]`;
  const plain = value instanceof Misnumbered ? value.word : String(value);
  return typeof value === "number" && plain.includes("e") ? value.toFixed(20) : plain;
}

/**
 * The document reduced to a page of this content, which keeps what the page has (`page`, as pdf-file.mjs gives it) but
 * its content. The content and the page are new objects: a content stream may be named twice by a page, or drawn as a form.
 * @param forms the forms whose content is replaced: their number, their dictionary and that content
 */
function documentOf(file, page, content, forms = []) {
  let free = 1;
  for (const number of file.entries.keys()) if (number >= free) free = number + 1;
  const [root, pages, own, drawn] = [free, free + 1, free + 2, free + 3];
  const parts = [file.bytes, Buffer.from("\n")], entries = [];
  let at = file.bytes.length + 1;
  const add = (part) => { parts.push(part); at += part.length; };
  const put = (number, value, data = null) => {
    const gen = file.entries.get(number)?.gen ?? 0;
    entries.push(`${number} 1\n${String(at).padStart(10, "0")} ${String(gen).padStart(5, "0")} n \n`);
    add(Buffer.from(`${number} ${gen} obj\n${write(data ? new Map([...value, ["Length", data.length]]) : value)}\n`, "latin1"));
    if (data) { add(Buffer.from("stream\n")); add(data); add(Buffer.from("\nendstream\n")); }
    add(Buffer.from("endobj\n"));
  };
  put(root, new Map([...file.catalog, ["Pages", new Ref(pages, 0)]]));
  put(pages, new Map([["Type", new Name("Pages")], ["Kids", [new Ref(own, 0)]], ["Count", 1]]));
  put(own, new Map([...page, ["Parent", new Ref(pages, 0)], ["Contents", new Ref(drawn, 0)]]));
  put(drawn, new Map(), content);
  for (const { number, dict, content: text } of forms) {
    put(number, new Map([...dict].filter(([key]) => !["Filter", "DecodeParms", "F", "DP", "Length"].includes(key))), text);
  }
  const trailer = new Map([["Size", drawn + 1], ["Root", new Ref(root, 0)], ["Prev", file.startXref]]);
  add(Buffer.from(`xref\n${entries.join("")}trailer\n${write(trailer)}\nstartxref\n${at}\n%%EOF\n`, "latin1"));
  return Buffer.concat(parts);
}

/** pdf.js, loaded for the first page that needs it. */
export class PdfjsReader {
  /** @param settings the urls of pdf.js and of its files, and the limits of the texts and of the fonts */
  constructor(settings) { this.settings = settings; }

  async load() {
    const { moduleUrl, workerUrl } = this.settings.pdfjs;
    // Both sides of pdf.js run in this process: it finds its worker's module already there.
    [this.pdfjs] = await Promise.all([import(moduleUrl), import(workerUrl)]);
    return this;
  }

  /** What `read` makes of the page of such a document. */
  async withPage(bytes, read) {
    if (!this.pdfjs) await this.load();
    const { folder } = this.settings.pdfjs;
    const task = this.pdfjs.getDocument({ data: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length), standardFontDataUrl: `${folder}/standard_fonts/`,
      cMapUrl: `${folder}/cmaps/`, cMapPacked: true, wasmUrl: `${folder}/wasm/`, iccUrl: `${folder}/iccs/`,
      useWorkerFetch: false, isEvalSupported: false, enableScripting: false, useSystemFonts: false, verbosity: 0, stopAtErrors: true,
      // For a font whose texts hold control characters: the widths it declares, the code and the character of each glyph
      // shown, and the font file, which pdfjs would otherwise drop once the font is loaded.
      fontExtraProperties: true });
    try {
      return await read(await (await task.promise).getPage(1));
    } finally {
      await task.destroy();
    }
  }

  operators(page) { return page.getOperatorList({ annotationMode: this.pdfjs.AnnotationMode.DISABLE }); }

  /**
   * Gives the colours pdf.js is asked for their `hex`: each is set in its colour space after a line width that numbers it.
   * One pdf.js passes over keeps none.
   */
  async colours(file, page, colours) {
    const asked = [...colours], spaces = [...new Set(asked.map(({ space }) => space))];
    const content = asked.map(({ space, operands }, at) => `${at} w /C${spaces.indexOf(space)} CS ${operands}\nSC`).join("\n");
    const resources = new Map([["ColorSpace", new Map(spaces.map(({ value }, at) => [`C${at}`, value]))]]);
    await this.withPage(documentOf(file, new Map([...page, ["Resources", resources]]), Buffer.from(content, "latin1")), async (own) => {
      const { OPS } = this.pdfjs, { fnArray, argsArray } = await this.operators(own);
      let at = 0;
      fnArray.forEach((fn, index) => {
        if (fn === OPS.setLineWidth) [at] = argsArray[index];
        else if (fn === OPS.setStrokeRGBColor) asked[at].hex = argsArray[index][0].toLowerCase();
      });
    });
  }

  /**
   * The texts of a page in page space, and what is known of the fonts whose texts hold glyph indices
   * (glyph-index-text.ts). `text` is the part of the page's content that shows text, `forms` that of its forms, `inks`
   * the colours its marks number.
   */
  texts(file, page, { text, forms, inks }, vt) {
    const { maxTexts, textMax } = this.settings;
    return this.withPage(documentOf(file, page, text, forms), async (own) => {
      const content = await own.getTextContent({ includeMarkedContent: true });
      let color, inked = false;
      const pageScale = Math.sqrt(Math.abs(vt[0] * vt[3] - vt[1] * vt[2])), texts = [], fontNames = [];
      for (const { str, transform: tr, width, fontName, tag } of content.items) {
        if (tag?.startsWith(INK_MARK)) { color = inkOf(inks[Number(tag.slice(INK_MARK.length))]); inked = true; }
        else if (tag) inked = false;
        if (typeof str !== "string" || !str.trim()) continue;
        if (texts.length >= maxTexts) throw new Error("text budget");
        const dx = vt[0] * tr[0] + vt[2] * tr[1], dy = vt[1] * tr[0] + vt[3] * tr[1], ux = vt[0] * tr[2] + vt[2] * tr[3], uy = vt[1] * tr[2] + vt[3] * tr[3];
        const text = { str: str.slice(0, textMax), x: round2(vt[0] * tr[4] + vt[2] * tr[5] + vt[4]), y: round2(vt[1] * tr[4] + vt[3] * tr[5] + vt[5]),
          width: round2(width * pageScale), height: round2(Math.hypot(ux, uy)), angle: Math.round(Math.atan2(dy, dx) * 10000) / 10000, ...(color && { color }) };
        const name = typeof fontName === "string" ? fontName : null;
        if (!inked || fontNames.at(-1) !== name || !goesOn(texts.at(-1), text, textMax)) { texts.push(text); fontNames.push(name); }
        inked = false;
      }
      return { texts, fonts: await this.fonts(own, texts, fontNames) };
    });
  }

  /**
   * A font whose texts hold control characters returned glyph indices as characters: its name, the widths it declares
   * for the codes of the page and its embedded file go to the parent, which decides whether it knows their characters.
   */
  async fonts(page, texts, fontNames) {
    const { maxFontBytes, maxFontsBytes } = this.settings, coded = new Map();
    texts.forEach(({ str }, at) => {
      if (fontNames[at] && !coded.has(fontNames[at]) && /[\x00-\x08\x0e-\x1f]/.test(str)) coded.set(fontNames[at], coded.size);
    });
    if (!coded.size) return [];
    const { OPS } = this.pdfjs, times = new Map(), list = await this.operators(page), shows = readFontShows(list.fnArray, list.argsArray, OPS, times);
    let fontBytes = 0;
    return [...coded].map(([fontName, index]) => {
      let font = null;
      try { font = page.commonObjs.get(fontName); } catch { font = null; }
      const own = texts.filter((_, at) => fontNames[at] === fontName), widths = {};
      for (const text of own) {
        text.font = index;
        for (let at = 0; at < text.str.length; at++) {
          const code = text.str.charCodeAt(at), width = typeof font?.widths?.[code] === "number" ? font.widths[code] : font?.defaultWidth;
          if (typeof width === "number" && Number.isFinite(width)) widths[code] = width;
        }
      }
      const cidTrueType = font?.composite === true && font.type === "CIDFontType2";
      const data = cidTrueType && font.data instanceof Uint8Array && font.data.length <= maxFontBytes && fontBytes + font.data.length <= maxFontsBytes ? font.data : null;
      if (data) fontBytes += data.length;
      const seen = shows.get(fontName), whole = seen?.codeAsText && showsEveryText(times.get(fontName), own.map(({ str }) => str));
      return { name: String(font?.name || "").slice(0, 200), cidTrueType, widths, ...(whole ? seen : { draws: {}, codeAsText: false }),
        file: data ? Buffer.from(data.buffer, data.byteOffset, data.length).toString("base64") : null };
    });
  }
}
