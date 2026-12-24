import { pageSpace } from "./boxes.mjs";
import { ContentScanner } from "./content.mjs";
import { Layers } from "./layers.mjs";
import { PageRefusal, PdfFile, StructureError } from "./pdf-file.mjs";
import { PdfiumEngine } from "./pdfium.mjs";
import { PdfjsReader } from "./texts.mjs";
import { PageWalk } from "./walk.mjs";

// The process that reads the vectors of a PDF (extraction.ts starts it and states the rules): the PDF on stdin, its
// settings as a JSON argument, one page per message, one marked JSON line per page. Node runs these files as they are.

const settings = JSON.parse(process.argv[2]);
const reply = (message) => process.stdout.write(`${settings.marker}${JSON.stringify(message)}\n`);

async function stdin() {
  const parts = [];
  for await (const part of process.stdin) parts.push(part);
  return Buffer.concat(parts);
}

class DocumentReader {
  static async open() {
    const reader = new DocumentReader(), [bytes, engine] = await Promise.all([stdin(), PdfiumEngine.load(settings.pdfium.moduleUrl, settings.pdfium.wasmPath)]);
    reader.engine = engine;
    reader.document = engine.open(bytes);
    reader.bytes = bytes;
    reader.pages = engine.api.FPDF_GetPageCount(reader.document);
    reader.pdfjs = new PdfjsReader(settings);
    return reader;
  }

  /**
   * What the file says of a page. A file that is encrypted or whose objects are not where it says is read as PDFium
   * writes it again, the only two cases where PDFium's copy stands for the file.
   */
  scan(number, fills) {
    try {
      this.file ??= new PdfFile(this.bytes);
      const layers = new Layers(this.file), scanner = new ContentScanner(this.file, layers, fills), page = this.file.page(number);
      return { page, space: pageSpace(this.file, page), layers: layers.list(), content: { ...scanner.page(page), forms: scanner.textForms, inks: scanner.inks }, colours: scanner.askedColours };
    } catch (error) {
      if (!(error instanceof StructureError)) throw error;
      if (this.rewritten) throw new PageRefusal("sa description est absente du fichier ou abîmée.");
    }
    this.rewritten = true;
    this.bytes = this.engine.rewrite(this.document);
    this.file = null;
    return this.scan(number, fills);
  }

  async read({ page: number, includeFilledSymbols }) {
    const { engine, pages, pdfjs } = this, { api } = engine;
    if (!(number >= 1 && number <= pages)) throw new Error(`page ${number} hors de 1..${pages}.`);
    const start = performance.now(), { page: own, space, layers, content, colours } = this.scan(number, includeFilledSymbols);
    if (colours.size) await pdfjs.colours(this.file, own, colours);
    const page = api.FPDF_LoadPage(this.document, number - 1);
    engine.view();
    if (!page) throw new PageRefusal("le moteur PDF ne l’ouvre pas.");
    const parsed = performance.now();
    const walk = new PageWalk(engine, page, space, { includeFilledSymbols, maxPoints: settings.maxPoints, gridSteps: settings.gridSteps, whiteLimits: settings.nearWhite,
      offLayers: new Set(layers.filter((layer) => !layer.visible).map((layer) => layer.id)) });
    const { groups, pathRuns, points, used, imageCoverage } = walk.read(content);
    api.FPDF_ClosePage(page);
    const walked = performance.now();
    const { texts, fonts } = content.text ? await pdfjs.texts(this.file, own, content, space.matrix) : { texts: [], fonts: [] };
    return { ok: true, version: settings.version, page: number, pages, width: space.width, height: space.height, userUnit: space.userUnit, rotate: space.rotate,
      view: space.view, layers, groups, texts, fonts, pathRuns, points: Buffer.from(points.buffer, 0, used * 4).toString("base64"), counts: { ...content.counts, imageCoverage },
      timings: { operators_ms: Math.round(parsed - start), walk_ms: Math.round(walked - parsed), text_ms: Math.round(performance.now() - walked) },
      memory: { max_rss_kb: process.resourceUsage().maxRSS, heap_used_mb: Math.round(process.memoryUsage().heapUsed / 1048576) } };
  }
}

let reader;
process.on("disconnect", () => process.exit(0));
process.on("message", async (request) => {
  try {
    reply(await (await (reader ??= DocumentReader.open())).read(request));
  } catch (error) {
    reply({ ok: false, partial: error instanceof PageRefusal, error: String(error?.message || error).slice(0, 300) });
  }
});
