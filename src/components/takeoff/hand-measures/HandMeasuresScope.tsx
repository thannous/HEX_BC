"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import type { ReadShownPageStrokes } from "@/components/plan-traces/readShownPageStrokes";
import { useCountMarks } from "@/components/takeoff/count-marks/CountMarksScope";
import { isRightRefusal } from "@/components/takeoff/item-detail/useCompletions";
import { useWorkspacePanelState } from "@/components/workspace";
import { isTakeoffApiError } from "@/lib/takeoff/client-http";
import { sameCountPage } from "@/lib/takeoff/count-marks-view";
import {
  PLAN_TRACE_READ_ONLY_LABELS,
  type PlanTraceCommand,
  type PlanTraceGesture,
  type PlanTracesView,
} from "@/lib/takeoff/plan-traces/api-contracts";
import { createPlanTracesClient, type PlanTracesClient } from "@/lib/takeoff/plan-traces/client";
import type { PlanTracePoint } from "@/lib/takeoff/plan-traces/contracts";
import { createDrawnRunIndex, runToTrace } from "@/lib/takeoff/plan-traces/drawn-run";
import { fromPagePoint, halfwayAlong, screenToleranceInPoints, toPagePoint } from "@/lib/takeoff/plan-traces/geometry";
import {
  HAND_MEASURE_SENTENCES as SAY,
  HAND_MEASURE_TOLERANCE_PX,
  HAND_SCALE_TYPED_REFUSALS,
  handMeasureCommandPage,
  handPickTolerancePx,
  handScaleOffer,
  pageScaleFrozen,
  roundPlanTraceCommand,
  samePlanPath,
  type HandMeasurePointer,
} from "@/lib/takeoff/plan-traces/hand-measures";
import { handScaleDenominator } from "@/lib/takeoff/plan-traces/scale";
import { formatPlanTraceValue, planTraceValue, type PlanTraceValue } from "@/lib/takeoff/plan-traces/values";

import {
  HandMeasuresContext,
  type HandMeasuresContextValue,
  type HandMeasuresFrame,
  type HandMeasuresRetain,
  type HandMeasuresTarget,
  type HandNotice,
  type HandStrokes,
  type HandTraceShown,
  type HandTool,
} from "./handMeasuresContext";

export { useHandMeasures, HAND_MEASURES_PANEL_ID, HAND_MEASURES_PLAN_KEYS_HELP } from "./handMeasuresContext";
export type { HandMeasurePrefill, HandMeasuresRetain, HandMeasuresTarget } from "./handMeasuresContext";

/**
 * The hand measures of a length poste on its plan (the detail of a poste): one state for the layer over the plan, the
 * tools of the toolbar and the panel « Mesures à la main », fed by the tracés' reader and changed only by their command.
 *
 * - The tracés of the copy are read with the page shown (so that a page without tracés still gives its own scale), and
 *   read again after each command applied.
 * - A stroke is kept until its command is applied. « stale »: the page is read again, the stroke kept, the member told.
 *   A refusal: its sentence, the stroke kept. A network failure: the stroke kept and « Réessayer » sends the very same
 *   command (its intention key, its revision), which the server replays if it had applied it.
 * - The printed strokes of a page are read once (per page the viewer loaded), when a tool first needs them; tracing
 *   never waits for them.
 * - While a hand tool is on, the counted marks' pointing mode is off, and the other way round.
 *
 * Nothing here is given to the plan reader, the assistant, WebMCP or any model: the tracés are the member's own measure.
 */

const newKey = () => crypto.randomUUID();

/** Two point lists the database would store alike: the same coordinates, rounded as every command rounds them. */
const samePoints = (left: readonly PlanTracePoint[], right: readonly PlanTracePoint[]) => left.length === right.length
  && left.every((point, index) => Math.abs(point.x - right[index]!.x) < 1e-9 && Math.abs(point.y - right[index]!.y) < 1e-9);

type Strokes = Promise<HandStrokes>;
/** One reading per page the viewer loaded: its reader is memoised per pdf.js page. */
const strokesRead = new WeakMap<ReadShownPageStrokes, Strokes>();

function readStrokes(reader: ReadShownPageStrokes): Strokes {
  const known = strokesRead.get(reader);
  if (known) return known;
  const reading: Strokes = reader(new AbortController().signal).then((read): HandStrokes => {
    if (read.status === "too_dense") return { status: "refused", sentence: read.refusal };
    if (read.strokes.count === 0) return { status: "refused", sentence: SAY.noStrokes };
    return { status: "read", index: createDrawnRunIndex(read.strokes) };
  }, (): HandStrokes => {
    // A failed reading is not kept: the tool turned on again, or « Réessayer », reads the page again.
    strokesRead.delete(reader);
    return { status: "refused", sentence: SAY.strokesFailed, retry: true };
  });
  strokesRead.set(reader, reading);
  return reading;
}

type Failed = { command: PlanTraceCommand; after: After };
type ScaleDraft = { page: number; from: PlanTracePoint | null; to: PlanTracePoint | null };
/** What a command does once applied, and what it keeps when it is not. */
type After = { kind: "trace"; points: PlanTracePoint[] } | { kind: "follow"; id: string; value: PlanTraceValue | null }
  | { kind: "remove" } | { kind: "scale" };

export function HandMeasuresScope({ projectId, target, page, showPage, retain = null, client: given, onRefused, children }: {
  projectId: string;
  /** The poste and its plan's sealed copy; null where the screen offers no hand measure. */
  target: HandMeasuresTarget | null;
  page: number;
  showPage: (page: number) => void;
  retain?: HandMeasuresRetain | null;
  /** The reader and the command to use; by default the affaire's route. */
  client?: PlanTracesClient;
  /** Told of a read refused for the member's right: the screen withdraws itself. Returns whether it was one. */
  onRefused?: (caught: unknown) => boolean;
  children: ReactNode;
}) {
  const client = useMemo(() => given ?? createPlanTracesClient(projectId), [given, projectId]);
  const identity = target ? `${target.itemId}|${target.plan.logicalId}|${target.plan.contentSha256}` : null;

  const [view, setView] = useState<PlanTracesView | null>(null);
  const [status, setStatus] = useState<HandMeasuresContextValue["status"]>("loading");
  const [attempt, setAttempt] = useState(0);
  const [frame, setFrame] = useState<HandMeasuresFrame | null>(null);
  const [tool, setToolState] = useState<HandTool | null>(null);
  const [draft, setDraft] = useState<{ page: number; points: PlanTracePoint[] }>({ page, points: [] });
  const [hovered, setHovered] = useState<PlanTracePoint | null>(null);
  const [pointer, setPointer] = useState<PlanTracePoint | null>(null);
  const [snap, setSnap] = useState(true);
  const [strokes, setStrokes] = useState<{ reader: ReadShownPageStrokes | null; state: HandStrokes }>({ reader: null, state: { status: "idle" } });
  const [scaleDraft, setScaleDraft] = useState<ScaleDraft>({ page, from: null, to: null });
  const [strokesAttempt, setStrokesAttempt] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [notice, setNotice] = useState<HandNotice | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Failed | null>(null);
  /** A run just added, drawn until the view read again carries it. */
  const [justSaved, setJustSaved] = useState<{ id: string; page: number; points: PlanTracePoint[]; origin: "hand" | "drawing" } | null>(null);
  const panel = useWorkspacePanelState(false);
  const marks = useCountMarks();

  // Another poste or copy starts from nothing.
  const [shownIdentity, setShownIdentity] = useState(identity);
  if (shownIdentity !== identity) {
    setShownIdentity(identity);
    setView(null);
    setStatus("loading");
    setToolState(null);
    setDraft({ page, points: [] });
    setScaleDraft({ page, from: null, to: null });
    setSelectedId(null);
    setNotice(null);
    setFailed(null);
    setJustSaved(null);
    // A command still under way belongs to the poste it was sent for: it writes nothing here (run checks the identity).
    setBusy(false);
  }
  // A stroke, a dimension pointed, a notice (its « Annuler »), a selection belong to their page.
  const [shownPage, setShownPage] = useState(page);
  if (shownPage !== page) {
    setShownPage(page);
    setDraft({ page, points: [] });
    setScaleDraft({ page, from: null, to: null });
    setNotice(null);
    setFailed(null);
    setSelectedId(null);
  }

  const shownFrame = frame && frame.page === page ? frame : null;

  // The latest read wins; a read for another poste or copy is dropped. Every page of the copy comes in one read.
  const reads = useRef(0);
  /** The page shown now: a command's notice is said only on the page it was about. */
  const pageRef = useRef(page);
  pageRef.current = page;
  const latest = useRef({ identity });
  latest.current = { identity };
  const refusedRef = useRef(onRefused);
  refusedRef.current = onRefused;
  const targetRef = useRef(target);
  targetRef.current = target;
  const read = useCallback(async (): Promise<PlanTracesView | null> => {
    const asked = targetRef.current;
    if (!asked || !identity) return null;
    const seq = ++reads.current;
    try {
      const next = await client.read({ planLogicalId: asked.plan.logicalId, planContentSha256: asked.plan.contentSha256,
        itemId: asked.itemId });
      if (seq !== reads.current || latest.current.identity !== identity) return null;
      setView(next);
      setStatus("ready");
      setJustSaved(null);
      return next;
    } catch (error) {
      if (seq !== reads.current || latest.current.identity !== identity) return null;
      if (isRightRefusal(error) || (isTakeoffApiError(error) && error.status === 404)) {
        setStatus("refused");
        if (isRightRefusal(error)) refusedRef.current?.(error);
        return null;
      }
      setStatus("error");
      return null;
    }
  }, [client, identity]);
  useEffect(() => {
    void read();
  }, [read, attempt]);

  const itemId = target?.itemId ?? "";
  const pageView = view?.pages.find((entry) => entry.page === page) ?? null;
  // A page without tracés has no state yet: its own scale comes with its first command (the reader gives registered pages).
  const pageScale = pageView?.scale ?? null;
  const hand = pageView?.handScale ?? null;
  const size = pageView?.size ?? shownFrame?.size ?? null;
  const frozen = Boolean(view && (view.sentItemIds.includes(itemId) || view.edit.reason === "sent"));
  const scaleFrozen = Boolean(view && pageScaleFrozen(pageView, view.sentItemIds));
  const readOnly = !view ? null : frozen ? SAY.frozen : view.edit.allowed ? null
    : view.edit.reason ? PLAN_TRACE_READ_ONLY_LABELS[view.edit.reason] : null;
  const pointingBlocked = !shownFrame ? null : pageView && !sameCountPage(pageView.size, shownFrame.size) ? SAY.pageChanged
    : !pageView && !shownFrame.geometry ? SAY.noGeometry : null;
  const canEdit = status === "ready" && Boolean(view?.edit.allowed) && !frozen && !pointingBlocked && shownFrame !== null;

  const valueOf = useCallback((points: readonly PlanTracePoint[]): PlanTraceValue | null => {
    // Unknown, not refused, on a page the reader has not registered yet: its value comes with the first command.
    if (!size || !pageView || points.length < 2) return null;
    return planTraceValue({ kind: "length", points: [...points] }, { scale: pageScale, hand, size });
  }, [hand, pageScale, pageView, size]);

  const traces = useMemo<HandTraceShown[]>(() => {
    const own = (pageView?.traces ?? []).filter((trace) => trace.itemId === itemId);
    const shown: HandTraceShown[] = own.map((trace) => ({ id: trace.id, shape: { kind: "length", points: trace.points },
      value: trace.value, author: trace.createdBy === view?.viewerId ? null : view?.names[trace.createdBy] ?? "Un autre membre",
      origin: trace.origin }));
    if (justSaved && justSaved.page === page && !own.some((trace) => trace.id === justSaved.id)) {
      shown.push({ id: justSaved.id, shape: { kind: "length", points: justSaved.points }, value: valueOf(justSaved.points),
        origin: justSaved.origin });
    }
    return shown;
  }, [itemId, justSaved, page, pageView, valueOf, view]);

  /** The poste's followed tracé of this page that is the same path as a run, if any (another poste's never counts). */
  const takenBy = useCallback((points: readonly PlanTracePoint[]) => (size ? traces.find((trace) => trace.origin === "drawing"
    && trace.shape.kind === "length" && samePlanPath(points, trace.shape.points, size)) ?? null : null), [size, traces]);

  // The tools and the marks' pointing exclude each other.
  const toolRef = useRef(tool);
  toolRef.current = tool;
  const setTool = useCallback((next: HandTool | null) => {
    toolRef.current = next;
    setToolState(next);
    setHovered(null);
    setPointer(null);
    if (next !== "trace") setDraft({ page, points: [] });
    if (next !== null) setScaleDraft({ page, from: null, to: null });
    if (next !== null && marks && marks.mode.kind !== "idle") marks.cancelMode();
  }, [marks, page]);
  const marksPointing = marks ? marks.mode.kind !== "idle" : false;
  useEffect(() => {
    if (marksPointing) setTool(null);
  // Only the marks' mode turning on turns the tool off.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marksPointing]);
  // No tool where the member may not draw.
  if (tool !== null && status === "ready" && !canEdit) setToolState(null);

  // The printed strokes, read once per page, when a tool first needs them.
  const strokesReader = shownFrame?.drawnStrokes ?? null;
  const needsStrokes = tool === "follow" || ((tool === "trace" || tool === "scale") && snap);
  useEffect(() => {
    if (!needsStrokes) return;
    if (!strokesReader) {
      setStrokes({ reader: null, state: { status: "refused", sentence: SAY.strokesFailed } });
      return;
    }
    let active = true;
    // A page read stays read; a reading that failed is read again.
    setStrokes((current) => (current.reader === strokesReader && (current.state.status === "read"
      || (current.state.status === "refused" && !current.state.retry)) ? current : { reader: strokesReader, state: { status: "reading" } }));
    void readStrokes(strokesReader).then((state) => {
      if (active) setStrokes({ reader: strokesReader, state });
    });
    return () => {
      active = false;
    };
  }, [needsStrokes, strokesReader, strokesAttempt]);
  const pageStrokes = useMemo<HandStrokes>(() => (strokes.reader === strokesReader ? strokes.state : { status: "idle" }),
    [strokes, strokesReader]);

  /** A point snapped onto the nearest printed stroke within 6 screen pixels, when the page's strokes are read. */
  const snapped = useCallback((point: PlanTracePoint): PlanTracePoint => {
    if (!snap || pageStrokes.status !== "read" || !shownFrame) return point;
    const pageSize = pageStrokes.index.strokes.pageSize;
    const near = pageStrokes.index.near(toPagePoint(point, pageSize), screenToleranceInPoints(HAND_MEASURE_TOLERANCE_PX.snap, shownFrame.scale));
    if (!near) return point;
    const back = fromPagePoint(near.point, pageSize);
    return { x: Math.min(1, Math.max(0, back.x)), y: Math.min(1, Math.max(0, back.y)) };
  }, [pageStrokes, shownFrame, snap]);

  const commandPage = useCallback(() => (target && shownFrame ? handMeasureCommandPage({ plan: target.plan, page,
    registered: pageView?.geometry ?? null, frameGeometry: shownFrame.geometry }) : null), [page, pageView, shownFrame, target]);

  /** The revision each page reached by this screen's own commands: a second command never waits for a read. */
  const reached = useRef(new Map<string, number>());
  const revisionOf = (number: number) => Math.max(pageView?.page === number ? pageView.revision : 0,
    reached.current.get(`${identity}|${number}`) ?? 0);

  const run = useCallback(async (command: PlanTraceCommand, after: After) => {
    setBusy(true);
    setNotice(null);
    const at = identity;
    const here = () => latest.current.identity === at && pageRef.current === command.page.page;
    // A held failure is let go by its own command's answer only: another command's says nothing of it.
    const settled = (current: Failed | null) => (current?.command.intent_key === command.intent_key ? null : current);
    try {
      const result = await client.edit(command);
      if (latest.current.identity !== at) return;
      if (result.outcome === "stale") {
        setFailed(settled);
        if (here()) setNotice({ text: SAY.stale, tone: "warning" });
        const next = await read();
        // A stroke an earlier command already wrote (its answer lost, then laid again): the page read again carries it.
        const added = command.gestures[0];
        const live = next?.pages.find((entry) => entry.page === command.page.page)?.traces ?? [];
        if (after.kind === "trace" && added?.type === "add" && live.some((trace) => trace.itemId === added.item_id
          && (trace.id === added.id || samePoints(trace.points, added.points)))) {
          setDraft((current) => (current.page === command.page.page ? { ...current, points: [] } : current));
          if (here()) setNotice({ text: SAY.alreadySaved, tone: "neutral" });
          setAnnouncement(SAY.alreadySaved);
        }
        return;
      }
      reached.current.set(`${at}|${command.page.page}`, result.revision);
      setFailed(settled);
      if (after.kind === "trace") {
        setDraft((current) => (current.page === command.page.page ? { ...current, points: [] } : current));
        const added = command.gestures[0];
        if (added?.type === "add") setJustSaved({ id: added.id, page: command.page.page, points: added.points, origin: added.origin });
        setAnnouncement("Tracé enregistré.");
      } else if (after.kind === "follow") {
        const added = command.gestures[0];
        if (added?.type === "add") setJustSaved({ id: added.id, page: command.page.page, points: added.points, origin: added.origin });
        // Its value as the server derives it, read again with the page.
        const next = await read();
        const value = next?.pages.find((entry) => entry.page === command.page.page)?.traces.find((trace) => trace.id === after.id)?.value
          ?? after.value;
        const text = `Parcours ajouté · ${value && !("refused" in value) ? formatPlanTraceValue(value) : "Sans échelle"}`;
        // A notice lives on its page (a page turned clears it): its « Annuler » removes the run from the page it is on.
        if (here()) setNotice({ text, tone: "success", undo: after.id });
        setAnnouncement(text);
        return;
      } else if (after.kind === "remove") {
        setAnnouncement("Tracé retiré.");
      } else {
        setScaleDraft((current) => ({ ...current, from: null, to: null }));
        setAnnouncement(command.gestures[0]?.type === "clear_scale" ? "Échelle retirée." : "Échelle enregistrée.");
      }
      await read();
    } catch (error) {
      if (latest.current.identity !== at) return;
      if (isTakeoffApiError(error) && error.status >= 400 && error.status < 500 && error.status !== 408) {
        // A refusal: its sentence (the server's words: PLAN_TRACE_EDIT_REFUSALS or the scale's), nothing written.
        setFailed(settled);
        if (here()) setNotice({ text: error.message, tone: "danger" });
        if ([403, 404, 409].includes(error.status)) await read();
        return;
      }
      // Nothing is known of what happened: the very same command may be sent again.
      // Held for the page it was sent on: a page turned meanwhile dropped its stroke.
      if (!here()) return;
      setFailed({ command, after });
      setNotice({ text: SAY.network, tone: "danger", retry: true });
    } finally {
      if (latest.current.identity === at) setBusy(false);
    }
  }, [client, identity, read]);

  const send = useCallback((gestures: PlanTraceGesture[], after: After) => {
    const commandPageNow = commandPage();
    if (!commandPageNow || busy) return false;
    // Every command goes through here: its coordinates rounded to 9 decimals (HAND_COORDINATE_DECIMALS).
    void run(roundPlanTraceCommand({ command_version: 1, intent_key: newKey(), page: commandPageNow, seen_revision: revisionOf(page),
      gestures }), after);
    return true;
  // `revisionOf` reads the refs and the page's view.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [busy, commandPage, page, pageView, run]);

  const finish = useCallback(() => {
    if (!target || busy) return;
    // A stroke whose command met a lost answer is that command, sent again as it was (its tracé, its intention key).
    if (failed?.after.kind === "trace" && failed.command.page.page === page) {
      void run(failed.command, failed.after);
      return;
    }
    const points = draft.page === page ? draft.points : [];
    if (points.length < 2) {
      setNotice({ text: SAY.tooFewPoints, tone: "warning" });
      return;
    }
    setFailed(null);
    send([{ type: "add", id: newKey(), item_id: target.itemId, kind: "length", origin: "hand", points: [...points] }],
      { kind: "trace", points: [...points] });
  }, [busy, draft, failed, page, run, send, target]);

  const follow = useCallback((point: PlanTracePoint, kind: HandMeasurePointer) => {
    if (!target || !shownFrame || busy) return;
    if (pageStrokes.status === "reading" || pageStrokes.status === "idle") {
      setNotice({ text: SAY.readingStrokes, tone: "neutral" });
      return;
    }
    if (pageStrokes.status === "refused") {
      setNotice({ text: pageStrokes.sentence, tone: "warning" });
      return;
    }
    const pageSize = pageStrokes.index.strokes.pageSize;
    const run = pageStrokes.index.pick(toPagePoint(point, pageSize), screenToleranceInPoints(handPickTolerancePx(kind), shownFrame.scale));
    if (!run) {
      setNotice({ text: SAY.noStrokeHere, tone: "neutral" });
      setAnnouncement(SAY.noStrokeHere);
      return;
    }
    const shape = runToTrace(run, pageSize);
    // The same printed run taken again for this poste would count its length twice: refused, the tracé shown.
    const taken = takenBy(shape.points);
    if (taken) {
      setSelectedId(taken.id);
      setNotice({ text: SAY.alreadyTaken, tone: "warning" });
      setAnnouncement(SAY.alreadyTaken);
      return;
    }
    const id = newKey();
    send([{ type: "add", id, item_id: target.itemId, kind: "length", origin: "drawing", points: shape.points }],
      { kind: "follow", id, value: valueOf(shape.points) });
  }, [busy, pageStrokes, send, shownFrame, takenBy, target, valueOf]);

  const act = useCallback((given: PlanTracePoint | null, kind: HandMeasurePointer) => {
    if (!canEdit || !tool) return;
    // By the keyboard, the pointer; it starts at the middle of what the frame shows.
    const region = shownFrame?.visible;
    const point = given ?? pointer ?? (region ? { x: (region.x0 + region.x1) / 2, y: (region.y0 + region.y1) / 2 } : null);
    if (!point) return;
    if (!given && !pointer) setPointer(point);
    if (tool === "follow") {
      follow(point, kind);
      return;
    }
    if (busy) return;
    const at = snapped(point);
    if (tool === "scale") {
      if (!scaleDraft.from || scaleDraft.page !== page) {
        setScaleDraft({ page, from: at, to: null });
        setAnnouncement(SAY.scaleSecondPoint);
      } else {
        setScaleDraft({ page, from: scaleDraft.from, to: at });
        setToolState(null);
        panel.set(true);
        setAnnouncement(SAY.scaleLength);
      }
      return;
    }
    setFailed(null);
    setDraft((current) => ({ page, points: [...(current.page === page ? current.points : []), at] }));
    setAnnouncement(`Point posé.`);
  }, [busy, canEdit, follow, page, panel, pointer, scaleDraft, shownFrame, snapped, tool]);

  const undoVertex = useCallback(() => {
    if (tool === "scale") {
      setScaleDraft({ page, from: null, to: null });
      return;
    }
    setFailed(null);
    setDraft((current) => ({ page, points: current.page === page ? current.points.slice(0, -1) : [] }));
    setAnnouncement("Dernier point retiré.");
  }, [page, tool]);

  const cancelStroke = useCallback(() => {
    setDraft({ page, points: [] });
    setScaleDraft({ page, from: null, to: null });
    setFailed(null);
    setAnnouncement("Tracé annulé.");
  }, [page]);

  const escape = useCallback(() => {
    if ((tool === "trace" && draft.page === page && draft.points.length) || (tool === "scale" && scaleDraft.from)) {
      cancelStroke();
      return;
    }
    setTool(null);
  }, [cancelStroke, draft, page, scaleDraft.from, setTool, tool]);

  const remove = useCallback((id: string) => {
    if (!canEdit) return;
    setSelectedId((current) => (current === id ? null : current));
    send([{ type: "remove", id }], { kind: "remove" });
  }, [canEdit, send]);

  const setScale = useCallback(async (length: number, unit: "m" | "cm" | "mm") => {
    const { from, to } = scaleDraft;
    // Both ends on the page shown, the scale written for it: never another page's points.
    if (scaleDraft.page !== page) return SAY.scaleOtherPage;
    if (!from || !to || !size) return SAY.scaleHelp;
    if (!(length > 0)) return HAND_SCALE_TYPED_REFUSALS.length;
    if (scaleFrozen) return SAY.scaleFrozen;
    const posed = handScaleDenominator({ from, to, length, unit }, size);
    if ("sentence" in posed) return posed.sentence;
    if (!send([{ type: "set_scale", from, to, length, unit }], { kind: "scale" })) return busy ? SAY.busy : SAY.noPage;
    return null;
  }, [busy, page, scaleDraft, scaleFrozen, send, size]);

  const clearScale = useCallback(() => {
    if (canEdit && !scaleFrozen) send([{ type: "clear_scale" }], { kind: "scale" });
  }, [canEdit, scaleFrozen, send]);

  const retry = useCallback(() => {
    if (failed && !busy) void run(failed.command, failed.after);
  }, [busy, failed, run]);

  const select = useCallback((id: string | null) => {
    setSelectedId(id);
    const trace = id ? traces.find((entry) => entry.id === id) : null;
    if (trace && trace.shape.kind === "length" && size) shownFrame?.centre(halfwayAlong(trace.shape.points, size).point);
  }, [shownFrame, size, traces]);

  const draftPoints = draft.page === page ? draft.points : [];
  const tip = tool === "trace" && hovered && draftPoints.length ? [...draftPoints, snapped(hovered)] : draftPoints;
  const draftValue = valueOf(tip);
  const preview = useMemo(() => {
    if (tool !== "follow" || !hovered || pageStrokes.status !== "read" || !shownFrame) return null;
    const pageSize = pageStrokes.index.strokes.pageSize;
    const run = pageStrokes.index.pick(toPagePoint(hovered, pageSize), screenToleranceInPoints(handPickTolerancePx("mouse"), shownFrame.scale));
    if (!run) return null;
    const { points } = runToTrace(run, pageSize);
    // No preview, nor its value, over a run this poste already has: its own tracé and chip are there.
    if (takenBy(points)) return null;
    return { points, value: valueOf(points) };
  }, [hovered, pageStrokes, shownFrame, takenBy, tool, valueOf]);

  const otherPages = useMemo(() => (view?.pages ?? []).flatMap((entry) => {
    const count = entry.traces.filter((trace) => trace.itemId === itemId).length;
    return entry.page !== page && count ? [{ page: entry.page, count }] : [];
  }), [itemId, page, view]);
  const total = view?.totals.find((entry) => entry.itemId === itemId)?.length ?? null;
  const scaleOffer = size && status === "ready" ? handScaleOffer({ registered: pageView !== null, scale: pageScale, hand, size }) : null;

  if (!target) return <>{children}</>;
  const value: HandMeasuresContextValue = {
    status, itemId, unit: target.unit, page, view, pageView, traces, frame: shownFrame, setFrame, canEdit, readOnly, frozen, pointingBlocked,
    tool, setTool, draft: tip, laid: draftPoints.length, draftValue, preview, pointer, movePointer: setPointer, act,
    // A hover that arrives once the tool is off (a frame requested before) is dropped.
    hover: (point) => setHovered(toolRef.current ? point : null), finish, undoVertex, escape,
    cancelStroke, snap, setSnap, strokes: pageStrokes, retryStrokes: () => setStrokesAttempt((count) => count + 1), scaleOffer,
    scaleDraft: scaleDraft.page === page ? scaleDraft : { page, from: null, to: null }, scaleFrozen, setScale, clearScale,
    cancelScale: () => { setScaleDraft({ page, from: null, to: null }); if (tool === "scale") setToolState(null); },
    total, otherPages, showPage, selectedId, select, remove, notice, dismissNotice: () => setNotice(null), retry,
    readAgain: () => { setStatus((current) => (current === "error" ? "loading" : current)); setAttempt((count) => count + 1); },
    busy, announcement, panel, retain,
  };
  return (
    <HandMeasuresContext.Provider value={value}>
      {children}
      {/* One live region, always there: what a gesture did is said with or without a tool on. */}
      <p role="status" aria-live="polite" className="sr-only" data-testid="mesures-main-annonce">{announcement}</p>
    </HandMeasuresContext.Provider>
  );
}
