"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { userErrorMessage } from "@/lib/http/user-error-message";
import { callTakeoffApi, TAKEOFF_READ_REQUEST_TIMEOUT_MS, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS } from "@/lib/takeoff/client-http";
import { pipeTraceHistorySchema, pipeTraceValidationSchema, type PipeTraceReceipt } from "@/lib/takeoff/pipe-trace-contracts";
import { createPagePipeTraceIndex, pipeTraceScaleUsable } from "@/lib/takeoff/pipe-trace-scale";
import type { PipeTraceSegment } from "@/lib/takeoff/vectors/pipe-trace";
import type { TakeoffVectorReadingResponse } from "@/lib/takeoff/vectors/read-contracts";

type Page = TakeoffVectorReadingResponse["pages"][number];
type Choice = [junction: string, segment: string];
type Draft = {
  seed: string | null;
  candidates: PipeTraceSegment[];
  choices: Choice[];
  reason: string;
  hint: string;
};
const emptyDraft = (): Draft => ({ seed: null, candidates: [], choices: [], reason: "", hint: "" });
const LOAD_ERROR = "Les parcours validés n’ont pas pu être chargés.";
const SAVE_ERROR = "Le parcours n’a pas pu être validé. Réessayez.";

const emptyHistory = { key: "", receipts: [] as PipeTraceReceipt[], next: null as string | null, error: "", loadingMore: false };

function usePipeTraceHistory(path: string | null, key: string, revision: number) {
  const [history, setHistory] = useState(emptyHistory);
  const scope = JSON.stringify([key, revision]);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    void callTakeoffApi(path, { method: "GET", signal: controller.signal, cache: "no-store" }, pipeTraceHistorySchema, LOAD_ERROR, TAKEOFF_READ_REQUEST_TIMEOUT_MS)
      .then(({ receipts, next_cursor }) => {
        if (!controller.signal.aborted) setHistory({ key: scope, receipts, next: next_cursor, error: "", loadingMore: false });
      }).catch(() => {
        if (!controller.signal.aborted) setHistory({ ...emptyHistory, key: scope, error: LOAD_ERROR });
      });
    return () => controller.abort();
  }, [scope, path]);
  const shown = history.key === scope ? history : emptyHistory;
  async function previous() {
    const after = shown.next;
    if (!path || !after || shown.loadingMore) return;
    setHistory(current => current.key === scope ? { ...current, loadingMore: true, error: "" } : current);
    try {
      const result = await callTakeoffApi(path + "?after=" + encodeURIComponent(after), { method: "GET", cache: "no-store" },
        pipeTraceHistorySchema, LOAD_ERROR, TAKEOFF_READ_REQUEST_TIMEOUT_MS);
      setHistory(current => current.key !== scope || current.next !== after ? current : {
        key: scope, receipts: [...current.receipts, ...result.receipts], next: result.next_cursor, error: "", loadingMore: false,
      });
    } catch {
      setHistory(current => current.key === scope && current.next === after ? { ...current, error: LOAD_ERROR, loadingMore: false } : current);
    }
  }
  return { receipts: shown.receipts, error: shown.error, more: !!shown.next, loadingMore: shown.loadingMore, previous };
}

export function usePipeTrace(jobId: string, page: Page | null, hidden: ReadonlySet<string>) {
  const sheet = page?.pipe_trace_sheet;
  const path = page && sheet ? "/api/takeoff/jobs/" + encodeURIComponent(jobId) + "/vector-pages/" + encodeURIComponent(page.id) + "/pipe-traces" : null;
  const key = JSON.stringify([path, sheet?.revision, sheet?.source_sha256, sheet?.can_validate, sheet?.retained, sheet?.scale_usable]);
  const [stored, setStored] = useState({ key, draft: null as Draft | null, pending: false, error: "", saved: null as PipeTraceReceipt | null });
  if (stored.key !== key) setStored({ key, draft: null, pending: false, error: "", saved: null });
  const draft = stored.key === key ? stored.draft : null;
  const active = draft !== null;
  const [reload, setReload] = useState(0);
  const retry = useRef<{ payload: string; intent: string } | null>(null);
  const inFlight = useRef(new Set<string>());
  const canValidate = sheet?.retained && sheet.scale_usable && sheet.can_validate;
  const index = useMemo(() => active && page ? createPagePipeTraceIndex(page.items, page.reading.scale) : null, [active, page]);
  const route = useMemo(() => draft?.seed && index ? index.trace(draft.seed, Object.fromEntries(draft.choices)) : null, [index, draft?.seed, draft?.choices]);
  const scaleCoversRoute = useMemo(() => Boolean(route && page &&
    pipeTraceScaleUsable(page.reading.scale, route.segments.map(segment => segment.segment_m), route.zoneIndex)), [page, route]);
  const history = usePipeTraceHistory(path, key, reload);
  const receipts = history.receipts;
  const saved = stored.key === key ? stored.saved : null;
  const update = (fn: (value: Draft) => Draft) => setStored(current =>
    current.key === key && current.draft && !current.pending ? { ...current, draft: fn(current.draft), error: "" } : current);
  const select = (id: string) => update(current => ({ ...current, seed: id, candidates: [], choices: [], hint: "" }));
  const choose = (junction: string, option: string) => update(current => ({ ...current, choices: [...current.choices, [junction, option]], hint: "" }));
  function point(pointPt: { x: number; y: number }, tolerancePt: number) {
    if (!index || !draft || stored.pending) return;
    const hits = index.hitTest(pointPt, tolerancePt).filter(segment => !hidden.has(segment.network));
    if (draft.seed) {
      const options = route?.junctions.flatMap(junction => junction.options.filter(option => hits.some(hit => hit.id === option.id))
        .map(option => ({ junction, option }))) ?? [];
      if (options.length === 1) choose(options[0].junction.id, options[0].option.id);
      else if (options.length > 1) update(current => ({ ...current, hint: "Plusieurs branches à cet endroit. Choisissez leur lettre." }));
      return;
    }
    if (hits.length === 1) select(hits[0].id);
    else update(current => ({ ...current, candidates: hits, hint: hits.length ? "Plusieurs axes à cet endroit. Choisissez le départ." : "Aucun axe de conduite à cet endroit." }));
  }
  async function save(sourceHash: () => Promise<string>) {
    if (!canValidate || !scaleCoversRoute || !route || route.junctions.length || !draft?.seed || !sheet || !path || !draft.reason.trim() || inFlight.current.has(key)) return;
    const command = { source_sha256: sheet.source_sha256, revision: sheet.revision, seed_id: draft.seed,
      choices: route.appliedChoices, reason: draft.reason.trim() };
    const payload = JSON.stringify([key, command]);
    if (retry.current?.payload !== payload) retry.current = { payload, intent: crypto.randomUUID() };
    const intent = retry.current.intent;
    inFlight.current.add(key);
    setStored(current => current.key === key && current.draft === draft ? { ...current, pending: true, error: "" } : current);
    try {
      if (await sourceHash() !== command.source_sha256) throw new Error("Le PDF affiché a changé. Rechargez la lecture de cette feuille.");
      const { receipt } = await callTakeoffApi(path, { method: "POST", body: JSON.stringify({ ...command, intent }) },
        pipeTraceValidationSchema, SAVE_ERROR, TAKEOFF_WRITE_REQUEST_TIMEOUT_MS);
      setStored(current => current.key === key && current.draft === draft ? { ...current, pending: false, draft: null, saved: receipt, error: "" } : current);
      setReload(value => value + 1);
      if (retry.current?.intent === intent) retry.current = null;
    } catch (error) {
      setStored(current => current.key === key && current.draft === draft ? { ...current, pending: false, error: userErrorMessage(error, SAVE_ERROR) } : current);
    } finally {
      inFlight.current.delete(key);
    }
  }
  return {
    active, draft, route, scaleCoversRoute,
    scopeToReview: route && page?.reading.scope_review_networks?.includes(route.segments[0].network), pending: stored.pending, error: stored.error, point, choose, select, save,
    sheet, receipts: saved && !receipts.some(entry => entry.id === saved.id) ? [saved, ...receipts] : receipts,
    historyError: history.error, more: history.more, loadingMore: history.loadingMore, previous: history.previous, reload: () => setReload(value => value + 1),
    start: () => setStored(current => current.key === key && !current.pending && canValidate ? { ...current, draft: emptyDraft(), error: "" } : current),
    cancel: () => setStored(current => current.key === key && !current.pending ? { ...current, draft: null, error: "" } : current),
    undo: () => update(current => ({ ...current, choices: current.choices.slice(0, -1), hint: "" })),
    reason: (reason: string) => update(current => ({ ...current, reason })),
  };
}
export type PipeTraceReview = ReturnType<typeof usePipeTrace>;
