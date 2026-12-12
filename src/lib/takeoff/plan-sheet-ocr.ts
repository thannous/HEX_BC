import type { PDFPageProxy } from "pdfjs-dist";
import type { readPlanSheetImage } from "@/lib/imports/pdf-zone-reader-ocr";

type SheetImage = Awaited<ReturnType<typeof readPlanSheetImage>>;
type ContentHash = () => Promise<string>;
type Read = { controller: AbortController; users: number; result: Promise<SheetImage> };

// The readers of a poste and its scale open distinct PDF.js documents. Only share
// their OCR on the SHA-256 of the bytes read by the viewer, never a URL, a PDF
// fingerprint or the displayed sheet name. No PDF, canvas or pixels in this LRU.
const recent = new Map<string, SheetImage>();
const pending = new Map<string, Read>();
const hashes = new WeakMap<ContentHash, Promise<string | null>>();
const pages = new WeakMap<PDFPageProxy, number>();
let nextPage = 0;

// usePdfPage binds this callback to one immutable PDF document. Get its bytes
// once, lazily, even if several pages of that document are requested together.
function documentHash(read: ContentHash) {
  let digest = hashes.get(read);
  if (!digest) {
    digest = Promise.resolve().then(read).then(value => typeof value === "string" && /^[a-f0-9]{64}$/.test(value) ? value : null)
      .catch(() => null);
    hashes.set(read, digest);
    void digest.then(value => { if (!value) hashes.delete(read); });
  }
  return digest;
}

function sheetKey(page: PDFPageProxy, digest: string | null) {
  let source = digest;
  if (!source || !Number.isSafeInteger(page.pageNumber) || page.pageNumber < 1) {
    // A caller lacking a verified digest may only reuse the same page instance.
    if (!pages.has(page)) pages.set(page, ++nextPage);
    source = "instance:" + pages.get(page);
  }
  // Both readers use the same screen rendering and the file's default display
  // layers with annotations disabled. A custom-layer raster must stay separate.
  const { width, height } = page.getViewport({ scale: 1 });
  return JSON.stringify([source, page.pageNumber, page.rotate, page.userUnit, page.view, width, height]);
}

function consume<T>(work: Promise<T>, signal: AbortSignal, onCancel?: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cancel = () => {
      onCancel?.();
      reject(signal.reason);
    };
    signal.addEventListener("abort", cancel, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
  });
}

async function recognize(page: PDFPageProxy, signal: AbortSignal) {
  const { readPlanSheetImage } = await import("@/lib/imports/pdf-zone-reader-ocr");
  signal.throwIfAborted();
  return readPlanSheetImage(page, signal);
}

/** Share only the unfiltered tokens. Each tool applies its own confidence,
 * geometry and corroboration checks, and retains its own user decisions. */
export async function readSheetOcr(page: PDFPageProxy, signal: AbortSignal, contentHash?: ContentHash): Promise<SheetImage> {
  signal.throwIfAborted();
  const digest = contentHash ? await consume(documentHash(contentHash), signal) : null;
  signal.throwIfAborted();
  const key = sheetKey(page, digest);
  const known = recent.get(key);
  if (known) {
    recent.delete(key);
    recent.set(key, known);
    return known;
  }
  let job = pending.get(key);
  if (!job) {
    const controller = new AbortController();
    const result = recognize(page, controller.signal).then(image => {
      controller.signal.throwIfAborted();
      if (recent.size >= 4) recent.delete(recent.keys().next().value!);
      recent.set(key, image);
      return image;
    }).finally(() => {
      if (pending.get(key)?.controller === controller) pending.delete(key);
    });
    job = { controller, result, users: 0 };
    pending.set(key, job);
  }
  job.users++;
  return consume(job.result, signal, () => {
    if (--job.users === 0 && pending.get(key) === job) {
      pending.delete(key);
      job.controller.abort();
    }
  });
}
