"use client";

import { useState } from "react";

import { callTakeoffApi, isTakeoffApiError } from "@/lib/takeoff/client-http";
import {
  SURFACE_DEDUCTION_LIMITS,
  surfaceDeductionResponseSchema,
  type SurfaceDeductionCommand,
  type SurfaceDeductionReport,
  type SurfacePoint,
  type SurfaceZone,
} from "@/lib/takeoff/surface-deduction-contracts";

type Draft = SurfaceZone & { mode: "find" | "trace" | "edit" };
type EditorState = {
  draft: Draft | null;
  pending: boolean;
  error: string | null;
  stale: boolean;
  retry: { key: string; intent: string } | null;
};
const EMPTY: EditorState = { draft: null, pending: false, error: null, stale: false, retry: null };
const FAILURE = "Les déductions n’ont pas pu être enregistrées. Réessayez.";

export function useSurfaceDeductionEditor(jobId: string, target: { item_id: string; page_id: string } | null,
  report: SurfaceDeductionReport | null, onSaved: (itemId: string, next: SurfaceDeductionReport, zoneId: string | null) => void) {
  const key = target ? `${jobId}:${target.page_id}:${target.item_id}` : jobId;
  const [stored, setStored] = useState({ key, generation: 0, state: EMPTY });
  const generation = stored.generation;
  if (stored.key !== key) setStored({ key, generation: generation + 1, state: EMPTY });
  const state = stored.key === key ? stored.state : EMPTY;
  const update = (change: (current: EditorState) => EditorState) =>
    setStored((current) => current.key === key && current.generation === generation
      ? { ...current, state: change(current.state) } : current);
  const clear = () => setStored((current) => current.key === key && current.generation === generation
    ? { key, generation: generation + 1, state: EMPTY } : current);
  const updateDraft = (change: (current: Draft) => Draft) => update((current) =>
    current.draft ? { ...current, draft: change(current.draft), error: null } : current);

  const request = (command: SurfaceDeductionCommand) => callTakeoffApi(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/surface-deductions`,
    { method: "POST", body: JSON.stringify(command) }, surfaceDeductionResponseSchema,
    command.action === "propose" ? "La recherche du contour a échoué. Réessayez." : FAILURE, 30_000,
  );
  const fail = (error: unknown) => update((current) => ({
    ...current, pending: false, stale: isTakeoffApiError(error) && error.status === 409,
    error: isTakeoffApiError(error) ? error.message : FAILURE,
  }));
  function start(mode: "find" | "trace") {
    update(() => ({ ...EMPTY, draft: { id: crypto.randomUUID(), mode, outline: [], reason: "" } }));
  }
  async function place(point: SurfacePoint) {
    if (!target || !state.draft || state.pending || state.stale) return;
    if (state.draft.mode === "trace") {
      updateDraft((current) => current.outline.length >= SURFACE_DEDUCTION_LIMITS.vertices
        || current.outline.some(([x, y]) => x === point[0] && y === point[1])
        ? current : { ...current, outline: [...current.outline, point] });
    } else if (state.draft.mode === "find") {
      update((current) => ({ ...current, pending: true, error: null }));
      try {
        const answer = await request({ ...target, action: "propose", point });
        if (answer.action !== "propose") throw new Error(FAILURE);
        update((current) => {
          if (!current.draft || current.draft.id !== state.draft?.id) return current;
          if (!answer.outline) return { ...current, pending: false, error: "Aucun contour fermé ici. Choisissez un autre point ou tracez la zone." };
          return { ...current, pending: false, draft: { ...current.draft, mode: "edit", outline: answer.outline } };
        });
      } catch (error) {
        fail(error);
      }
    }
  }
  async function commit(change: { action: "save"; zone: SurfaceZone } | { action: "remove"; zone_id: string }) {
    if (!target || state.pending || state.stale) return;
    const revision = report?.revision ?? 0;
    const retryKey = JSON.stringify([revision, change]);
    const intent = state.retry?.key === retryKey ? state.retry.intent : crypto.randomUUID();
    update((current) => ({ ...current, pending: true, error: null, retry: { key: retryKey, intent } }));
    try {
      const answer = await request({ ...target, revision, intent, ...change });
      if (answer.action !== "saved") throw new Error(FAILURE);
      onSaved(target.item_id, answer.report, change.action === "save" ? change.zone.id : null);
      clear();
    } catch (error) {
      fail(error);
    }
  }
  return {
    ...state,
    start,
    place,
    clear,
    trace: () => updateDraft((draft) => ({ ...draft, mode: "trace", outline: [] })),
    closeOutline: () => updateDraft((draft) => ({ ...draft, mode: "edit" })),
    undoVertex: () => updateDraft((draft) => ({ ...draft, outline: draft.outline.slice(0, -1) })),
    edit: (zone: SurfaceZone) => update(() => ({ ...EMPTY, draft: { id: zone.id, outline: zone.outline, reason: zone.reason, mode: "edit" } })),
    moveVertex: (index: number, point: SurfacePoint) => updateDraft((draft) => ({
      ...draft, outline: draft.outline.map((vertex, at) => at === index ? point : vertex),
    })),
    reason: (reason: string) => updateDraft((draft) => ({ ...draft, reason })),
    save: () => {
      if (!state.draft || state.draft.mode !== "edit") return;
      const { id, reason, outline } = state.draft;
      return commit({ action: "save", zone: { id, reason: reason.trim(), outline } });
    },
    remove: (zoneId: string) => commit({ action: "remove", zone_id: zoneId }),
  };
}
