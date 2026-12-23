import { constants, inflateRawSync, inflateSync } from "node:zlib";

// The objects of a PDF file, read one at a time: only those a page needs. The extraction reads its strokes with PDFium,
// which says nothing when a page's content is cut or altered, and tells neither the layer of a form or an image, nor
// UserUnit. This reader gives those, and undoes the filters of a content stream strictly.
//
// It reads a well-formed file only. Anything else (an encrypted file, a broken cross-reference table) throws a
// StructureError: the caller then reads the copy PDFium writes of the document it managed to open.

/** Why a page is not read, said to the person: its content is cut, altered or refers to something the file lacks. */
export class PageRefusal extends Error {}
/** The file is not laid out as this reader expects. */
export class StructureError extends Error {}

export class Name { constructor(name) { this.name = name; } }
export class PdfString { constructor(value) { this.value = value; } }
export class Ref {
  constructor(num, gen) { this.num = num; this.gen = gen; }
  /** The id pdf.js gives an object, that stored readings keep for a layer. */
  get id() { return this.gen === 0 ? `${this.num}R` : `${this.num}R${this.gen}`; }
}
export class Stream { constructor(dict, start, num) { this.dict = dict; this.start = start; this.num = num; } }

export const WHITE = 1, DELIMITER = 2;
/** The class of each byte: 0 in a word, WHITE or DELIMITER. */
export const KIND = new Uint8Array(256);
for (const code of [0, 9, 10, 12, 13, 32]) KIND[code] = WHITE;
for (const char of "()<>[]{}/%") KIND[char.charCodeAt(0)] = DELIMITER;

const damaged = () => new PageRefusal("une partie du dessin est coupée ou abîmée dans le fichier.");
export const misnumbered = () => new PageRefusal("un nombre du dessin est mal écrit dans le fichier.");
/** A number of the file badly written: refused where the page needs it (`resolve`), and only there. */
export class Misnumbered { constructor(word) { this.word = word; } }

const MAX_DEPTH = 64;
/** A page's decompressed content, past which it is not read. */
export const MAX_CONTENT_BYTES = 768 * 1024 * 1024;
/** All the decompressed objects of a document, or one image written in the content: 2 MB at most on 1 300 public pages. */
export const MAX_HELD_BYTES = 128 * 1024 * 1024;
const ESCAPES = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" };
const HEX = (code) => (code >= 48 && code <= 57 ? code - 48 : code >= 65 && code <= 70 ? code - 55 : code >= 97 && code <= 102 ? code - 87 : -1);

/** A number: one sign in front, one point, no exponent. PDFium and pdf.js read any other writing each in its own way (« 5-3 » is 5 or 53, « 1e-05 » nothing or 1). */
const NUMBER = /^[+-]?\d*\.?\d*$/;
/** The number written from a byte on, a sign or a point alone being 0. Computed as pdf.js does: the last bit decides how a width is rounded. */
export function numberAt(bytes, at) {
  const minus = bytes[at] === 45;
  let value = 0, scale = 0;
  for (let next = minus || bytes[at] === 43 ? at + 1 : at; ; next++) {
    const digit = bytes[next] - 48;
    if (digit >= 0 && digit <= 9) { value = value * 10 + digit; scale *= 10; } else if (digit === -2 && !scale) scale = 1;
    else break;
  }
  if (scale) value /= scale;
  return minus ? -value : value;
}

/** Reads PDF values from a position of the bytes. */
export class ObjectReader {
  constructor(bytes, pos = 0) { this.bytes = bytes; this.pos = pos; }

  space() {
    const { bytes } = this;
    for (;;) {
      const code = bytes[this.pos];
      if (code === 37) while (this.pos < bytes.length && bytes[this.pos] !== 10 && bytes[this.pos] !== 13) this.pos++;
      else if (this.pos < bytes.length && KIND[code] === WHITE) this.pos++;
      else return;
    }
  }

  word() {
    this.space();
    const { bytes } = this, from = this.pos;
    while (this.pos < bytes.length && KIND[bytes[this.pos]] === 0) this.pos++;
    let word = "";
    for (let at = from; at < this.pos; at++) word += String.fromCharCode(bytes[at]);
    return word;
  }

  integer() {
    const word = this.word();
    if (!/^\+?\d{1,15}$/.test(word)) throw new StructureError("integer expected");
    return Number(word);
  }

  name() {
    const { bytes } = this;
    let name = "";
    this.pos++;
    while (this.pos < bytes.length && KIND[bytes[this.pos]] === 0) {
      let code = bytes[this.pos++];
      if (code === 35) {
        const high = HEX(bytes[this.pos]), low = HEX(bytes[this.pos + 1]);
        if (high >= 0 && low >= 0) { code = high * 16 + low; this.pos += 2; }
      }
      name += String.fromCharCode(code);
    }
    return new Name(name);
  }

  literal() {
    const { bytes } = this;
    let text = "", depth = 1;
    this.pos++;
    while (this.pos < bytes.length) {
      const char = String.fromCharCode(bytes[this.pos++]);
      if (char === "\\") {
        const next = String.fromCharCode(bytes[this.pos++]);
        if (next >= "0" && next <= "7") {
          let code = Number(next);
          for (let digit = 0; digit < 2 && bytes[this.pos] >= 48 && bytes[this.pos] <= 55; digit++) code = code * 8 + bytes[this.pos++] - 48;
          text += String.fromCharCode(code & 255);
        } else if (next === "\r") { if (bytes[this.pos] === 10) this.pos++; } else if (next !== "\n") text += ESCAPES[next] ?? next;
        continue;
      }
      if (char === "(") depth++;
      else if (char === ")" && --depth === 0) return new PdfString(text);
      text += char;
    }
    throw new StructureError("string without end");
  }

  hex() {
    const { bytes } = this;
    let text = "", high = -1;
    for (this.pos++; this.pos < bytes.length; this.pos++) {
      const code = bytes[this.pos];
      if (code === 62) {
        this.pos++;
        return new PdfString(high < 0 ? text : text + String.fromCharCode(high * 16));
      }
      const digit = HEX(code);
      if (digit < 0) continue;
      if (high < 0) high = digit;
      else { text += String.fromCharCode(high * 16 + digit); high = -1; }
    }
    throw new StructureError("string without end");
  }

  /** Goes past a string, an array or a dictionary without reading it. */
  skip() {
    const { bytes } = this, end = bytes.length;
    let depth = 0;
    do {
      const code = bytes[this.pos];
      if (this.pos >= end) throw damaged();
      if (code === 40) {
        for (let open = 0; ;) {
          const char = bytes[this.pos++];
          if (this.pos > end) throw damaged();
          if (char === 92) this.pos++;
          else if (char === 40) open++;
          else if (char === 41 && --open === 0) break;
        }
      } else if (code === 60 && bytes[this.pos + 1] !== 60) {
        while (this.pos < end && bytes[this.pos] !== 62) this.pos++;
        this.pos++;
      } else if (code === 37) {
        while (this.pos < end && bytes[this.pos] !== 10 && bytes[this.pos] !== 13) this.pos++;
      } else {
        if (code === 91) depth++;
        else if (code === 93) depth--;
        else if (code === 60) { depth++; this.pos++; } else if (code === 62 && bytes[this.pos + 1] === 62) { depth--; this.pos++; }
        this.pos++;
      }
    } while (depth > 0);
  }

  value(depth = 0) {
    if (depth > MAX_DEPTH) throw new StructureError("nested too deep");
    this.space();
    const { bytes } = this, code = bytes[this.pos];
    if (code === 47) return this.name();
    if (code === 40) return this.literal();
    if (code === 60 && bytes[this.pos + 1] !== 60) return this.hex();
    if (code === 60) {
      const dict = new Map();
      for (this.pos += 2; ;) {
        this.space();
        if (bytes[this.pos] === 62 && bytes[this.pos + 1] === 62) { this.pos += 2; return dict; }
        if (bytes[this.pos] !== 47) throw new StructureError("dictionary key expected");
        const key = this.name().name;
        dict.set(key, this.value(depth + 1));
      }
    }
    if (code === 91) {
      const list = [];
      for (this.pos++; ;) {
        this.space();
        if (bytes[this.pos] === 93) { this.pos++; return list; }
        list.push(this.value(depth + 1));
      }
    }
    const word = this.word();
    if (word === "true" || word === "false") return word === "true";
    if (word === "null") return null;
    if (!/^[\d+.-]/.test(word)) throw new StructureError("value expected");
    if (!NUMBER.test(word)) return new Misnumbered(word);
    const number = numberAt(bytes, this.pos - word.length);
    if (/^\d+$/.test(word)) {
      // « 12 0 R »: a reference, told from two numbers by what follows.
      const after = this.pos, gen = this.word();
      if (/^\d+$/.test(gen) && this.word() === "R") return new Ref(number, Number(gen));
      this.pos = after;
    }
    return number;
  }
}

/** The bytes a Flate stream holds, or a refusal when it is cut or altered: PDFium and pdf.js would return what they could. */
function inflateWhole(data, room) {
  const options = { maxOutputLength: Math.max(room, 1) };
  try {
    return inflateSync(data, options);
  } catch (error) {
    if (error.code === "ERR_BUFFER_TOO_LARGE") throw new PageRefusal("point budget");
    if (error.code !== "Z_BUF_ERROR") throw damaged();
  }
  let end = data.length;
  while (end > 0 && (data[end - 1] === 10 || data[end - 1] === 13)) end--;
  try {
    // Some producers end the data with a flush marker (an empty stored block) instead of a last block: it is whole.
    if (end > 6 && data[end - 1] === 255 && data[end - 2] === 255 && data[end - 3] === 0 && data[end - 4] === 0) {
      return inflateSync(data.subarray(0, end), { ...options, finishFlush: constants.Z_SYNC_FLUSH });
    }
    // The last block is there and only the checksum after it is short.
    return inflateRawSync(data.subarray(2), options);
  } catch {
    throw damaged();
  }
}

function unpredict(data, predictor, colors, bits, columns) {
  if (predictor < 2) return data;
  const step = Math.max(1, (colors * bits) >> 3), width = (colors * bits * columns + 7) >> 3;
  if (predictor === 2) {
    if (bits !== 8) throw new StructureError("predictor");
    const out = Uint8Array.from(data);
    for (let row = 0; row < out.length; row += width) for (let at = row + step; at < Math.min(row + width, out.length); at++) out[at] += out[at - step];
    return out;
  }
  const rows = Math.ceil(data.length / (width + 1)), out = new Uint8Array(rows * width);
  for (let row = 0; row < rows; row++) {
    const from = row * (width + 1), to = row * width, filter = data[from];
    for (let at = 0; at < width && from + 1 + at < data.length; at++) {
      const left = at < step ? 0 : out[to + at - step], up = row === 0 ? 0 : out[to + at - width];
      const corner = row === 0 || at < step ? 0 : out[to + at - width - step];
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const p = left + up - corner, a = Math.abs(p - left), b = Math.abs(p - up), c = Math.abs(p - corner);
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      out[to + at] = data[from + 1 + at] + guess;
    }
  }
  return out;
}

function unLzw(data, early) {
  const out = [];
  let table = [], width = 9, buffer = 0, bits = 0, previous = null;
  const reset = () => { table = Array.from({ length: 258 }, (_, code) => (code < 256 ? [code] : [])); width = 9; previous = null; };
  reset();
  for (const byte of data) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    if (bits < width) continue;
    bits -= width;
    const code = (buffer >> bits) & ((1 << width) - 1);
    buffer &= (1 << bits) - 1;
    if (code === 256) { reset(); continue; }
    if (code === 257) return Uint8Array.from(out);
    const entry = table[code] ?? (previous && code === table.length ? [...previous, previous[0]] : null);
    if (!entry) throw damaged();
    for (const value of entry) out.push(value);
    if (previous && table.length < 4096) table.push([...previous, entry[0]]);
    previous = entry;
    const next = table.length + early;
    width = next >= 2048 ? 12 : next >= 1024 ? 11 : next >= 512 ? 10 : 9;
  }
  throw damaged();
}

function unAscii85(data) {
  const out = [];
  let group = [];
  for (const code of data) {
    if (KIND[code] === WHITE) continue;
    if (code === 126) {
      if (group.length === 1) throw damaged();
      if (group.length) {
        const kept = group.length - 1;
        while (group.length < 5) group.push(84);
        const value = group.reduce((sum, digit) => sum * 85 + digit, 0);
        for (let at = 0; at < kept; at++) out.push(Math.floor(value / 256 ** (3 - at)) % 256);
      }
      return Uint8Array.from(out);
    }
    if (code === 122 && !group.length) { out.push(0, 0, 0, 0); continue; }
    if (code < 33 || code > 117) throw damaged();
    group.push(code - 33);
    if (group.length < 5) continue;
    const value = group.reduce((sum, digit) => sum * 85 + digit, 0);
    for (let at = 0; at < 4; at++) out.push(Math.floor(value / 256 ** (3 - at)) % 256);
    group = [];
  }
  throw damaged();
}

function unAsciiHex(data) {
  const end = data.indexOf(62), digits = Buffer.from(data.subarray(0, Math.max(end, 0)).filter((code) => KIND[code] !== WHITE));
  if (end < 0 || !digits.every((code) => HEX(code) >= 0)) throw damaged();
  return Buffer.from(`${digits.toString("latin1")}${digits.length % 2 ? "0" : ""}`, "hex");
}

function unRunLength(data) {
  const out = [];
  for (let at = 0; at < data.length;) {
    const length = data[at++];
    if (length === 128) return Uint8Array.from(out);
    if (length < 128) { for (let n = 0; n <= length; n++) out.push(data[at++]); } else { for (let n = 0; n < 257 - length; n++) out.push(data[at]); at++; }
  }
  throw damaged();
}

export class PdfFile {
  /** @param {Buffer} bytes */
  constructor(bytes) {
    this.bytes = bytes;
    this.entries = new Map();
    this.objects = new Map();
    this.objectStreams = new Map();
    this.held = 0;
    if (bytes.toString("latin1", 0, 5) !== "%PDF-") throw new StructureError("header");
    const at = bytes.lastIndexOf("startxref");
    if (at < 0) throw new StructureError("startxref");
    this.startXref = new ObjectReader(bytes, at + 9).integer();
    try {
      this.trailer = this.readSections(this.startXref);
    } catch (error) {
      // A table cut or altered says nothing of the page: PDFium finds the objects without it.
      throw error instanceof PageRefusal ? new StructureError(error.message) : error;
    }
    if (this.trailer.has("Encrypt")) throw new StructureError("encrypted");
    this.catalog = this.get(this.trailer, "Root");
    if (!(this.catalog instanceof Map)) throw new StructureError("catalogue");
  }

  /** The cross-reference sections from the last one written to the first: the first entry met for an object is its own. */
  readSections(start) {
    let trailer = null;
    const seen = new Set(), next = [start];
    while (next.length) {
      const at = next.shift();
      if (seen.has(at)) continue;
      seen.add(at);
      if (!(at >= 0) || at >= this.bytes.length) throw new StructureError("section");
      const reader = new ObjectReader(this.bytes, at), first = reader.word();
      const dict = first === "xref" ? this.readTable(reader) : this.readTableStream(at);
      trailer ??= dict;
      for (const link of [first === "xref" ? dict.get("XRefStm") : null, dict.get("Prev")]) {
        if (link instanceof Misnumbered) throw misnumbered();
        if (typeof link === "number") next.push(link);
      }
    }
    return trailer;
  }

  readTable(reader) {
    for (;;) {
      const word = reader.word();
      if (word === "trailer") break;
      if (!/^\d+$/.test(word)) throw new StructureError("table");
      const first = Number(word), count = reader.integer();
      for (let index = 0; index < count; index++) {
        const offset = reader.integer(), gen = reader.integer(), type = reader.word();
        if (type !== "n" && type !== "f") throw new StructureError("table");
        if (!this.entries.has(first + index)) this.entries.set(first + index, type === "n" ? { offset, gen } : null);
      }
    }
    const dict = reader.value();
    if (!(dict instanceof Map)) throw new StructureError("trailer");
    return dict;
  }

  readTableStream(at) {
    const stream = this.readObject(at, null);
    if (!(stream instanceof Stream)) throw new StructureError("section");
    const { dict } = stream, widths = dict.get("W"), index = dict.get("Index") ?? [0, dict.get("Size")], data = this.decodeHeld(stream);
    const whole = (list) => Array.isArray(list) && list.every((number) => Number.isInteger(number) && number >= 0);
    if (!whole(widths) || widths.length < 3 || widths.some((width) => width > 7) || !whole(index)) throw new StructureError("table");
    const size = widths[0] + widths[1] + widths[2];
    let row = 0;
    const field = (offset, width) => { let value = 0; for (let k = 0; k < width; k++) value = value * 256 + data[offset + k]; return value; };
    for (let pair = 0; pair + 1 < index.length; pair += 2) {
      for (let k = 0; k < index[pair + 1] && row + size <= data.length; k++, row += size) {
        const num = index[pair] + k;
        if (this.entries.has(num)) continue;
        const type = widths[0] ? field(row, widths[0]) : 1, a = field(row + widths[0], widths[1]), b = field(row + widths[0] + widths[1], widths[2]);
        this.entries.set(num, type === 1 ? { offset: a, gen: b } : type === 2 ? { within: a, index: b } : null);
      }
    }
    return dict;
  }

  /** The object written at an offset; `num` is the number it must carry, null when any will do. */
  readObject(offset, num) {
    const reader = new ObjectReader(this.bytes, offset), own = reader.integer();
    reader.integer();
    if ((num !== null && own !== num) || reader.word() !== "obj") throw new StructureError(`object ${num} is not where the table says`);
    const value = reader.value();
    if (!(value instanceof Map)) return value;
    const after = reader.pos;
    if (reader.word() !== "stream") { reader.pos = after; return value; }
    let line = reader.pos;
    while (this.bytes[line] === 32 || this.bytes[line] === 9) line++;
    if (this.bytes[line] === 13 || this.bytes[line] === 10) reader.pos = line;
    if (this.bytes[reader.pos] === 13) reader.pos++;
    if (this.bytes[reader.pos] === 10) reader.pos++;
    return new Stream(value, reader.pos, own);
  }

  fetch(ref) {
    if (this.objects.has(ref.num)) return this.objects.get(ref.num);
    const entry = this.entries.get(ref.num);
    let value = null;
    if (entry && entry.offset !== undefined) value = entry.gen === ref.gen ? this.readObject(entry.offset, ref.num) : null;
    else if (entry) value = this.objectStream(entry.within, ref.num);
    this.objects.set(ref.num, value);
    return value;
  }

  /** An object an object stream holds, or null. The others are not read: one that is badly written says nothing of the page. */
  objectStream(within, num) {
    let held = this.objectStreams.get(within);
    if (!held) {
      const entry = this.entries.get(within), stream = entry?.offset === undefined ? null : this.readObject(entry.offset, within);
      if (!(stream instanceof Stream)) throw new StructureError("object stream");
      const data = this.decodeHeld(stream), reader = new ObjectReader(data), first = this.get(stream.dict, "First"), places = new Map();
      for (let left = this.get(stream.dict, "N"); left > 0; left--) places.set(reader.integer(), first + reader.integer());
      this.objectStreams.set(within, held = { data, places });
    }
    return held.places.has(num) ? new ObjectReader(held.data, held.places.get(num)).value() : null;
  }

  resolve(value) {
    for (let hops = 0; value instanceof Ref; hops++) {
      if (hops > 16) throw new StructureError("reference loop");
      value = this.fetch(value);
    }
    if (value instanceof Misnumbered) throw misnumbered();
    return value;
  }

  get(dict, key) { return dict instanceof Map ? this.resolve(dict.get(key)) ?? null : null; }

  /** The bytes of a stream as the file holds them. */
  raw({ dict, start }) {
    const { bytes } = this, length = this.get(dict, "Length");
    if (Number.isInteger(length) && length >= 0 && start + length <= bytes.length) {
      const reader = new ObjectReader(bytes, start + length);
      reader.space();
      if (bytes.toString("latin1", reader.pos, reader.pos + 9) === "endstream") return bytes.subarray(start, start + length);
    }
    let end = bytes.indexOf("endstream", start);
    if (end < 0) throw damaged();
    if (bytes[end - 1] === 10) end--;
    if (bytes[end - 1] === 13) end--;
    return bytes.subarray(start, Math.max(start, end));
  }

  /** The bytes of a stream that holds objects. */
  decodeHeld(stream) {
    const bytes = this.decode(stream, MAX_HELD_BYTES - this.held);
    this.held += bytes.length;
    return bytes;
  }

  /** The bytes of a stream once its filters are undone, `room` at most; one cut or altered is refused. */
  decode(stream, room) {
    const { dict } = stream, list = (value) => (Array.isArray(value) ? value.map((entry) => this.resolve(entry)) : value === null ? [] : [value]);
    const filters = list(this.get(dict, "Filter") ?? this.get(dict, "F")), parameters = list(this.get(dict, "DecodeParms") ?? this.get(dict, "DP"));
    let data = this.raw(stream);
    filters.forEach((filter, index) => {
      const own = parameters[index] ?? null, number = (key, otherwise) => { const value = this.get(own, key); return typeof value === "number" ? value : otherwise; };
      const straight = (out) => unpredict(out, number("Predictor", 1), number("Colors", 1), number("BitsPerComponent", 8), number("Columns", 1));
      switch (filter?.name) {
        case "FlateDecode": case "Fl": data = straight(data.length ? inflateWhole(data, room) : data); break;
        case "LZWDecode": case "LZW": data = straight(unLzw(data, number("EarlyChange", 1))); break;
        case "ASCII85Decode": case "A85": data = unAscii85(data); break;
        case "ASCIIHexDecode": case "AHx": data = unAsciiHex(data); break;
        case "RunLengthDecode": case "RL": data = unRunLength(data); break;
        case "Crypt": break;
        default: throw new PageRefusal("le dessin est compressé dans un format inconnu.");
      }
    });
    return Buffer.from(data.buffer, data.byteOffset, data.length);
  }

  /** An array of a dictionary that must hold so many numbers, or null when the dictionary has none. */
  numbers(dict, key, count) {
    const held = this.get(dict, key);
    if (held === null) return null;
    const numbers = Array.isArray(held) ? held.map((entry) => this.resolve(entry)) : [];
    if (numbers.length !== count || !numbers.every((number) => typeof number === "number")) throw new PageRefusal("un bloc du dessin est mal décrit dans le fichier.");
    return numbers;
  }

  /**
   * The dictionary of a page (from 1), with what it inherits from the page tree. Pages are counted as PDFium counts them,
   * which opens the same one by its number: a page the file lacks is one, and so is each time a group of pages is named.
   * Where a group lacks its list or holds itself, PDFium's count is not sure.
   */
  page(number) {
    let left = number;
    const walk = (node, inherited, above) => {
      if (above.includes(node) || above.length > MAX_DEPTH) throw new StructureError("page tree");
      if (!(node instanceof Map)) { left--; return null; }
      const own = new Map(inherited), kids = this.get(node, "Kids");
      for (const key of ["Resources", "MediaBox", "CropBox", "Rotate"]) if (node.has(key)) own.set(key, node.get(key));
      if (!Array.isArray(kids) && node.has("Kids")) throw new StructureError("page tree");
      if (!Array.isArray(kids)) return --left === 0 ? new Map([...own, ...node]) : null;
      for (const kid of kids) {
        const found = walk(this.resolve(kid), own, [...above, node]);
        if (found) return found;
      }
      return null;
    };
    const page = walk(this.get(this.catalog, "Pages"), new Map(), []);
    if (!page) throw new StructureError(`page ${number}`);
    return page;
  }
}
