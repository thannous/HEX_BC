"use client";

import { useEffect, useRef, useState } from "react";

import type { RoomOutlineWorkflow } from "@/lib/assistant/room-outline-contract";
import { callTakeoffApi, isTakeoffApiError } from "@/lib/takeoff/client-http";
import {
  ROOM_OUTLINE_LIMITS,
  roomOutlineResponseSchema,
  type RoomOutlineCommand,
  type RoomOutlineOverlap,
  type RoomOutlinePoint,
} from "@/lib/takeoff/room-outline-contracts";
import {
  measureRoomOutlineArea,
  measureRoomOutlineOverlaps,
  type ExistingRoomSurface,
} from "@/lib/takeoff/vectors/room-outlines";
import type { VectorItemGeometry } from "@/lib/takeoff/vectors/persistence";

export type RoomOutlineEditTarget = {
  itemId: string;
  expectedUpdatedAt: string;
  originalDesignation: string;
  originalFinishTag: string;
  originalNote: string;
  originalOutline: RoomOutlinePoint[];
  hasDeductions: boolean;
  removeOpen: boolean;
  removeReason: string;
};

export type RoomOutlineDraft = {
  mode: "find" | "trace" | "edit";
  outline: RoomOutlinePoint[];
  designation: string;
  finishTag: string;
  note: string;
  areaM2: number | null;
  overlaps: RoomOutlineOverlap[];
  overlapM2: number;
  /** Present when editing or removing an already saved room (`action: "update" | "remove"`). */
  editing?: RoomOutlineEditTarget;
  /** Present when adjusting the contour of a batch-detected candidate before saving it. */
  fromBatchId?: string;
};

export type RoomOutlineBatchDraft = {
  id: string;
  intent: string;
  attemptedPayloadKey?: string;
  outline: RoomOutlinePoint[];
  areaM2: number;
  designation: string;
  finishTag: string;
  note: string;
  selected: boolean;
  overlaps: RoomOutlineOverlap[];
  overlapM2: number;
  status: "pending" | "saved" | "error";
  error: string | null;
};

export type RoomOutlineBatchState = {
  candidates: RoomOutlineBatchDraft[];
  initialCount: number;
  total: number;
  truncated: boolean;
  focusedId: string | null;
  saving: boolean;
  savedCount: number;
};

type EditorState = {
  draft: RoomOutlineDraft | null;
  batch: RoomOutlineBatchState | null;
  pending: boolean;
  batchPending: boolean;
  error: string | null;
  statusMessage: string | null;
  stale: boolean;
  retry: { key: string; intent: string } | null;
};

const EMPTY: EditorState = {
  draft: null,
  batch: null,
  pending: false,
  batchPending: false,
  error: null,
  statusMessage: null,
  stale: false,
  retry: null,
};

const PROPOSE_FAILURE = "La recherche du contour de pièce a échoué. Réessayez.";
const BATCH_FAILURE = "La détection des pièces de la feuille a échoué. Réessayez.";
const SAVE_FAILURE = "Le contour de pièce n’a pas pu être enregistré. Réessayez.";
const UPDATE_FAILURE = "La modification de la pièce n’a pas pu être enregistrée. Réessayez.";
const REMOVE_FAILURE = "Le retrait de la pièce a échoué. Réessayez.";

export type SavedRoomOutline = {
  itemId: string;
  pageId: string;
  designation: string;
  finishTag: string | null;
  areaM2: number;
  geometry: VectorItemGeometry;
};

export type UpdatedRoomOutline = {
  itemId: string;
  pageId: string;
  designation: string;
  finishTag: string | null;
  note: string | null;
  areaM2: number;
  geometry: VectorItemGeometry;
  updatedAt: string;
};

export type RemovedRoomOutline = {
  itemId: string;
  pageId: string;
  updatedAt: string;
};

export type EditableSavedRoom = {
  itemId: string;
  pageId: string;
  designation: string;
  finishTag: string | null;
  note: string | null;
  outline: RoomOutlinePoint[];
  areaM2: number;
  updatedAt: string;
  hasDeductions?: boolean;
};

export type RoomOutlineEditorCallbacks = {
  onUpdated?: (updated: UpdatedRoomOutline) => void;
  onRemoved?: (removed: RemovedRoomOutline) => void;
  /** Called once after `saveSelectedBatch` finishes saving one or more rooms, avoiding N concurrent refreshes. */
  onBatchSettled?: (lastSavedItemId: string, savedCount: number) => void;
};

function sameOutlinePoints(left: readonly RoomOutlinePoint[], right: readonly RoomOutlinePoint[]): boolean {
  if (left.length !== right.length) return false;
  return left.every(([lx, ly], index) => {
    const [rx, ry] = right[index]!;
    return lx === rx && ly === ry;
  });
}

function savePayloadKey(
  pageId: string,
  designation: string,
  finishTag: string | null,
  note: string | null,
  outline: readonly RoomOutlinePoint[],
) {
  return JSON.stringify({ pageId, designation, finish_tag: finishTag, note, outline });
}

function batchCandidateAsSurface(
  candidate: Pick<RoomOutlineBatchDraft, "id" | "designation" | "outline" | "areaM2">,
  index: number,
): ExistingRoomSurface {
  return {
    itemId: candidate.id,
    designation: candidate.designation.trim() || `Pièce détectée ${index + 1}`,
    geometry: {
      schema_version: 1,
      kind: "surface",
      network: null,
      material: null,
      dn: null,
      zone: null,
      level: null,
      groups: [],
      segments_m: [],
      polygon_m: candidate.outline.flat(),
      length_m: null,
      area_m2: candidate.areaM2,
      transform: null,
    },
  };
}

function recomputeRemainingBatchOverlaps(
  remaining: readonly RoomOutlineBatchDraft[],
  savedSurfaces: readonly ExistingRoomSurface[],
): RoomOutlineBatchDraft[] {
  const peerSurfaces = remaining.map((candidate, index) => batchCandidateAsSurface(candidate, index));
  return remaining.map((candidate, index) => {
    try {
      const peers = peerSurfaces.filter((_, peerIndex) => peerIndex !== index);
      const measured = measureRoomOutlineOverlaps(candidate.outline, [...savedSurfaces, ...peers]);
      const newlyConflicting = candidate.overlaps.length === 0 && measured.overlaps.length > 0;
      return {
        ...candidate,
        overlaps: measured.overlaps,
        overlapM2: measured.overlap_m2,
        selected: newlyConflicting ? false : candidate.selected,
      };
    } catch {
      return candidate;
    }
  });
}

export function hasRoomOutlineEditChanges(draft: RoomOutlineDraft | null): boolean {
  if (!draft?.editing) return false;
  const { editing } = draft;
  if (draft.designation.trim() !== editing.originalDesignation) return true;
  if (draft.finishTag.trim() !== editing.originalFinishTag) return true;
  if (draft.note.trim() !== editing.originalNote) return true;
  if (!editing.hasDeductions && !sameOutlinePoints(draft.outline, editing.originalOutline)) return true;
  return false;
}

export function useRoomOutlineEditor(
  jobId: string,
  pageId: string | null,
  onSaved: (saved: SavedRoomOutline, meta?: { batch?: boolean; interrupted?: boolean }) => void,
  existingSurfaces: readonly ExistingRoomSurface[] = [],
  callbacks?: RoomOutlineEditorCallbacks,
) {
  const key = pageId ? `${jobId}:${pageId}` : jobId;
  const [stored, setStored] = useState({ key, generation: 0, state: EMPTY });
  const [stickyFinish, setStickyFinish] = useState({ jobId, tag: "" });
  const inFlight = useRef<string | null>(null);
  const generation = stored.generation;
  if (stored.key !== key) setStored({ key, generation: generation + 1, state: EMPTY });
  if (stickyFinish.jobId !== jobId) setStickyFinish({ jobId, tag: "" });
  const state = stored.key === key ? stored.state : EMPTY;
  const lastFinishTag = stickyFinish.jobId === jobId ? stickyFinish.tag : "";
  const liveScope = useRef({ key, generation });
  useEffect(() => {
    liveScope.current = { key, generation };
  }, [key, generation]);

  const update = (change: (current: EditorState) => EditorState) =>
    setStored((current) =>
      current.key === key && current.generation === generation
        ? { ...current, state: change(current.state) }
        : current,
    );

  const clear = () => {
    liveScope.current = { key, generation: generation + 1 };
    setStored((current) =>
      current.key === key && current.generation === generation
        ? { key, generation: generation + 1, state: EMPTY }
        : current,
    );
  };

  const cancelDraft = () =>
    update((current) => {
      if (current.draft?.fromBatchId && current.batch) {
        return { ...current, draft: null, error: null, retry: null };
      }
      return EMPTY;
    });

  const updateDraft = (change: (current: RoomOutlineDraft) => RoomOutlineDraft) =>
    update((current) =>
      current.draft ? { ...current, draft: change(current.draft), error: null, statusMessage: null } : current,
    );

  const failureMessageFor = (action: RoomOutlineCommand["action"]) => {
    switch (action) {
      case "propose":
        return PROPOSE_FAILURE;
      case "propose_batch":
        return BATCH_FAILURE;
      case "update":
        return UPDATE_FAILURE;
      case "remove":
        return REMOVE_FAILURE;
      default:
        return SAVE_FAILURE;
    }
  };

  const request = (command: RoomOutlineCommand, signal?: AbortSignal) =>
    callTakeoffApi(
      `/api/takeoff/jobs/${encodeURIComponent(jobId)}/room-outlines`,
      { method: "POST", body: JSON.stringify(command), signal },
      roomOutlineResponseSchema,
      failureMessageFor(command.action),
      30_000,
    );

  const fail = (error: unknown, fallback: string) =>
    update((current) => ({
      ...current,
      pending: false,
      batchPending: false,
      stale: isTakeoffApiError(error) && error.status === 409,
      error: isTakeoffApiError(error) ? error.message : fallback,
    }));

  const otherSurfacesFor = (excludeItemId?: string) =>
    excludeItemId
      ? existingSurfaces.filter((surface) => surface.itemId.toLowerCase() !== excludeItemId.toLowerCase())
      : existingSurfaces;

  function start(mode: "find" | "trace") {
    update(() => ({
      ...EMPTY,
      draft: {
        mode,
        outline: [],
        designation: "",
        finishTag: lastFinishTag,
        note: "",
        areaM2: null,
        overlaps: [],
        overlapM2: 0,
      },
    }));
  }

  function startEdit(room: EditableSavedRoom, options?: { openRemove?: boolean }) {
    if (!pageId || room.pageId !== pageId || state.pending || state.batchPending || state.batch?.saving) return;
    const outline = room.outline.map(([x, y]): RoomOutlinePoint => [x, y]);
    const { overlaps, overlap_m2 } =
      outline.length >= 3
        ? measureRoomOutlineOverlaps(outline, otherSurfacesFor(room.itemId))
        : { overlaps: [], overlap_m2: 0 };
    const cleanDesignation = room.designation.trim();
    const cleanFinishTag = (room.finishTag ?? "").trim();
    const cleanNote = (room.note ?? "").trim();
    update(() => ({
      ...EMPTY,
      draft: {
        mode: "edit",
        outline,
        designation: cleanDesignation,
        finishTag: cleanFinishTag,
        note: cleanNote,
        areaM2: outline.length >= 3 ? measureRoomOutlineArea(outline) : room.areaM2,
        overlaps,
        overlapM2: overlap_m2,
        editing: {
          itemId: room.itemId,
          expectedUpdatedAt: room.updatedAt,
          originalDesignation: cleanDesignation,
          originalFinishTag: cleanFinishTag,
          originalNote: cleanNote,
          originalOutline: outline,
          hasDeductions: Boolean(room.hasDeductions),
          removeOpen: Boolean(options?.openRemove),
          removeReason: "",
        },
      },
    }));
  }

  async function detectBatch() {
    const run = `${key}:${generation}:batch`;
    if (!pageId || state.pending || state.batchPending || state.stale || inFlight.current === run) return;
    inFlight.current = run;
    update(() => ({ ...EMPTY, batchPending: true }));
    try {
      const answer = await request({ action: "propose_batch", page_id: pageId });
      if (answer.action !== "propose_batch") throw new Error(BATCH_FAILURE);
      if (answer.candidates.length === 0) {
        update(() => ({
          ...EMPTY,
          statusMessage: "Aucune nouvelle pièce fermée détectée sur cette feuille.",
        }));
        return;
      }
      const baseCandidates = answer.candidates.map((candidate, index) => ({
        id: crypto.randomUUID(),
        intent: crypto.randomUUID(),
        outline: candidate.outline,
        areaM2: candidate.area_m2,
        designation: candidate.designation?.trim() ?? "",
        finishTag: candidate.finish_tag?.trim() ?? lastFinishTag,
        serverOverlaps: candidate.overlaps,
        serverOverlapM2: candidate.overlap_m2,
        fallbackLabel: candidate.designation?.trim() || `Pièce détectée ${index + 1}`,
      }));
      const peerSurfaces: ExistingRoomSurface[] = baseCandidates.map((entry) => ({
        itemId: entry.id,
        designation: entry.fallbackLabel,
        geometry: {
          schema_version: 1,
          kind: "surface",
          network: null,
          material: null,
          dn: null,
          zone: null,
          level: null,
          groups: [],
          segments_m: [],
          polygon_m: entry.outline.flat(),
          length_m: null,
          area_m2: entry.areaM2,
          transform: null,
        },
      }));
      const candidates: RoomOutlineBatchDraft[] = baseCandidates.map((entry, index) => {
        let overlaps = entry.serverOverlaps;
        let overlapM2 = entry.serverOverlapM2;
        if (peerSurfaces.length > 1) {
          try {
            const peers = peerSurfaces.filter((_, peerIndex) => peerIndex !== index);
            const combined = measureRoomOutlineOverlaps(entry.outline, [...existingSurfaces, ...peers]);
            const merged = new Map(entry.serverOverlaps.map((item) => [item.item_id, item]));
            for (const item of combined.overlaps) {
              if (!merged.has(item.item_id)) merged.set(item.item_id, item);
            }
            overlaps = [...merged.values()];
            overlapM2 = Math.max(entry.serverOverlapM2, combined.overlap_m2);
          } catch {
            // Keep server-measured overlaps if peer polygon clipping fails.
          }
        }
        return {
          id: entry.id,
          intent: entry.intent,
          outline: entry.outline,
          areaM2: entry.areaM2,
          designation: entry.designation,
          finishTag: entry.finishTag,
          note: "",
          selected: overlaps.length === 0,
          overlaps,
          overlapM2,
          status: "pending",
          error: null,
        };
      });
      update(() => ({
        ...EMPTY,
        batch: {
          candidates,
          initialCount: candidates.length,
          total: answer.total,
          truncated: answer.truncated,
          focusedId: candidates[0]?.id ?? null,
          saving: false,
          savedCount: 0,
        },
      }));
    } catch (error) {
      fail(error, BATCH_FAILURE);
    } finally {
      if (inFlight.current === run) inFlight.current = null;
    }
  }

  function updateBatch(change: (batch: RoomOutlineBatchState) => RoomOutlineBatchState) {
    update((current) =>
      current.batch ? { ...current, batch: change(current.batch), error: null, statusMessage: null } : current,
    );
  }

  function toggleBatchCandidate(id: string) {
    updateBatch((batch) => ({
      ...batch,
      candidates: batch.candidates.map((candidate) =>
        candidate.id === id && candidate.status !== "saved"
          ? { ...candidate, selected: !candidate.selected, error: null }
          : candidate,
      ),
    }));
  }

  function selectAllBatch(selected: boolean) {
    updateBatch((batch) => ({
      ...batch,
      candidates: batch.candidates.map((candidate) =>
        candidate.status === "saved" ? candidate : { ...candidate, selected, error: null },
      ),
    }));
  }

  function updateBatchCandidate(id: string, patch: Partial<Pick<RoomOutlineBatchDraft, "designation" | "finishTag" | "note">>) {
    updateBatch((batch) => ({
      ...batch,
      candidates: batch.candidates.map((candidate) => {
        if (candidate.id !== id || candidate.status === "saved") return candidate;
        const nextDesignation = patch.designation ?? candidate.designation;
        const nextFinishTag = patch.finishTag ?? candidate.finishTag;
        const nextNote = patch.note ?? candidate.note;
        const payloadChanged =
          nextDesignation !== candidate.designation
          || nextFinishTag !== candidate.finishTag
          || nextNote !== candidate.note;
        const rotateIntent = payloadChanged && (candidate.status === "error" || Boolean(candidate.attemptedPayloadKey));
        return {
          ...candidate,
          ...patch,
          ...(rotateIntent ? { intent: crypto.randomUUID(), attemptedPayloadKey: undefined } : {}),
          error: null,
          status: candidate.status === "error" ? "pending" : candidate.status,
        };
      }),
    }));
  }

  function focusBatchCandidate(id: string | null) {
    update((current) => (current.batch ? { ...current, batch: { ...current.batch, focusedId: id } } : current));
  }

  function surfacesForDraft(draft: Pick<RoomOutlineDraft, "editing" | "fromBatchId">, batch: RoomOutlineBatchState | null) {
    const base = otherSurfacesFor(draft.editing?.itemId);
    if (!draft.fromBatchId || !batch) return base;
    const peers = batch.candidates.flatMap((entry, index) =>
      entry.id !== draft.fromBatchId && entry.status !== "saved" ? [batchCandidateAsSurface(entry, index)] : [],
    );
    return peers.length > 0 ? [...base, ...peers] : base;
  }

  function editBatchCandidate(id: string) {
    if (!state.batch || state.batch.saving || state.pending || state.stale) return;
    const candidate = state.batch.candidates.find((entry) => entry.id === id && entry.status !== "saved");
    if (!candidate) return;
    const outline = candidate.outline.map(([x, y]): RoomOutlinePoint => [x, y]);
    let overlaps = candidate.overlaps;
    let overlapM2 = candidate.overlapM2;
    try {
      const measured = measureRoomOutlineOverlaps(outline, surfacesForDraft({ fromBatchId: candidate.id }, state.batch));
      overlaps = measured.overlaps;
      overlapM2 = measured.overlap_m2;
    } catch {
      // Fall back to the overlaps measured when propose_batch ran.
    }
    update((current) => ({
      ...current,
      error: null,
      statusMessage: null,
      batch: current.batch ? { ...current.batch, focusedId: id } : null,
      draft: {
        mode: "edit",
        outline,
        designation: candidate.designation,
        finishTag: candidate.finishTag,
        note: candidate.note,
        areaM2: candidate.areaM2,
        overlaps,
        overlapM2,
        fromBatchId: candidate.id,
      },
    }));
  }

  async function saveSelectedBatch() {
    const run = `${key}:${generation}:batch-save`;
    if (!pageId || !state.batch || state.batch.saving || state.pending || state.stale || inFlight.current === run) {
      return;
    }
    const toSave = state.batch.candidates.filter((candidate) => candidate.selected && candidate.status !== "saved");
    if (toSave.length === 0) return;

    const missingIds = new Set(
      toSave.filter((candidate) => !candidate.designation.trim()).map((candidate) => candidate.id),
    );
    if (missingIds.size > 0) {
      update((current) => ({
        ...current,
        error: "Renseignez la désignation de chaque pièce sélectionnée avant de valider.",
        batch: current.batch
          ? {
              ...current.batch,
              candidates: current.batch.candidates.map((candidate) =>
                missingIds.has(candidate.id) ? { ...candidate, error: "Désignation requise." } : candidate,
              ),
            }
          : null,
      }));
      return;
    }

    const runScope = { key, generation };
    const isScopeLive = () =>
      liveScope.current.key === runScope.key && liveScope.current.generation === runScope.generation;

    inFlight.current = run;
    update((current) => ({
      ...current,
      error: null,
      statusMessage: null,
      batch: current.batch ? { ...current.batch, saving: true } : null,
    }));

    const savedIds = new Set<string>();
    const newlySavedSurfaces: ExistingRoomSurface[] = [];
    let lastSavedItemId: string | null = null;
    let lastTag = lastFinishTag;
    let firstError: string | null = null;
    let becameStale = false;

    try {
      for (const candidate of toSave) {
        if (!isScopeLive()) break;
        const designation = candidate.designation.trim();
        const finish_tag = candidate.finishTag.trim() || null;
        const note = candidate.note.trim() || null;
        const payloadKey = savePayloadKey(pageId, designation, finish_tag, note, candidate.outline);
        const intent =
          candidate.attemptedPayloadKey && candidate.attemptedPayloadKey !== payloadKey
            ? crypto.randomUUID()
            : candidate.intent;
        update((current) => ({
          ...current,
          batch: current.batch
            ? {
                ...current.batch,
                candidates: current.batch.candidates.map((entry) =>
                  entry.id === candidate.id ? { ...entry, intent, attemptedPayloadKey: payloadKey } : entry,
                ),
              }
            : null,
        }));
        try {
          const answer = await request({
            action: "save",
            page_id: pageId,
            intent,
            designation,
            finish_tag,
            note,
            outline: candidate.outline,
          });
          if (answer.action !== "saved") throw new Error(SAVE_FAILURE);
          savedIds.add(candidate.id);
          lastSavedItemId = answer.item_id;
          newlySavedSurfaces.push({ itemId: answer.item_id, designation: answer.designation, geometry: answer.geometry });
          const resolvedTag = answer.finish_tag?.trim() ?? finish_tag ?? "";
          if (resolvedTag) lastTag = resolvedTag;
          const scopeLive = isScopeLive();
          onSaved(
            {
              itemId: answer.item_id,
              pageId: answer.page_id,
              designation: answer.designation,
              finishTag: answer.finish_tag,
              areaM2: answer.area_m2,
              geometry: answer.geometry,
            },
            { batch: true, interrupted: !scopeLive },
          );
          if (!scopeLive) break;
          update((current) => ({
            ...current,
            batch: current.batch
              ? {
                  ...current.batch,
                  savedCount: current.batch.savedCount + 1,
                  candidates: current.batch.candidates.map((entry) =>
                    entry.id === candidate.id ? { ...entry, status: "saved", error: null } : entry,
                  ),
                }
              : null,
          }));
        } catch (error) {
          if (!isScopeLive()) break;
          const message = isTakeoffApiError(error) ? error.message : SAVE_FAILURE;
          if (!firstError) firstError = message;
          const isConflict = isTakeoffApiError(error) && error.status === 409;
          if (isConflict) becameStale = true;
          update((current) => ({
            ...current,
            stale: current.stale || isConflict,
            error: firstError,
            batch: current.batch
              ? {
                  ...current.batch,
                  candidates: current.batch.candidates.map((entry) =>
                    entry.id === candidate.id ? { ...entry, status: "error", error: message } : entry,
                  ),
                }
              : null,
          }));
          if (isConflict) break;
        }
      }

      if (savedIds.size > 0 && lastSavedItemId) {
        callbacks?.onBatchSettled?.(lastSavedItemId, savedIds.size);
      }

      if (!isScopeLive()) return;

      if (savedIds.size > 0 && lastTag !== lastFinishTag) {
        setStickyFinish((current) => (current.jobId === jobId ? { jobId, tag: lastTag } : current));
      }

      update((current) => {
        if (!current.batch) return current;
        const remaining = current.batch.candidates.filter((candidate) => candidate.status !== "saved");
        const count = savedIds.size;
        const summaryText =
          count > 0 ? (count === 1 ? "1 pièce enregistrée." : `${count} pièces enregistrées.`) : current.statusMessage;
        if (remaining.length === 0 && !firstError) {
          return { ...EMPTY, statusMessage: summaryText };
        }
        const refreshed =
          newlySavedSurfaces.length > 0
            ? recomputeRemainingBatchOverlaps(remaining, [...existingSurfaces, ...newlySavedSurfaces])
            : remaining;
        return {
          ...current,
          stale: current.stale || becameStale,
          error: firstError,
          statusMessage: summaryText,
          batch: {
            ...current.batch,
            saving: false,
            candidates: refreshed,
            focusedId: refreshed.some((candidate) => candidate.id === current.batch?.focusedId)
              ? current.batch.focusedId
              : refreshed[0]?.id ?? null,
          },
        };
      });
    } finally {
      if (inFlight.current === run) inFlight.current = null;
    }
  }

  async function runPropose(
    input: { point?: RoomOutlinePoint; outline?: RoomOutlinePoint[] },
    draft: RoomOutlineDraft,
    signal?: AbortSignal,
  ) {
    const run = `${key}:${generation}`;
    if (!pageId || signal?.aborted || state.pending || state.batchPending || state.stale || inFlight.current === run) {
      return { erreur: "La feuille n’est pas disponible pour une nouvelle proposition de pièce." };
    }
    inFlight.current = run;
    update((current) => ({ ...current, draft, pending: true, error: null, statusMessage: null }));
    try {
      const answer = await request({ action: "propose", page_id: pageId, ...input }, signal);
      if (answer.action !== "propose") throw new Error(PROPOSE_FAILURE);
      if (signal?.aborted) throw signal.reason;
      const error =
        answer.outline && answer.area_m2 !== null
          ? null
          : "Aucun contour fermé de pièce trouvé ici. Choisissez un autre point ou tracez le contour.";
      update((current) => ({
        ...current,
        pending: false,
        error,
        draft:
          !error && answer.outline
            ? {
                ...draft,
                mode: "edit",
                outline: answer.outline,
                areaM2: answer.area_m2,
                overlaps: answer.overlaps,
                overlapM2: answer.overlap_m2,
              }
            : signal
              ? null
              : draft,
      }));
      return error
        ? { erreur: error }
        : {
            surface_proposee_m2: answer.area_m2,
            chevauchement_m2: answer.overlap_m2,
            chevauchements: answer.overlaps,
            etat: "brouillon_a_valider",
          };
    } catch (error) {
      if (signal?.aborted) {
        update((current) => ({ ...current, pending: false, draft: null }));
        return { erreur: "La proposition de contour a été interrompue." };
      }
      fail(error, PROPOSE_FAILURE);
      if (signal) update((current) => ({ ...current, draft: null }));
      return { erreur: isTakeoffApiError(error) ? error.message : PROPOSE_FAILURE };
    } finally {
      if (inFlight.current === run) inFlight.current = null;
    }
  }

  async function place(point: RoomOutlinePoint) {
    if (!pageId || !state.draft || state.pending || state.stale) return;
    if (state.draft.mode === "trace") {
      updateDraft((current) => {
        if (
          current.outline.length >= ROOM_OUTLINE_LIMITS.vertices ||
          current.outline.some(([x, y]) => x === point[0] && y === point[1])
        ) {
          return current;
        }
        const outline = [...current.outline, point];
        return {
          ...current,
          outline,
          areaM2: outline.length >= 3 ? measureRoomOutlineArea(outline) : null,
        };
      });
    } else if (state.draft.mode === "find") {
      await runPropose({ point }, state.draft);
    }
  }

  function applyAssistantProposal(workflow: RoomOutlineWorkflow): boolean {
    if (!pageId || workflow.jobId !== jobId || workflow.pageId !== pageId) return false;
    if (state.draft || state.batch || state.pending || state.batchPending || state.stale) return false;
    update(() => ({
      ...EMPTY,
      draft: {
        mode: "edit",
        outline: workflow.outline,
        designation: workflow.designation,
        finishTag: workflow.finishTag ?? "",
        note: workflow.note ?? "",
        areaM2: workflow.areaM2,
        overlaps: workflow.overlaps,
        overlapM2: workflow.overlapM2,
      },
    }));
    return true;
  }

  async function save(options?: { continueNext?: boolean }) {
    const run = `${key}:${generation}`;
    if (!pageId || !state.draft || state.draft.mode !== "edit" || state.pending || state.stale || inFlight.current === run) {
      return;
    }

    const draft = state.draft;
    const designation = draft.designation.trim();
    if (!designation || draft.outline.length < 3) return;
    const finish_tag = draft.finishTag.trim() || null;
    const note = draft.note.trim() || null;

    if (draft.editing) {
      const { editing } = draft;
      if (!hasRoomOutlineEditChanges(draft)) return;
      const command: Extract<RoomOutlineCommand, { action: "update" }> = {
        action: "update",
        page_id: pageId,
        item_id: editing.itemId,
        intent: "",
        expected_updated_at: editing.expectedUpdatedAt,
        ...(designation !== editing.originalDesignation ? { designation } : {}),
        ...(draft.finishTag.trim() !== editing.originalFinishTag ? { finish_tag } : {}),
        ...(draft.note.trim() !== editing.originalNote ? { note } : {}),
        ...(!editing.hasDeductions && !sameOutlinePoints(draft.outline, editing.originalOutline)
          ? { outline: draft.outline }
          : {}),
      };
      const retryKey = JSON.stringify({
        kind: "update",
        pageId,
        itemId: editing.itemId,
        expectedUpdatedAt: editing.expectedUpdatedAt,
        designation: command.designation,
        finish_tag: command.finish_tag,
        note: command.note,
        outline: command.outline,
      });
      const intent = state.retry?.key === retryKey ? state.retry.intent : crypto.randomUUID();
      command.intent = intent;
      inFlight.current = run;
      update((current) => ({ ...current, pending: true, error: null, retry: { key: retryKey, intent } }));
      try {
        const answer = await request(command);
        if (answer.action !== "updated") throw new Error(UPDATE_FAILURE);
        if (answer.finish_tag !== null && answer.finish_tag.trim()) {
          const nextTag = answer.finish_tag.trim();
          setStickyFinish((current) => (current.jobId === jobId ? { jobId, tag: nextTag } : current));
        }
        callbacks?.onUpdated?.({
          itemId: answer.item_id,
          pageId: answer.page_id,
          designation: answer.designation,
          finishTag: answer.finish_tag,
          note: answer.note,
          areaM2: answer.area_m2,
          geometry: answer.geometry,
          updatedAt: answer.updated_at,
        });
        setStored((current) =>
          current.key === key && current.generation === generation
            ? { key, generation: generation + 1, state: { ...EMPTY, statusMessage: "Pièce mise à jour." } }
            : current,
        );
      } catch (error) {
        fail(error, UPDATE_FAILURE);
      } finally {
        if (inFlight.current === run) inFlight.current = null;
      }
      return;
    }

    const fromBatchCandidate = draft.fromBatchId
      ? state.batch?.candidates.find((entry) => entry.id === draft.fromBatchId) ?? null
      : null;
    const retryKey = savePayloadKey(pageId, designation, finish_tag, note, draft.outline);
    const canReuseBatchIntent =
      !state.retry
      && fromBatchCandidate !== null
      && (!fromBatchCandidate.attemptedPayloadKey || fromBatchCandidate.attemptedPayloadKey === retryKey);
    const intent =
      state.retry?.key === retryKey
        ? state.retry.intent
        : canReuseBatchIntent
          ? fromBatchCandidate.intent
          : crypto.randomUUID();
    inFlight.current = run;
    update((current) => ({
      ...current,
      pending: true,
      error: null,
      retry: { key: retryKey, intent },
      ...(draft.fromBatchId && current.batch
        ? {
            batch: {
              ...current.batch,
              candidates: current.batch.candidates.map((entry) =>
                entry.id === draft.fromBatchId ? { ...entry, intent, attemptedPayloadKey: retryKey } : entry,
              ),
            },
          }
        : {}),
    }));
    try {
      const answer = await request({
        action: "save",
        page_id: pageId,
        intent,
        designation,
        finish_tag,
        note,
        outline: draft.outline,
      });
      if (answer.action !== "saved") throw new Error(SAVE_FAILURE);
      const savedFinishTag = answer.finish_tag?.trim() ?? finish_tag ?? "";
      setStickyFinish((current) => (current.jobId === jobId ? { jobId, tag: savedFinishTag } : current));
      onSaved({
        itemId: answer.item_id,
        pageId: answer.page_id,
        designation: answer.designation,
        finishTag: answer.finish_tag,
        areaM2: answer.area_m2,
        geometry: answer.geometry,
      });
      if (draft.fromBatchId && state.batch) {
        const justSavedSurface: ExistingRoomSurface = {
          itemId: answer.item_id,
          designation: answer.designation,
          geometry: answer.geometry,
        };
        update((current) => {
          if (!current.batch) return { ...EMPTY, statusMessage: "1 pièce enregistrée." };
          const remaining = current.batch.candidates.filter((entry) => entry.id !== draft.fromBatchId);
          if (remaining.length === 0) {
            return { ...EMPTY, statusMessage: "Toutes les pièces détectées ont été traitées." };
          }
          const refreshed = recomputeRemainingBatchOverlaps(remaining, [...existingSurfaces, justSavedSurface]);
          return {
            ...current,
            draft: null,
            pending: false,
            error: null,
            retry: null,
            statusMessage: "1 pièce enregistrée.",
            batch: {
              ...current.batch,
              savedCount: current.batch.savedCount + 1,
              candidates: refreshed,
              focusedId: refreshed[0]?.id ?? null,
            },
          };
        });
      } else if (options?.continueNext) {
        setStored((current) =>
          current.key === key && current.generation === generation
            ? {
                key,
                generation: generation + 1,
                state: {
                  ...EMPTY,
                  draft: {
                    mode: "find",
                    outline: [],
                    designation: "",
                    finishTag: savedFinishTag,
                    note: "",
                    areaM2: null,
                    overlaps: [],
                    overlapM2: 0,
                  },
                },
              }
            : current,
        );
      } else {
        clear();
      }
    } catch (error) {
      fail(error, SAVE_FAILURE);
    } finally {
      if (inFlight.current === run) inFlight.current = null;
    }
  }

  async function confirmRemove() {
    const run = `${key}:${generation}:remove`;
    if (!pageId || !state.draft?.editing || state.pending || state.stale || inFlight.current === run) {
      return;
    }
    const { editing } = state.draft;
    const reason = editing.removeReason.trim() || undefined;
    const retryKey = JSON.stringify({
      kind: "remove",
      pageId,
      itemId: editing.itemId,
      expectedUpdatedAt: editing.expectedUpdatedAt,
      reason,
    });
    const intent = state.retry?.key === retryKey ? state.retry.intent : crypto.randomUUID();
    inFlight.current = run;
    update((current) => ({ ...current, pending: true, error: null, retry: { key: retryKey, intent } }));
    try {
      const answer = await request({
        action: "remove",
        page_id: pageId,
        item_id: editing.itemId,
        intent,
        expected_updated_at: editing.expectedUpdatedAt,
        ...(reason ? { reason } : {}),
      });
      if (answer.action !== "removed") throw new Error(REMOVE_FAILURE);
      callbacks?.onRemoved?.({
        itemId: answer.item_id,
        pageId: answer.page_id,
        updatedAt: answer.updated_at,
      });
      setStored((current) =>
        current.key === key && current.generation === generation
          ? { key, generation: generation + 1, state: { ...EMPTY, statusMessage: "Pièce retirée du relevé." } }
          : current,
      );
    } catch (error) {
      fail(error, REMOVE_FAILURE);
    } finally {
      if (inFlight.current === run) inFlight.current = null;
    }
  }

  return {
    ...state,
    lastFinishTag,
    start,
    startEdit,
    detectBatch,
    toggleBatchCandidate,
    selectAllBatch,
    updateBatchCandidate,
    focusBatchCandidate,
    editBatchCandidate,
    saveSelectedBatch,
    place,
    proposeFromTool: (
      input: {
        designation: string;
        finishTag?: string;
        note?: string;
        point?: RoomOutlinePoint;
        outline?: RoomOutlinePoint[];
      },
      signal: AbortSignal,
    ) =>
      state.draft || state.batch
        ? Promise.resolve({ erreur: "Terminez ou annulez le contour de pièce déjà ouvert dans le lecteur." })
        : runPropose(
            { ...(input.point ? { point: input.point } : {}), ...(input.outline ? { outline: input.outline } : {}) },
            {
              mode: input.outline ? "edit" : "find",
              outline: input.outline ?? [],
              designation: input.designation,
              finishTag: input.finishTag ?? "",
              note: input.note ?? "",
              areaM2: input.outline ? measureRoomOutlineArea(input.outline) : null,
              overlaps: [],
              overlapM2: 0,
            },
            signal,
          ),
    applyAssistantProposal,
    clear,
    cancelDraft,
    trace: () =>
      updateDraft((draft) => ({
        ...draft,
        mode: "trace",
        outline: [],
        areaM2: null,
        overlaps: [],
        overlapM2: 0,
      })),
    closeOutline: () =>
      update((current) => {
        const draft = current.draft;
        if (!draft) return current;
        if (draft.outline.length < 3) {
          return {
            ...current,
            error: null,
            statusMessage: null,
            draft: { ...draft, mode: "edit", areaM2: null, overlaps: [], overlapM2: 0 },
          };
        }
        const { overlaps, overlap_m2 } = measureRoomOutlineOverlaps(draft.outline, surfacesForDraft(draft, current.batch));
        return {
          ...current,
          error: null,
          statusMessage: null,
          draft: {
            ...draft,
            mode: "edit",
            areaM2: measureRoomOutlineArea(draft.outline),
            overlaps,
            overlapM2: overlap_m2,
          },
        };
      }),
    undoVertex: () =>
      updateDraft((draft) => {
        const outline = draft.outline.slice(0, -1);
        return {
          ...draft,
          outline,
          areaM2: outline.length >= 3 ? measureRoomOutlineArea(outline) : null,
        };
      }),
    moveVertex: (index: number, point: RoomOutlinePoint) =>
      update((current) => {
        const draft = current.draft;
        if (!draft || draft.editing?.hasDeductions) return current;
        const outline = draft.outline.map((vertex, at) => (at === index ? point : vertex));
        if (outline.length < 3) {
          return {
            ...current,
            error: null,
            statusMessage: null,
            draft: { ...draft, outline, areaM2: null, overlaps: [], overlapM2: 0 },
          };
        }
        const { overlaps, overlap_m2 } = measureRoomOutlineOverlaps(outline, surfacesForDraft(draft, current.batch));
        return {
          ...current,
          error: null,
          statusMessage: null,
          draft: {
            ...draft,
            outline,
            areaM2: measureRoomOutlineArea(outline),
            overlaps,
            overlapM2: overlap_m2,
          },
        };
      }),
    designation: (designation: string) => updateDraft((draft) => ({ ...draft, designation })),
    finishTag: (finishTag: string) => updateDraft((draft) => ({ ...draft, finishTag })),
    note: (note: string) => updateDraft((draft) => ({ ...draft, note })),
    setRemoveOpen: (removeOpen: boolean) =>
      updateDraft((draft) => (draft.editing ? { ...draft, editing: { ...draft.editing, removeOpen } } : draft)),
    removeReason: (removeReason: string) =>
      updateDraft((draft) => (draft.editing ? { ...draft, editing: { ...draft.editing, removeReason } } : draft)),
    save,
    confirmRemove,
  };
}
