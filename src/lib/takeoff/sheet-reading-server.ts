import "server-only";

import { createHash } from "node:crypto";

import type { ChatGptOwner } from "@/lib/ai/chatgpt-local-store";
import { renderPdfPages, type PdfRenderLimits } from "@/lib/pdf/page-render-server";
import { classifyLocalSheet, type LocalSheetSuggestion } from "@/lib/takeoff/local-sheet-classifier";

/** Above this page count the triage is refused; the manual selection stays available. */
export const TAKEOFF_PAGE_TRIAGE_MAX_PAGES = 60;

/**
 * Page reader bounds for plans, calibrated on the heaviest dataset files
 * (25 MB A0, 81 716 paths on one page): 5-6 s and 1.4 GB RSS per page with a
 * 384 MB heap, which fails at the historical 192 MB. Kept at 2× heap, ~3× time.
 * Embedded rasters above 8 MP stay skipped (a 12-20 MP scan needs 2.7 GB): the
 * thumbnail keeps what the page draws around them and reports them
 * (`droppedImages`, TI-715). Such a thumbnail, like a blank one, is no picture
 * of the page to exclude it on: it is still sent, and the page stays « À vérifier ».
 */
export function takeoffPageTriageRenderLimits(pageCount: number): PdfRenderLimits {
  return {
    maxInputBytes: 50 * 1024 * 1024,
    maxPages: TAKEOFF_PAGE_TRIAGE_MAX_PAGES,
    timeoutMs: Math.min(120_000, 20_000 + 10_000 * Math.max(1, pageCount)),
    maxHeapMb: 768,
    maxEmbeddedImagePixels: 8_000_000,
  };
}

export const TAKEOFF_PAGE_TRIAGE_THUMBNAIL = { maxEdgePx: 1200, jpegQualities: [75, 60, 45], maxBytes: 1_500_000 } as const;
export const TAKEOFF_PAGE_TRIAGE_TEXT = {
  maxTextCharsPerPage: 12_000,
  maxTextItemsPerPage: 200_000,
  // The lower-right corner of the displayed page, after CropBox and rotation, includes conventional title blocks.
  textRegion: { x0: 0.8, y0: 0.8, x1: 1, y1: 1, maxChars: 2_000 },
} as const;

type SheetDocument = {
  owner: ChatGptOwner;
  projectId: string;
  sourceVersion: string;
  fileName: string;
  bytes: Uint8Array;
  expectedPageCount?: number | null;
};

type Sheet = LocalSheetSuggestion & { page: number };
type Reading = Awaited<ReturnType<typeof renderPdfPages>>;

// Process-local only. A deployment (including a change of PDF engine) starts empty.
// Each entry holds at most 60 small labels or counters, never a PDF, title or thumbnail.
export function sheetCache<T>() {
  const values = new Map<string, T>();
  return {
    get(key: string) {
      const value = values.get(key);
      if (value !== undefined) {
        values.delete(key);
        values.set(key, value);
      }
      return value;
    },
    set(key: string, value: T) {
      values.delete(key);
      if (values.size >= 128) values.delete(values.keys().next().value!);
      values.set(key, value);
    },
  };
}

const labels = sheetCache<Sheet[]>();

export function sheetDocumentKey(input: SheetDocument) {
  // sourceVersion identifies a storage record, not necessarily its bytes.
  return createHash("sha256").update(JSON.stringify([
    "sheet-text-v1", TAKEOFF_PAGE_TRIAGE_TEXT, input.owner.tenantId, input.owner.userId,
    input.projectId, input.sourceVersion, input.fileName,
  ])).update(input.bytes).digest("hex");
}

export function classifySheetReading(key: string, fileName: string, reading: Reading, pageCount: number) {
  const byPage = new Map(reading.pages.map((page) => [page.page, page]));
  const sheets = Array.from({ length: pageCount }, (_, index) => {
    const page = byPage.get(index + 1);
    return {
      page: index + 1,
      ...classifyLocalSheet({
        fileName, pageCount, titleBlock: page?.regionText, text: page?.text,
        incomplete: !page || page.failed || page.textTruncated,
      }),
    };
  });
  if (reading.status === "complete" && !reading.timedOut && byPage.size === pageCount && reading.pages.every((page) => !page.failed)) {
    labels.set(key, sheets);
  }
  return sheets;
}

/** Explicit, read-only preview. Never start the drawing pass, OCR or a provider. */
export async function readLocalSheets(input: SheetDocument) {
  const limits = takeoffPageTriageRenderLimits(input.expectedPageCount ?? TAKEOFF_PAGE_TRIAGE_MAX_PAGES);
  if (input.bytes.length > limits.maxInputBytes || (input.expectedPageCount ?? 0) > limits.maxPages) {
    return { sheets: [], cached: false, error: "Classement limité aux PDF de 60 pages et 50 Mio au maximum." };
  }
  const key = sheetDocumentKey(input);
  const known = labels.get(key);
  if (known && (input.expectedPageCount == null || known.length === input.expectedPageCount)) {
    return { sheets: structuredClone(known), cached: true, error: null };
  }
  const reading = await renderPdfPages(input.bytes, {
    pages: Array.from({ length: limits.maxPages }, (_, index) => index + 1),
    ...TAKEOFF_PAGE_TRIAGE_TEXT, textItemOverflow: "truncate", limits, maxDocumentPages: limits.maxPages,
  });
  const count = reading.pageCount;
  if (!count || count > limits.maxPages || (input.expectedPageCount != null && count !== input.expectedPageCount)) {
    return { sheets: [], cached: false, error: count && count > limits.maxPages
      ? "Classement limité à 60 pages." : "Nombre de pages à vérifier. La sélection manuelle reste disponible." };
  }
  return { sheets: structuredClone(classifySheetReading(key, input.fileName, reading, count)), cached: false, error: null };
}
