import type { SurfaceDeductionReport } from "@/lib/takeoff/surface-deduction-contracts";
import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";
import {
  buildRoomOutlineSummary,
  type RoomOutlineSummary,
  type RoomOutlineSummaryItem,
} from "@/lib/takeoff/vectors/room-outline-summary";
import { ROOM_OUTLINE_GROUP_ID, type ExistingRoomSurface } from "@/lib/takeoff/vectors/room-outlines";
import { formatDenominator } from "@/lib/takeoff/vectors/scale";
import { polygonPoints } from "@/lib/takeoff/rules/rooms";

import type {
  EditableSavedRoom,
  RemovedRoomOutline,
  SavedRoomOutline,
  UpdatedRoomOutline,
  useRoomOutlineEditor,
} from "./useRoomOutlineEditor";
import type { ShownRoomSheet, ShownRoomSurfaceSummary } from "./useRoomOutlineTools";

type VectorReadingPage = TakeoffVectorReadingResponse["pages"][number];
type VectorItem = VectorReadingPage["items"][number];
export type ViewerSurfaceLabel = { id: string; designation: string; is_excluded?: boolean };

export function isExcludedVectorSurface(
  item: VectorItem,
  surfaceLabelsById: ReadonlyMap<string, ViewerSurfaceLabel>,
  savedRoomLabels: ReadonlyMap<string, string>,
  removedRoomIds?: ReadonlySet<string>,
): boolean {
  if (removedRoomIds?.has(item.takeoff_item_id)) return true;
  const isRoomOutlineProposal =
    item.geometry.kind === "surface"
    && Array.isArray(item.geometry.groups)
    && item.geometry.groups.includes(ROOM_OUTLINE_GROUP_ID);
  if (!isRoomOutlineProposal) return false;
  if (surfaceLabelsById.get(item.takeoff_item_id)?.is_excluded) return true;
  return !item.dxf_label && !item.room_outline && !savedRoomLabels.has(item.takeoff_item_id);
}

export function buildExistingRoomSurfaces(
  surfaces: readonly VectorItem[],
  savedRoomLabels: ReadonlyMap<string, string>,
  surfaceLabels: readonly ViewerSurfaceLabel[],
  removedRoomIds?: ReadonlySet<string>,
): ExistingRoomSurface[] {
  const labelMap = new Map(surfaceLabels.map((line) => [line.id, line]));
  return surfaces.flatMap((item) => {
    if (isExcludedVectorSurface(item, labelMap, savedRoomLabels, removedRoomIds)) return [];
    if (!item.geometry.area_m2 || !item.geometry.polygon_m) return [];
    const label = savedRoomLabels.get(item.takeoff_item_id)
      ?? labelMap.get(item.takeoff_item_id)?.designation
      ?? item.dxf_label
      ?? "Surface mesurée";
    return [{ itemId: item.takeoff_item_id, designation: label, geometry: item.geometry }];
  });
}

export function appendSavedRoomToReading(
  current: TakeoffVectorReadingResponse | null,
  saved: SavedRoomOutline,
): TakeoffVectorReadingResponse | null {
  if (!current) return current;
  return {
    ...current,
    pages: current.pages.map((entry) =>
      entry.id !== saved.pageId || entry.items.some((item) => item.takeoff_item_id === saved.itemId)
        ? entry
        : {
            ...entry,
            items: [
              ...entry.items,
              {
                takeoff_item_id: saved.itemId,
                geometry: saved.geometry,
                dxf_label: saved.designation,
                ...(saved.finishTag ? { finish_tag: saved.finishTag } : {}),
                can_deduct_surface: true as const,
                surface_scale_usable: true,
              },
            ],
          },
    ),
  };
}

export function applyUpdatedRoomToReading(
  current: TakeoffVectorReadingResponse | null,
  updated: UpdatedRoomOutline,
): TakeoffVectorReadingResponse | null {
  if (!current) return current;
  return {
    ...current,
    pages: current.pages.map((entry) =>
      entry.id !== updated.pageId
        ? entry
        : {
            ...entry,
            items: entry.items.map((item) => {
              if (item.takeoff_item_id !== updated.itemId) return item;
              const next: VectorItem = {
                ...item,
                geometry: updated.geometry,
                dxf_label: updated.designation,
                room_outline: { updated_at: updated.updatedAt, note: updated.note },
                ...(item.surface_deductions && item.surface_deductions.zones.length === 0
                  ? {
                      surface_deductions: {
                        ...item.surface_deductions,
                        gross_m2: updated.areaM2,
                        net_m2: updated.areaM2,
                        deducted_m2: 0,
                      },
                    }
                  : {}),
              };
              if (updated.finishTag) {
                next.finish_tag = updated.finishTag;
              } else {
                delete next.finish_tag;
              }
              return next;
            }),
          },
    ),
  };
}

export function applyRemovedRoomToReading(
  current: TakeoffVectorReadingResponse | null,
  removed: RemovedRoomOutline,
): TakeoffVectorReadingResponse | null {
  if (!current) return current;
  return {
    ...current,
    pages: current.pages.map((entry) =>
      entry.id !== removed.pageId
        ? entry
        : {
            ...entry,
            items: entry.items.filter((item) => item.takeoff_item_id !== removed.itemId),
          },
    ),
  };
}

export function buildRoomSheetSurfaces(
  surfaces: readonly VectorItem[],
  savedRoomLabels: ReadonlyMap<string, string>,
  surfaceLabels: readonly ViewerSurfaceLabel[],
  removedRoomIds?: ReadonlySet<string>,
): ShownRoomSurfaceSummary[] {
  const labelMap = new Map(surfaceLabels.map((line) => [line.id, line]));
  return surfaces.flatMap((item) => {
    if (isExcludedVectorSurface(item, labelMap, savedRoomLabels, removedRoomIds)) return [];
    const area = item.geometry.area_m2;
    if (!area) return [];
    const polygon = item.geometry.polygon_m;
    let bounds: readonly [number, number, number, number] | null = null;
    if (polygon && polygon.length >= 6) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (let i = 0; i + 1 < polygon.length; i += 2) {
        const x = polygon[i]!, y = polygon[i + 1]!;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
      const round = (v: number) => Math.round(v * 100) / 100;
      bounds = [round(minX), round(minY), round(maxX), round(maxY)];
    }
    const label = savedRoomLabels.get(item.takeoff_item_id)
      ?? labelMap.get(item.takeoff_item_id)?.designation
      ?? item.dxf_label
      ?? "Surface mesurée";
    return [{ id: item.takeoff_item_id, designation: label, surface_m2: area, bounds_m: bounds }];
  });
}

export function buildPageRoomSummary({
  page,
  surfaces,
  surfaceLabels,
  savedRoomLabels,
  savedRoomFinishTags,
  removedRoomIds,
  newReports,
  sourceName,
  canEditSheet = false,
}: {
  page: VectorReadingPage | null;
  surfaces: readonly VectorItem[];
  surfaceLabels: readonly ViewerSurfaceLabel[];
  savedRoomLabels: ReadonlyMap<string, string>;
  savedRoomFinishTags: ReadonlyMap<string, string | null>;
  removedRoomIds?: ReadonlySet<string>;
  newReports: ReadonlyMap<string, SurfaceDeductionReport>;
  sourceName?: string | null;
  canEditSheet?: boolean;
}): RoomOutlineSummary {
  if (!page) return buildRoomOutlineSummary([]);
  const labelMap = new Map(surfaceLabels.map((line) => [line.id, line]));
  const sheetName = page.surface_sheet?.name ?? page.source_file_name ?? sourceName ?? "Plan";
  const sheetRevision = page.surface_sheet?.index ?? null;
  return buildRoomOutlineSummary(
    surfaces.flatMap((item) => {
      if (isExcludedVectorSurface(item, labelMap, savedRoomLabels, removedRoomIds)) return [];
      const line = labelMap.get(item.takeoff_item_id);
      if (line?.is_excluded) return [];
      const scaleUsable =
        item.surface_scale_usable ??
        page.surface_sheet?.scale_usable ??
        (page.reading.scale?.status !== "unverified");
      if (!scaleUsable) return [];
      const includedLabel = line?.designation ?? item.bound_surface_label ?? item.dxf_label;
      if (!includedLabel) return [];
      const label = savedRoomLabels.get(item.takeoff_item_id) ?? includedLabel;
      const report = newReports.get(item.takeoff_item_id) ?? item.surface_deductions ?? null;
      const hasZones = Boolean(report?.zones.length);
      const areaM2 = hasZones ? report!.net_m2 : (item.geometry.area_m2 ?? report?.net_m2);
      if (!areaM2 || areaM2 <= 0) return [];
      const finishTag = savedRoomFinishTags.has(item.takeoff_item_id)
        ? (savedRoomFinishTags.get(item.takeoff_item_id) ?? null)
        : (item.finish_tag ?? null);
      const deductionsM = hasZones ? report!.zones.map((zone) => zone.outline.flat()) : null;
      const editableMeta = item.room_outline ?? null;
      return [{
        itemId: item.takeoff_item_id,
        designation: label,
        finishTag,
        areaM2,
        grossAreaM2: hasZones ? (report?.gross_m2 ?? item.geometry.area_m2 ?? areaM2) : (item.geometry.area_m2 ?? areaM2),
        deductedAreaM2: hasZones ? (report?.deducted_m2 ?? 0) : 0,
        pageNumber: page.source_page,
        sheetName,
        sheetRevision,
        polygonM: item.geometry.polygon_m,
        holesM: item.geometry.holes_m ?? null,
        deductionsM,
        canEdit: Boolean(canEditSheet && editableMeta && (item.geometry.polygon_m?.length ?? 0) >= 6),
        updatedAt: editableMeta?.updated_at ?? null,
        note: editableMeta?.note ?? null,
        hasDeductions: hasZones,
      }];
    }),
  );
}

export function buildEditableRoomFromSummaryItem(
  pageId: string,
  room: RoomOutlineSummaryItem,
): EditableSavedRoom | null {
  if (!room.updatedAt || !room.polygonM || room.polygonM.length < 6) return null;
  const outline = polygonPoints(room.polygonM);
  if (outline.length < 3) return null;
  return {
    itemId: room.itemId,
    pageId,
    designation: room.designation,
    finishTag: room.finishTag,
    note: room.note ?? null,
    outline,
    areaM2: room.grossAreaM2 ?? room.areaM2,
    updatedAt: room.updatedAt,
    hasDeductions: room.hasDeductions,
  };
}

export function buildEditableRoomFromVectorItem({
  pageId,
  item,
  savedRoomLabels,
  savedRoomFinishTags,
  surfaceLabels,
  newReports,
}: {
  pageId: string;
  item: VectorItem;
  savedRoomLabels: ReadonlyMap<string, string>;
  savedRoomFinishTags: ReadonlyMap<string, string | null>;
  surfaceLabels: readonly ViewerSurfaceLabel[];
  newReports: ReadonlyMap<string, SurfaceDeductionReport>;
}): EditableSavedRoom | null {
  if (!item.room_outline || (item.geometry.polygon_m?.length ?? 0) < 6) return null;
  const outline = polygonPoints(item.geometry.polygon_m!);
  if (outline.length < 3) return null;
  const label = savedRoomLabels.get(item.takeoff_item_id)
    ?? surfaceLabels.find((line) => line.id === item.takeoff_item_id)?.designation
    ?? item.dxf_label
    ?? "Surface mesurée";
  const finishTag = savedRoomFinishTags.has(item.takeoff_item_id)
    ? (savedRoomFinishTags.get(item.takeoff_item_id) ?? null)
    : (item.finish_tag ?? null);
  const itemReport = newReports.get(item.takeoff_item_id) ?? item.surface_deductions ?? null;
  return {
    itemId: item.takeoff_item_id,
    pageId,
    designation: label,
    finishTag,
    note: item.room_outline.note,
    outline,
    areaM2: item.geometry.area_m2 ?? 0,
    updatedAt: item.room_outline.updated_at,
    hasDeductions: Boolean(itemReport?.zones.length),
  };
}

export function buildShownRoomSheet({
  editable,
  jobId,
  page,
  geometryDenominator,
  base,
  planWarning,
  planPainted,
  busyWithOtherTool,
  surfaces,
  roomEditor,
  openSettings,
}: {
  editable: boolean;
  jobId: string;
  page: VectorReadingPage | null;
  geometryDenominator: number | null | undefined;
  base: { width: number; height: number } | null;
  planWarning: string | null;
  planPainted: boolean;
  busyWithOtherTool: boolean;
  surfaces: readonly ShownRoomSurfaceSummary[];
  roomEditor: ReturnType<typeof useRoomOutlineEditor>;
  openSettings: () => void;
}): ShownRoomSheet | null {
  if (!editable || !page || !page.surface_sheet || !geometryDenominator || !base || planWarning) {
    return null;
  }
  return {
    jobId,
    pageId: page.id,
    sourcePage: page.source_page,
    name: page.surface_sheet.name,
    revision: page.surface_sheet.index,
    widthM: Math.round(pointsToMetres(base.width, geometryDenominator) * 1000) / 1000,
    heightM: Math.round(pointsToMetres(base.height, geometryDenominator) * 1000) / 1000,
    scaleLabel: `1/${formatDenominator(geometryDenominator)}`,
    surfaces,
    hasDraft: roomEditor.draft !== null || roomEditor.batch !== null,
    propose: async (input, signal) => {
      if (busyWithOtherTool) {
        return { erreur: "Terminez l’action déjà en cours dans le lecteur avant de proposer une pièce." };
      }
      if (!planPainted) {
        return { erreur: "Attendez la fin du rendu du plan avant de proposer une pièce." };
      }
      const result = await roomEditor.proposeFromTool(input, signal);
      if (!("erreur" in result)) openSettings();
      return result;
    },
    applyAssistantProposal: (workflow) => {
      if (busyWithOtherTool) return false;
      const accepted = roomEditor.applyAssistantProposal(workflow);
      if (accepted) openSettings();
      return accepted;
    },
  };
}
