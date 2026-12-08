"use client";

import { useCallback, useMemo, useState, type Dispatch, type SetStateAction } from "react";

import type { SurfaceDeductionReport, SurfacePoint } from "@/lib/takeoff/surface-deduction-contracts";
import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";
import type { RoomOutlineSummary as RoomOutlineSummaryData, RoomOutlineSummaryItem } from "@/lib/takeoff/vectors/room-outline-summary";

import { RoomOutlinePanel } from "./RoomOutlinePanel";
import { RoomOutlineSummary, type RoomOutlineExportSheet, type RoomOutlineReportTarget } from "./RoomOutlineSummary";
import {
  appendSavedRoomToReading,
  applyRemovedRoomToReading,
  applyUpdatedRoomToReading,
  buildEditableRoomFromSummaryItem,
  buildExistingRoomSurfaces,
  buildPageRoomSummary,
  buildRoomSheetSurfaces,
  buildShownRoomSheet,
  isExcludedVectorSurface,
  type ViewerSurfaceLabel,
} from "./room-outline-viewer-helpers";
import { useRoomOutlineEditor, type EditableSavedRoom } from "./useRoomOutlineEditor";
import { useRoomOutlineTools } from "./useRoomOutlineTools";

type VectorReadingPage = TakeoffVectorReadingResponse["pages"][number];
type VectorItem = VectorReadingPage["items"][number];

export function useViewerRoomOutlines({
  jobId,
  pageId,
  pageItems,
  surfaceLabels,
  setReading,
  setSelection,
  setPickedItemId,
  setNewReports,
  setReadRevision,
  onRoomOutlineSaved,
}: {
  jobId: string;
  pageId: string | null;
  pageItems: readonly VectorItem[];
  surfaceLabels: readonly ViewerSurfaceLabel[];
  setReading: Dispatch<SetStateAction<TakeoffVectorReadingResponse | null>>;
  setSelection: Dispatch<SetStateAction<{ pageId: string; itemId: string | null; zoneId: string | null } | null>>;
  setPickedItemId: Dispatch<SetStateAction<string | null>>;
  setNewReports: Dispatch<SetStateAction<ReadonlyMap<string, SurfaceDeductionReport>>>;
  setReadRevision: Dispatch<SetStateAction<number>>;
  onRoomOutlineSaved?: (itemId: string) => void | Promise<void>;
}) {
  const [savedRoomLabels, setSavedRoomLabels] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [savedRoomFinishTags, setSavedRoomFinishTags] = useState<ReadonlyMap<string, string | null>>(() => new Map());
  const [removedRoomIds, setRemovedRoomIds] = useState<ReadonlySet<string>>(() => new Set());

  const clearRoomOverrides = useCallback(() => {
    setSavedRoomLabels(new Map());
    setSavedRoomFinishTags(new Map());
    setRemovedRoomIds(new Set());
  }, []);

  const clearCachedReport = useCallback(
    (itemId: string) => {
      setNewReports((current) => {
        if (!current.has(itemId)) return current;
        const next = new Map(current);
        next.delete(itemId);
        return next;
      });
    },
    [setNewReports],
  );

  const surfaceLabelsById = useMemo(
    () => new Map(surfaceLabels.map((line) => [line.id, line])),
    [surfaceLabels],
  );

  const surfaces = useMemo(
    () =>
      pageItems.filter(
        (item) =>
          item.geometry.kind === "surface"
          && !isExcludedVectorSurface(item, surfaceLabelsById, savedRoomLabels, removedRoomIds),
      ),
    [pageItems, removedRoomIds, savedRoomLabels, surfaceLabelsById],
  );

  const refreshHost = useCallback(
    (itemId: string) => {
      setReadRevision((value) => value + 1);
      void Promise.resolve(onRoomOutlineSaved?.(itemId)).catch(() => {
        // Keep the viewer usable if the parent refresh fails.
      });
    },
    [onRoomOutlineSaved, setReadRevision],
  );

  const existingRoomSurfaces = useMemo(
    () => buildExistingRoomSurfaces(surfaces, savedRoomLabels, surfaceLabels, removedRoomIds),
    [removedRoomIds, savedRoomLabels, surfaceLabels, surfaces],
  );

  const roomEditor = useRoomOutlineEditor(
    jobId,
    pageId,
    (saved, meta) => {
      setSavedRoomLabels((current) => new Map(current).set(saved.itemId, saved.designation));
      setSavedRoomFinishTags((current) => new Map(current).set(saved.itemId, saved.finishTag));
      setRemovedRoomIds((current) => {
        if (!current.has(saved.itemId)) return current;
        const next = new Set(current);
        next.delete(saved.itemId);
        return next;
      });
      setReading((current) => appendSavedRoomToReading(current, saved));
      if (!meta?.interrupted && saved.pageId === pageId) {
        setSelection({ pageId: saved.pageId, itemId: saved.itemId, zoneId: null });
      }
      if (!meta?.batch) refreshHost(saved.itemId);
    },
    existingRoomSurfaces,
    {
      onBatchSettled: (lastSavedItemId) => {
        refreshHost(lastSavedItemId);
      },
      onUpdated: (updated) => {
        setSavedRoomLabels((current) => new Map(current).set(updated.itemId, updated.designation));
        setSavedRoomFinishTags((current) => new Map(current).set(updated.itemId, updated.finishTag));
        clearCachedReport(updated.itemId);
        setReading((current) => applyUpdatedRoomToReading(current, updated));
        setSelection({ pageId: updated.pageId, itemId: updated.itemId, zoneId: null });
        refreshHost(updated.itemId);
      },
      onRemoved: (removed) => {
        setSavedRoomLabels((current) => {
          if (!current.has(removed.itemId)) return current;
          const next = new Map(current);
          next.delete(removed.itemId);
          return next;
        });
        setSavedRoomFinishTags((current) => {
          if (!current.has(removed.itemId)) return current;
          const next = new Map(current);
          next.delete(removed.itemId);
          return next;
        });
        clearCachedReport(removed.itemId);
        setRemovedRoomIds((current) => new Set(current).add(removed.itemId));
        setReading((current) => applyRemovedRoomToReading(current, removed));
        setSelection((current) => (current?.itemId === removed.itemId ? null : current));
        setPickedItemId((current) => (current === removed.itemId ? null : current));
        refreshHost(removed.itemId);
      },
    },
  );

  const roomBusy = Boolean(roomEditor.draft) || Boolean(roomEditor.batch) || roomEditor.pending || roomEditor.batchPending;

  return {
    surfaces,
    surfaceLabelsById,
    savedRoomLabels,
    savedRoomFinishTags,
    removedRoomIds,
    clearRoomOverrides,
    roomEditor,
    roomBusy,
  };
}

export function useViewerRoomToolsAndSummary({
  jobId,
  page,
  surfaces,
  surfaceLabels,
  savedRoomLabels,
  savedRoomFinishTags,
  removedRoomIds,
  newReports,
  sourceName,
  roomSheetEditable,
  geometryDenominator,
  base,
  planWarning,
  planPainted,
  busyWithOtherTool,
  roomEditor,
  openSettings,
}: {
  jobId: string;
  page: VectorReadingPage | null;
  surfaces: readonly VectorItem[];
  surfaceLabels: readonly ViewerSurfaceLabel[];
  savedRoomLabels: ReadonlyMap<string, string>;
  savedRoomFinishTags: ReadonlyMap<string, string | null>;
  removedRoomIds: ReadonlySet<string>;
  newReports: ReadonlyMap<string, SurfaceDeductionReport>;
  sourceName?: string | null;
  roomSheetEditable: boolean;
  geometryDenominator: number | null | undefined;
  base: { width: number; height: number } | null;
  planWarning: string;
  planPainted: boolean;
  busyWithOtherTool: boolean;
  roomEditor: ReturnType<typeof useRoomOutlineEditor>;
  openSettings: () => void;
}) {
  const roomSheetSurfaces = useMemo(
    () => buildRoomSheetSurfaces(surfaces, savedRoomLabels, surfaceLabels, removedRoomIds),
    [removedRoomIds, savedRoomLabels, surfaceLabels, surfaces],
  );
  useRoomOutlineTools(
    buildShownRoomSheet({
      editable: roomSheetEditable,
      jobId,
      page,
      geometryDenominator,
      base,
      planWarning,
      planPainted,
      busyWithOtherTool,
      surfaces: roomSheetSurfaces,
      roomEditor,
      openSettings,
    }),
  );

  return useMemo(
    () =>
      buildPageRoomSummary({
        page,
        surfaces,
        surfaceLabels,
        savedRoomLabels,
        savedRoomFinishTags,
        removedRoomIds,
        newReports,
        sourceName,
        canEditSheet: roomSheetEditable,
      }),
    [newReports, page, removedRoomIds, roomSheetEditable, savedRoomFinishTags, savedRoomLabels, sourceName, surfaceLabels, surfaces],
  );
}

export function RoomOutlineWorkspaceSection({
  pageId,
  hasSurfaceSheet,
  roomSheetEditable,
  canProposeRoom,
  roomBusy,
  roomEditor,
  roomSummary,
  sheet,
  roomReportTarget,
  onCancel,
  onReload,
  onOpenSavedRoom,
}: {
  pageId: string;
  hasSurfaceSheet: boolean;
  roomSheetEditable: boolean;
  canProposeRoom: boolean;
  roomBusy: boolean;
  roomEditor: ReturnType<typeof useRoomOutlineEditor>;
  roomSummary: RoomOutlineSummaryData;
  sheet: RoomOutlineExportSheet;
  roomReportTarget?: RoomOutlineReportTarget;
  onCancel: () => void;
  onReload: () => void;
  onOpenSavedRoom: (room: EditableSavedRoom, outline: SurfacePoint[], options?: { openRemove?: boolean }) => void;
}) {
  const launchRoomAction = (room: RoomOutlineSummaryItem, openRemove: boolean) => {
    const target = buildEditableRoomFromSummaryItem(pageId, room);
    if (!target) return;
    onOpenSavedRoom(target, target.outline, { openRemove });
  };

  return (
    <>
      {hasSurfaceSheet && (
        <RoomOutlinePanel
          key={`room-${pageId}`}
          canEdit={roomSheetEditable}
          disabled={!canProposeRoom}
          editor={roomEditor}
          onCancel={onCancel}
          reload={onReload}
        />
      )}
      <RoomOutlineSummary
        key={`room-summary-${pageId}`}
        summary={roomSummary}
        sheet={sheet}
        reportTarget={roomReportTarget}
        actionsDisabled={!canProposeRoom || roomBusy || roomEditor.stale}
        onEditRoom={roomSheetEditable ? (room) => launchRoomAction(room, false) : undefined}
        onRemoveRoom={roomSheetEditable ? (room) => launchRoomAction(room, true) : undefined}
      />
    </>
  );
}
