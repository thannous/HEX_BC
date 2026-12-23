import { readFileSync } from "node:fs";

// PDFium, compiled to WebAssembly, called through its bare exports: the package's own wrappers check every call, and a
// page takes millions of them.

/** Room for what a call writes back: a matrix, a colour, a point. */
const SCRATCH_BYTES = 4096;
const REMOVE_SECURITY = 3;

/** A WebAssembly function (i32, i32, i32) → i32 over a JavaScript one: a table takes no other. */
function tableFunction(call) {
  const bytes = Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 1, 8, 1, 96, 3, 127, 127, 127, 1, 127, 2, 7, 1, 1, 101, 1, 102, 0, 0, 7, 5, 1, 1, 102, 0, 0);
  return new WebAssembly.Instance(new WebAssembly.Module(bytes), { e: { f: call } }).exports.f;
}

export class PdfiumEngine {
  /** @param {string} moduleUrl the package's module @param {string} wasmPath its WebAssembly file */
  static async load(moduleUrl, wasmPath) {
    const { PDFiumLibrary } = await import(moduleUrl), compiled = new WebAssembly.Module(readFileSync(wasmPath));
    let exports;
    await PDFiumLibrary.init({ instantiateWasm: (imports, done) => {
      const instance = new WebAssembly.Instance(compiled, imports);
      exports = instance.exports;
      done(instance, compiled);
      return exports;
    } });
    return new PdfiumEngine(exports);
  }

  constructor(exports) {
    this.api = exports;
    this.scratch = exports.malloc(SCRATCH_BYTES);
    this.view();
  }

  /** The views of the memory, made again when it grew. */
  view() {
    const { buffer } = this.api.memory;
    if (this.buffer === buffer) return this;
    this.buffer = buffer;
    this.f32 = new Float32Array(buffer);
    this.u32 = new Uint32Array(buffer);
    this.u8 = new Uint8Array(buffer);
    return this;
  }

  /** Opens a document; its bytes stay in PDFium's memory. */
  open(bytes) {
    const { api } = this, at = api.malloc(bytes.length);
    if (!at) throw new Error("le fichier est trop lourd.");
    this.view().u8.set(bytes, at);
    const document = api.FPDF_LoadMemDocument64(at, bytes.length, 0);
    this.view();
    if (!document) throw new Error(api.FPDF_GetLastError() === 4 ? "le PDF est protégé par un mot de passe." : "le fichier n’est pas un PDF lisible.");
    return document;
  }

  /** The document as PDFium understood it, written again: without its encryption, with a cross-reference table that is right. */
  rewrite(document) {
    const { api } = this, parts = [], table = api.__indirect_function_table, slot = table.grow(1), writer = api.malloc(8);
    table.set(slot, tableFunction((_, from, size) => { parts.push(Buffer.from(this.view().u8.slice(from, from + size))); return 1; }));
    this.view();
    this.u32[writer >> 2] = 1;
    this.u32[(writer >> 2) + 1] = slot;
    const written = api.FPDF_SaveAsCopy(document, writer, REMOVE_SECURITY);
    api.free(writer);
    this.view();
    if (!written) throw new Error("le fichier n’est pas un PDF lisible.");
    return Buffer.concat(parts);
  }
}
