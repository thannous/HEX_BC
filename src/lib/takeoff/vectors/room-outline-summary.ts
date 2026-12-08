import Drawing, { type Point2D } from "dxf-writer";
import { difference } from "polyclip-ts";

import { QUANTITY_ENTRY_NOTE_MAX } from "@/lib/takeoff/quantity-entry";
import { polygonPoints } from "@/lib/takeoff/rules/rooms";
import { toUnitToken } from "@/lib/takeoff/units";
import { ringArea } from "@/lib/takeoff/vectors/geometry";
import { roundAreaM2 } from "@/lib/takeoff/vectors/room-outlines";

export const UNTAGGED_FINISH_KEY = "";
export const UNTAGGED_FINISH_LABEL = "Sans repère";

const AREA_FORMAT = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 3 });
const GROUP_DXF_COLORS = [3, 5, 6, 4, 2, 30, 1] as const;

export type RoomOutlineSummaryItem = {
  itemId: string;
  designation: string;
  finishTag: string | null;
  /** Net area when surface deductions exist, otherwise gross room area (m²). */
  areaM2: number;
  grossAreaM2?: number;
  deductedAreaM2?: number;
  pageNumber: number;
  sheetName: string;
  sheetRevision?: string | null;
  /** Closed outer polygon in metres from top-left of the sheet (flat [x0, y0, ...]). */
  polygonM?: readonly number[] | null;
  /** Optional geometry holes in metres from top-left of the sheet. */
  holesM?: readonly (readonly number[])[] | null;
  /** Optional saved manual deduction zones in metres from top-left of the sheet. */
  deductionsM?: readonly (readonly number[])[] | null;
  /** Whether this saved room can be edited or removed via `/room-outlines`. */
  canEdit?: boolean;
  /** Exact `takeoff_items.updated_at` timestamp for optimistic concurrency on `update`/`remove`. */
  updatedAt?: string | null;
  /** Saved note metadata for prefilling the room edit form. */
  note?: string | null;
  /** Whether saved surface deductions currently prevent contour replacement. */
  hasDeductions?: boolean;
};

export type RoomOutlineSummaryGroup = {
  /** Normalized grouping key: trimmed uppercase finish tag, or "" for untagged rooms. */
  key: string;
  /** Display label: canonical finish tag, or "Sans repère". */
  label: string;
  /** Trimmed finish tag, or null when untagged. */
  finishTag: string | null;
  roomCount: number;
  totalAreaM2: number;
  rooms: readonly RoomOutlineSummaryItem[];
};

export type RoomOutlineSummary = {
  groups: readonly RoomOutlineSummaryGroup[];
  roomCount: number;
  totalAreaM2: number;
};

export function isSquareMetreUnit(unit: string | null | undefined): boolean {
  if (unit === null || unit === undefined) return true;
  const trimmed = unit.trim();
  if (trimmed === "") return true;
  return toUnitToken(trimmed) === "m2";
}

export function normalizeFinishTag(raw: string | null | undefined): {
  key: string;
  label: string;
  finishTag: string | null;
} {
  const trimmed = raw?.trim().replace(/\s+/g, " ") ?? "";
  if (!trimmed) {
    return { key: UNTAGGED_FINISH_KEY, label: UNTAGGED_FINISH_LABEL, finishTag: null };
  }
  return {
    key: trimmed.toLocaleUpperCase("fr"),
    label: trimmed,
    finishTag: trimmed,
  };
}

function formatAreaValue(value: number): string {
  return AREA_FORMAT.format(roundAreaM2(value));
}

function formatRoomCount(count: number): string {
  return `${count} ${count > 1 ? "pièces" : "pièce"}`;
}

function sumAreasExactM2(areas: readonly number[]): number {
  let thousandths = 0;
  for (const area of areas) {
    thousandths += Math.round(area * 1000);
  }
  return roundAreaM2(thousandths / 1000);
}

/**
 * Groups measured room surfaces by normalized `finish_tag`, keeping an explicit
 * « Sans repère » bucket last when `finish_tag` is null or empty.
 */
export function buildRoomOutlineSummary(rooms: readonly RoomOutlineSummaryItem[]): RoomOutlineSummary {
  const buckets = new Map<
    string,
    { label: string; finishTag: string | null; rooms: RoomOutlineSummaryItem[] }
  >();

  for (const room of rooms) {
    if (!Number.isFinite(room.areaM2)) continue;
    const areaM2 = roundAreaM2(room.areaM2);
    if (areaM2 <= 0) continue;
    const normalized = normalizeFinishTag(room.finishTag);
    const existing = buckets.get(normalized.key);
    const entry: RoomOutlineSummaryItem = {
      ...room,
      designation: room.designation.trim() || "Surface mesurée",
      finishTag: normalized.finishTag,
      areaM2,
    };
    if (existing) {
      existing.rooms.push(entry);
    } else {
      buckets.set(normalized.key, {
        label: normalized.label,
        finishTag: normalized.finishTag,
        rooms: [entry],
      });
    }
  }

  const groups: RoomOutlineSummaryGroup[] = [...buckets.entries()]
    .map(([key, bucket]) => {
      bucket.rooms.sort(
        (left, right) =>
          left.pageNumber - right.pageNumber ||
          left.designation.localeCompare(right.designation, "fr", { numeric: true }) ||
          left.itemId.localeCompare(right.itemId),
      );
      return {
        key,
        label: bucket.label,
        finishTag: bucket.finishTag,
        roomCount: bucket.rooms.length,
        totalAreaM2: sumAreasExactM2(bucket.rooms.map((room) => room.areaM2)),
        rooms: bucket.rooms,
      };
    })
    .sort((left, right) => {
      if (left.key === UNTAGGED_FINISH_KEY && right.key !== UNTAGGED_FINISH_KEY) return 1;
      if (right.key === UNTAGGED_FINISH_KEY && left.key !== UNTAGGED_FINISH_KEY) return -1;
      return left.label.localeCompare(right.label, "fr", { numeric: true });
    });

  const allRooms = groups.flatMap((group) => group.rooms);
  return {
    groups,
    roomCount: allRooms.length,
    totalAreaM2: sumAreasExactM2(allRooms.map((room) => room.areaM2)),
  };
}

function sheetReferenceOf(rooms: readonly RoomOutlineSummaryItem[], explicitSheetLabel?: string): string {
  if (explicitSheetLabel?.trim()) return explicitSheetLabel.trim();
  const refs = new Set<string>();
  for (const room of rooms) {
    const rev = room.sheetRevision?.trim() ? `ind. ${room.sheetRevision.trim()}, ` : "";
    refs.add(`${room.sheetName} (${rev}p. ${room.pageNumber})`);
  }
  return [...refs].join(" ; ");
}

function codePointLength(value: string): number {
  return [...value].length;
}

function sliceCodePoints(value: string, max: number): string {
  return [...value].slice(0, max).join("");
}

/**
 * Formats a concise French geometric proof string listing retained rooms,
 * their individual areas, the sheet reference and the grouped total, bounded to
 * `maxCodePoints` (defaults to `QUANTITY_ENTRY_NOTE_MAX` = 500).
 */
export function formatRoomOutlineProof(
  input:
    | { group: RoomOutlineSummaryGroup; sheetLabel?: string }
    | { summary: RoomOutlineSummary; sheetLabel?: string },
  maxCodePoints = QUANTITY_ENTRY_NOTE_MAX,
): string {
  const isGroup = "group" in input;
  const rooms = isGroup ? input.group.rooms : input.summary.groups.flatMap((group) => group.rooms);
  const totalAreaM2 = isGroup ? input.group.totalAreaM2 : input.summary.totalAreaM2;
  const roomCount = isGroup ? input.group.roomCount : input.summary.roomCount;

  const heading = isGroup
    ? input.group.finishTag
      ? `Repère ${input.group.finishTag}`
      : "Pièces sans repère"
    : "Total pièces mesurées";
  const sheetRef = sheetReferenceOf(rooms, input.sheetLabel);
  const prefix = `${heading} (${formatRoomCount(roomCount)} · ${formatAreaValue(totalAreaM2)} m²)${
    sheetRef ? ` — ${sheetRef}` : ""
  }`;

  if (rooms.length === 0) {
    const plain = `${prefix}.`;
    return codePointLength(plain) <= maxCodePoints ? plain : sliceCodePoints(plain, maxCodePoints);
  }

  const parts = rooms.map((room) => {
    const tagPart = !isGroup && room.finishTag ? ` [${room.finishTag}]` : "";
    return `${room.designation}${tagPart} (${formatAreaValue(room.areaM2)} m²)`;
  });

  const full = `${prefix} : ${parts.join(", ")}.`;
  if (codePointLength(full) <= maxCodePoints) return full;

  const kept: string[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const remaining = parts.length - (index + 1);
    const suffix = remaining > 0 ? `, … (+${remaining} ${remaining > 1 ? "autres pièces" : "autre pièce"}).` : ".";
    const candidate = `${prefix} : ${[...kept, parts[index]].join(", ")}${suffix}`;
    if (codePointLength(candidate) > maxCodePoints) break;
    kept.push(parts[index]!);
  }

  if (kept.length > 0) {
    const remaining = parts.length - kept.length;
    const suffix = remaining > 0 ? `, … (+${remaining} ${remaining > 1 ? "autres pièces" : "autre pièce"}).` : ".";
    const truncated = `${prefix} : ${kept.join(", ")}${suffix}`;
    if (codePointLength(truncated) <= maxCodePoints) return truncated;
  }

  const fallback = `${prefix}.`;
  return codePointLength(fallback) <= maxCodePoints ? fallback : sliceCodePoints(fallback, maxCodePoints);
}

/**
 * Neutralizes spreadsheet formula triggers (even after leading whitespace) and
 * quotes RFC4180 cells containing `;`, `"`, or line breaks.
 */
export function roomOutlineCsvCell(value: string): string {
  const cleaned = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "");
  const safe = /^[\s]*[=+\-@\t\r]/.test(cleaned) ? `'${cleaned}` : cleaned;
  return /[";\r\n]/.test(safe) ? `"${safe.replaceAll("\"", "\"\"")}"` : safe;
}

function formatCsvArea(value: number): string {
  const rounded = roundAreaM2(value);
  const fixed3 = rounded.toFixed(3);
  const text = fixed3.endsWith("0") ? rounded.toFixed(2) : fixed3;
  return text.replace(".", ",");
}

/**
 * Builds a French Excel-friendly CSV (UTF-8 BOM, CRLF, `;` separator, decimal comma)
 * grouped by `finish_tag` with per-group subtotals and a grand total row.
 */
export function roomOutlineSummaryCsv(summary: RoomOutlineSummary): string {
  const lines = ["Repère de finition;Désignation;Feuille;Page;Surface (m²)"];
  for (const group of summary.groups) {
    for (const room of group.rooms) {
      lines.push(
        [
          roomOutlineCsvCell(group.label),
          roomOutlineCsvCell(room.designation),
          roomOutlineCsvCell(room.sheetName),
          String(room.pageNumber),
          formatCsvArea(room.areaM2),
        ].join(";"),
      );
    }
    lines.push(
      [
        roomOutlineCsvCell(group.label),
        roomOutlineCsvCell(`Sous-total ${group.label} (${formatRoomCount(group.roomCount)})`),
        "",
        "",
        formatCsvArea(group.totalAreaM2),
      ].join(";"),
    );
  }
  lines.push(
    [
      "Total",
      roomOutlineCsvCell(formatRoomCount(summary.roomCount)),
      "",
      "",
      formatCsvArea(summary.totalAreaM2),
    ].join(";"),
  );
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

function safeFileSlug(value: string): string {
  return (
    value
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .replace(/[^A-Za-z0-9._-]+/g, "-")
      .replace(/^[.-]+|[.-]+$/g, "")
      .slice(0, 80) || "Plan"
  );
}

/** Strips line breaks and control characters so text cannot inject DXF group codes. */
export function sanitizeDxfText(value: string, maxLength = 180): string {
  return value
    .replace(/[\r\n\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength);
}

function safeDxfLayerSuffix(value: string): string {
  return (
    value
      .normalize("NFKD")
      .replace(/\p{M}/gu, "")
      .replace(/[^A-Za-z0-9_-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48) || "SANS-REPERE"
  );
}

export function roomOutlineExportFilename(
  sheetName: string | null | undefined,
  revision: string | null | undefined,
  pageNumber: number,
  extension: "csv" | "dxf",
): string {
  const base = safeFileSlug((sheetName ?? "Plan").replace(/\.[^.]+$/, ""));
  const rev = revision?.trim() ? `-ind-${safeFileSlug(revision)}` : "";
  return `${base}${rev}-p${pageNumber}-pieces.${extension}`;
}

function roundCoord(value: number): number {
  return Math.round(value * 1e6) / 1e6;
}

function ringCentroidAndHeight(vertices: readonly Point2D[]): { x: number; y: number; textHeight: number } {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let signedArea2 = 0;
  let cxSum = 0;
  let cySum = 0;
  for (let i = 0; i < vertices.length; i += 1) {
    const [x0, y0] = vertices[i]!;
    const [x1, y1] = vertices[(i + 1) % vertices.length]!;
    if (x0 < minX) minX = x0;
    if (y0 < minY) minY = y0;
    if (x0 > maxX) maxX = x0;
    if (y0 > maxY) maxY = y0;
    const cross = x0 * y1 - x1 * y0;
    signedArea2 += cross;
    cxSum += (x0 + x1) * cross;
    cySum += (y0 + y1) * cross;
  }
  const width = Math.max(0, maxX - minX);
  const height = Math.max(0, maxY - minY);
  const textHeight = Math.round(Math.max(0.15, Math.min(0.5, Math.min(width, height) * 0.12)) * 1000) / 1000;
  const fallbackX = (minX + maxX) / 2;
  const fallbackY = (minY + maxY) / 2;
  if (Math.abs(signedArea2) < 1e-9) {
    return { x: roundCoord(fallbackX), y: roundCoord(fallbackY), textHeight };
  }
  const cx = cxSum / (3 * signedArea2);
  const cy = cySum / (3 * signedArea2);
  const inBounds = cx >= minX && cx <= maxX && cy >= minY && cy <= maxY;
  return {
    x: roundCoord(inBounds ? cx : fallbackX),
    y: roundCoord(inBounds ? cy : fallbackY),
    textHeight,
  };
}

function parseSheetRing(flat: readonly number[] | null | undefined): [number, number][] | null {
  if (!flat || flat.length < 6) return null;
  const pts = polygonPoints(flat);
  if (pts.length < 3) return null;
  const ring: [number, number][] = [];
  for (const [x, y] of pts) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    ring.push([x, y]);
  }
  return ringArea(ring.flat(), 0, ring.length) > 0 ? ring : null;
}

function toDxfVertices(ring: readonly [number, number][], pageHeightM: number): Point2D[] | null {
  const vertices: Point2D[] = [];
  for (const [x, y] of ring) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    vertices.push([roundCoord(x), roundCoord(pageHeightM - y)]);
  }
  if (
    vertices.length > 1 &&
    vertices[0]![0] === vertices.at(-1)![0] &&
    vertices[0]![1] === vertices.at(-1)![1]
  ) {
    vertices.pop();
  }
  return vertices.length >= 3 ? vertices : null;
}

type ExportedRoomPart = { outer: Point2D[]; holes: Point2D[][]; area: number };

function roomExportParts(room: RoomOutlineSummaryItem, pageHeightM: number): ExportedRoomPart[] {
  const outerRing = parseSheetRing(room.polygonM);
  if (!outerRing) return [];
  const holeRings = (room.holesM ?? [])
    .map((hole) => parseSheetRing(hole))
    .filter((ring): ring is [number, number][] => ring !== null);
  const deductionRings = (room.deductionsM ?? [])
    .map((zone) => parseSheetRing(zone))
    .filter((ring): ring is [number, number][] => ring !== null);

  const rawPolygons: [number, number][][][] = deductionRings.length > 0
    ? difference([outerRing, ...holeRings], ...deductionRings.map((ring) => [ring]))
    : [[outerRing, ...holeRings]];

  const parts: ExportedRoomPart[] = [];
  for (const polygon of rawPolygons) {
    const [rawOuter, ...rawHoles] = polygon;
    if (!rawOuter) continue;
    const outer = toDxfVertices(rawOuter, pageHeightM);
    if (!outer) continue;
    const holes = rawHoles
      .map((hole) => toDxfVertices(hole, pageHeightM))
      .filter((ring): ring is Point2D[] => ring !== null);
    const outerArea = ringArea(outer.flat(), 0, outer.length);
    const holesArea = holes.reduce((sum, hole) => sum + ringArea(hole.flat(), 0, hole.length), 0);
    const netArea = Math.max(0, outerArea - holesArea);
    if (netArea <= 0) continue;
    parts.push({ outer, holes, area: netArea });
  }
  return parts;
}

/**
 * Exports measured room outlines grouped by `finish_tag` as an ASCII DXF in metres
 * (origin bottom-left of the sheet): closed `LWPOLYLINE` per room on a finish-tag layer
 * (clipped by any saved surface deductions so geometry agrees with net m²)
 * plus a `TEXT` label with room designation and area in m².
 */
export function exportRoomOutlinesDxf(
  summary: RoomOutlineSummary,
  sheet: {
    pageHeightM: number;
    sheetName: string | null | undefined;
    pageNumber: number;
    revision?: string | null;
  },
): { text: string; filename: string; entities: number; missing: number } {
  if (!Number.isFinite(sheet.pageHeightM) || sheet.pageHeightM <= 0) {
    throw new Error("Vérifiez l’échelle de la feuille avant d’exporter les pièces en DXF.");
  }

  const drawing = new Drawing();
  drawing.setUnits("Meters").header("MEASUREMENT", [[70, 1]]);

  const usedLayers = new Set<string>();
  const allocateLayer = (prefix: string, suffix: string, color: number): string => {
    const base = `${prefix}-${safeDxfLayerSuffix(suffix)}`;
    let candidate = base;
    for (let index = 2; usedLayers.has(candidate.toUpperCase()); index += 1) {
      candidate = `${base}-${index}`;
    }
    usedLayers.add(candidate.toUpperCase());
    drawing.addLayer(candidate, color, "CONTINUOUS");
    return candidate;
  };

  let entities = 0;
  let missing = 0;

  summary.groups.forEach((group, groupIndex) => {
    const color = GROUP_DXF_COLORS[groupIndex % GROUP_DXF_COLORS.length]!;
    let layerName: string | null = null;
    let holeLayerName: string | null = null;

    for (const room of group.rooms) {
      const parts = roomExportParts(room, sheet.pageHeightM);
      if (parts.length === 0) {
        missing += 1;
        continue;
      }
      if (!layerName) {
        layerName = allocateLayer("PIECES", group.finishTag ?? "SANS-REPERE", color);
      }

      let labelTarget = parts[0]!;
      for (const part of parts) {
        if (part.area > labelTarget.area) labelTarget = part;
        drawing.setActiveLayer(layerName);
        drawing.drawPolyline(part.outer, true);
        entities += 1;

        for (const holeVertices of part.holes) {
          if (!holeLayerName) {
            holeLayerName = allocateLayer("VIDES", group.finishTag ?? "SANS-REPERE", 1);
          }
          drawing.setActiveLayer(holeLayerName);
          drawing.drawPolyline(holeVertices, true);
          entities += 1;
        }
      }

      const labelText = sanitizeDxfText(`${room.designation} (${formatAreaValue(room.areaM2)} m²)`);
      if (labelText) {
        drawing.setActiveLayer(layerName);
        const anchor = ringCentroidAndHeight(labelTarget.outer);
        drawing.drawText(anchor.x, anchor.y, anchor.textHeight, 0, labelText);
        entities += 1;
      }
    }
  });

  if (entities === 0) {
    throw new Error("Aucun contour de pièce exportable sur cette feuille.");
  }

  return {
    text: drawing.toDxfString(),
    filename: roomOutlineExportFilename(sheet.sheetName, sheet.revision, sheet.pageNumber, "dxf"),
    entities,
    missing,
  };
}
