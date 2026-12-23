import "server-only";

import { indexSymbolPage } from "./bench/count-pins/symbols";
import { countMarkPageFrames } from "./count-mark-geometry-server";
import { yieldToOthers } from "./count-marks-symbol-bits";
import { installationOf } from "./count-marks-symbol-vector";
import { drawnRenderEdge, rasterPageRead, RENDER_EDGE, type SymbolPageSource } from "./count-marks-symbol-reader-server";
import type { IdenticalSymbolsRequest } from "./identical-symbols-contracts";
import {
  identicalRasterSymbols, identicalSymbolsAtPoint, identicalSymbolsInBox, reviewContours, symbolNeighbourhood, type IdenticalSymbolsReading,
  type FrameHint, type VectorReading,
} from "./identical-symbols-match";
import { wallOpenings } from "./identical-symbols-openings";
import { symbolZones } from "./identical-symbols-zones";
import { scanFrame } from "./identical-symbols-scan";
import { extractVectorPageForZones, VectorExtractionError } from "./vectors/extraction";
import { isRasterExtraction } from "./vectors/pipeline";

/**
 * « Symboles identiques », the pages and their match, in the symbol thread (symbol-thread-work.ts): the server's process
 * checks the rights and orders the taps (identical-symbols-server.ts), this thread reads and matches, so that a page read
 * or a match never holds the server's other requests.
 *
 * The pages kept: a few (CACHED_PAGES, CACHED_BYTES), each part read by no request in particular (its own time limits,
 * never a request's abort: each request only stops waiting for it), pinned while a request uses it, weighed from its
 * admission, the least used dropped first. A page that cannot be read within the caps (too large, over the caps, beyond
 * the file, of another size, a scan whose picture cannot be made) is remembered for FAILURE_MEMO_MS; any other failure is
 * not: the next wait reads it again. Page reads (extractions, renders) run one at a time, a few queued at most; one whose
 * turn comes when nobody waits for its page any more is skipped. The page's bytes are asked of the request that needs them
 * first, read with that request's own rights.
 *
 * One page is read here, not twelve as by the search across sheets: an A0 sheet of a real affaire holds over 400,000
 * subpaths, too many for that search to pair them: its common two-point strokes spend the budget of attempts before the
 * symbol's copies are reached; here the match has MATCH_MS of time instead.
 */

const CACHED_PAGES = 4;
const CACHED_BYTES = 384 * 1024 * 1024;
/** A shared read's own limits: the extraction, the scan's pixels. */
const READ_PAGE_MS = 8_000;
/**
 * Whole-page indexing limits, about 86 MB at most (measured 120 bytes a subpath, 8 a point). Larger drawings
 * keep packed geometry instead, with only a local index per batch. The ordinary page's index and its
 * strokes' neighbourhood are each built in one pass, with a yield between them: at 600,000 two-point strokes, 165–202 ms
 * and 104–107 ms measured on a quiet machine (126–129 and 74–76 ms at 430,000), about twice that under load. The real
 * dense sheet holds 426,000 subpaths: the cap leaves it room, not much more.
 */
const PAGE_LIMITS = { paths: 600_000, points: 1_800_000 } as const;
const BYTES_PER_PATH = 120;
const BYTES_PER_POINT = 8;
/** What a page being read weighs until its drawing is known: the largest within the caps. */
const ADMITTED_WEIGHT = PAGE_LIMITS.paths * BYTES_PER_PATH + PAGE_LIMITS.points * BYTES_PER_POINT;
/** An interactive match: past it, the copies found so far are answered as a partial result. */
const MATCH_MS = 4_000;
/** The raster matcher runs at once, not in slices: a short budget. */
const RASTER_MATCH_MS = 600;
/** A drawn page rendered finer holds up to nine times the pixels: its match has more time (0.4–0.6 s measured on an A0). */
const DRAWN_RASTER_MATCH_MS = 1_500;
/** The legend's regions are read once per page; on a page of more text than this they are not (no copy is a legend's). */
const LEGEND_TEXTS = 20_000;
const FAILURE_MEMO_MS = 120_000;
/** Page reads (a drawing extracted, a scan rendered) waiting or running one after the other: beyond, `busy`. */
const MAX_QUEUED_READS = 3;

type Frame = Omit<SymbolPageSource, "bytes">;
/**
 * `failed`: will fail again (remembered for a while); `transient`: may pass (a later wait reads again); `busy`: too many
 * page reads queued (said at once, not remembered).
 */
type Failure = { failed: "failed" | "transient" | "busy" };
type Vector = { drawing: VectorReading | null; zones?: Awaited<ReturnType<typeof symbolZones>>; weight: number } | Failure;
/** `asked`: the size the picture was asked at, which a finer render that failed leaves at the page's usual size. */
type Raster = Extract<Awaited<ReturnType<typeof rasterPageRead>>, { raster: unknown }> & { asked: number | undefined } | Failure;
type Part = "frame" | "vector" | "raster";
/** The attested bytes as one requester reads them, with its own reading and rights. */
export type Load = () => Promise<Uint8Array | null>;
type RasterWaiter = { signal: AbortSignal; deadline: number };
type CachedPage = {
  key: string;
  bytes?: Promise<Uint8Array | null>;
  frame?: Promise<Frame | Failure>;
  vector?: Promise<Vector>;
  raster?: Promise<Raster>;
  failedUntil?: number;
  /** Requests using the page now: it is never dropped meanwhile. */
  pins: number;
  rasterWaiters: Set<RasterWaiter>;
  weight: number;
};

const empty = (status: IdenticalSymbolsReading["status"]): IdenticalSymbolsReading => ({ status, example: null, occurrences: [] });
const transient: Failure = { failed: "transient" };
const busy: Failure = { failed: "busy" };

/** A shared read awaited by one request: the request's abort (or deadline) ends its wait, never the read. */
function until<T>(work: Promise<T>, signal: AbortSignal): Promise<T | "aborted"> {
  if (signal.aborted) return Promise.resolve("aborted");
  return new Promise((resolve) => {
    const stop = () => resolve("aborted");
    signal.addEventListener("abort", stop, { once: true });
    const done = (value: T) => { signal.removeEventListener("abort", stop); resolve(value); };
    work.then(done, () => done(transient as T));
  });
}

/** The pages one symbol thread keeps, and the match of a tap or a box on one of them. */
export function identicalSymbolPages() {
  const pages = new Map<string, CachedPage>();
  let denseRead: Promise<unknown> = Promise.resolve();
  let queuedReads = 0;

  /** Drops the pages used least lately, never one in use, while the pages kept are too many or too heavy. */
  function trim() {
    const weight = () => [...pages.values()].reduce((total, entry) => total + entry.weight, 0);
    for (const [key, entry] of [...pages.entries()]) {
      if (pages.size <= CACHED_PAGES && weight() <= CACHED_BYTES) break;
      if (entry.pins === 0 && pages.get(key) === entry) pages.delete(key);
    }
  }

  /** The page's entry, pinned for the request; one remembered as failing is read afresh once that time is past. */
  function pin(key: string) {
    let entry = pages.get(key);
    if (entry && entry.failedUntil !== undefined && entry.failedUntil <= Date.now() && entry.pins === 0) {
      pages.delete(key);
      entry = undefined;
    }
    if (entry) pages.delete(key);
    const kept = entry ?? { key, pins: 0, weight: 0, rasterWaiters: new Set<RasterWaiter>() };
    // Most recently used last: the first entry is the one to drop.
    pages.set(key, kept);
    kept.pins++;
    trim();
    return kept;
  }

  /** The page's bytes, read once while they are needed, by the requester that needs them first; a failed read is forgotten. */
  function bytesOf(entry: CachedPage, load: Load) {
    if (entry.bytes) return entry.bytes;
    const read = load().catch(() => null);
    entry.bytes = read;
    void read.then((bytes) => {
      if (entry.bytes !== read) return;
      if (!bytes) entry.bytes = undefined;
      else {
        entry.weight += bytes.byteLength;
        trim();
      }
    });
    return read;
  }

  /** A part's shared read, started if none is under way; a transient failure is forgotten, a lasting one remembered. */
  function shared<T extends object>(entry: CachedPage, part: Part, read: () => Promise<T>): Promise<T> {
    const existing = entry[part] as Promise<T> | undefined;
    if (existing) return existing;
    const started = read().catch(() => transient as T);
    (entry as Record<Part, unknown>)[part] = started;
    void started.then((value) => {
      if (entry[part] !== (started as unknown) || !("failed" in value)) return;
      if (value.failed === "failed") entry.failedUntil = Date.now() + FAILURE_MEMO_MS;
      else (entry as Record<Part, unknown>)[part] = undefined;
    });
    return started;
  }

  async function find(entry: CachedPage, load: Load, request: IdenticalSymbolsRequest, pageNumber: number, deadline: number,
    aborted: AbortSignal): Promise<IdenticalSymbolsReading> {
    const isAborted = () => aborted.aborted;
    // A shared part, awaited with this request's abort; a transient failure is read again while time is left.
    // `from` is the shared read the value came from.
    async function sharedPart<T extends object>(name: Part, read: () => Promise<T>, waitDeadline = deadline) {
      let value: T | "aborted" = transient as T;
      let from: Promise<T> | undefined;
      for (let attempt = 0; attempt < 2; attempt++) {
        from = shared(entry, name, read);
        value = await until(from, aborted);
        if (value === "aborted" || !("failed" in value) || value.failed !== "transient" || performance.now() >= waitDeadline - 1_000) break;
      }
      return { value, from };
    }
    const part = async <T extends object>(name: Part, read: () => Promise<T>) => (await sharedPart(name, read)).value;
    const frame = await part("frame", () => readFrame(entry, load, pageNumber));
    if (frame === "aborted") return empty("limited");
    if ("failed" in frame) return empty("unreadable");
    const vector = await part("vector", () => readVector(entry, load, frame));
    if (vector === "aborted") return empty("limited");
    if ("failed" in vector && vector.failed === "busy") return empty("busy");
    const drawing = "failed" in vector ? null : vector.drawing;
    const matchDeadline = () => Math.min(deadline, performance.now() + MATCH_MS);
    const zones = "failed" in vector ? undefined : vector.zones;
    let frameBox = request.box;
    const suggestFrame: FrameHint = box => { frameBox = box; };
    if (zones) {
      const read = await until(oneAtATime(entry, async () => {
        if (isAborted() || performance.now() >= deadline) return transient;
        return { answer: await zones.find(request, matchDeadline(), isAborted, suggestFrame) };
      }), aborted);
      if (read === "aborted") return empty("limited");
      if ("failed" in read) return empty(read.failed === "busy" ? "busy" : "limited");
      if (read.answer && !(frameBox && read.answer.status === "no_symbol")) return read.answer;
    }
    if (request.at) {
      if ("failed" in vector) return empty("unreadable");
      if (drawing) {
        const answer = await identicalSymbolsAtPoint(drawing, request.at, matchDeadline(), { aborted: isAborted }, suggestFrame);
        if (!frameBox || answer.status !== "no_symbol") return answer;
      }
    }
    // A box: the drawing first; without one (a scan, an unreadable drawing, a box holding no drawing), the page's pixels.
    // What this request found of the drawing stays its own: the page's shared state is never told « no drawing ».
    if (drawing && request.box) {
      const framed = await identicalSymbolsInBox(drawing, request.box, matchDeadline(), { aborted: isAborted });
      if (framed) return framed;
    }
    // A drawn page (a drawing read, or one too dense to be) is rendered finer for the box and matched with the stricter
    // tuning (count-marks-symbol-raster.ts). The page keeps one picture: one of another size is read again in its place.
    const drawn = drawing !== null || !!zones;
    const edge = drawn && frameBox ? drawnRenderEdge(frameBox, frame.geometry) : undefined;
    const waiter = { signal: aborted, deadline: Math.min(deadline, performance.now() + READ_PAGE_MS) };
    let raster: Raster | "aborted";
    entry.rasterWaiters.add(waiter);
    try {
      const kept = await sharedPart("raster", () => readRaster(entry, load, frame, edge), waiter.deadline);
      raster = kept.value;
      if (raster !== "aborted" && !("failed" in raster) && edge !== undefined && raster.asked !== edge && raster.edge !== edge) {
        // Only while the page still keeps that picture, checked at once: another request may have replaced it already, and
        // its new picture is shared rather than read again.
        if (entry.raster === kept.from) {
          entry.weight -= raster.raster.ink.byteLength;
          entry.raster = undefined;
        }
        raster = (await sharedPart("raster", () => readRaster(entry, load, frame, edge), waiter.deadline)).value;
      }
    } finally {
      entry.rasterWaiters.delete(waiter);
    }
    if (raster === "aborted") return empty("limited");
    if ("failed" in raster) return empty(raster.failed === "failed" ? "unreadable" : raster.failed === "busy" ? "busy" : "limited");
    const { width, height } = frame.geometry;
    const box = frameBox ?? scanFrame(raster.raster, request.at!);
    if (!box && !drawn && request.at) {
      const until = Math.min(deadline, performance.now() + RASTER_MATCH_MS);
      const openings = await wallOpenings(raster.raster, request.at, () => isAborted() || performance.now() >= until);
      if (openings === "limited") return empty("limited");
      if (openings) return reviewContours(raster.raster,
        { x: request.at.x * raster.raster.width, y: request.at.y * raster.raster.height }, openings, "raster");
    }
    if (!box) return empty("raster");
    const legend = drawing?.onInstallation ?? zones?.onInstallation;
    const result = identicalRasterSymbols(raster.raster, box, Math.min(deadline, performance.now() + (drawn ? DRAWN_RASTER_MATCH_MS : RASTER_MATCH_MS)),
      // The stricter tuning only on the finer picture it was measured on (a picture of another size read meanwhile).
      legend ? (centre) => legend({ x: centre.x * width, y: centre.y * height }) : undefined, isAborted, drawn && raster.edge === edge);
    if (request.at) {
      if (result.status === "limited") return empty("limited");
      if (result.status !== "raster" || result.occurrences.length < 2 || (drawn && raster.edge !== edge)) {
        return empty(drawn ? "no_symbol" : "raster");
      }
    }
    return zones?.limited && result.status === "raster" ? { ...result, status: "limited" } : result;
  }

  async function readFrame(entry: CachedPage, load: Load, pageNumber: number): Promise<Frame | Failure> {
    const bytes = await bytesOf(entry, load);
    if (!bytes) return transient;
    // An exception reading the file may pass (caught by `shared`); a page beyond the file will not.
    const [frame] = await countMarkPageFrames(bytes, [pageNumber], { omitUnreadable: true });
    return frame ? { page: pageNumber, geometry: frame.geometry } : { failed: "failed" };
  }

  /**
   * One page read at a time (a drawing extracted, a scan rendered), at most MAX_QUEUED_READS waiting or running: beyond,
   * `busy`. A read whose turn comes when no request holds its page any more (the member tapped elsewhere, left) is not
   * done: a later wait reads it again.
   */
  function oneAtATime<T extends object>(entry: CachedPage, read: () => Promise<T | Failure>): Promise<T | Failure> {
    if (queuedReads >= MAX_QUEUED_READS) return Promise.resolve(busy);
    queuedReads++;
    const turn = denseRead.then(() => entry.pins === 0 || pages.get(entry.key) !== entry ? transient : read());
    denseRead = turn.catch(() => undefined);
    void turn.then(() => { queuedReads--; }, () => { queuedReads--; });
    return turn;
  }

  /** A dense page: its drawing extracted under its own time limit, checked against the caps, indexed once. */
  function readVector(entry: CachedPage, load: Load, frame: Frame): Promise<Vector> {
    entry.weight += ADMITTED_WEIGHT;
    trim();
    const read = oneAtATime(entry, async (): Promise<Vector> => {
      const bytes = await bytesOf(entry, load);
      if (!bytes) return transient;
      let page;
      try {
        page = await extractVectorPageForZones(bytes, frame.page, { includeFilledSymbols: true, timeoutMs: READ_PAGE_MS }, PAGE_LIMITS);
      } catch (error) {
        // A page too large, or cut in the file, fails again; a child killed (its memory), a time out or an odd output may pass.
        return error instanceof VectorExtractionError && (error.reason === "too_large" || error.reason === "incomplete") ? { failed: "failed" } : transient;
      }
      if (Math.abs(page.width - frame.geometry.width) > 0.02 || Math.abs(page.height - frame.geometry.height) > 0.02) return { failed: "failed" };
      if (isRasterExtraction(page)) return { drawing: null, weight: 0 };
      if ("pathRuns" in page) {
        const zones = await symbolZones(page);
        return { drawing: null, zones, weight: zones.weight };
      }
      if (!page.paths.length) return { drawing: null, weight: 0 };
      // Three passes over the page, each under 300 ms on a fictional A0 of 430,000 strokes and 8,000 texts (index 296 ms,
      // neighbourhood 167 ms, legend 69 ms): the thread answers its other requests' aborts between them.
      const index = indexSymbolPage(page);
      await yieldToOthers();
      const area = symbolNeighbourhood(page);
      await yieldToOthers();
      const onInstallation = page.texts.length <= LEGEND_TEXTS ? installationOf(page, Infinity) : null;
      return { drawing: { page, index, area, onInstallation },
        weight: page.paths.length * BYTES_PER_PATH + (page.points.length / 2) * BYTES_PER_POINT };
    });
    // The weight admitted is replaced by the page's own once it is known.
    void read.then((value) => { entry.weight += ("failed" in value ? 0 : value.weight) - ADMITTED_WEIGHT; trim(); },
      () => { entry.weight -= ADMITTED_WEIGHT; });
    return read;
  }

  /**
   * A page's pixels, one page read at a time; a page whose picture cannot be made (an image dropped, too large, a render
   * that fails) will not be made again and is remembered. A finer picture of a drawn page that cannot be made is made at
   * the page's usual size instead, and kept as the answer to that finer size: the next tap does not try it again.
   */
  function readRaster(entry: CachedPage, load: Load, frame: Frame, edge: number | undefined): Promise<Raster> {
    return oneAtATime(entry, async (): Promise<Raster> => {
      const bytes = await bytesOf(entry, load);
      if (!bytes) return transient;
      const pageDeadline = performance.now() + READ_PAGE_MS;
      // A tap can leave while another is still waiting for the same pixels. Only live
      // raster waiters can start a render, within their deadline and their original raster budget.
      const render = (size?: number) => {
        let deadline = 0;
        for (const waiter of entry.rasterWaiters) {
          if (!waiter.signal.aborted) deadline = Math.max(deadline, waiter.deadline);
        }
        deadline = Math.min(deadline, pageDeadline);
        if (deadline - performance.now() < 1) return transient;
        return rasterPageRead({ ...frame, bytes }, deadline, { edge: size }).catch((): Failure => transient);
      };
      let read = await render(edge);
      if ("failed" in read && (read.failed === "failed" || read.failed === "timeout") && edge !== undefined && edge > RENDER_EDGE) {
        read = await render();
      }
      if ("failed" in read) return read.failed === "timeout" ? transient : { failed: read.failed };
      entry.weight += read.raster.ink.byteLength;
      trim();
      return { ...read, asked: edge };
    });
  }

  return {
    /**
     * The symbol a request taps or frames on the page `key` names (its tenant, the attested copy's digest, the page) and its
     * copies, until the request's deadline (this thread's clock) or its abort. Never throws: what cannot be read is said so.
     */
    async find(key: string, request: IdenticalSymbolsRequest, pageNumber: number, deadline: number, aborted: AbortSignal,
      load: Load): Promise<IdenticalSymbolsReading> {
      const entry = pin(key);
      try {
        return await find(entry, load, request, pageNumber, deadline, aborted);
      } catch {
        // Nothing a tap asks is worth an error page: what could not be read is said as such.
        return empty(aborted.aborted ? "limited" : "unreadable");
      } finally {
        entry.pins--;
        trim();
      }
    },
  };
}
