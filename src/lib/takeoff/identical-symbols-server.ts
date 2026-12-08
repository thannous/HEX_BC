import "server-only";

import { requireAffaireAccess } from "@/lib/affaires/access-server";
import { notFound } from "@/lib/http/api-error";
import { mapSupabaseError } from "@/lib/http/api-response";

import { indexSymbolPage } from "./bench/count-pins/symbols";
import { countMarkPageFrames } from "./count-mark-geometry-server";
import { installationOf } from "./count-marks-symbol-vector";
import { drawnRenderEdge, rasterPageRead, RENDER_EDGE, type SymbolPageSource } from "./count-marks-symbol-reader-server";
import {
  IDENTICAL_SYMBOLS_LIMITS, identicalSymbolsResponseSchema, type IdenticalSymbolsRequest, type IdenticalSymbolsResponse,
} from "./identical-symbols-contracts";
import {
  identicalRasterSymbols, identicalSymbolsAtPoint, identicalSymbolsInBox, symbolNeighbourhood, type IdenticalSymbolsReading,
  type VectorReading,
} from "./identical-symbols-match";
import { getAuthenticatedTakeoffContext } from "./job-read-server";
import { extractVectorPage, VectorExtractionError } from "./vectors/extraction";
import { isRasterExtraction } from "./vectors/pipeline";
import { checkAttestedTakeoffPlan, readAttestedTakeoffPlan } from "./vectors/read-server";

/**
 * « Symboles identiques », the server's side (identical-symbols-contracts.ts): read access to the affaire is enough, as
 * nothing is written. The plan is the reading's attested copy, found from the identifiers the client holds, the reading
 * filtered by the member's tenant and the affaire, its copy checked as the attested bytes' route checks it: another
 * tenant's or affaire's plan is not found. Nothing is written to the database or to storage.
 *
 * In the request's process, never holding it for long: the page is extracted by the extraction's child process, its
 * index, strokes' neighbourhood and legend regions are built once per page read, and the match runs in slices of a few
 * milliseconds between which the process serves its other requests (count-marks-symbol-vector.ts). A request has:
 * - its own deadline (IDENTICAL_SYMBOLS_LIMITS.elapsedMs from its start) and its own abort (the member left, or tapped
 *   again on the same page in the same tab: that newer tap, newer by its arrival, replaces it and takes its place);
 * - a place among at most MAX_WAITING requests per process past their rights check: beyond, the answer is `busy`, at once.
 * The pages kept: a few (CACHED_PAGES, CACHED_BYTES), each part read by no request in particular (its own time limits,
 * never a request's abort: each request only stops waiting for it), pinned while a request uses it, weighed from its
 * admission, the least used dropped first. A page that cannot be read within the caps (too large, over the caps, beyond
 * the file, of another size, a scan whose picture cannot be made) is remembered for FAILURE_MEMO_MS; any other failure is
 * not: the next wait reads it again. Page reads (extractions, renders) run one at a time, a few queued at most; one whose
 * turn comes when nobody waits for its page any more is skipped.
 *
 * One page is read here, not twelve as by the search across sheets: an A0 sheet of a real affaire holds over 400,000
 * subpaths, past that search's caps, and its common two-point strokes spend that search's budget of attempts before the
 * symbol's copies are reached; here the match has MATCH_MS of time instead.
 */

const NOT_FOUND = "Plan introuvable.";
const CACHED_PAGES = 4;
const CACHED_BYTES = 384 * 1024 * 1024;
/** A shared read's own limits: the extraction, the scan's pixels. */
const READ_PAGE_MS = 8_000;
/**
 * One page's caps, about 86 MB at most for the largest (measured 120 bytes a subpath, 8 a point). The page's index and its
 * strokes' neighbourhood are each built in one pass that holds the process, with a yield between them: at 600,000
 * two-point strokes, 165–202 ms and 104–107 ms measured on a quiet machine (126–129 and 74–76 ms at 430,000), about twice
 * that under load. The real dense sheet holds 426,000 subpaths: the cap leaves it room, not much more.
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
/** Requests past their rights check, waiting or computing at once in this process. */
const MAX_WAITING = 6;
/** Page reads (a drawing extracted, a scan rendered) waiting or running one after the other: beyond, `busy`. */
const MAX_QUEUED_READS = 3;

type Frame = Omit<SymbolPageSource, "bytes">;
/**
 * `failed`: will fail again (remembered for a while); `transient`: may pass (a later wait reads again); `busy`: too many
 * page reads queued (said at once, not remembered).
 */
/** `drawn`: a page whose drawing is past the caps, too dense to be matched as a drawing, but drawn all the same. */
type Failure = { failed: "failed" | "transient" | "busy"; drawn?: boolean };
type Vector = { drawing: VectorReading | null; weight: number } | Failure;
/** `asked`: the size the picture was asked at, which a finer render that failed leaves at the page's usual size. */
type Raster = Extract<Awaited<ReturnType<typeof rasterPageRead>>, { raster: unknown }> & { asked: number | undefined } | Failure;
type Part = "frame" | "vector" | "raster";
/** The attested bytes as one requester reads them, with its own reading and rights. */
type Load = () => Promise<Uint8Array | null>;
type CachedPage = {
  key: string;
  bytes?: Promise<Uint8Array | null>;
  frame?: Promise<Frame | Failure>;
  vector?: Promise<Vector>;
  raster?: Promise<Raster>;
  failedUntil?: number;
  /** Requests using the page now: it is never dropped meanwhile. */
  pins: number;
  weight: number;
};

const pages = new Map<string, CachedPage>();
/** The tap computing for a member's tab on a page, and when it arrived: only a newer tap replaces it. */
const computing = new Map<string, { controller: AbortController; arrival: number }>();
let arrivals = 0;
let waiting = 0;
let denseRead: Promise<unknown> = Promise.resolve();
let queuedReads = 0;

/** For tests: forget every page, request and read under way. */
export function forgetIdenticalSymbolPages() {
  pages.clear();
  for (const { controller } of computing.values()) controller.abort();
  computing.clear();
  arrivals = 0;
  waiting = 0;
  denseRead = Promise.resolve();
  queuedReads = 0;
}

/** Drops the pages used least lately, never one in use, while the pages kept are too many or too heavy. */
function trim() {
  const weight = () => [...pages.values()].reduce((total, entry) => total + entry.weight, 0);
  for (const [key, entry] of [...pages.entries()]) {
    if (pages.size <= CACHED_PAGES && weight() <= CACHED_BYTES) break;
    if (entry.pins === 0 && pages.get(key) === entry) pages.delete(key);
  }
}

async function attestedPlan(projectId: string, jobId: string, planFileId: string) {
  const { supabase, tenantId, userId } = await getAuthenticatedTakeoffContext();
  await requireAffaireAccess(projectId, "read");
  const { data: job, error } = await supabase.from("takeoff_jobs").select("id")
    .eq("id", jobId).eq("tenant_id", tenantId).eq("project_id", projectId).maybeSingle();
  if (error) throw mapSupabaseError(error, "Impossible de lire le plan.");
  if (!job) throw notFound(NOT_FOUND);
  const attested = await checkAttestedTakeoffPlan(supabase, tenantId, jobId, planFileId);
  if (!attested.ok) throw notFound(NOT_FOUND);
  return { tenantId, userId, contentHash: attested.contentHash };
}

const yieldToOthers = () => new Promise<void>((resolve) => setImmediate(resolve));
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

export async function findIdenticalSymbols(projectId: string, request: IdenticalSymbolsRequest,
  signal: AbortSignal = new AbortController().signal): Promise<IdenticalSymbolsResponse> {
  const started = performance.now();
  const deadline = started + IDENTICAL_SYMBOLS_LIMITS.elapsedMs;
  // The order taps arrived in, taken before the rights check: a later check's end does not make a tap newer.
  const arrival = ++arrivals;
  // As the attested bytes' route reads them (read-server.ts): identifiers in lower case.
  const [jobId, planFileId, page] = [request.jobId.toLowerCase(), request.planFileId.toLowerCase(), request.page];
  const { tenantId, userId, contentHash } = await attestedPlan(projectId, jobId, planFileId);
  // The member left (or tapped again) while the rights were checked: nothing more is done for this tap.
  if (signal.aborted) return answer(started, empty("limited"));
  const key = `${tenantId}:${contentHash}:${page}`;
  // A newer tap of the same member on the same page in the same tab replaces an older one, and takes its place; an
  // older tap meeting a newer one leaves it be (its client has already dropped it).
  const own = request.tab ? `${userId}:${request.tab}:${key}` : null;
  const replaced = own ? computing.get(own) : undefined;
  if (replaced && replaced.arrival > arrival) return answer(started, empty("limited"));
  replaced?.controller.abort();
  if (!replaced && waiting >= MAX_WAITING) return answer(started, empty("busy"));
  const mine = new AbortController();
  if (own) computing.set(own, { controller: mine, arrival });
  // The answer's deadline, from the request's start, ends its work.
  const timer = setTimeout(() => mine.abort(), Math.max(0, deadline - performance.now()));
  const aborted = AbortSignal.any([signal, mine.signal]);
  waiting++;
  const load: Load = () => readAttestedTakeoffPlan(jobId, planFileId).then((buffer) => new Uint8Array(buffer), () => null);
  const entry = pin(key);
  try {
    return answer(started, await find(entry, load, request, page, deadline, aborted));
  } catch {
    // Nothing a tap asks is worth an error page: what could not be read is said as such.
    return answer(started, empty(aborted.aborted ? "limited" : "unreadable"));
  } finally {
    clearTimeout(timer);
    waiting--;
    if (own && computing.get(own)?.controller === mine) computing.delete(own);
    entry.pins--;
    trim();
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
  const kept = entry ?? { key, pins: 0, weight: 0 };
  // Most recently used last: the first entry is the one to drop.
  pages.set(key, kept);
  kept.pins++;
  trim();
  return kept;
}

/** The page's bytes, read once while they are needed, by the requester that needs them first; a failed read is forgotten. */
function bytesOf(entry: CachedPage, load: Load) {
  if (entry.bytes) return entry.bytes;
  const read = load();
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
  // A shared part, awaited with this request's abort; a transient failure is read again while time is left. `from` is the
  // shared read the value came from.
  async function sharedPart<T extends object>(name: Part, read: () => Promise<T>) {
    let value: T | "aborted" = transient as T;
    let from: Promise<T> | undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      from = shared(entry, name, read);
      value = await until(from, aborted);
      if (value === "aborted" || !("failed" in value) || value.failed !== "transient" || performance.now() >= deadline - 1_000) break;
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
  if (request.at) {
    if ("failed" in vector) return empty("unreadable");
    // A scan (or a page whose drawing holds no stroke) is read from a framed box: the member is asked to frame it.
    return drawing ? identicalSymbolsAtPoint(drawing, request.at, matchDeadline(), { aborted: isAborted }) : empty("raster");
  }
  const box = request.box!;
  // A box: the drawing first; without one (a scan, an unreadable drawing, a box holding no drawing), the page's pixels.
  // What this request found of the drawing stays its own: the page's shared state is never told « no drawing ».
  if (drawing) {
    const framed = await identicalSymbolsInBox(drawing, box, matchDeadline(), { aborted: isAborted });
    if (framed) return framed;
  }
  // A drawn page (a drawing read, or one too dense to be) is rendered finer for the box and matched with the stricter
  // tuning (count-marks-symbol-raster.ts). The page keeps one picture: one of another size is read again in its place.
  const drawn = drawing !== null || ("failed" in vector && vector.drawn === true);
  const edge = drawn ? drawnRenderEdge(box, frame.geometry) : undefined;
  const kept = await sharedPart("raster", () => readRaster(entry, load, frame, edge));
  let raster = kept.value;
  if (raster !== "aborted" && !("failed" in raster) && edge !== undefined && raster.asked !== edge && raster.edge !== edge) {
    // Only while the page still keeps that picture: another request may have dropped it already, and read the next one.
    if (entry.raster === kept.from) {
      entry.weight -= raster.raster.ink.byteLength;
      entry.raster = undefined;
    }
    raster = await part("raster", () => readRaster(entry, load, frame, edge));
  }
  if (raster === "aborted") return empty("limited");
  if ("failed" in raster) return empty(raster.failed === "failed" ? "unreadable" : raster.failed === "busy" ? "busy" : "limited");
  const { width, height } = frame.geometry;
  const legend = drawing?.onInstallation;
  return identicalRasterSymbols(raster.raster, box, Math.min(deadline, performance.now() + (drawn ? DRAWN_RASTER_MATCH_MS : RASTER_MATCH_MS)),
    legend ? (centre) => legend({ x: centre.x * width, y: centre.y * height }) : undefined, isAborted, drawn);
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
      page = await extractVectorPage(bytes, frame.page, { includeFilledSymbols: true, timeoutMs: READ_PAGE_MS });
    } catch (error) {
      // A page too large fails again; a child killed (its memory), a time out or an odd output may pass.
      return error instanceof VectorExtractionError && error.reason === "too_large" ? { failed: "failed" } : transient;
    }
    if (Math.abs(page.width - frame.geometry.width) > 0.02 || Math.abs(page.height - frame.geometry.height) > 0.02) return { failed: "failed" };
    if (page.paths.length > PAGE_LIMITS.paths || page.points.length > PAGE_LIMITS.points * 2) {
      return { failed: "failed", drawn: !isRasterExtraction(page) };
    }
    if (!page.paths.length || isRasterExtraction(page)) return { drawing: null, weight: 0 };
    // Three passes over the page, each under 300 ms on a fictional A0 of 430,000 strokes and 8,000 texts (index 296 ms,
    // neighbourhood 167 ms, legend 69 ms): the process serves its other requests between them.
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
 * that fails) will not be made again and is remembered. A finer picture of a drawn page that cannot be made is made at the
 * page's usual size instead, and kept as the answer to that finer size: the next tap does not try it again.
 */
function readRaster(entry: CachedPage, load: Load, frame: Frame, edge: number | undefined): Promise<Raster> {
  return oneAtATime(entry, async (): Promise<Raster> => {
    const bytes = await bytesOf(entry, load);
    if (!bytes) return transient;
    const render = (size: number | undefined) => rasterPageRead({ ...frame, bytes }, performance.now() + READ_PAGE_MS, { edge: size })
      .catch((): Failure => transient);
    let read = await render(edge);
    if (!("raster" in read) && read.failed === "failed" && edge !== undefined && edge > RENDER_EDGE) read = await render(undefined);
    if (!("raster" in read)) return read;
    entry.weight += read.raster.ink.byteLength;
    trim();
    return { ...read, asked: edge };
  });
}

function answer(started: number, reading: IdenticalSymbolsReading) {
  return identicalSymbolsResponseSchema.parse({ ...reading, elapsedMs: Math.round(performance.now() - started) });
}
