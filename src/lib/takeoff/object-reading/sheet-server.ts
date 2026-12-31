import "server-only";

import { mapSupabaseError } from "@/lib/http/api-response";
import { countMarkPageFrames } from "@/lib/takeoff/count-mark-geometry-server";
import { readPlanTraces } from "@/lib/takeoff/plan-traces/server";
import { parsePreparationSnapshot } from "@/lib/takeoff/preparation-source-loader";
import { scaleBook } from "@/lib/takeoff/sheet-zones";
import type { Box } from "@/lib/takeoff/vectors/geometry";
import { openAttestedTakeoffPlan } from "@/lib/takeoff/vectors/read-server";
import { preparationPageScale } from "@/lib/takeoff/vectors/worker-server";
import { objectReadingError, recordedPlan, type ObjectReadingAccess } from "./access-server";
import { readingAreas } from "./areas";
import { readStoredObjectBook } from "./book-server";
import { exampleKey, type ObjectBook } from "./contracts";
import { examplePicture, readingGrid, tilePicture, type NormalBox, type PageSize, type ReadingArea, type ReadingTile, type TilePicture } from "./grid";
import { drawPictures, inkOnPage } from "./pictures";
import { bookParts, tileParts, type BookExample } from "./prompt";
import { estimateReading, tokensOf } from "./reader";

type SealedBook = Pick<ObjectBook, "kinds" | "masks">;
type SheetAt = { planFileId: string; sha256: string; page: number };
/** A page of a plan of the affaire, with the very bytes it is drawn from. */
export type ReadingSheet = SheetAt & { size: PageSize; geometry: SheetGeometry; pdf: Uint8Array; areas: ReadingArea[] };
/** The frame its marks are placed in, recorded with the first of them. */
type SheetGeometry = Awaited<ReturnType<typeof countMarkPageFrames>>[number]["geometry"];
/** A framed example, ready to be cut again from its own plan. */
type SheetExample = { kind: string; sentence: string; picture: TilePicture; sheet: ReadingSheet };
/** The same, as every zone is shown it. */
export type DrawnExample = BookExample & { kind: string };

async function openPlan(access: ObjectReadingAccess, planFileId: string, sha256: string) {
  const { context } = access;
  const recorded = await recordedPlan(access, planFileId, sha256);
  const [opened, job] = await Promise.all([
    openAttestedTakeoffPlan(recorded.job_id, planFileId),
    context.supabase.from("takeoff_jobs").select("preparation_snapshot").eq("tenant_id", context.tenantId).eq("id", recorded.job_id).maybeSingle(),
  ]);
  if (job.error) throw mapSupabaseError(job.error, "Impossible de lire l’échelle du plan.");
  if (opened.notModified || opened.contentHash !== sha256) throw objectReadingError("TAKEOFF_OBJECTS_PLAN_REPLACED");
  return { pdf: new Uint8Array(await opened.bytes.arrayBuffer()), planLogicalId: recorded.plan_logical_id,
    preparation: parsePreparationSnapshot(job.data?.preparation_snapshot) ?? undefined };
}

async function pageGeometry(pdf: Uint8Array, page: number): Promise<SheetGeometry> {
  const [frame] = await countMarkPageFrames(pdf, [page], { omitUnreadable: true });
  if (!frame) throw objectReadingError("TAKEOFF_OBJECTS_INVALID");
  return frame.geometry;
}

/** The same, for a sheet read before. */
export const sheetGeometry = async (access: ObjectReadingAccess, { planFileId, sha256, page }: SheetAt) =>
  pageGeometry((await openPlan(access, planFileId, sha256)).pdf, page);

async function openSheet(access: ObjectReadingAccess, { planFileId, sha256, page }: SheetAt, plan: Awaited<ReturnType<typeof openPlan>>): Promise<ReadingSheet> {
  const geometry = await pageGeometry(plan.pdf, page), size = { width: geometry.width, height: geometry.height };
  const traces = await readPlanTraces(access.project.id, { planLogicalId: plan.planLogicalId, planContentSha256: sha256,
    probe: { page, planFileId, geometry: { ...geometry, view_box: [...geometry.view_box] } } });
  const known = traces.pages.find((one) => one.page === page);
  const source = plan.preparation?.preparation.sources.find((one) => one.document_id === planFileId);
  const frames = source && scaleBook(source);
  return { planFileId, sha256, page, size, geometry, pdf: plan.pdf, areas: readingAreas({
    frames: frames?.sha256 === sha256 ? frames.sheets.find((sheet) => sheet.page === page) : undefined,
    read: known?.scale ?? traces.probe?.scale ?? null, hand: known?.handScale ?? null,
    prepared: await preparationPageScale(plan.preparation, planFileId, page, plan.pdf) }, size) };
}

/** The sheets of one gesture: each plan and each page is opened once, whatever the examples framed on it. */
function sheetOpener(access: ObjectReadingAccess) {
  const plans = new Map<string, ReturnType<typeof openPlan>>(), sheets = new Map<string, Promise<ReadingSheet>>();
  return (at: SheetAt) => {
    const planKey = `${at.planFileId}:${at.sha256}`, sheetKey = `${planKey}:${at.page}`;
    const plan = plans.get(planKey) ?? openPlan(access, at.planFileId, at.sha256);
    plans.set(planKey, plan);
    const sheet = sheets.get(sheetKey) ?? plan.then((opened) => openSheet(access, at, opened));
    sheets.set(sheetKey, sheet);
    return sheet;
  };
}
type OpenSheet = ReturnType<typeof sheetOpener>;

const inPoints = ([x0, y0, x1, y1]: NormalBox, { width, height }: PageSize): Box => ({ x0: x0 * width, y0: y0 * height, x1: x1 * width, y1: y1 * height });
const masksOn = ({ masks }: SealedBook, { sha256, page }: SheetAt) => masks.filter((mask) => mask.sha256 === sha256 && mask.page === page).map(({ box }) => box);
/** The book of a reading already started, with what the affaire's book masks now: what was hidden since does not leave either. */
export const withMasksSince = (sealed: SealedBook, now: ObjectBook["masks"] = []): SealedBook => {
  const known = new Set(sealed.masks.map(exampleKey));
  return { ...sealed, masks: [...sealed.masks, ...now.filter((mask) => !known.has(exampleKey(mask)))] };
};
export const sheetMasks = (book: SealedBook, sheet: ReadingSheet) => masksOn(book, sheet).map((mask) => inPoints(mask, sheet.size));

/** All the zones of a reading: the same when it is launched and when it is resumed. */
type ReadingZones = readonly Pick<ReadingTile, "denominator">[];

/** The plan of an example was deleted or replaced, or never belonged to this affaire. */
const planIsGone = (error: unknown) => [404, 409, 422].includes((error as { status?: number }).status ?? 0);

/** The framed examples of the enabled kinds. One on a page without a scale of its own is drawn at the first zone's. */
async function openExamples(open: OpenSheet, book: SealedBook, [{ denominator }]: ReadingZones): Promise<SheetExample[]> {
  const framed = book.kinds.filter(({ enabled }) => enabled).flatMap(({ key, examples }) => examples.map((example) => ({ kind: key, ...example })));
  return Promise.all(framed.map(async ({ kind, sentence, box, ...at }) => {
    const sheet = await open(at).catch((error: unknown) => {
      throw planIsGone(error) ? objectReadingError("TAKEOFF_OBJECTS_EXAMPLE_GONE") : error;
    });
    const x = (box[0] + box[2]) / 2, y = (box[1] + box[3]) / 2;
    const area = sheet.areas.find(({ box: [x0, y0, x1, y1] }) => x >= x0 && x <= x1 && y >= y0 && y <= y1) ?? sheet.areas[0];
    return { kind, sentence, sheet, picture: examplePicture(box, area?.denominator ?? denominator, sheet.size) };
  }));
}

/** The part of the prompt every zone shares. */
export function sealedBookParts(book: SealedBook, examples: readonly DrawnExample[]) {
  return bookParts(book.kinds.filter(({ enabled }) => enabled).map(({ key, label, counts, excludes }) => ({ key, label, counts, excludes,
    examples: examples.filter(({ kind }) => kind === key) })));
}

/** The last pages drawn: a launch does not draw again what its preview drew. */
const drawings = new Map<string, Promise<unknown>>();
const KEPT_DRAWINGS = 40;

function drawnOnce<T>({ sha256, page }: SheetAt, masks: readonly Box[], what: unknown, draw: () => Promise<T>): Promise<T> {
  const key = JSON.stringify([sha256, page, masks, what]);
  const known = drawings.get(key) as Promise<T> | undefined;
  if (known) return known;
  const drawing = draw();
  drawings.set(key, drawing);
  drawing.catch(() => drawings.delete(key));
  for (const old of [...drawings.keys()].slice(0, -KEPT_DRAWINGS)) drawings.delete(old);
  return drawing;
}

/** What is drawn in each zone of a sheet. */
function lookAt(sheet: ReadingSheet, masks: readonly Box[], tiles: readonly ReadingTile[]) {
  const frames = tiles.map(({ frame }) => inPoints(frame, sheet.size));
  return drawnOnce(sheet, masks, frames, () => inkOnPage(sheet.pdf, sheet.page, sheet.size, frames, masks));
}

/** The pictures of the framed examples, those of a page in one drawing. */
async function drawExamples(open: OpenSheet, book: SealedBook, zones: ReadingZones): Promise<DrawnExample[]> {
  const examples = await openExamples(open, book, zones), drawn = new Map<SheetExample, DrawnExample>();
  for (const [sheet, own] of Map.groupBy(examples, (example) => example.sheet)) {
    const masks = sheetMasks(book, sheet), pictures = own.map(({ picture }) => ({ picture }));
    const { images, droppedImages } = await drawnOnce(sheet, masks, pictures, () => drawPictures(sheet.pdf, sheet.page, pictures, masks));
    // An example without its scan would teach every zone a wrong drawing.
    if (droppedImages > 0) throw objectReadingError("TAKEOFF_OBJECTS_EXAMPLE_UNDRAWN");
    own.forEach((example, i) => drawn.set(example, { kind: example.kind, sentence: example.sentence, data: images[i].data, width: images[i].width, height: images[i].height }));
  }
  return examples.map((example) => drawn.get(example)!);
}

/** How long the longest side of an example's picture is, for the person who fills in the book. */
const BOOK_PICTURE_PX = 160;

/** Every framed example of the stored book, cut to its frame, as white as it leaves where a mask covers it. Null for one to frame again, which does not hide the others. */
export async function drawBookPictures(access: ObjectReadingAccess): Promise<Record<string, string | null>> {
  const book = await readStoredObjectBook(access), open = sheetOpener(access), pictures: Record<string, string | null> = {};
  if (!book) return pictures;
  for (const examples of Map.groupBy(book.kinds.flatMap((kind) => kind.examples), ({ planFileId, sha256, page }) => `${planFileId}:${sha256}:${page}`).values()) {
    const sheet = await open(examples[0]).catch((error: unknown) => {
      if (planIsGone(error)) return null;
      throw error;
    });
    const wanted = sheet && examples.map(({ box }) => inPoints(box, sheet.size)).map((box) => ({ picture: { box, frame: box, scale: BOOK_PICTURE_PX / Math.max(box.x1 - box.x0, box.y1 - box.y0) } }));
    const drawn = sheet && wanted && await drawnOnce(sheet, sheetMasks(book, sheet), wanted, () => drawPictures(sheet.pdf, sheet.page, wanted, sheetMasks(book, sheet)));
    examples.forEach((example, i) => { pictures[exampleKey(example)] = drawn && drawn.droppedImages === 0 ? drawn.images[i].data : null; });
  }
  return pictures;
}

const priceOf = (book: SealedBook, examples: readonly DrawnExample[], sent: readonly Omit<ReadingTile, "tile">[], size: PageSize) =>
  estimateReading(tokensOf(sealedBookParts(book, examples)), sent.map((tile) => tokensOf(tileParts(tilePicture(tile, size), ""))));

/** What reading a sheet would send and cost, with everything the reading needs of the plans. Nothing is written nor sent. */
export async function prepareObjectReading(access: ObjectReadingAccess, at: Pick<SheetAt, "planFileId" | "page">) {
  const book = await readStoredObjectBook(access);
  if (!book?.kinds.some(({ enabled }) => enabled)) throw objectReadingError("TAKEOFF_OBJECTS_NO_KIND");
  const open = sheetOpener(access);
  const sheet = await open({ ...at, sha256: (await recordedPlan(access, at.planFileId)).plan_content_sha256 });
  if (sheet.areas.length === 0) throw objectReadingError("TAKEOFF_OBJECTS_SCALE_REQUIRED");
  const grid = readingGrid(sheet.size, sheet.areas, masksOn(book, sheet));
  if (grid.status === "too_many") throw objectReadingError("TAKEOFF_OBJECTS_TOO_MANY_ZONES");
  const { ink, droppedImages } = await lookAt(sheet, sheetMasks(book, sheet), grid.tiles);
  // Not one of its zones could be read: better said before than after.
  if (droppedImages > 0) throw objectReadingError("TAKEOFF_OBJECTS_IMAGE_MISSING");
  const tiles = grid.tiles.map((tile, i) => ({ ...tile, state: ink[i] === 0 ? "blank" as const : "waiting" as const }));
  const waiting = tiles.filter(({ state }) => state === "waiting");
  if (waiting.length === 0) throw objectReadingError("TAKEOFF_OBJECTS_NOTHING_TO_READ");
  const examples = await drawExamples(open, book, tiles);
  return { book, sheet, tiles, examples, estimate: priceOf(book, examples, waiting, sheet.size) };
}

/**
 * The same, for a reading already started: its zones and its book are its own, what was masked since apart. The price is
 * that of all it sends; `bookRevision`: the affaire's book its masks were read from.
 */
export async function reopenObjectReading(access: ObjectReadingAccess, at: SheetAt, sealed: SealedBook, tiles: ReadonlyArray<ReadingTile & { state: string }>) {
  const open = sheetOpener(access), now = await readStoredObjectBook(access), book = withMasksSince(sealed, now?.masks);
  const sheet = await open(at), examples = await drawExamples(open, book, tiles);
  return { sheet, examples, bookRevision: now?.revision ?? 1, estimate: priceOf(book, examples, tiles.filter(({ state }) => state !== "blank"), sheet.size) };
}
