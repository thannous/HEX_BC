import { inflateSync } from "node:zlib";
import { multiply, round2 } from "./boxes.mjs";
import { KIND, MAX_CONTENT_BYTES, MAX_HELD_BYTES, misnumbered, Name, numberAt, ObjectReader, PageRefusal, Ref, Stream, StructureError, WHITE } from "./pdf-file.mjs";

// The content of a page, scanned once. The scan reads no point of a path: PDFium does. It lists what the page paints, in
// order (paths, images, forms), with what PDFium leaves out or tells only in part: the layer and what hides it, the
// exact opacity, the transparency group of a form, and what names a group in stored readings (the width, the dash and
// the colour as the content writes them, the matrix they are drawn under). walk.mjs pairs this list with PDFium's
// objects, so that a stroke PDFium did not read is noticed. It also keeps aside the part of the content that shows
// text, the only one pdf.js then reads (texts.mjs).
//
// A word the content is not made of (a number badly written, two words glued) is refused, and so is a path operator with
// another number of operands: PDFium passes over the operator, or draws another stroke, without saying so.

/** What a content paints: an image, a form, or a path, then named by how it is painted (STROKE, FILL, EVEN_ODD). */
export const IMAGE = 1, FORM = 2, STROKE = 8, FILL = 16, EVEN_ODD = 32;
/** Added to a path that is a single closed point: PDFium keeps it, as a dot, only when the line cap is round. */
export const DOT = 4;

const MAX_FORM_DEPTH = 32;
/** PDFium holds that many operands and misplaces the next ones. Only a colour can need more (sc, scn, SC, SCN). */
const MAX_OPERANDS = 16;
const COLOURS = new Set([0x6373, 0x6e6373, 0x4353, 0x4e4353]);
/** PDFium cuts a longer word there. */
const MAX_WORD = 255;
const MAX_INTEGER = 2 ** 31 - 1;
/** What each byte adds to a number: nothing for a digit, 1 for the point, SIGN for a sign, more for anything else. */
const SIGN = 16, OTHER = 4096, NUMERAL = new Int32Array(256).fill(OTHER);
for (const char of "0123456789") NUMERAL[char.charCodeAt(0)] = 0;
for (const [char, mark] of [[".", 1], ["+", SIGN], ["-", SIGN]]) NUMERAL[char.charCodeAt(0)] = mark;
/** The operators that change nothing the scan follows: d0 d1 i j M ri sh MP DP. */
const NEUTRAL = new Set([0x3064, 0x3164, 0x69, 0x6a, 0x4d, 0x6972, 0x6873, 0x504d, 0x5044]);
/** The colour of a text whose own is in a form kept as it is, without its marks. */
const UNKNOWN_INK = { hex: undefined };
const FLUSH = Buffer.from("/M BMC EMC\n"), NEWLINE = Buffer.from("\n");
/** The empty mark written in the text kept where its colour changes: pdf.js returns it among the texts, but never their colour. */
export const INK_MARK = "Ink";

/** The bytes kept of a content, growing. */
class Kept {
  constructor() { this.bytes = Buffer.allocUnsafe(1 << 14); this.length = 0; }
  add(from, start, end) {
    const size = end - start + 1;
    if (this.length + size > this.bytes.length) {
      const next = Buffer.allocUnsafe(Math.max(this.bytes.length * 2, this.length + size));
      this.bytes.copy(next, 0, 0, this.length);
      this.bytes = next;
    }
    // A short copy costs less written here than through a call.
    if (size < 64) for (let at = start, to = this.length; at < end; at++, to++) this.bytes[to] = from[at];
    else this.bytes.set(from.subarray(start, end), this.length);
    this.length += size;
    this.bytes[this.length - 1] = 10;
  }
}

/** The values of a content. One badly written there is no fault of the file's structure. */
class ContentReader extends ObjectReader {
  value(depth) {
    try {
      return super.value(depth);
    } catch (error) {
      throw error instanceof StructureError ? unknown() : error;
    }
  }
}

/**
 * A colour set by the content: `hex` as pdf.js gives it, which stored readings name a group by. When it is null, pdf.js is
 * asked for the `operands` in `space` (texts.mjs).
 */
class Colour {
  constructor(hex, space = null, operands = "") { this.hex = hex; this.space = space; this.operands = operands; }
}
export const PATTERN = "pattern";
const PATTERN_COLOUR = new Colour(PATTERN), BLACK = new Colour("#000000");
/**
 * A colour space: its value in the file, its components when the scan converts them itself (grey, RGB), the colours met in
 * it and the first one, in force until the content sets another.
 */
class Space {
  constructor(value, size = 0, first = "") { this.value = value; this.size = size; this.colours = new Map(); this.first = size ? BLACK : new Colour(null, this, first); }
}
/** Rounded as pdf.js rounds: a half goes to the even value. */
const RGB8 = new Uint8ClampedArray(3);
function hexOf([red, green = red, blue = red]) {
  RGB8[0] = red * 255; RGB8[1] = green * 255; RGB8[2] = blue * 255;
  return `#${((1 << 24) | (RGB8[0] << 16) | (RGB8[1] << 8) | RGB8[2]).toString(16).slice(1)}`;
}

/** What names a dash pattern: its lengths and its phase; nothing for a solid line. */
function dashOf(array, phase) {
  const lengths = array.filter((length) => typeof length === "number");
  return lengths.length ? `${lengths.map(round2).join(",")}@${round2(phase)}` : "";
}

/** The state a level starts from. Null: that of where the level is drawn. `matrix` is the level's own, `clip` numbers the clip in force. */
const FIRST_STATE = { index: -1, clip: 0, matrix: null, strokeAlpha: null, fillAlpha: null, roundCap: null, width: null, dash: null, strokeColor: null, fillColor: null, strokeSpace: null, fillSpace: null };

const COMPARED = Object.keys(FIRST_STATE).filter((key) => key !== "index" && key !== "matrix");
const alike = (a, b) => COMPARED.every((key) => a[key] === b[key]) && (a.matrix === b.matrix || (a.matrix !== null && b.matrix !== null && a.matrix.every((value, at) => value === b.matrix[at])));

/** The scan of one page and of the forms it draws. */
export class ContentScanner {
  /** @param {import("./pdf-file.mjs").PdfFile} file @param {import("./layers.mjs").Layers} layers @param {boolean} fills whether the colour of the fills is needed too */
  constructor(file, layers, fills) {
    this.file = file;
    this.layers = layers;
    this.fills = fills;
    this.forms = new Map();
    this.open = new Set();
    this.size = 0;
    /** The forms whose text alone is kept: their number, their dictionary and that text. */
    this.textForms = [];
    /** The colours painted with that pdf.js is asked for. */
    this.askedColours = new Set();
    /** The colours texts are filled with, by the number of their mark. */
    this.inks = [];
    this.grey = new Space(new Name("DeviceGray"), 1);
    this.rgb = new Space(new Name("DeviceRGB"), 3);
    this.cmyk = new Space(new Name("DeviceCMYK"), 0, "0 0 0 1");
    this.devices = new Map([["DeviceGray", this.grey], ["G", this.grey], ["DeviceRGB", this.rgb], ["RGB", this.rgb], ["DeviceCMYK", this.cmyk], ["CMYK", this.cmyk]]);
  }

  bytesOf(stream) {
    const bytes = this.file.decode(stream, MAX_CONTENT_BYTES - this.size);
    this.size += bytes.length;
    if (this.size > MAX_CONTENT_BYTES) throw new PageRefusal("point budget");
    return bytes;
  }

  /** The page: its content streams, read as one. */
  page(page) {
    const raw = page.get("Contents"), held = this.file.resolve(raw), refs = Array.isArray(held) ? held : [raw];
    const parts = [];
    for (const ref of refs) {
      const stream = this.file.resolve(ref);
      if (!(ref instanceof Ref) && !stream) continue;
      if (!(stream instanceof Stream)) throw new PageRefusal("une partie du dessin est absente du fichier.");
      parts.push(this.bytesOf(stream), NEWLINE);
    }
    return this.scan(parts.length === 2 ? parts[0] : Buffer.concat(parts), this.file.get(page, "Resources"), { ...FIRST_STATE, strokeSpace: this.grey, fillSpace: this.grey });
  }

  /**
   * A form, scanned once whatever the number of times the page draws it: again only where it is drawn under other colour
   * spaces (`state`) and sets a colour in one of them.
   */
  form(stream, resources, state) {
    const own = this.file.get(stream.dict, "Resources"), key = own instanceof Map ? stream : resources;
    let known = this.forms.get(stream.num);
    if (!known) this.forms.set(stream.num, known = []);
    let form = known.find((one) => one.key === key && fits(one, state));
    if (form) return form;
    if (this.open.has(stream.num) || this.open.size >= MAX_FORM_DEPTH) throw new PageRefusal("un bloc du dessin se contient lui-même.");
    this.open.add(stream.num);
    const { strokeSpace, fillSpace } = state, level = this.scan(this.bytesOf(stream), own instanceof Map ? own : resources, { ...FIRST_STATE, strokeSpace, fillSpace });
    this.open.delete(stream.num);
    const group = this.file.get(stream.dict, "Group");
    // In 32 bits, as pdf.js hands it over: the width of a pen comes through it.
    form = { ...level, key, strokeSpace, fillSpace, matrix: this.file.numbers(stream.dict, "Matrix", 6)?.map(Math.fround), group: null };
    this.file.numbers(stream.dict, "BBox", 4);
    if (group instanceof Map) {
      const transparency = this.file.get(group, "S")?.name === "Transparency";
      form.group = { isolated: transparency && this.file.get(group, "I") === true, knockout: transparency && this.file.get(group, "K") === true,
        needsIsolation: level.isolates, hasSoftMask: level.masks, isGray: transparency && this.components(group.get("CS"), resources) === 1 };
    }
    // A form without resources of its own takes those of where it is drawn: its content is left as it is, and the colours it
    // sets for its texts are not marked there.
    form.unmarked = level.inked && !(own instanceof Map);
    if (level.showsText && own instanceof Map && !known.length) this.textForms.push({ number: stream.num, dict: stream.dict, content: level.text });
    known.push(form);
    return form;
  }

  components(value, resources) {
    let space = this.file.resolve(value);
    if (space instanceof Name) space = this.file.get(this.file.get(resources, "ColorSpace"), space.name) ?? space;
    if (!(space instanceof Name) && !Array.isArray(space)) return 0;
    const kind = (space instanceof Name ? space : this.file.resolve(space[0]))?.name;
    if (kind === "DeviceCMYK" || kind === "CMYK") return 4;
    if (kind === "ICCBased") return this.file.get(this.file.resolve(space[1])?.dict, "N");
    if (kind === "DeviceN") return this.file.resolve(space[1])?.length;
    return ["DeviceGray", "G", "CalGray", "Separation", "Indexed", "I"].includes(kind) ? 1 : 3;
  }

  /** What a graphics state dictionary sets, as far as the scan follows it. */
  graphicsState(name, resources) {
    const dict = this.file.get(this.file.get(resources, "ExtGState"), name), sets = {};
    if (!(dict instanceof Map)) throw new PageRefusal("le dessin appelle un état graphique absent du fichier.");
    const number = (key) => { const value = this.file.get(dict, key); return typeof value === "number" ? value : undefined; };
    const stroke = number("CA"), fill = number("ca"), cap = number("LC");
    if (stroke !== undefined) sets.strokeAlpha = stroke;
    if (fill !== undefined) sets.fillAlpha = fill;
    if (cap !== undefined) sets.roundCap = cap === 1;
    const width = number("LW"), dash = this.file.get(dict, "D"), [array, phase] = Array.isArray(dash) ? dash.map((part) => this.file.resolve(part)) : [];
    if (width !== undefined) sets.width = Math.abs(width);
    if (Array.isArray(array)) sets.dash = dashOf(array.map((length) => this.file.resolve(length)), typeof phase === "number" ? phase : 0);
    const blend = this.file.get(dict, "BM"), mode = Array.isArray(blend) ? this.file.resolve(blend[0])?.name : blend?.name;
    const masks = this.file.get(dict, "SMask") instanceof Map;
    return { sets, font: Array.isArray(this.file.get(dict, "Font")), masks, isolates: masks || (mode !== undefined && mode !== "Normal" && mode !== "Compatible") };
  }

  /** The end of an inline image whose data starts at `pos`: the position after its EI. */
  imageEnd(bytes, pos, dict, resources) {
    const entry = (short, long) => this.file.resolve(dict.get(short) ?? dict.get(long)), filter = entry("F", "Filter");
    const first = Array.isArray(filter) ? this.file.resolve(filter[0]) : filter;
    let from = pos;
    if (first?.name === "Fl" || first?.name === "FlateDecode") {
      try {
        from += inflateSync(bytes.subarray(pos), { info: true, maxOutputLength: MAX_HELD_BYTES }).engine.bytesWritten;
      } catch {
        throw new PageRefusal("une image du dessin est coupée ou abîmée dans le fichier.");
      }
    } else if (first === null || first === undefined) {
      const mask = entry("IM", "ImageMask") === true, bits = mask ? 1 : entry("BPC", "BitsPerComponent") ?? 8;
      const parts = mask ? 1 : this.components(dict.get("CS") ?? dict.get("ColorSpace"), resources) || 1;
      const size = Math.ceil(entry("W", "Width") * bits * parts / 8) * entry("H", "Height");
      if (!(size >= 0)) throw new PageRefusal("une image du dessin est mal décrite dans le fichier.");
      from += size;
    } else {
      const last = { DCT: "\xff\xd9", DCTDecode: "\xff\xd9", A85: "~>", ASCII85Decode: "~>" }[first.name], end = last ? bytes.indexOf(last, pos, "latin1") : -1;
      if (end >= 0) from = end + 2;
    }
    // EI between white space, followed by what reads as content: a string alone may hold any byte.
    for (let at = bytes.indexOf("EI", from); at >= 0; at = bytes.indexOf("EI", at + 1)) {
      const before = at === from || KIND[bytes[at - 1]] === WHITE, after = at + 2 >= bytes.length || KIND[bytes[at + 2]] === WHITE;
      if (!before || !after) continue;
      const next = bytes.subarray(at + 2, at + 17), string = next.indexOf(40);
      if (next.subarray(0, string < 0 ? next.length : string).every((code) => KIND[code] === WHITE || (code >= 32 && code < 127))) return at + 2;
    }
    throw new PageRefusal("une image du dessin est coupée ou abîmée dans le fichier.");
  }

  /** The colour space a name of the content stands for. */
  colourSpace(name, resources) {
    const spaces = this.file.get(resources, "ColorSpace"), raw = spaces instanceof Map ? spaces.get(name) : undefined, named = this.file.resolve(raw);
    const kind = Array.isArray(named) ? this.file.resolve(named[0])?.name : named?.name ?? name, ink = kind === "Separation" || kind === "DeviceN" ? "1 " : "0 ";
    const space = this.devices.get(name) ?? this.devices.get(named?.name) ?? new Space(raw ?? new Name(name), 0, ink.repeat(this.components(named, resources) || 1));
    if (kind === "Pattern") space.first = PATTERN_COLOUR;
    return space;
  }

  /**
   * One level of content: a page's or a form's. `runs` lists what it paints, as [kind, number of objects, state, mark,
   * item] for consecutive objects drawn alike (item: which of `items` a form is, 1 for an image that is only a filled rectangle); `text` is the content that shows its text, without its drawing.
   */
  scan(bytes, resources, first) {
    const { file } = this, end = bytes.length, counts = { operators: 0, strokePaths: 0, fillPaths: 0, clipPaths: 0, images: 0 };
    const runs = [], states = [], marks = [{ layer: null, shown: true }], items = [], kept = new Kept();
    const xobjects = new Map(), graphics = new Map(), properties = new Map(), spaces = new Map(), dashes = new Map();
    const starts = new Int32Array(64);
    let isolates = false, masks = false, showsText = false, inherits = false, clips = 0;
    // `misread`: an operand is a number badly written; `others`: how many are no number; `lenient`: how many BX are open.
    let state = first, mark = 0, operands = 0, pos = 0, misread = false, lenient = 0, others = 0;
    // The path being built, as PDFium counts its points: how many, whether the last is a move, or a closed move.
    let points = 0, moved = false, closedMove = false, clipping = false, currentIsStart = false;
    const saved = [], opened = [];
    // Text kept: the shows seen, and where the kept bytes stood at each q.
    let shows = 0, flush = false, ink = null, inked = false;
    const savedText = [];

    const paint = (kind, item) => {
      // A plan sets its pen again for each stroke: 700 000 states for 79 on the heaviest one, were the last ones not reused.
      if (state.index < 0) state = states.slice(-4).find((known) => alike(known, state)) ?? state;
      if (state.index < 0) {
        state = { ...state, index: states.length };
        states.push(state);
        for (const colour of this.fills ? [state.strokeColor, state.fillColor] : [state.strokeColor]) {
          if (colour?.hex === null) this.askedColours.add(colour);
        }
      }
      const last = runs.length - 5;
      if (last >= 0 && runs[last] === kind && runs[last + 4] === item && runs[last + 2] === state.index && runs[last + 3] === mark) runs[last + 1]++;
      else runs.push(kind, 1, state.index, mark, item);
    };
    const set = (values) => { state = { ...state, ...values, index: -1 }; };
    const keep = (from) => { kept.add(bytes, from, pos); };
    /** The colour of the text shown next. In a form, null is the colour it is drawn under, marked where it is drawn. */
    const markInk = (next) => {
      if (next === ink || (next?.hex && next.hex === ink?.hex)) return;
      ink = next;
      inked = true;
      let at = this.inks.indexOf(ink);
      if (at < 0) {
        at = this.inks.push(ink) - 1;
        if (ink?.hex === null) this.askedColours.add(ink);
      }
      const mark = Buffer.from(`/${INK_MARK}${at} BMC EMC\n`);
      kept.add(mark, 0, mark.length - 1);
    };
    const show = (from, own = state.fillColor) => {
      markInk(own);
      if (flush) { kept.add(FLUSH, 0, FLUSH.length - 1); flush = false; }
      keep(from);
      shows++;
      showsText = true;
    };
    const nameAt = (operand) => (operand >= 0 && operand < operands && bytes[starts[operand]] === 47 ? new ObjectReader(bytes, starts[operand]).name().name : null);
    /** The last operands, or null when there are fewer or one is no number. */
    const numbers = (count) => {
      if (operands < count) return null;
      const values = [];
      for (let operand = operands - count; operand < operands; operand++) {
        if (NUMERAL[bytes[starts[operand]]] === OTHER) return null;
        values.push(numberAt(bytes, starts[operand]));
      }
      return values;
    };
    /** A colour operator: G, RG and K name their colour space (`device`), of `count` components; SC and SCN take the one in force. */
    const paintWith = (color, inForce, from, device, count) => {
      if (!device && nameAt(operands - 1) !== null) { set({ [color]: PATTERN_COLOUR }); return; }
      const space = device ?? state[inForce], values = device && operands < count ? 0 : count || operands;
      // As pdf.js does: an operator short of operands leaves the colour as it is.
      if (!values) return;
      if (space === first[inForce]) inherits = true;
      const operandsText = bytes.toString("latin1", starts[operands - values], from);
      let colour = space.colours.get(operandsText);
      if (!colour) {
        const read = numbers(values);
        if (!read) return;
        space.colours.set(operandsText, colour = space.size && read.length >= space.size ? new Colour(hexOf(read.slice(0, space.size))) : new Colour(null, space, operandsText));
      }
      set(device ? { [color]: colour, [inForce]: space } : { [color]: colour });
    };
    /** CS and cs: the colour becomes the first one of the space. */
    const paintIn = (color, inForce) => {
      const name = nameAt(operands - 1);
      if (name === null) return;
      if (!spaces.has(name)) spaces.set(name, this.colourSpace(name, resources));
      set({ [color]: spaces.get(name).first, [inForce]: spaces.get(name) });
    };
    const setDash = (from) => {
      if (operands < 2 || bytes[starts[operands - 2]] !== 91) return;
      const written = bytes.toString("latin1", starts[operands - 2], from);
      let dash = dashes.get(written);
      if (dash === undefined) dashes.set(written, dash = dashOf(new ContentReader(bytes, starts[operands - 2]).value().map((length) => file.resolve(length)), numbers(1)?.[0] ?? 0));
      set({ dash });
    };
    /** PDFium reads a path keeping the first operands of an operator, or passes over it: only their exact number is sure. */
    const expect = (count, begun = true) => { if (operands !== count || others || (begun && points === 0)) throw cut(); };
    const endPath = (kind) => {
      if (kind & STROKE) counts.strokePaths++;
      else if (kind) counts.fillPaths++;
      else counts.clipPaths++;
      if (kind && points > 1) paint(kind, 0);
      else if (kind && closedMove && !clipping) paint(DOT | kind, 0);
      // The clip takes effect after the path that defines it is painted.
      if (clipping && points > 0) set({ clip: ++clips });
      points = 0; moved = false; closedMove = false; clipping = false;
    };
    const closePath = () => {
      if (points === 0) return;
      if (moved) closedMove = points === 1;
      else if (!currentIsStart) points++;
      moved = false;
    };

    for (;;) {
      let code = bytes[pos];
      while (pos < end && KIND[code] === WHITE) code = bytes[++pos];
      if (pos >= end) break;
      const from = pos;
      if (KIND[code] !== 0) {
        if (code === 37) { while (pos < end && bytes[pos] !== 10 && bytes[pos] !== 13) pos++; continue; }
        if (operands < 64) starts[operands] = from;
        operands++;
        others++;
        if (code === 47) { do code = bytes[++pos]; while (pos < end && KIND[code] === 0); continue; }
        if (code === 40 || code === 60 || code === 91) {
          const reader = new ObjectReader(bytes, pos);
          reader.skip();
          pos = reader.pos;
        } else throw unknown();
        continue;
      }
      if (NUMERAL[code] < OTHER) {
        // Its bytes add up to 0 or 1 once the sign in front is left out.
        let marks = NUMERAL[code] === SIGN ? -SIGN : 0;
        do { marks += NUMERAL[code]; code = bytes[++pos]; } while (pos < end && KIND[code] === 0);
        if (marks > 1 || pos - from > MAX_WORD) misread = true;
        // PDFium reads an integer past 32 bits as 0.
        else if (marks === 0 && pos - from > 9 && Math.abs(Number(bytes.toString("latin1", from, pos))) > MAX_INTEGER) throw new PageRefusal("un tracé sort des limites d’un plan.");
        if (operands < 64) starts[operands] = from;
        operands++;
        continue;
      }
      do code = bytes[++pos]; while (pos < end && KIND[code] === 0);
      const length = pos - from;
      const word = length > 3 ? 0 : bytes[from] | (length > 1 ? bytes[from + 1] << 8 : 0) | (length > 2 ? bytes[from + 2] << 16 : 0);
      const start = operands > 0 ? starts[0] : from;
      counts.operators++;
      if (operands > (COLOURS.has(word) ? starts.length : MAX_OPERANDS)) throw cut();
      if (misread) {
        // Those of the text operators (T…) place a text, and pdf.js alone reads it.
        if ((word & 255) !== 0x54) throw misnumbered();
        misread = false;
      }
      switch (word) {
        case 0x6d: // m
          expect(2, false);
          if (!moved) points++;
          moved = true; currentIsStart = true;
          break;
        case 0x6c: // l
          expect(2);
          points++; moved = false; currentIsStart = false;
          break;
        case 0x63: case 0x76: case 0x79: // c v y
          expect(word === 0x63 ? 6 : 4);
          points += 3; moved = false; currentIsStart = false;
          break;
        case 0x6572: // re
          expect(4, false);
          points += moved ? 4 : 5; moved = false; currentIsStart = true;
          break;
        case 0x68: closePath(); break; // h
        case 0x53: endPath(STROKE); break; // S
        case 0x73: closePath(); endPath(STROKE); break; // s
        case 0x66: case 0x46: endPath(FILL); break; // f F
        case 0x2a66: endPath(FILL | EVEN_ODD); break; // f*
        case 0x42: endPath(STROKE | FILL); break; // B
        case 0x2a42: endPath(STROKE | FILL | EVEN_ODD); break; // B*
        case 0x62: closePath(); endPath(STROKE | FILL); break; // b
        case 0x2a62: if (points) points++; endPath(STROKE | FILL | EVEN_ODD); break; // b*: PDFium always adds the closing point
        case 0x6e: endPath(0); break; // n
        case 0x57: case 0x2a57: clipping = true; break; // W W*
        case 0x71: // q
          saved.push(state);
          savedText.push(kept.length, shows);
          keep(from);
          break;
        case 0x51: { // Q
          if (!saved.length) break;
          state = saved.pop();
          const seen = savedText.pop(), length = savedText.pop();
          // Nothing was shown since q: nothing of it is kept.
          if (seen === shows) kept.length = length;
          else keep(from);
          break;
        }
        case 0x6d63: { // cm
          const own = numbers(6);
          if (!own) throw cut();
          set({ matrix: state.matrix ? multiply(state.matrix, own) : own });
          keep(start);
          break;
        }
        case 0x77: { const own = numbers(1); if (own) set({ width: Math.abs(own[0]) }); break; } // w
        case 0x64: setDash(from); break; // d
        case 0x47: paintWith("strokeColor", "strokeSpace", from, this.grey, 1); break; // G
        case 0x4752: paintWith("strokeColor", "strokeSpace", from, this.rgb, 3); break; // RG
        case 0x4b: paintWith("strokeColor", "strokeSpace", from, this.cmyk, 4); break; // K
        case 0x5343: paintIn("strokeColor", "strokeSpace"); break; // CS
        case 0x4353: case 0x4e4353: paintWith("strokeColor", "strokeSpace", from); break; // SC SCN
        case 0x67: paintWith("fillColor", "fillSpace", from, this.grey, 1); break; // g
        case 0x6772: paintWith("fillColor", "fillSpace", from, this.rgb, 3); break; // rg
        case 0x6b: paintWith("fillColor", "fillSpace", from, this.cmyk, 4); break; // k
        case 0x7363: paintIn("fillColor", "fillSpace"); break; // cs
        case 0x6373: case 0x6e6373: paintWith("fillColor", "fillSpace", from); break; // sc scn
        case 0x4a: set({ roundCap: numbers(1)?.[0] === 1 }); break; // J
        case 0x7367: { // gs
          const name = nameAt(operands - 1);
          let known = graphics.get(name);
          if (!known) graphics.set(name, known = this.graphicsState(name, resources));
          set(known.sets);
          isolates ||= known.isolates;
          masks ||= known.masks;
          if (known.font) { flush = true; keep(start); }
          break;
        }
        case 0x434d42: opened.push(mark); flush = true; break; // BMC
        case 0x434442: { // BDC
          opened.push(mark);
          flush = true;
          if (nameAt(operands - 2) !== "OC") break;
          const at = starts[operands - 1], key = bytes.toString("latin1", at, pos - 3);
          let own = properties.get(key);
          if (own === undefined) {
            const value = new ContentReader(bytes, at).value();
            own = this.layers.read(value instanceof Name ? file.get(resources, "Properties")?.get(value.name) : value);
            properties.set(key, own);
          }
          mark = nest(marks, mark, own);
          break;
        }
        case 0x434d45: flush = true; if (opened.length) mark = opened.pop(); break; // EMC
        case 0x6f44: { // Do
          const name = nameAt(operands - 1);
          let object = xobjects.get(name);
          if (object === undefined || (object?.form && !fits(object.form, state))) xobjects.set(name, object = this.xobject(name, resources, state));
          flush = true;
          if (!object) break;
          const outer = mark;
          if (object.layer) mark = nest(marks, mark, object.layer);
          if (object.form) {
            isolates ||= object.form.isolates;
            masks ||= object.form.masks;
            inherits ||= object.form.inherits;
            for (const key of Object.keys(counts)) counts[key] += object.form.counts[key];
            if (object.form.showsText) { flush = false; show(start, object.form.unmarked ? UNKNOWN_INK : undefined); ink = undefined; }
            if (object.item < 0) object.item = items.push(object.form) - 1;
            paint(FORM, object.item);
          } else {
            if (!object.dot) counts.images++;
            paint(IMAGE, object.dot ? 1 : 0);
          }
          mark = outer;
          break;
        }
        case 0x4942: { // BI
          const reader = new ContentReader(bytes, pos), dict = new Map();
          for (reader.space(); bytes[reader.pos] === 47; reader.space()) dict.set(reader.name().name, reader.value());
          if (reader.word() !== "ID") throw cut();
          pos = this.imageEnd(bytes, reader.pos + 1, dict, resources);
          const dot = this.isDot(dict);
          if (!dot) counts.images++;
          paint(IMAGE, dot ? 1 : 0);
          break;
        }
        case 0x6a54: case 0x4a54: case 0x27: case 0x22: show(start); break; // Tj TJ ' "
        case 0x5442: case 0x5445: case 0x6354: case 0x7754: case 0x7a54: case 0x4c54: case 0x6654: case 0x7254: case 0x7354: // BT ET Tc Tw Tz TL Tf Tr Ts
        case 0x6454: case 0x4454: case 0x6d54: case 0x2a54: keep(start); break; // Td TD Tm T*
        case 0x5842: lenient++; break; // BX
        case 0x5845: if (lenient) lenient--; break; // EX
        default: if (!lenient && !NEUTRAL.has(word)) throw unknown();
      }
      operands = 0; others = 0;
    }
    return { runs, states, marks, items, counts, isolates, masks, inherits, showsText, inked, text: showsText ? kept.bytes.subarray(0, kept.length) : null };
  }

  /** What a name draws: a form or an image, with the layer it carries; null for what paints nothing. */
  xobject(name, resources, state) {
    const held = this.file.get(resources, "XObject"), stream = held instanceof Map ? this.file.resolve(held.get(name)) : null;
    if (!(stream instanceof Stream)) throw new PageRefusal("le dessin appelle un bloc absent du fichier.");
    const kind = this.file.get(stream.dict, "Subtype")?.name;
    if (kind === "PS") return null;
    if (kind !== "Form" && kind !== "Image") throw new PageRefusal("un bloc du dessin est mal décrit dans le fichier.");
    const layer = stream.dict.has("OC") ? this.layers.read(stream.dict.get("OC")) : null;
    return { layer, form: kind === "Form" ? this.form(stream, resources, state) : null, item: -1, dot: this.isDot(stream.dict) };
  }

  /** A mask of one pixel is a rectangle filled with the current colour, not an image. */
  isDot(dict) {
    const entry = (short, long) => this.file.resolve(dict.get(long) ?? dict.get(short));
    return entry("IM", "ImageMask") === true && entry("W", "Width") === 1 && entry("H", "Height") === 1;
  }
}

/** Whether a form scanned under some colour spaces says what it would under those of `state`. */
const fits = (form, state) => !form.inherits || (form.strokeSpace === state.strokeSpace && form.fillSpace === state.fillSpace);

/** The mark inside another: the innermost layer named, and whether every level is shown. */
function nest(marks, outer, own) {
  const layer = own.layer ?? marks[outer].layer, shown = own.visible && marks[outer].shown;
  const same = marks.findIndex((mark) => mark.layer === layer && mark.shown === shown);
  return same >= 0 ? same : marks.push({ layer, shown }) - 1;
}

const cut = () => new PageRefusal("un tracé du dessin est incomplet ou mal écrit dans le fichier.");
const unknown = () => new PageRefusal("le dessin contient une instruction inconnue.");
