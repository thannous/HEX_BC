import { Name, PdfString, Ref } from "./pdf-file.mjs";

// The layers (optional content groups) of a document and what its default configuration shows, by pdf.js's rules and
// with its ids: a stored reading names a layer by them.

const HIGH = { 0x18: 0x2d8, 0x19: 0x2c7, 0x1a: 0x2c6, 0x1b: 0x2d9, 0x1c: 0x2dd, 0x1d: 0x2db, 0x1e: 0x2da, 0x1f: 0x2dc, 0xa0: 0x20ac };
const HIGH_80 = "•†‡…—–ƒ⁄‹›−‰„“”‘’‚™ﬁﬂŁŒŠŸŽıłœšž";

/** A PDF text string (PDFDocEncoding, UTF-16 or UTF-8 with its mark) as pdf.js reads it. */
export function textOf(value) {
  const encoding = /^\xfe\xff/.test(value) ? "utf-16be" : /^\xff\xfe/.test(value) ? "utf-16le" : /^\xef\xbb\xbf/.test(value) ? "utf-8" : null;
  if (encoding) {
    const even = encoding !== "utf-8" && value.length % 2 === 1 ? value.slice(0, -1) : value;
    try {
      return new TextDecoder(encoding, { fatal: true }).decode(Buffer.from(even, "latin1")).replaceAll(/\x1b[^\x1b]*(?:\x1b|$)/g, "");
    } catch {
      // Not what its mark says: read byte by byte.
    }
  }
  return Array.from(value.replaceAll(/\x1b[^\x1b]*(?:\x1b|$)/g, ""), (char) => {
    const code = char.charCodeAt(0);
    return HIGH_80[code - 0x80] ?? String.fromCharCode(HIGH[code] ?? code);
  }).join("");
}

export class Layers {
  /** @param {import("./pdf-file.mjs").PdfFile} file */
  constructor(file) {
    this.file = file;
    this.groups = new Map();
    const properties = file.get(file.catalog, "OCProperties"), config = file.get(properties, "D"), all = file.get(properties, "OCGs");
    if (!(config instanceof Map) || !Array.isArray(all)) return;
    const shownByDefault = file.get(config, "BaseState")?.name !== "OFF";
    for (const ref of all) {
      if (!(ref instanceof Ref) || this.groups.has(ref.id)) continue;
      const group = file.resolve(ref), name = file.get(group, "Name");
      const view = file.get(file.get(file.get(group, "Usage"), "View"), "ViewState")?.name;
      this.groups.set(ref.id, { name: name instanceof PdfString ? textOf(name.value) : "", visible: shownByDefault, off: view === "OFF" });
    }
    for (const [key, visible] of [["ON", true], ["OFF", false]]) {
      const refs = file.get(config, key);
      for (const ref of Array.isArray(refs) ? refs : []) {
        const group = ref instanceof Ref ? this.groups.get(ref.id) : undefined;
        if (group) group.visible = visible;
      }
    }
  }

  list() { return [...this.groups].map(([id, group]) => ({ id, name: group.name, visible: this.shows(id) })); }

  /** An unknown group hides nothing. */
  shows(id) {
    const group = this.groups.get(id);
    return !group || (group.visible && !group.off);
  }

  /**
   * What a mark's or an object's optional content names: its layer, null for a set of layers or an unknown one, and
   * whether the default configuration prints it.
   */
  read(value) {
    const dict = this.file.resolve(value), type = this.file.get(dict, "Type")?.name;
    if (type === "OCG") {
      const id = value instanceof Ref ? value.id : null;
      return { layer: id, visible: id === null || this.shows(id) };
    }
    if (type !== "OCMD" || this.groups.size === 0) return { layer: null, visible: true };
    const expression = this.file.get(dict, "VE");
    if (Array.isArray(expression)) return { layer: null, visible: this.holds(expression, 0) };
    const raw = dict.get("OCGs"), named = this.file.resolve(raw);
    const ids = (Array.isArray(named) ? named : [raw]).flatMap((entry) => (entry instanceof Ref ? [entry.id] : []));
    if (!ids.length || ids.some((id) => !this.groups.has(id))) return { layer: null, visible: true };
    const policy = this.file.get(dict, "P")?.name ?? "AnyOn", shown = ids.filter((id) => this.shows(id)).length;
    const visible = policy === "AllOn" ? shown === ids.length : policy === "AnyOff" ? shown < ids.length : policy === "AllOff" ? shown === 0 : shown > 0;
    return { layer: null, visible };
  }

  /** A visibility expression: [/And | /Or | /Not, a layer or an expression…]. */
  holds(expression, depth) {
    const operator = this.file.resolve(expression[0]), terms = expression.slice(1);
    if (!(operator instanceof Name) || !terms.length || depth > 10) return true;
    const term = (value) => { const inner = this.file.resolve(value); return Array.isArray(inner) ? this.holds(inner, depth + 1) : !(value instanceof Ref) || this.shows(value.id); };
    if (operator.name === "And") return terms.every(term);
    if (operator.name === "Or") return terms.some(term);
    return operator.name !== "Not" || !term(terms[0]);
  }
}
