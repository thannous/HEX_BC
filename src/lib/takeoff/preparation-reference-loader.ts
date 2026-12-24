import "server-only";

import { inflateRawSync } from "node:zlib";
import { PDFDocument } from "pdf-lib";
import * as XLSX from "xlsx";

import { AFFAIRE_INTAKE_BUCKET, isAffaireIntakeStorageKey } from "@/lib/affaires/intake";
import { CHATGPT_TEXT_BASE64_MAX_LENGTH } from "@/lib/ai/structured-call";
import type { AuthenticatedTenantContext } from "@/lib/auth/tenant-context";
import { PDF_TEXT_ITEM_MAX_CHARS, renderPdfPages } from "@/lib/pdf/page-render-server";
import { readAllRows } from "@/lib/supabase/read-all";
import { countSeparators, decodeTextFile, OpenQuoteError, splitDelimited } from "@/lib/text/delimited";
import { TakeoffError, TakeoffErrorCode } from "@/lib/takeoff/errors";
import type { TakeoffJobProcessingRow } from "@/lib/takeoff/job-lifecycle";
import {
  PlanReadingReference, planReadingReferenceSources, type PlanReadingAdmission, type PlanReadingOutsideLine,
  type PlanReadingReferenceContent, type PlanReadingRunningLine,
} from "@/lib/takeoff/plan-reading-inputs";
import { hasPassageContent } from "@/lib/takeoff/plan-reading-passages";
import type { TakeoffPreparationSnapshot, TakeoffPreparationSource } from "@/lib/takeoff/preparation";
import { getPreparationIntakeSourceVersion, type PreparationIntakeDocument } from "@/lib/takeoff/preparation-sources";
import { classifyPreparationReferenceFormat, type PreparationReferenceFormat } from "./preparation-reference-format";
import { sha256Hex } from "@/lib/takeoff/sha256";

export { classifyPreparationReferenceFormat, type PreparationReferenceFormat };

/**
 * The bounds of the references one analysis attaches: at most `files` pieces, `originalBytes` of stored files,
 * `retainedPages` PDF pages read and `contextBytes` of what is attached (the text of the passages transmitted), of
 * which at most `referenceTextBytes` for one piece: the largest text every reader's adapter sends
 * (`CHATGPT_TEXT_BASE64_MAX_LENGTH`). The worker applies them below; the sealing of a preparation applies them through
 * the same functions, so that a reference it retains is one the worker reads.
 *
 * `textReadingMs`: the time PDF.js may take to read the text of all of them, `pieceTextReadingMs` of it for one piece.
 * The sealing runs inside a member's request (a confirmation, a proposal of items: 300 s) and inside the lease of an
 * automatic evaluation (600 s for up to five requests): twenty pieces each given their own delay would outlast both.
 * A piece PDF.js has no time left to read is one without readable text; a page it did not read in time is counted
 * (`unreadPages`). Neither is ever attached unread.
 */
export const PREPARATION_REFERENCE_LIMITS = {
  files: 20, originalBytes: 20 * 1024 * 1024, retainedPages: 200, contextBytes: 20 * 1024 * 1024,
  referenceTextBytes: Math.floor(CHATGPT_TEXT_BASE64_MAX_LENGTH / 4) * 3,
  textReadingMs: 60_000, pieceTextReadingMs: 20_000,
} as const;
/** The text read of one PDF page. */
const REFERENCE_PDF_TEXT = { maxTextCharsPerPage: 40_000 } as const;
const MAX_WORKSHEET_CELLS = 1_000_000;
const MAX_WORKBOOK_EXPANDED_BYTES = 32 * 1024 * 1024;
const REFERENCE_SELECT = "id,tenant_id,project_id,upload_id,file_name,storage_path,size_bytes,mime_type,document_kind,updated_at,extracted_metadata";

type Input = {
  supabase: AuthenticatedTenantContext["supabase"];
  job: TakeoffJobProcessingRow;
  snapshot: TakeoffPreparationSnapshot;
};
type ReferenceDocument = PreparationIntakeDocument & { tenant_id: string; project_id: string };

function rejectSource(job: TakeoffJobProcessingRow, message: string): never {
  throw new TakeoffError({
    status: 409, code: TakeoffErrorCode.CONFLICT, message,
    details: { reason: "PREPARATION_SOURCE_CHANGED" }, retryable: false, jobId: job.id,
  });
}

function rejectSize(job: TakeoffJobProcessingRow): never {
  throw new TakeoffError({
    code: TakeoffErrorCode.TAKEOFF_FILE_TOO_LARGE,
    message: "Les pièces de référence dépassent les limites de traitement (20 fichiers, 20 Mo ou 200 pages retenues). Réduisez le périmètre et confirmez à nouveau.",
    retryable: false, jobId: job.id,
  });
}

/** Bound actual ZIP inflation before SheetJS parses an XLSX, including forged size headers. */
function validateWorkbookArchive(bytes: Buffer) {
  let end = bytes.length - 22;
  const minimum = Math.max(0, bytes.length - 65_557);
  while (end >= minimum && bytes.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < minimum) throw new Error("Archive XLSX invalide.");
  const entries = bytes.readUInt16LE(end + 10);
  const directorySize = bytes.readUInt32LE(end + 12);
  const directoryOffset = bytes.readUInt32LE(end + 16);
  if (entries > 512 || !entries || directoryOffset + directorySize > end) throw new Error("Archive XLSX hors limites.");
  let cursor = directoryOffset;
  let expanded = 0;
  for (let index = 0; index < entries; index += 1) {
    if (cursor + 46 > directoryOffset + directorySize || bytes.readUInt32LE(cursor) !== 0x02014b50) throw new Error("Archive XLSX invalide.");
    const flags = bytes.readUInt16LE(cursor + 8);
    const method = bytes.readUInt16LE(cursor + 10);
    const compressedSize = bytes.readUInt32LE(cursor + 20);
    const declaredSize = bytes.readUInt32LE(cursor + 24);
    const local = bytes.readUInt32LE(cursor + 42);
    if ((flags & 1) || (method !== 0 && method !== 8) || declaredSize > MAX_WORKBOOK_EXPANDED_BYTES - expanded || local + 30 > directoryOffset || bytes.readUInt32LE(local) !== 0x04034b50) throw new Error("Archive XLSX hors limites.");
    const start = local + 30 + bytes.readUInt16LE(local + 26) + bytes.readUInt16LE(local + 28);
    if (start + compressedSize > directoryOffset) throw new Error("Archive XLSX tronquée.");
    const compressed = bytes.subarray(start, start + compressedSize);
    const inflated = method === 0 ? compressed : inflateRawSync(compressed, { maxOutputLength: Math.max(1, MAX_WORKBOOK_EXPANDED_BYTES - expanded) });
    if (inflated.byteLength !== declaredSize) throw new Error("Taille XLSX incohérente.");
    expanded += inflated.byteLength;
    cursor += 46 + bytes.readUInt16LE(cursor + 28) + bytes.readUInt16LE(cursor + 30) + bytes.readUInt16LE(cursor + 32);
  }
  if (cursor !== directoryOffset + directorySize) throw new Error("Répertoire XLSX incohérent.");
}

function decodeText(bytes: Buffer, mimeType: string | null): string {
  const read = decodeTextFile(bytes);
  // A charset the file states, by its mark or its type, is held to: bytes that are not in it are refused.
  const stated = read.encoding.startsWith("utf-16") ? read.encoding : mimeType?.match(/charset\s*=\s*["']?([^;\s"']+)/i)?.[1];
  const text = stated ? new TextDecoder(stated, { fatal: true }).decode(bytes) : read.text;
  if (text.includes("\0") || !text.trim()) throw new Error("Contenu texte invalide ou vide.");
  return text;
}

/** The lines of a text, in order. */
function textLines(text: string) {
  return text.split(/\r\n|\r|\n/);
}

/** The separators of a reference's CSV; between two found as often, the first. */
const CSV_SEPARATORS = [",", "\t", ";", "|"];
const CSV_SEPARATOR_SAMPLE_CHARS = 1024;

/**
 * The rows of a CSV: separated as its `sep=` line says, else by what separates the most cells at its start. Prescriptions
 * may hold more commas than their semicolons: when the quotes, all paired, do not open and close cells so separated, the
 * next separator is tried. One row past the bound of cells is enough to refuse the file.
 */
function csvRows(text: string) {
  const stated = /^sep=([^\r\n])(?:\r\n|\r|\n)/.exec(text);
  if (stated) return splitDelimited(text.slice(stated[0].length), stated[1]!, MAX_WORKSHEET_CELLS + 1).rows;
  const records = countSeparators(text.slice(0, CSV_SEPARATOR_SAMPLE_CHARS), CSV_SEPARATORS);
  const [first, ...others] = CSV_SEPARATORS.map((separator, index) =>
    ({ separator, total: records.reduce((sum, record) => sum + record[index]!, 0) })).sort((a, b) => b.total - a.total);
  try {
    return splitDelimited(text, first!.separator, MAX_WORKSHEET_CELLS + 1).rows;
  } catch (refusal) {
    const paired = text.split('"').length % 2 === 1;
    for (const { separator, total } of paired ? others : []) {
      try {
        if (total) return splitDelimited(text, separator, MAX_WORKSHEET_CELLS + 1).rows;
      } catch {
        // Said below, as the likeliest separator reads it.
      }
    }
    throw refusal;
  }
}

/** A CSV as a sheet, within the bound of a workbook's cells: a sheet holds an object for each cell, empty ones included. */
function csvSheet(text: string) {
  const rows = csvRows(text);
  if (rows.length * rows.reduce((widest, row) => Math.max(widest, row.length), 0) > MAX_WORKSHEET_CELLS) throw new Error("Classeur hors limites.");
  return XLSX.utils.aoa_to_sheet(rows, { dense: true });
}

/** The rows `sheet_to_csv` writes, in order: a line break inside a quoted cell does not end its row. */
function sheetRows(csv: string) {
  const records: string[] = [];
  let record = "";
  let quoted = false;
  for (const character of csv) {
    if (character === '"') quoted = !quoted;
    if (character === "\n" && !quoted) {
      records.push(record);
      record = "";
    } else record += character === "\n" || character === "\r" ? " " : character;
  }
  return [...records, record];
}

/** The passages of a workbook or of a CSV: for each sheet of a workbook its name, then each row, its cells separated by a semicolon. */
function spreadsheetPassages(bytes: Buffer, document: Pick<PreparationIntakeDocument, "file_name" | "mime_type">, csv: boolean): string[] {
  if (!csv) {
    const signature = bytes.length >= 4 ? bytes.readUInt32LE(0) : null;
    if (signature === 0x04034b50) validateWorkbookArchive(bytes);
    else if (document.file_name.toLowerCase().endsWith(".xlsx") || document.mime_type?.split(";")[0] === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" ||
             (signature !== 0xe011cfd0 && !bytes.toString("utf8", 0, 100).trimStart().startsWith("<"))) {
      throw new Error("Classeur Excel invalide.");
    }
  }
  const workbook = csv
    ? { SheetNames: ["CSV"], Sheets: { CSV: csvSheet(decodeText(bytes, document.mime_type)) } }
    : XLSX.read(bytes, { type: "buffer", dense: true, raw: true, cellHTML: false });
  if (!workbook.SheetNames.length || workbook.SheetNames.length > 32) throw new Error("Nombre de feuilles hors limites.");
  const passages: string[] = [];
  let size = 0;
  let cells = 0;
  for (const name of workbook.SheetNames) {
    const sheet = workbook.Sheets[name];
    if (!sheet) throw new Error("Feuille introuvable.");
    if (sheet["!ref"]) {
      const range = XLSX.utils.decode_range(sheet["!ref"]);
      cells += (range.e.r + 1) * (range.e.c + 1);
      if (!Number.isSafeInteger(cells) || cells > MAX_WORKSHEET_CELLS) throw new Error("Classeur hors limites.");
    }
    // Cells are separated by a semicolon: a comma before a cell's number would read as the number's own.
    const rows = XLSX.utils.sheet_to_csv(sheet, { FS: ";" });
    size += Buffer.byteLength(rows, "utf8");
    if (size > PREPARATION_REFERENCE_LIMITS.contextBytes) throw new Error("Contenu du classeur hors limites.");
    // A CSV has no sheet of its own: the name the parser gives it is not a passage.
    passages.push(...(csv ? [] : [`Feuille ${JSON.stringify(name)}`]), ...sheetRows(rows));
  }
  return passages;
}

/**
 * The text of the retained pages of a PDF, line by line as PDF.js reads them, within what `budget` has left of the
 * time to read text (charged with the time taken, whatever comes of the piece). No passage for a page without text (a
 * scan), a page PDF.js cannot read or did not read in time, or a document it cannot open. A line PDF.js may have cut is
 * no passage: a cut can end a line on the number that a unit followed (« Ø 22 x 35 » of « Ø 22 x 35 m »). So a page
 * that reached the text bound loses its last line, and a line as long as the bound of one text item is dropped.
 * Whatever is not read whole (such a line, a page not read) leaves `null` in its place among the passages, none of its
 * text: the rule then withholds the line before it when that line ends on a number, whose unit may be in what is missing.
 * `unreadPages` counts the retained pages not read whole for any of those reasons: a page without text is read whole.
 *
 * A retained page is read with the pages around it in the document, by page number: a line break between two pages
 * cuts a line as another does. When the page that follows it (precedes it) does not follow (precede) it among the
 * retained pages, its first (last) line with content is read in the same call, after the retained pages, and stands
 * after (before) the retained page's passages as a `PlanReadingOutsideLine`, for the rule's reading of that page's last
 * (first) passages alone: nothing of it is transmitted, counted as withheld or unread, or charged to the retained pages.
 * Such a page not read whole, or without any line with content, gives `null`: its continuation is unknown. The first and
 * last pages of the document have nothing before or after them.
 *
 * A running header or footer (« Lot 12 - Plomberie », « Page 4/20 ») stands between the last line of a page and the
 * first of the next, where a page break may have cut a quantity. Of the pages read, a line is taken for one when it
 * repeats at the same rank from the top (from the bottom), among the first (last) `RUNNING_RANKS` lines with content,
 * on the page before or after it: the longest such run from the top, the longest from the bottom, compared with their
 * digits folded; a line not read whole repeats nothing. An edge of a retained page that faces a page giving no evidence
 * (not read whole, or without text) may hide one before the unknown: its first (last) `RUNNING_RANKS` lines are taken
 * for running lines too. Such a line of a retained page is a `PlanReadingRunningLine`; of a page outside, it stands as
 * a line outside flagged `running`, beside the first (last) line past them (`null` if none). The rule reads each
 * passage both with its immediate neighbours and with those past running lines: a line taken for a running line only
 * ever withholds more.
 */
async function pdfPassages(bytes: Buffer, pages: readonly number[], pageCount: number, budget: PreparationReferenceBudget) {
  const timeoutMs = Math.min(PREPARATION_REFERENCE_LIMITS.pieceTextReadingMs, PREPARATION_REFERENCE_LIMITS.textReadingMs - budget.textReadingMs);
  if (timeoutMs <= 0) return { passages: [], unreadPages: pages.length };
  const retained = new Set(pages);
  const neighbours = [...new Set(pages.flatMap((number) => [number - 1, number + 1]))]
    .filter((number) => number >= 1 && number <= pageCount && !retained.has(number));
  const read = await renderPdfPages(bytes, { pages: [...pages, ...neighbours], maxTextCharsPerPage: REFERENCE_PDF_TEXT.maxTextCharsPerPage,
    textItemOverflow: "truncate", limits: { timeoutMs } });
  budget.textReadingMs += read.durationMs;
  const readPages = new Map(read.pages.map((page) => [page.page, page]));
  /** The lines of a page as the rule may read them: null for one not read whole, a single null for a page not read. */
  const pageLines = (number: number) => {
    const page = readPages.get(number);
    const lines = page && !page.failed ? textLines(page.text) : [null];
    const cut = page && (page.textTruncated || page.text.length >= REFERENCE_PDF_TEXT.maxTextCharsPerPage);
    return lines.map((line, index) => line === null || (cut && index === lines.length - 1) || line.length >= PDF_TEXT_ITEM_MAX_CHARS ? null : line);
  };
  /** The lines with content of a page, null for one not read whole. */
  const contentLines = (number: number) => pageLines(number).filter((line) => line === null || hasPassageContent(line));
  const running = runningLines(pageCount, contentLines);
  /** The lines of a page that meet a retained page on the given side, when that page does not stand there among them. */
  const outside = (number: number, side: "first" | "last"): PlanReadingOutsideLine[] => {
    // An edge of the document.
    if (number < 1 || number > pageCount) return [{ outside: "" }];
    const lines = side === "first" ? contentLines(number) : contentLines(number).reverse();
    const runs = side === "first" ? running(number, false) : running(number, false).reverse();
    // The running lines met first, then the first line past them, null if none: in the document's order.
    const first = lines.findIndex((_, rank) => !runs[rank]);
    const past = first < 0 ? lines.length : first;
    const met = [...lines.slice(0, past).map((line) => ({ outside: line, running: true as const })), { outside: lines[past] ?? null }];
    return side === "first" ? met : met.reverse();
  };
  let unreadPages = 0;
  const passages = pages.flatMap((number, index): (string | null | PlanReadingOutsideLine | PlanReadingRunningLine)[] => {
    const kept = pageLines(number);
    // Whole: read, and none of its lines dropped.
    if (kept.includes(null)) unreadPages += 1;
    // Its ranks are those of its lines with content and of its lines not read whole, as `contentLines` gives them.
    const runs = running(number, true);
    let rank = 0;
    const marked = kept.map((line) => {
      if (line !== null && !hasPassageContent(line)) return line;
      return runs[rank++] && line !== null ? { running: line } : line;
    });
    const before = pages[index - 1] === number - 1 ? [] : outside(number - 1, "last");
    const after = pages[index + 1] === number + 1 ? [] : outside(number + 1, "first");
    return [...before, ...marked, ...after];
  });
  return { passages, unreadPages };
}

/** The ranks from the top and from the bottom among which a running header or footer is looked for. */
const RUNNING_RANKS = 3;

/** A line as running lines are compared: digits folded (« Page 4/20 » as « Page 5/20 »), as are case and spaces. */
function runningKey(line: string) {
  return line.normalize("NFKC").toLowerCase().replace(/\d+/g, "0").replace(/\s+/g, " ").trim();
}

/**
 * Which lines of a page are a running header or footer, rank by rank among the lines `lines` gives (its lines with
 * content, null for one not read whole; a single null for a page not read): the longest run of its first lines, and the
 * longest run of its last lines, that repeat rank by rank on the page before or after it, among `RUNNING_RANKS` from
 * each end. A line not read whole repeats nothing.
 *
 * `guarded`: for a retained page, an edge that faces a page of the document that gives no evidence (not read whole, or
 * without any line with content) may hide a running line before the unknown: its first (last) `RUNNING_RANKS` lines
 * are read past as well. Reading past a line only withholds more. A page outside the retained ones is read for its
 * edge that meets them only: its other edge is not guarded.
 */
function runningLines(pageCount: number, lines: (number: number) => readonly (string | null)[]) {
  const evidence = (number: number) => {
    const page = lines(number);
    return page.length > 0 && !page.includes(null);
  };
  const run = (page: readonly (string | null)[], other: readonly (string | null)[], fromEnd: boolean) => {
    let length = 0;
    const at = (of: readonly (string | null)[], rank: number) => of[fromEnd ? of.length - 1 - rank : rank];
    const same = (left: string | null, right: string | null) => left !== null && right !== null && runningKey(left) === runningKey(right);
    while (length < RUNNING_RANKS && length < page.length && length < other.length && same(at(page, length), at(other, length))) length += 1;
    return length;
  };
  return (number: number, guarded: boolean): boolean[] => {
    const page = lines(number);
    const beside = [number - 1, number + 1].filter((other) => other >= 1 && other <= pageCount).map(lines);
    const header = Math.max(0, ...beside.map((other) => run(page, other, false)));
    const footer = Math.max(0, ...beside.map((other) => run(page, other, true)));
    const top = guarded && number > 1 && !evidence(number - 1) ? RUNNING_RANKS : header;
    const bottom = guarded && number < pageCount && !evidence(number + 1) ? RUNNING_RANKS : footer;
    return page.map((line, rank) => line !== null && (rank < top || rank >= page.length - bottom));
  };
}

/**
 * Why the worker would not attach a reference read from its verified bytes: pages the PDF does not have, a page
 * selection on a piece that is not a PDF, the analysis's page or context bound, or content it cannot read (a corrupt or
 * protected PDF, an invalid workbook, undecodable or empty text).
 */
export class PreparationReferenceRefusal extends Error {
  /** `openQuoteRow`: the row of a CSV whose quote is never closed, when that is what makes its content invalid. */
  constructor(readonly reason: "invalid_pages" | "pages_need_pdf" | "page_limit" | "context_limit" | "invalid_content",
    readonly openQuoteRow?: number) {
    super(reason);
    this.name = "PreparationReferenceRefusal";
  }
}

/**
 * What the references of one analysis already take of its bounds: a reference is charged only once it is attached,
 * except for the time spent reading text (`textReadingMs`), which is spent whatever comes of the piece.
 */
export type PreparationReferenceBudget = { files: number; originalBytes: number; retainedPages: number; contextBytes: number; textReadingMs: number };

export function createPreparationReferenceBudget(): PreparationReferenceBudget {
  return { files: 0, originalBytes: 0, retainedPages: 0, contextBytes: 0, textReadingMs: 0 };
}

/** A stored size the worker accepts for a reference. */
export function isPreparationReferenceSize(sizeBytes: number) {
  return Number.isSafeInteger(sizeBytes) && sizeBytes > 0;
}

/** The bound one more reference of `sizeBytes` stored bytes would pass (the number of pieces, their stored size), if any. */
export function preparationReferenceFileLimit(budget: PreparationReferenceBudget, sizeBytes: number): "files" | "original_bytes" | null {
  if (budget.files + 1 > PREPARATION_REFERENCE_LIMITS.files) return "files";
  if (budget.originalBytes + sizeBytes > PREPARATION_REFERENCE_LIMITS.originalBytes) return "original_bytes";
  return null;
}

/** Charges one more reference of `sizeBytes` stored bytes, unless the analysis's file or size bound would be passed. */
export function admitPreparationReferenceFile(budget: PreparationReferenceBudget, sizeBytes: number) {
  if (!isPreparationReferenceSize(sizeBytes) || preparationReferenceFileLimit(budget, sizeBytes)) return false;
  budget.files += 1;
  budget.originalBytes += sizeBytes;
  return true;
}

/**
 * The worker's reading of one reference from its verified bytes, and what the reading rule admits of it
 * (`PlanReadingReference.admit`): the passages of the selected pages of a PDF, of a decoded text, of every sheet of a
 * workbook, of which the rule transmits the prescription. A reference attached is charged to what `budget` has left of
 * the page and context bounds; a piece the rule attaches nothing of (no readable text: a scan, a protected PDF, a PDF
 * there is no time left to read; or no passage transmitted) charges nothing of them and is no refusal. Throws a
 * `PreparationReferenceRefusal`, charging nothing of them, when the worker would not read the piece.
 */
export async function readPreparationReference(input: {
  piece: { kind: string; documentId: string; name: string; revision: string | null };
  bytes: Buffer; format: PreparationReferenceFormat; document: Pick<PreparationIntakeDocument, "file_name" | "mime_type">;
  pages: readonly number[];
}, budget: PreparationReferenceBudget): Promise<PlanReadingAdmission> {
  let content: PlanReadingReferenceContent;
  let retained = 0;
  try {
    if (input.format === "pdf") {
      // Counted on the PDF's structure, a protected PDF included: PDF.js reads its text, or reads none.
      const pageCount = (await PDFDocument.load(input.bytes, { ignoreEncryption: true })).getPageCount();
      const pages = input.pages.length ? [...input.pages] : Array.from({ length: pageCount }, (_, index) => index + 1);
      if (!pages.length || new Set(pages).size !== pages.length || pages.some((page) => !Number.isInteger(page) || page < 1 || page > pageCount)) {
        throw new PreparationReferenceRefusal("invalid_pages");
      }
      if (budget.retainedPages + pages.length > PREPARATION_REFERENCE_LIMITS.retainedPages) throw new PreparationReferenceRefusal("page_limit");
      retained = pages.length;
      content = await pdfPassages(input.bytes, pages, pageCount, budget);
    } else {
      if (input.pages.length) throw new PreparationReferenceRefusal("pages_need_pdf");
      content = { passages: input.format === "text" ? textLines(decodeText(input.bytes, input.document.mime_type))
        : spreadsheetPassages(input.bytes, input.document, input.format === "csv") };
    }
  } catch (error) {
    if (error instanceof PreparationReferenceRefusal) throw error;
    throw new PreparationReferenceRefusal("invalid_content", error instanceof OpenQuoteError ? error.row : undefined);
  }
  const admission = PlanReadingReference.admit(input.piece, content);
  if (!admission) throw new Error("A piece that no reading receives is not read as a reference.");
  if (!admission.reference) return admission;
  // Base64 of the text attached: three bytes for four characters.
  const attached = Math.floor(admission.reference.file.data.length / 4) * 3;
  if (attached > PREPARATION_REFERENCE_LIMITS.referenceTextBytes
      || budget.contextBytes + attached > PREPARATION_REFERENCE_LIMITS.contextBytes) throw new PreparationReferenceRefusal("context_limit");
  budget.retainedPages += retained;
  budget.contextBytes += attached;
  return admission;
}

async function readReferenceDocuments(input: Input, projectId: string, sources: TakeoffPreparationSource[]) {
  try {
    const { data, error } = await readAllRows(() => input.supabase.from("affaire_intake_documents" as never)
      .select(REFERENCE_SELECT as never, { count: "exact" })
      .eq("tenant_id" as never, input.job.tenant_id as never).eq("project_id" as never, projectId as never)
      .eq("upload_status" as never, "uploaded" as never).is("deleted_at" as never, null).is("deletion_token" as never, null)
      .in("id" as never, sources.map((source) => source.document_id) as never).order("id" as never)
      .abortSignal(new AbortController().signal));
    if (error) rejectSource(input.job, "Impossible de vérifier les pièces de référence confirmées.");
    const documents = new Map((data as unknown as ReferenceDocument[] ?? []).map((document) => [document.id, document]));
    for (const source of sources) {
      const document = documents.get(source.document_id);
      const kind = document?.document_kind === "dpgf" || document?.document_kind === "cctp" ? document.document_kind : "other";
      if (!document || document.tenant_id !== input.job.tenant_id || document.project_id !== projectId ||
          document.document_kind === "plans" || document.document_kind === "plan" || source.kind !== kind ||
          source.source_version !== getPreparationIntakeSourceVersion(document) || source.file_path !== document.storage_path ||
          !document.storage_path || (!source.confirmed && !input.snapshot.preparation.provenance) || !source.content_hash) {
        rejectSource(input.job, `La pièce « ${source.document_name} » a changé ou n'est plus disponible. Confirmez à nouveau la préparation.`);
      }
      // The worker's own client is not bound by the bucket's policy: only the object the dossier wrote for this piece of
      // this affaire is read.
      if (!isAffaireIntakeStorageKey(document.storage_path!, { tenantId: input.job.tenant_id, projectId, uploadId: document.upload_id ?? null,
          documentId: document.id })) {
        rejectSource(input.job, `Le fichier de la pièce « ${source.document_name} » n’est pas celui que le dossier de cette affaire a enregistré. Confirmez à nouveau la préparation.`);
      }
    }
    return documents;
  } catch (error) {
    if (error instanceof TakeoffError) throw error;
    rejectSource(input.job, "Impossible de vérifier les pièces de référence confirmées.");
  }
}

/**
 * The references a reading attaches, each read from its verified bytes: of the pieces the reading rule retains
 * (`planReadingReferenceSources`: the CCTP), whatever else the preparation checked, what the rule transmits (the
 * passages of prescription, as text). A piece the rule leaves out (a DPGF, an annex) is neither looked up, nor
 * downloaded, nor counted in the bounds, and cannot fail the analysis.
 * Never replaces an unavailable reference with an intake snippet or another document.
 */
export async function loadPlanReadingReferences(input: Input): Promise<PlanReadingReference[]> {
  const sources = planReadingReferenceSources(input.snapshot.preparation.sources);
  if (!sources.length) return [];
  if (sources.length > PREPARATION_REFERENCE_LIMITS.files) rejectSize(input.job);
  if (new Set(sources.map((source) => source.document_id)).size !== sources.length) rejectSource(input.job, "Une pièce de référence est sélectionnée plusieurs fois.");
  let projectId = input.job.project_id;
  // Previously serialized historical jobs can still carry only their version.
  if (!projectId && input.job.estimate_version_id) {
    const { data: version, error } = await input.supabase.from("estimate_versions").select("project_id")
      .eq("tenant_id", input.job.tenant_id).eq("id", input.job.estimate_version_id).single();
    if (error) rejectSource(input.job, "L'affaire de l'analyse confirmée n'est plus accessible.");
    projectId = version?.project_id;
  }
  if (!projectId) rejectSource(input.job, "L'affaire de l'analyse confirmée n'est plus accessible.");
  const documents = await readReferenceDocuments(input, projectId, sources);
  for (const document of documents.values()) {
    if (!isPreparationReferenceSize(document.size_bytes)) rejectSource(input.job, "La taille d'une pièce de référence confirmée est invalide.");
  }
  const budget = createPreparationReferenceBudget();
  for (const document of documents.values()) {
    if (!admitPreparationReferenceFile(budget, document.size_bytes)) rejectSize(input.job);
  }
  const references: PlanReadingReference[] = [];
  for (const source of sources) {
    const document = documents.get(source.document_id)!;
    const format = classifyPreparationReferenceFormat(document);
    if (!format) throw new TakeoffError({
      code: TakeoffErrorCode.TAKEOFF_FILE_TYPE_INVALID,
      message: `Le format de la pièce confirmée « ${source.document_name} » n'est pas exploitable pour cette analyse. Utilisez un PDF, un CSV, un classeur Excel ou un texte.`,
      retryable: false, jobId: input.job.id,
    });
    let blob: Blob;
    try {
      const downloaded = await input.supabase.storage.from(AFFAIRE_INTAKE_BUCKET).download(document.storage_path!);
      if (downloaded.error || !downloaded.data || downloaded.data.size !== document.size_bytes) rejectSource(input.job, `La pièce confirmée « ${source.document_name} » est introuvable ou incomplète.`);
      blob = downloaded.data;
    } catch (error) {
      if (error instanceof TakeoffError) throw error;
      rejectSource(input.job, `La pièce confirmée « ${source.document_name} » est introuvable.`);
    }
    let bytes: Buffer;
    try { bytes = Buffer.from(await blob.arrayBuffer()); } catch { rejectSource(input.job, `La pièce confirmée « ${source.document_name} » est illisible.`); }
    if (bytes.byteLength !== document.size_bytes || sha256Hex(bytes) !== source.content_hash!.toLowerCase()) {
      rejectSource(input.job, `Le contenu de la pièce « ${source.document_name} » ne correspond plus au fichier confirmé.`);
    }
    let admission: PlanReadingAdmission;
    try {
      admission = await readPreparationReference({ piece: { kind: source.kind, documentId: source.document_id, name: document.file_name,
        revision: source.revision ?? null }, bytes, format, document, pages: source.pages }, budget);
    } catch (error) {
      if (!(error instanceof PreparationReferenceRefusal)) throw error;
      if (error.reason === "invalid_pages") rejectSource(input.job, `Les pages retenues de « ${source.document_name} » sont invalides.`);
      if (error.reason === "pages_need_pdf") rejectSource(input.job, `La sélection de pages de « ${source.document_name} » nécessite un PDF.`);
      if (error.reason === "page_limit" || error.reason === "context_limit") rejectSize(input.job);
      throw new TakeoffError({
        code: format === "pdf" ? TakeoffErrorCode.TAKEOFF_PDF_CORRUPTED : TakeoffErrorCode.TAKEOFF_FILE_TYPE_INVALID,
        message: error.openQuoteRow
          ? `La pièce confirmée « ${source.document_name} » contient un guillemet non refermé (à partir de la ligne ${error.openQuoteRow}).`
          : `La pièce confirmée « ${source.document_name} » est invalide, protégée ou dépasse les limites de lecture.`,
        retryable: false, jobId: input.job.id,
      });
    }
    // A piece the rule attaches nothing of (no readable text, no passage transmitted) is left where it is: the
    // analysis reads its plans without it.
    if (admission.reference) references.push(admission.reference);
  }
  // A reference deleted or revised during its download must be confirmed again.
  await readReferenceDocuments(input, projectId, sources);
  return references;
}
