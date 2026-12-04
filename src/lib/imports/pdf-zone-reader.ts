import type { PDFPageProxy } from "pdfjs-dist";
import type { TextItem } from "pdfjs-dist/types/src/display/api";

import { foldWords } from "@/lib/text/fold";

import { readDpgfZoneTable, type DpgfZoneUncertainty, type PdfZoneTableKind, type ZoneToken } from "./pdf-zone-reader-layout";
import { supplierPdfColumn } from "./supplier-pdf-columns";

/** Fraction of the natural PDF.js viewport, measured from its top left after the page rotation. */
export type DpgfPdfZone = { x: number; y: number; width: number; height: number };
export type DpgfZoneReadResult = {
  method: "text" | "ocr";
  headers: string[];
  rows: string[][];
  uncertainCells?: DpgfZoneUncertainty[];
};

export type { DpgfZoneUncertainty } from "./pdf-zone-reader-layout";

type ZoneReadErrorCode = "INVALID_REGION" | "UNREADABLE" | "TOO_LARGE" | "OCR_UNAVAILABLE";
export class DpgfZoneReadError extends Error {
  constructor(public readonly code: ZoneReadErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "DpgfZoneReadError";
  }
}

const TEXT_ITEM_LIMIT = 25_000;
type Viewport = ReturnType<PDFPageProxy["getViewport"]>;
type Region = { left: number; top: number; right: number; bottom: number };

function selectedRegion(viewport: Viewport, zone: DpgfPdfZone): Region {
  const { x, y, width, height } = zone;
  if (![x, y, width, height, viewport.width, viewport.height].every(Number.isFinite) ||
    x < 0 || y < 0 || width <= 0 || height <= 0 || x + width > 1.000001 || y + height > 1.000001 ||
    !(viewport.width > 0) || !(viewport.height > 0)) {
    throw new DpgfZoneReadError("INVALID_REGION", "Sélectionnez une zone dans la page du PDF.");
  }
  return { left: x * viewport.width, top: y * viewport.height,
    right: Math.min(1, x + width) * viewport.width, bottom: Math.min(1, y + height) * viewport.height };
}

function positionedToken(item: TextItem, viewport: Viewport, region: Region): ZoneToken | null {
  const [a, b, c, d, e, f] = viewport.transform;
  const [p, q, r, s, u, v] = item.transform;
  const x = a * u + c * v + e;
  const y = b * u + d * v + f;
  const h = Math.hypot(a * r + c * s, b * r + d * s);
  const w = Math.abs(item.width) * Math.hypot(a, b);
  const ang = Math.atan2(b * p + d * q, a * p + c * q) * 180 / Math.PI;
  const midX = x + w / 2;
  const midY = y - h / 2;
  if (!item.str.trim() || !(h > 0) || !(w > 0) || ![x, y, h, w, ang].every(Number.isFinite) ||
    midX < region.left || midX >= region.right || midY < region.top || midY >= region.bottom) return null;
  const clipped = x < region.left - 0.25 || x + w > region.right + 0.25 || y - h < region.top || y > region.bottom;
  return { str: item.str, x, y, h, w, ang, clipped };
}

async function readNativeTokens(page: PDFPageProxy, viewport: Viewport, region: Region, signal?: AbortSignal) {
  const reader = page.streamTextContent().getReader();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  signal?.addEventListener("abort", cancel, { once: true });
  const tokens: ZoneToken[] = [];
  let count = 0;
  try {
    for (;;) {
      signal?.throwIfAborted();
      const { value, done } = await reader.read();
      if (done) break;
      count += value.items.length;
      if (count > TEXT_ITEM_LIMIT) {
        cancel();
        throw new DpgfZoneReadError("TOO_LARGE", "Le calque texte de cette page contient trop d’éléments.");
      }
      for (const item of value.items) {
        if (!("str" in item)) continue;
        const token = positionedToken(item, viewport, region);
        if (token) tokens.push(token);
      }
    }
    signal?.throwIfAborted();
    return tokens;
  } finally {
    signal?.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}

type ZoneTable = NonNullable<ReturnType<typeof readDpgfZoneTable>>;

function supplierPriceRows(table: ZoneTable) {
  const columns = table.headers.map(supplierPdfColumn);
  const designation = columns.indexOf("designation");
  const reference = columns.indexOf("reference");
  const price = columns.indexOf("price");
  const rows = table.rows.flatMap((cells, index) => {
    const name = foldWords(cells[designation] ?? "");
    return name ? [{ index, key: JSON.stringify([name, foldWords(cells[reference] ?? "")]), amount: cells[price] ?? "" }] : [];
  });
  return { price, rows };
}

function fillSupplierPrices(native: ZoneTable, recognized: ZoneTable): ZoneTable | null {
  const text = supplierPriceRows(native);
  const image = supplierPriceRows(recognized);
  if (text.price < 0 || image.price < 0) return null;

  // Match only unique descriptions and references. In particular, a wrapped or duplicated line may shift the row order.
  const seen = new Set<string>();
  const ambiguous = new Set<string>();
  for (const { key } of text.rows) {
    if (seen.has(key)) ambiguous.add(key);
    seen.add(key);
  }
  const byKey = new Map<string, (typeof image.rows)[number]>();
  for (const row of image.rows) {
    if (byKey.has(row.key)) ambiguous.add(row.key);
    byKey.set(row.key, row);
  }

  const filled = new Map<number, (typeof image.rows)[number]>();
  for (const row of text.rows) {
    const match = byKey.get(row.key);
    if (!row.amount && !ambiguous.has(row.key) && match?.amount) filled.set(row.index, match);
  }
  if (!filled.size) return null;

  const rows = native.rows.map((row, index) => {
    const match = filled.get(index);
    return match ? row.map((cell, column) => column === text.price ? match.amount : cell) : row;
  });
  const uncertainCells = native.uncertainCells?.filter(({ row, column }) => column !== text.price || !filled.has(row)) ?? [];
  const filledByImageRow = new Map([...filled].map(([row, match]) => [match.index, row]));
  for (const warning of recognized.uncertainCells ?? []) {
    const row = filledByImageRow.get(warning.row);
    if (row !== undefined && warning.column === image.price) uncertainCells.push({ ...warning, row, column: text.price });
  }
  return { headers: native.headers, rows, ...(uncertainCells.length ? { uncertainCells } : {}) };
}

export async function readDpgfZone(page: PDFPageProxy, zone: DpgfPdfZone, signal?: AbortSignal, kind?: PdfZoneTableKind): Promise<DpgfZoneReadResult> {
  signal?.throwIfAborted();
  const viewport = page.getViewport({ scale: 1 });
  const region = selectedRegion(viewport, zone);
  const native = readDpgfZoneTable(await readNativeTokens(page, viewport, region, signal), region, kind);
  if (native && (kind !== "supplier-prices" || supplierPriceRows(native).rows.every(({ amount }) => amount))) {
    return { method: "text", ...native };
  }

  const { readDpgfZoneImage, ZoneRasterTooLargeError } = await import("./pdf-zone-reader-ocr");
  const scanned = await readDpgfZoneImage(page, region, signal).catch((error: unknown) => {
    signal?.throwIfAborted();
    if (native) return null;
    if (error instanceof ZoneRasterTooLargeError) {
      throw new DpgfZoneReadError("TOO_LARGE", "Cadrez une zone plus petite pour la lecture d’image.");
    }
    throw new DpgfZoneReadError("OCR_UNAVAILABLE", "Le lecteur OCR local n’a pas pu lire cette zone.", { cause: error });
  });
  const recognized = scanned && readDpgfZoneTable(scanned.tokens, { left: 0, right: scanned.width }, kind);
  if (recognized) {
    const result = native ? fillSupplierPrices(native, recognized) : recognized;
    if (result) return { method: "ocr", ...result };
  }
  if (native) return { method: "text", ...native };
  throw new DpgfZoneReadError("UNREADABLE", "Le tableau est illisible. Cadrez l’en-tête et les lignes du tableau sur la même page.");
}
