"use client";

import { useRef, useState } from "react";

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

export type RoomOutlineDraft = {
  mode: "find" | "trace" | "edit";
  outline: RoomOutlinePoint[];
  designation: string;
  finishTag: string;
  note: string;
  areaM2: number | null;
  overlaps: RoomOutlineOverlap[];
  overlapM2: number;
};

type EditorState = {
  draft: RoomOutlineDraft | null;
  pending: boolean;
  error: string | null;
  stale: boolean;
  retry: { key: string; intent: string } | null;
};

const EMPTY: EditorState = {
  draft: null,
  pending: false,
  error: null,
  stale: false,
  retry: null,
};
const PROPOSE_FAILURE = "La recherche du contour de pièce a échoué. Réessayez.";
const SAVE_FAILURE = "Le contour de pièce n’a pas pu être enregistré. Réessayez.";

export type SavedRoomOutline = {
  itemId: string;
  pageId: string;
  designation: string;
  finishTag: string | null;
  areaM2: number;
  geometry: VectorItemGeometry;
};

export function useRoomOutlineEditor(
  jobId: string,
  pageId: string | null,
  onSaved: (saved: SavedRoomOutline) => void,
  existingSurfaces: readonly ExistingRoomSurface[] = [],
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

  const update = (change: (current: EditorState) => EditorState) =>
    setStored((current) =>
      current.key === key && current.generation === generation
        ? { ...current, state: change(current.state) }
        : current,
    );

  const clear = () =>
    setStored((current) =>
      current.key === key && current.generation === generation
        ? { key, generation: generation + 1, state: EMPTY }
        : current,
    );

  const updateDraft = (change: (current: RoomOutlineDraft) => RoomOutlineDraft) =>
    update((current) => (current.draft ? { ...current, draft: change(current.draft), error: null } : current));

  const request = (command: RoomOutlineCommand, signal?: AbortSignal) =>
    callTakeoffApi(
      `/api/takeoff/jobs/${encodeURIComponent(jobId)}/room-outlines`,
      { method: "POST", body: JSON.stringify(command), signal },
      roomOutlineResponseSchema,
      command.action === "propose" ? PROPOSE_FAILURE : SAVE_FAILURE,
      30_000,
    );

  const fail = (error: unknown, fallback: string) =>
    update((current) => ({
      ...current,
      pending: false,
      stale: isTakeoffApiError(error) && error.status === 409,
      error: isTakeoffApiError(error) ? error.message : fallback,
    }));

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

  async function runPropose(
    input: { point?: RoomOutlinePoint; outline?: RoomOutlinePoint[] },
    draft: RoomOutlineDraft,
    signal?: AbortSignal,
  ) {
    const run = `${key}:${generation}`;
    if (!pageId || signal?.aborted || state.pending || state.stale || inFlight.current === run) {
      return { erreur: "La feuille n’est pas disponible pour une nouvelle proposition de pièce." };
    }
    inFlight.current = run;
    update((current) => ({ ...current, draft, pending: true, error: null }));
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
    if (state.draft || state.pending || state.stale) return false;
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
    const designation = state.draft.designation.trim();
    if (!designation || state.draft.outline.length < 3) return;
    const finish_tag = state.draft.finishTag.trim() || null;
    const note = state.draft.note.trim() || null;
    const retryKey = JSON.stringify([pageId, designation, finish_tag, note, state.draft.outline]);
    const intent = state.retry?.key === retryKey ? state.retry.intent : crypto.randomUUID();
    inFlight.current = run;
    update((current) => ({ ...current, pending: true, error: null, retry: { key: retryKey, intent } }));
    try {
      const answer = await request({
        action: "save",
        page_id: pageId,
        intent,
        designation,
        finish_tag,
        note,
        outline: state.draft.outline,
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
      if (options?.continueNext) {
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

  return {
    ...state,
    lastFinishTag,
    start,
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
      state.draft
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
      updateDraft((draft) => {
        if (draft.outline.length < 3) return { ...draft, mode: "edit", areaM2: null, overlaps: [], overlapM2: 0 };
        const { overlaps, overlap_m2 } = measureRoomOutlineOverlaps(draft.outline, existingSurfaces);
        return {
          ...draft,
          mode: "edit",
          areaM2: measureRoomOutlineArea(draft.outline),
          overlaps,
          overlapM2: overlap_m2,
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
      updateDraft((draft) => {
        const outline = draft.outline.map((vertex, at) => (at === index ? point : vertex));
        if (outline.length < 3) return { ...draft, outline, areaM2: null, overlaps: [], overlapM2: 0 };
        const { overlaps, overlap_m2 } = measureRoomOutlineOverlaps(outline, existingSurfaces);
        return {
          ...draft,
          outline,
          areaM2: measureRoomOutlineArea(outline),
          overlaps,
          overlapM2: overlap_m2,
        };
      }),
    designation: (designation: string) => updateDraft((draft) => ({ ...draft, designation })),
    finishTag: (finishTag: string) => updateDraft((draft) => ({ ...draft, finishTag })),
    note: (note: string) => updateDraft((draft) => ({ ...draft, note })),
    save,
  };
}
