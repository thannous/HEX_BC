import type { SurfaceDeductionReport } from "@/lib/takeoff/surface-deduction-contracts";
import { pointsToMetres } from "@/lib/takeoff/vectors/geometry";
import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";
import { buildRoomOutlineSummary, type RoomOutlineSummary } from "@/lib/takeoff/vectors/room-outline-summary";
import type { ExistingRoomSurface } from "@/lib/takeoff/vectors/room-outlines";
import { formatDenominator } from "@/lib/takeoff/vectors/scale";

import type { SavedRoomOutline, useRoomOutlineEditor } from "./useRoomOutlineEditor";
import type { ShownRoomSheet, ShownRoomSurfaceSummary } from "./useRoomOutlineTools";

type VectorReadingPage = TakeoffVectorReadingResponse["pages"][number];
type VectorItem = VectorReadingPage["items"][number];
export type ViewerSurfaceLabel = { id: string; designation: string; is_excluded?: boolean };

export function buildExistingRoomSurfaces(
  surfaces: readonly VectorItem[],
  savedRoomLabels: ReadonlyMap<string, string>,
  surfaceLabels: readonly ViewerSurfaceLabel[],
): ExistingRoomSurface[] {
  return surfaces.flatMap((item) => {
    if (!item.geometry.area_m2 || !item.geometry.polygon_m) return [];
    const label = savedRoomLabels.get(item.takeoff_item_id)
      ?? surfaceLabels.find((line) => line.id === item.takeoff_item_id)?.designation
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

export function buildRoomSheetSurfaces(
  surfaces: readonly VectorItem[],
  savedRoomLabels: ReadonlyMap<string, string>,
  surfaceLabels: readonly ViewerSurfaceLabel[],
): ShownRoomSurfaceSummary[] {
  return surfaces.flatMap((item) => {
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
      ?? surfaceLabels.find((line) => line.id === item.takeoff_item_id)?.designation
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
  newReports,
  sourceName,
}: {
  page: VectorReadingPage | null;
  surfaces: readonly VectorItem[];
  surfaceLabels: readonly ViewerSurfaceLabel[];
  savedRoomLabels: ReadonlyMap<string, string>;
  savedRoomFinishTags: ReadonlyMap<string, string | null>;
  newReports: ReadonlyMap<string, SurfaceDeductionReport>;
  sourceName?: string | null;
}): RoomOutlineSummary {
  if (!page) return buildRoomOutlineSummary([]);
  const labelMap = new Map(surfaceLabels.map((line) => [line.id, line]));
  const sheetName = page.surface_sheet?.name ?? page.source_file_name ?? sourceName ?? "Plan";
  const sheetRevision = page.surface_sheet?.index ?? null;
  return buildRoomOutlineSummary(
    surfaces.flatMap((item) => {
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
      const areaM2 = report?.net_m2 ?? item.geometry.area_m2;
      if (!areaM2 || areaM2 <= 0) return [];
      const finishTag = savedRoomFinishTags.has(item.takeoff_item_id)
        ? (savedRoomFinishTags.get(item.takeoff_item_id) ?? null)
        : (item.finish_tag ?? null);
      const deductionsM = report?.zones.length
        ? report.zones.map((zone) => zone.outline.flat())
        : null;
      return [{
        itemId: item.takeoff_item_id,
        designation: label,
        finishTag,
        areaM2,
        grossAreaM2: report?.gross_m2 ?? item.geometry.area_m2 ?? areaM2,
        deductedAreaM2: report?.deducted_m2 ?? 0,
        pageNumber: page.source_page,
        sheetName,
        sheetRevision,
        polygonM: item.geometry.polygon_m,
        holesM: item.geometry.holes_m ?? null,
        deductionsM,
      }];
    }),
  );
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
    hasDraft: roomEditor.draft !== null,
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
