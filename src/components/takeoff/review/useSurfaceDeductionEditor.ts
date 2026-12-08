"use client";

import { useRef, useState } from "react";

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
  linked: boolean;
  retry: { key: string; intent: string } | null;
};
const EMPTY: EditorState = { draft: null, pending: false, error: null, stale: false, linked: false, retry: null };
const FAILURE = "Les déductions n’ont pas pu être enregistrées. Réessayez.";

export function useSurfaceDeductionEditor(jobId: string, target: { item_id: string; page_id: string } | null,
  report: SurfaceDeductionReport | null, onSaved: (itemId: string, next: SurfaceDeductionReport, zoneId: string | null) => void) {
  const key = target ? `${jobId}:${target.page_id}:${target.item_id}` : jobId;
  const [stored, setStored] = useState({ key, generation: 0, state: EMPTY });
  const inFlight = useRef<string | null>(null);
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

  const request = (command: SurfaceDeductionCommand, signal?: AbortSignal) => callTakeoffApi(
    `/api/takeoff/jobs/${encodeURIComponent(jobId)}/surface-deductions`,
    { method: "POST", body: JSON.stringify(command), signal }, surfaceDeductionResponseSchema,
    command.action === "propose" ? "La recherche du contour a échoué. Réessayez." : FAILURE, 30_000,
  );
  const fail = (error: unknown) => update((current) => ({
    ...current, pending: false, stale: isTakeoffApiError(error) && error.status === 409,
    error: isTakeoffApiError(error) ? error.message : FAILURE,
  }));
  function start(mode: "find" | "trace") {
    update(() => ({ ...EMPTY, draft: { id: crypto.randomUUID(), mode, outline: [], reason: "" } }));
  }
  async function propose(point: SurfacePoint, draft: Draft, signal?: AbortSignal) {
    const run = `${key}:${generation}`;
    if (!target || signal?.aborted || state.pending || state.stale || inFlight.current === run) {
      return { erreur: "La surface n’est pas disponible pour une nouvelle proposition." };
    }
    inFlight.current = run;
    update((current) => ({ ...current, draft, pending: true, error: null }));
    try {
      const answer = await request({ ...target, action: "propose", point }, signal);
      if (answer.action !== "propose") throw new Error(FAILURE);
      if (signal?.aborted) throw signal.reason;
      const changed = answer.revision !== (report?.revision ?? 0);
      const error = changed ? "Les déductions ont changé. Rechargez la surface." : answer.outline
        ? null : "Aucun contour fermé ici. Choisissez un autre point ou tracez la zone.";
      update((current) => ({ ...current, pending: false, stale: changed, error,
        draft: !error && answer.outline ? { ...draft, mode: "edit", outline: answer.outline } : signal ? null : draft }));
      return error ? { erreur: error } : { surface_nette_proposee_m2: answer.proposed_net_m2 };
    } catch (error) {
      if (signal?.aborted) {
        update((current) => ({ ...current, pending: false, draft: null }));
        return { erreur: "La proposition a été interrompue." };
      }
      fail(error);
      if (signal) update((current) => ({ ...current, draft: null }));
      return { erreur: isTakeoffApiError(error) ? error.message : FAILURE };
    } finally {
      if (inFlight.current === run) inFlight.current = null;
    }
  }
  async function place(point: SurfacePoint) {
    if (!target || !state.draft || state.pending || state.stale) return;
    if (state.draft.mode === "trace") {
      updateDraft((current) => current.outline.length >= SURFACE_DEDUCTION_LIMITS.vertices
        || current.outline.some(([x, y]) => x === point[0] && y === point[1])
        ? current : { ...current, outline: [...current.outline, point] });
    } else if (state.draft.mode === "find") await propose(point, state.draft);
  }
  async function commit(change: { action: "save"; zone: SurfaceZone } | { action: "remove"; zone_id: string }) {
    const run = `${key}:${generation}`;
    if (!target || state.pending || state.stale || inFlight.current === run) return;
    inFlight.current = run;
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
    } finally {
      if (inFlight.current === run) inFlight.current = null;
    }
  }
  async function linkNet(answerId: string, contributionId: string) {
    const run = `${key}:${generation}`;
    if (!target || !report || state.draft || state.pending || state.stale || inFlight.current === run) return;
    inFlight.current = run;
    update((current) => ({ ...current, pending: true, error: null, linked: false }));
    try {
      const answer = await request({ ...target, action: "link_net", answer_id: answerId, contribution_id: contributionId, revision: report.revision });
      if (answer.action !== "linked") throw new Error(FAILURE);
      update((current) => ({ ...current, pending: false, linked: true }));
    } catch (error) {
      fail(error);
    } finally {
      if (inFlight.current === run) inFlight.current = null;
    }
  }
  return {
    ...state,
    linkNet,
    start,
    place,
    proposeFromTool: (point: SurfacePoint, reason: string, signal: AbortSignal) => state.draft
      ? Promise.resolve({ erreur: "Terminez la zone déjà en cours dans le lecteur." })
      : propose(point, { id: crypto.randomUUID(), mode: "find", outline: [], reason }, signal),
    /**
     * Opens the integrated assistant's proposal as an editable draft on its surface, measured against the deductions'
     * current revision; false (nothing opened) while another draft, a request or a stale revision holds the surface.
     */
    applyAssistantProposal: (proposal: { itemId: string; pageId: string; reason: string; outline: SurfacePoint[]; revision: number }) => {
      if (!target || target.item_id !== proposal.itemId || target.page_id !== proposal.pageId || state.draft || state.pending
        || state.stale || inFlight.current !== null || (report?.revision ?? 0) !== proposal.revision) return false;
      update(() => ({ ...EMPTY, draft: { id: crypto.randomUUID(), mode: "edit", outline: proposal.outline, reason: proposal.reason } }));
      return true;
    },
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
