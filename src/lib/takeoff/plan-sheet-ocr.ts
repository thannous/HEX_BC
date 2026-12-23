import type { PDFPageProxy } from "pdfjs-dist";
import type { ZoneToken } from "@/lib/imports/pdf-zone-reader-layout";
import type { planSheetParts, readPlanSheetImage } from "@/lib/imports/pdf-zone-reader-ocr";
import type { Point } from "./vectors/geometry";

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

/** Share only the unfiltered tokens of the sheet in one image. Each tool applies its own confidence,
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

type Part = ReturnType<typeof planSheetParts>[number];
/** `id` stays the same while more parts are read; without it, the word's place in the list does. */
type SheetWord = ZoneToken & { id?: number };
/** What was read of a sheet so far: its words in the page's points, and the share of its parts read, 1 once whole. */
export type SheetText = Omit<SheetImage, "tokens"> & { tokens: SheetWord[]; share: number };
type Watch = { near?: () => Point | null; onRead?: (text: SheetText) => void };

// The parts already read of the sheets consulted last, so that a reading stopped goes on where it was.
const partsRead = new Map<string, Map<number, SheetWord[]>>();
/** More than the words of any part. */
const PART_IDS = 100_000;

function partsOf(key: string) {
  const read = partsRead.get(key) ?? new Map<number, SheetWord[]>();
  partsRead.delete(key);
  if (partsRead.size >= 4) partsRead.delete(partsRead.keys().next().value!);
  partsRead.set(key, read);
  return read;
}

/**
 * Two parts share a strip of the sheet. Of a word read in both, keep the reading that is whole, then the longer one. A
 * reading that goes on past the words kept has more to say (« BÉTON ARMÉ », cut, after « MUR BÉTON »): it stays.
 */
export function joinParts(parts: Iterable<readonly SheetWord[]>): SheetWord[] {
  const words = [...parts].flatMap((tokens, part) => tokens.map((word) => ({ word, part, area: word.w * word.h })))
    .sort((a, b) => Number(a.word.clipped ?? false) - Number(b.word.clipped ?? false) || b.area - a.area);
  const kept: typeof words = [];
  for (const candidate of words) {
    const { word: a } = candidate;
    const known = kept.reduce((sum, { word: b, part }) => part === candidate.part ? sum : sum
      + Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x)) * Math.max(0, Math.min(a.y, b.y) - Math.max(a.y - a.h, b.y - b.h)), 0);
    if (known < 0.7 * candidate.area) kept.push(candidate);
  }
  return kept.map(({ word }) => word);
}

const distance = ({ left, top, right, bottom }: Part, { x, y }: Point) => Math.hypot((left + right) / 2 - x, (top + bottom) / 2 - y);

/** Each reader keeps one core and 1.5 GB busy: two at once, half the time, where the computer has plenty of both. */
function partReaders() {
  const { hardwareConcurrency = 1, deviceMemory = 8 } = navigator as Navigator & { deviceMemory?: number };
  return hardwareConcurrency >= 8 && deviceMemory >= 8 ? 2 : 1;
}

/**
 * The words of a sheet, small ones included. A large sheet is read part by part, at a resolution where its small letters
 * can be read: first what the member looks at (`near`, in the page's points, asked again before each part), then further
 * away, each part told to `onRead`. That takes minutes. Cancelled, the parts read are kept for the next time.
 */
export async function readSheetText(page: PDFPageProxy, signal: AbortSignal, contentHash?: ContentHash, { near, onRead }: Watch = {}): Promise<SheetText> {
  signal.throwIfAborted();
  const { openPlanPartReader, planSheetParts } = await import("@/lib/imports/pdf-zone-reader-ocr");
  const { width, height } = page.getViewport({ scale: 1 });
  const parts = planSheetParts({ width, height });
  if (!parts.length) return { ...await readSheetOcr(page, signal, contentHash), share: 1 };
  const digest = contentHash ? await consume(documentHash(contentHash), signal) : null;
  signal.throwIfAborted();
  const read = partsOf(sheetKey(page, digest));
  const text = (): SheetText => ({ width, height, zoom: 1, tokens: joinParts(read.values()), share: read.size / parts.length });
  if (read.size === parts.length) return text();
  if (read.size) onRead?.(text());
  const left = new Set([...parts.keys()].filter((part) => !read.has(part)));
  const failure = new AbortController();
  const until = AbortSignal.any([signal, failure.signal]);
  const readOn = async () => {
    const reader = openPlanPartReader(page, until);
    while (left.size) {
      const from = near?.() ?? { x: 0, y: 0 };
      const next = [...left].reduce((a, b) => distance(parts[b], from) < distance(parts[a], from) ? b : a);
      left.delete(next);
      read.set(next, (await reader.read(parts[next])).map((word, i) => ({ ...word, id: next * PART_IDS + i })));
      signal.throwIfAborted();
      if (read.size < parts.length) onRead?.(text());
    }
    reader.close();
  };
  try {
    await Promise.all(Array.from({ length: Math.min(partReaders(), left.size) }, readOn));
  } catch (error) {
    failure.abort(error);
    throw error;
  }
  return text();
}
