import "server-only";

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

import { ObjectTruthFileSchema, type ObjectTruthFile } from "@/lib/takeoff/bench/schemas";
import { renderPdfPages } from "@/lib/pdf/page-render-server";
import { examplePicture, readingGrid, tilePicture, WHOLE_PAGE, type NormalBox, type PageSize } from "@/lib/takeoff/object-reading/grid";
import { drawPictures, OBJECT_RENDER_LIMITS, zoneState } from "@/lib/takeoff/object-reading/pictures";
import { bookParts, OBJECT_PROMPT_VERSION, tileParts, zoneCodes, type BookExample, type PromptPart } from "@/lib/takeoff/object-reading/prompt";
import { estimateReading, imageTokens, OBJECT_READER, textTokens, type ReadingEstimate } from "@/lib/takeoff/object-reading/reader";
import { objectRequestBody } from "@/lib/takeoff/object-reading/request";
import { sha256Hex } from "@/lib/takeoff/sha256";
import { byText } from "@/lib/text/compare";
import { ObjectReadingFileSchema, type ObjectReadingFile } from "./reading-file";

// takeoff:bench:objects on the folder of takeoff:bench:tubes: raw/<id>.pdf and truth/objects/<id>.json. Nothing here
// can send anything: `prepareSheet` writes the pictures and the requests a person may look at, or send with a script
// of their own under their own ceiling.

const truthPath = (root: string, id: string) => path.join(root, "truth", "objects", `${id}.json`);

export async function objectSheetIds(root: string) {
  const entries = await readdir(path.join(root, "truth", "objects")).catch(() => {
    throw new Error(`${root} has no truth/objects directory.`);
  });
  const ids = entries.filter((name) => name.endsWith(".json")).map((name) => name.slice(0, -".json".length)).sort(byText);
  if (ids.length === 0) throw new Error(`${root}/truth/objects has no reference.`);
  return ids;
}

export async function loadObjectTruth(root: string, id: string) {
  const bytes = await readFile(truthPath(root, id));
  const parsed = ObjectTruthFileSchema.safeParse(JSON.parse(bytes.toString("utf8")));
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    throw new Error(`truth/objects/${id}.json#${issue.path.join(".")}: ${issue.message}`);
  }
  if (parsed.data.document !== id) throw new Error(`truth/objects/${id}.json is the reference of ${parsed.data.document}.`);
  return { truth: parsed.data, sha256: sha256Hex(bytes) };
}

/** A reading to score, or a folder of them, one a sheet. */
export async function loadObjectReadings(source: string): Promise<ObjectReadingFile[]> {
  const entries = await readdir(source).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOTDIR") return null;
    throw error;
  });
  const files = entries === null ? [source] : entries.filter((name) => name.endsWith(".json")).sort(byText).map((name) => path.join(source, name));
  if (files.length === 0) throw new Error(`${source} has no reading.`);
  const readings = await Promise.all(files.map(async (file) => {
    const parsed = ObjectReadingFileSchema.safeParse(JSON.parse(await readFile(file, "utf8")));
    if (parsed.success) return parsed.data;
    const [issue] = parsed.error.issues;
    throw new Error(`${file}#${issue.path.join(".")}: ${issue.message}`);
  }));
  // Two readings of one sheet would add up in the total as two sheets.
  const from = new Map<string, string>();
  readings.forEach(({ document }, index) => {
    const other = from.get(document);
    if (other) throw new Error(`${other} and ${files[index]} are both readings of ${document}: score them one by one.`);
    from.set(document, files[index]);
  });
  return readings;
}

async function readPdf(root: string, document: string, sha256: string) {
  const bytes = await readFile(path.join(root, "raw", `${document}.pdf`));
  if (sha256Hex(bytes) !== sha256) throw new Error(`raw/${document}.pdf is not the file its reference was placed on (SHA-256).`);
  return bytes;
}

/** The displayed page in points, as every position of a reference is given. */
export async function displayedPage(pdf: Uint8Array, page: number): Promise<PageSize> {
  const { pages } = await renderPdfPages(pdf, { pages: [page], maxTextCharsPerPage: 1, textItems: { x0: 0, y0: 0, x1: 1, y1: 1, maxChars: 1 }, limits: OBJECT_RENDER_LIMITS });
  const items = pages[0]?.textItems;
  if (!items) throw new Error(`Page ${page} could not be read.`);
  return { width: items.pageWidth, height: items.pageHeight };
}

const denominatorOf = (scale: string) => Number(scale.slice("1/".length));
const normal = ([x0, y0, x1, y1]: NormalBox, { width, height }: PageSize): NormalBox => [x0 / width, y0 / height, x1 / width, y1 / height];

/** The part of the sheet the reference covers: its zone's box, or the whole page. */
function readArea(truth: ObjectTruthFile, page: PageSize): NormalBox {
  if (!truth.zone) return WHOLE_PAGE;
  const xs = truth.zone.map(([x]) => x), ys = truth.zone.map(([, y]) => y);
  return normal([Math.max(0, Math.min(...xs)), Math.max(0, Math.min(...ys)), Math.min(page.width, Math.max(...xs)), Math.min(page.height, Math.max(...ys))], page);
}

/** The zones of a sheet, without looking at what is drawn in them: every one not masked waits for its answer. */
export function emptyReading(truth: ObjectTruthFile, page: PageSize) {
  const denominator = denominatorOf(truth.scale);
  const masks = truth.masks.map((mask) => normal(mask, page));
  const grid = readingGrid(page, [{ box: readArea(truth, page), denominator }], masks);
  if (grid.status === "too_many") throw new Error(`${truth.document}: ${grid.zones} zones, ${OBJECT_READER.maxTiles} at most. Mask what is not to be read.`);
  const codes = zoneCodes(`${truth.sha256}:${truth.page}`, grid.tiles.length);
  const pictures = grid.tiles.map((tile) => tilePicture(tile, page));
  const file: ObjectReadingFile = {
    schema_version: 1, document: truth.document, sha256: truth.sha256, page: truth.page, page_size: page,
    reader: { provider: OBJECT_READER.provider, model: OBJECT_READER.model, effort: OBJECT_READER.effort, prompt_version: OBJECT_PROMPT_VERSION },
    kinds: Object.keys(truth.kinds),
    tiles: grid.tiles.map(({ tile, frame, denominator: scale, masked }, index) => ({
      tile, frame: [...frame], denominator: scale, code: codes[index], state: masked ? "masked" as const : "waiting" as const,
      picture: { width: pictures[index].width, height: pictures[index].height, frame: [...pictures[index].framePx] },
    })),
  };
  return { file, pictures, denominator };
}

const pageBoxes = (boxes: readonly NormalBox[]) => boxes.map(([x0, y0, x1, y1]) => ({ x0, y0, x1, y1 }));

/** The framed examples of the book, cut again from their own sheets, in the order the reference gives them. */
async function renderBook(root: string, truth: ObjectTruthFile): Promise<BookExample[]> {
  const sheets = new Map<string, number[]>();
  truth.book.forEach(({ document, page }, index) => {
    const key = `${document}#${page}`;
    sheets.set(key, [...(sheets.get(key) ?? []), index]);
  });
  const examples: BookExample[] = [];
  for (const indices of sheets.values()) {
    const { document, page, sha256 } = truth.book[indices[0]];
    const own = document === truth.document;
    const pdf = await readPdf(root, document, own ? truth.sha256 : sha256!);
    const size = await displayedPage(pdf, page);
    const pictures = indices.map((index) => ({ picture: examplePicture(normal(truth.book[index].box, size), denominatorOf(truth.book[index].scale ?? truth.scale), size) }));
    const { images, droppedImages } = await drawPictures(pdf, page, pictures, own && page === truth.page ? pageBoxes(truth.masks) : []);
    // An example without its scan would teach every zone a wrong drawing.
    if (droppedImages > 0) throw new Error(`${document}, page ${page}: an image of the page could not be drawn, its examples cannot be used.`);
    indices.forEach((index, i) => { examples[index] = { sentence: truth.book[index].sentence, data: images[i].data, width: images[i].width, height: images[i].height }; });
  }
  return examples;
}

const tokensOf = (parts: readonly PromptPart[]) => parts.reduce((sum, part) => sum + (part.type === "text" ? textTokens(part.text.length) : imageTokens(part)), 0);

export type PreparedSheet = { file: ObjectReadingFile; estimate: ReadingEstimate; examples: number; folder: string; renderSeconds: number };

/**
 * Writes what reading the sheet would send, and sends nothing: `reading.json` (the zones, to be filled with the
 * answers), `zones/` and `examples/` (the pictures), `requests/` (one exact body a zone) and `estimate.json`.
 * `bookLast` puts the zone before the rules and the book, as the trials did, to compare with the product's order.
 */
export async function prepareSheet(root: string, id: string, out: string, options: { bookLast?: boolean } = {}): Promise<PreparedSheet> {
  const { truth } = await loadObjectTruth(root, id);
  const pdf = await readPdf(root, id, truth.sha256);
  const { file, pictures } = emptyReading(truth, await displayedPage(pdf, truth.page));
  const folder = path.join(out, id);
  await mkdir(out, { recursive: true });
  // Never over an earlier one: its answers may have been paid for.
  await mkdir(folder).catch(() => { throw new Error(`${folder} already exists: give another folder.`); });
  for (const name of ["zones", "examples", "requests"]) await mkdir(path.join(folder, name));

  const startedAt = performance.now();
  const waiting = file.tiles.flatMap((tile, index) => (tile.state === "waiting" ? [index] : []));
  const { images, droppedImages } = await drawPictures(pdf, truth.page, waiting.map((index) => ({ picture: pictures[index], code: file.tiles[index].code })), pageBoxes(truth.masks));
  const renderSeconds = (performance.now() - startedAt) / 1000;

  const examples = await renderBook(root, truth);
  for (const [index, { data }] of examples.entries()) {
    await writeFile(path.join(folder, "examples", `${String(index + 1).padStart(2, "0")}-${truth.book[index].kind}.png`), Buffer.from(data, "base64"));
  }
  const book = bookParts(Object.entries(truth.kinds).map(([key, { label, counts, excludes }]) => ({ key, label, counts, excludes,
    examples: examples.filter((_, index) => truth.book[index].kind === key) })));

  const zoneTokens: number[] = [];
  for (const [i, index] of waiting.entries()) {
    const tile = file.tiles[index], image = images[i], name = String(tile.tile).padStart(2, "0");
    tile.state = zoneState(image, droppedImages);
    if (tile.state !== "waiting") continue;
    await writeFile(path.join(folder, "zones", `${name}.png`), Buffer.from(image.data, "base64"));
    const zone = tileParts(pictures[index], image.data);
    zoneTokens.push(tokensOf(zone));
    // Without its end mark, a book read after the zone asks for no cache: nothing it could keep comes first.
    const parts = options.bookLast ? [...zone, ...book.map((part) => (part.type === "text" ? { type: part.type, text: part.text } : part))] : [...book, ...zone];
    await writeFile(path.join(folder, "requests", `${name}.json`), JSON.stringify(objectRequestBody(parts, file.kinds)));
  }
  const cached = estimateReading(tokensOf(book), zoneTokens);
  const estimate = options.bookLast ? { ...cached, expectedNanoUsd: cached.withoutCacheNanoUsd } : cached;
  await writeFile(path.join(folder, "reading.json"), `${JSON.stringify(file, null, 1)}\n`);
  await writeFile(path.join(folder, "estimate.json"), `${JSON.stringify(estimate, null, 1)}\n`);
  return { file, estimate, examples: examples.length, folder, renderSeconds };
}
